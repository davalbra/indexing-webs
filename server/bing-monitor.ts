import type { Pool } from "pg"
import type { BingPerformance, Report } from "../shared/model.ts"
import { bingConfigured, bingConnection } from "./bing-store.ts"
import { bingEngine, BingError, type BingWebmaster } from "./bing.ts"
import { runChecks } from "./monitor.ts"
import { InputError } from "./security.ts"

type Target = { id: number; property: string; attempt: string }

// Una consulta de estadísticas cubre la propiedad entera. El monitor local
// puede ejecutarse cada hora sin pedir los mismos informes en cada pasada.
async function refreshStats(db: Pool, api: BingWebmaster, target: Target, signal: AbortSignal) {
  const [crawl, ranking] = await Promise.allSettled([
    api.crawlStats(target.property, signal),
    api.pageStats(target.property, signal),
  ])
  const failure = [crawl, ranking].find((r) => r.status === "rejected")
  const error = failure?.reason instanceof BingError ? failure.reason : new BingError("temporary")
  const warning = failure ? error.message : null
  const latest = new Map<string, BingPerformance>()
  if (ranking.status === "fulfilled") {
    for (const { url, ...values } of ranking.value) {
      const previous = latest.get(url)
      if (!previous || values.date > previous.date) latest.set(url, values)
    }
  }
  // Un fallo parcial conserva el informe anterior con su fecha. Solo se
  // guardan métricas de las URL seguidas en esta propiedad.
  await db.query(
    `
    WITH saved AS (
      UPDATE engine_sites SET stats_error=$3,
        index_stats=CASE WHEN $4 THEN $5::jsonb ELSE index_stats END
      WHERE id=$1 AND linked AND stats_attempted_at=$2
      RETURNING id
    ), results AS (
      SELECT b.id, $7::jsonb->p.url AS data
      FROM saved s JOIN engine_pages b ON b.site_id=s.id JOIN pages p ON p.id=b.page_id
      WHERE $6
    )
    UPDATE engine_pages b SET performance=r.data FROM results r
    WHERE b.id=r.id AND b.performance IS DISTINCT FROM r.data
  `,
    [
      target.id,
      target.attempt,
      warning,
      crawl.status === "fulfilled",
      crawl.status === "fulfilled" ? crawl.value : null,
      ranking.status === "fulfilled",
      JSON.stringify(Object.fromEntries(latest)),
    ],
  )
  return failure ? error : null
}

async function updateReports(
  db: Pool,
  api: BingWebmaster,
  siteId: number | undefined,
  report: Report,
  deadline: number,
) {
  const { rows } = await db.query<{ id: number }>(
    `
    SELECT e.id FROM engine_sites e JOIN sites s ON s.id=e.site_id
    WHERE e.engine='bing' AND e.linked AND ($1::int IS NULL OR e.id=$1)
      AND ($1::int IS NOT NULL OR (s.enabled AND (e.stats_attempted_at IS NULL OR
        e.stats_attempted_at < date_trunc('day', now(), 'America/Guayaquil'))))
    ORDER BY e.stats_attempted_at NULLS FIRST, e.id
  `,
    [siteId],
  )
  for (const row of rows) {
    if (Date.now() >= deadline) {
      report.message ??= "Faltó actualizar estadísticas de Bing por el límite de tiempo."
      break
    }
    const {
      rows: [target],
    } = await db.query<Target>(
      `
      UPDATE engine_sites SET stats_attempted_at=now()
      WHERE id=$1 AND linked AND ($2 OR stats_attempted_at IS NULL OR
        stats_attempted_at < date_trunc('day', now(), 'America/Guayaquil'))
      RETURNING id, property, stats_attempted_at::text AS attempt
    `,
      [row.id, !!siteId],
    )
    if (!target) continue
    const error = await refreshStats(db, api, target, AbortSignal.timeout(Math.max(0, deadline - Date.now())))
    if (!error) continue
    report.message ??= error.message
    if (error.kind === "auth") report.reconnect = true
    if (error.kind === "quota") report.throttled = true
    if (error.kind === "auth" || error.kind === "quota") break
  }
}

type BingOptions =
  { automatic: true } | { automatic?: false; siteId: number; pageId?: number; pendingOnly?: boolean }

export async function runBingChecks(db: Pool, options: BingOptions) {
  const deadline = Date.now() + 235_000
  if (options.automatic) {
    if (!bingConfigured()) return null
    const linked = await db.query("SELECT 1 FROM engine_sites WHERE engine='bing' AND linked LIMIT 1")
    if (!linked.rowCount) return null
  }
  const api = bingConnection()
  let siteId: number | undefined
  let urlId: number | undefined
  if (!options.automatic) {
    // El navegador usa los identificadores del inventario de Google. La cola
    // solo acepta los de la propiedad y URL vinculadas a este motor.
    const {
      rows: [target],
    } = await db.query(
      `
      SELECT e.id,b.id AS page FROM engine_sites e
      LEFT JOIN engine_pages b ON b.site_id=e.id AND b.page_id=$2
      WHERE e.engine='bing' AND e.linked AND e.site_id=$1
    `,
      [options.siteId, options.pageId],
    )
    if (!target) throw new InputError("Vincula una propiedad de Bing en Configuración.")
    if (options.pageId && !target.page) throw new InputError("La URL no pertenece a esta propiedad de Bing.")
    siteId = target.id
    urlId = target.page ?? undefined
  }
  const report = await runChecks(db, bingEngine(api), {
    siteId,
    urlId,
    automatic: options.automatic,
    pendingOnly: !options.automatic && !urlId && options.pendingOnly,
    budgetMs: 210_000,
  })
  if (!urlId && !report.reconnect && !report.throttled) await updateReports(db, api, siteId, report, deadline)
  return report
}
