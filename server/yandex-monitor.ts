import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import type { Report } from "../shared/model.ts"
import { transact } from "./engine-store.ts"
import { recordInspections, type InspectionResult } from "./inspections.ts"
import { InputError } from "./security.ts"
import { yandexConfigured, yandexConnection } from "./yandex-store.ts"
import { YandexError, type YandexWebmaster } from "./yandex.ts"

type Target = { id: number; property: string }
type Options = { automatic: true } | { automatic?: false; siteId: number }
type Page = { id: number; url: string }
type SiteReport = Awaited<ReturnType<YandexWebmaster["report"]>>

// La API de Yandex devuelve informes de sitio. Cada ronda compara las mismas
// muestras con todo el inventario, sin pedir un informe por cada URL.
async function reserve(db: Pool, site: Target, automatic: boolean) {
  const key = randomUUID()
  const { rowCount } = await db.query(
    `WITH reserved AS (
       UPDATE engine_sites e SET lock_id=$2, lock_until=now()+interval '5 minutes', stats_attempted_at=now()
       FROM sites s WHERE e.site_id=s.id AND e.id=$1 AND e.engine='yandex' AND e.linked
         AND (e.lock_until IS NULL OR e.lock_until<=now())
         AND (NOT $3 OR (s.enabled AND (e.stats_attempted_at IS NULL OR
           e.stats_attempted_at < date_trunc('day',now(),'America/Guayaquil'))))
       RETURNING e.id
     )
     INSERT INTO engine_usage_log(site_id,amount) SELECT id,1 FROM reserved`,
    [site.id, key, automatic],
  )
  return rowCount ? key : null
}

function pageResult(page: Page, report: SiteReport): InspectionResult {
  const found = report.pages.get(page.url)
  if (found && (found.status !== "unknown" || !report.incomplete)) return { id: page.id, ...found }
  // Una fuente temporalmente incompleta no debe borrar el veredicto anterior.
  if (report.incomplete) return { id: page.id, error: "El informe parcial de Yandex no cubre esta URL." }
  return {
    id: page.id,
    status: "unknown",
    detail: { verdict: "UNKNOWN", coverageState: "Sin datos en los informes de Yandex" },
  }
}

async function saveReport(db: Pool, site: Target, key: string, pages: Page[], report: SiteReport) {
  const results = pages.map((page) => pageResult(page, report))
  return transact(db, async (client) => {
    // Verificar la reserva tras consultar la red. Desvincular cancela cualquier
    // escritura pendiente, incluso si el usuario vuelve a vincular el mismo sitio.
    const { rowCount } = await client.query(
      `UPDATE engine_sites SET last_error=NULL, stats_error=$3, lock_id=NULL, lock_until=NULL,
         index_stats=CASE WHEN $4::jsonb IS NULL THEN index_stats - 'awaitingData'
           ELSE jsonb_build_object('totals',$4::jsonb,'updatedAt',now()) END
       WHERE id=$1 AND linked AND lock_id=$2`,
      [site.id, key, report.warning, report.totals],
    )
    if (!rowCount) return null
    const changes = await recordInspections(client, "yandex", site.id, results)
    const remaining = results.filter((result) => "error" in result).length
    return { checked: results.length - remaining, changes, remaining }
  })
}

export async function runYandexChecks(db: Pool, options: Options): Promise<Report | null> {
  const automatic = options.automatic === true
  if (automatic && !yandexConfigured()) return null
  const signal = AbortSignal.timeout(210_000)
  const { rows } = await db.query<Target>(
    `SELECT id, property FROM engine_sites
     WHERE engine='yandex' AND linked AND ($1::int IS NULL OR site_id=$1)
     ORDER BY stats_attempted_at NULLS FIRST, id`,
    [automatic ? null : options.siteId],
  )
  if (!rows.length) {
    if (automatic) return null
    throw new InputError("Vincula una propiedad de Yandex en Configuración.")
  }
  const api = yandexConnection()
  const summary: Report = { checked: 0, errors: 0, changes: 0, remaining: 0 }
  for (const site of rows) {
    if (signal.aborted) {
      summary.message ??= "Faltaron propiedades de Yandex por el límite de tiempo."
      break
    }
    const key = await reserve(db, site, automatic)
    if (!key) {
      if (!automatic) summary.message = "La propiedad de Yandex está en revisión o se desvinculó."
      continue
    }
    let saved = false
    let failure: YandexError | undefined
    try {
      const { rows: pages } = await db.query<Page>(
        `SELECT y.id, p.url FROM engine_pages y JOIN pages p ON p.id=y.page_id WHERE y.site_id=$1`,
        [site.id],
      )
      let report: SiteReport
      try {
        report = await api.report(
          site.property,
          pages.map((page) => page.url),
          signal,
        )
      } catch (error) {
        failure = error instanceof YandexError ? error : new YandexError("temporary")
        summary.remaining += pages.length
        if (failure.kind === "notReady") {
          summary.awaitingData = true
          continue
        }
        summary.message ??= failure.message
        summary.errors++
        if (failure.kind === "auth") summary.reconnect = true
        if (failure.kind === "quota") summary.throttled = true
        if (summary.reconnect || summary.throttled) break
        continue
      }
      const result = await saveReport(db, site, key, pages, report)
      if (!result) {
        summary.message ??= "Se descartó el informe porque cambió el vínculo de Yandex."
        continue
      }
      saved = true
      summary.checked += result.checked
      summary.changes += result.changes
      summary.remaining += result.remaining
      if (report.warning) summary.message ??= report.warning
    } finally {
      if (!saved) {
        // Un sitio verificado puede tardar en tener informes. Conserva los datos
        // previos y libera la reserva sin escribir inspecciones ni errores falsos.
        const waiting = failure?.kind === "notReady"
        await db.query(
          `UPDATE engine_sites SET lock_id=NULL, lock_until=NULL, last_error=$3,
             stats_error=CASE WHEN $4 THEN NULL ELSE stats_error END,
             index_stats=CASE WHEN $4 THEN coalesce(index_stats,'{}'::jsonb) || '{"awaitingData":true}'::jsonb
               ELSE index_stats - 'awaitingData' END
           WHERE id=$1 AND lock_id=$2`,
          [
            site.id,
            key,
            waiting ? null : failure?.message || "No se pudo guardar el informe de Yandex.",
            waiting,
          ],
        )
      }
    }
  }
  return summary
}
