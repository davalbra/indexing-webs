import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import type { Pool, PoolClient } from "pg"
import type { Report } from "../shared/model.ts"
import type { InspectionEngine } from "./engine.ts"
import { snapshot } from "./snapshot.ts"

type Options = {
  siteId?: number
  urlId?: number
  automatic?: boolean
  budgetMs?: number
  pendingOnly?: boolean
  maxChecks?: number
}
type Site = { id: number; pending: number; cutoff: string; last_id: number; ready: number; first: boolean }
type Page = { id: number; url: string }
type Reservation = { pages: Page[]; daily: number; wait_ms: number }

// Identificadores SQL fijos del servidor. Las URL de los motores adicionales
// se leen siempre del inventario de la propiedad, sin mantener copias.
const stores = {
  google: {
    sites: "sites",
    pages: "pages",
    usage: "usage_log",
    inspections: "inspections",
    scope: "true",
    enabled: "s.enabled",
    url: "url",
  },
  bing: {
    sites: "engine_sites",
    pages: "engine_pages",
    usage: "engine_usage_log",
    inspections: "engine_inspections",
    scope: "s.engine = 'bing' AND s.linked",
    enabled: "(SELECT enabled FROM sites WHERE id=s.site_id)",
    url: "(SELECT url FROM pages WHERE id = p.page_id)",
  },
} as const
type Store = (typeof stores)[keyof typeof stores]

async function inspect(engine: InspectionEngine, property: string, page: Page, signal: AbortSignal) {
  const { id, url } = page
  try {
    return { id, ...(await engine.inspect(property, url, signal)) }
  } catch (error) {
    return { id, ...engine.failure(error) }
  }
}

// La reserva y el consumo de cuota se confirman antes de salir a la red.
// Una caída o un error del motor no devuelve esas consultas a la cola del día.
async function reserve(
  pool: Pool,
  site: Site,
  opts: Options,
  attemptsLeft: number,
  limits: InspectionEngine["limits"],
  store: Store,
) {
  const limit = Math.min(site.first ? 1 : (limits.batchSize ?? 20), site.pending, attemptsLeft)
  const charge = (db: Pool | PoolClient) =>
    db.query<Reservation>(
      `
    WITH usage AS (
      SELECT coalesce(sum(amount) FILTER (WHERE site_id=$1), 0)::int AS daily,
        coalesce(sum(amount) FILTER (WHERE attempted_at > now() - interval '1 minute'), 0)::int AS minute,
        min(attempted_at) FILTER (WHERE attempted_at > now() - interval '1 minute') AS oldest
      FROM ${store.usage}
      WHERE (site_id=$1 AND attempted_at > now() - interval '24 hours')
        ${store === stores.bing ? "OR (attempted_at > now() - interval '1 minute' AND site_id IN (SELECT id FROM engine_sites WHERE engine='bing'))" : ""}
    ), batch AS (
      SELECT id FROM ${store.pages} WHERE site_id = $1 AND id <= $5 AND ($2::int IS NULL OR id = $2)
        AND (NOT $6 OR status = 'pending') AND (attempted_at IS NULL OR attempted_at < $3)
      ORDER BY attempted_at NULLS FIRST, id
      LIMIT (SELECT greatest(0, least($4::int, $7::int - daily, $8::int - minute)) FROM usage)
    ), charged AS (
      INSERT INTO ${store.usage} (site_id, amount)
      SELECT $1, count(*) FROM batch HAVING count(*) > 0
    ), reserved AS (
      UPDATE ${store.pages} AS p SET attempted_at = now() WHERE id IN (SELECT id FROM batch)
      RETURNING p.id, ${store.url} AS url
    )
    SELECT daily, CASE WHEN minute >= $8 THEN
      ceil(extract(epoch FROM oldest + interval '1 minute' - now()) * 1000)::int ELSE 0 END AS wait_ms,
      (SELECT coalesce(json_agg(reserved ORDER BY id), '[]') FROM reserved) AS pages
    FROM usage
  `,
      [
        site.id,
        opts.urlId,
        site.cutoff,
        limit,
        site.last_id,
        opts.pendingOnly ?? false,
        limits.perDay,
        limits.perMinute,
      ],
    )
  if (store !== stores.bing) return (await charge(pool)).rows[0]

  // Bing comparte la clave entre propiedades. Serializar solo la reserva
  // del minuto, incluso si el panel y el cron arrancan al mismo tiempo.
  const client = await pool.connect()
  try {
    await client.query(
      "BEGIN; SELECT pg_advisory_xact_lock(hashtext(current_schema()),hashtext('indexa.bing'))",
    )
    const { rows } = await charge(client)
    await client.query("COMMIT")
    return rows[0]
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    client.release()
  }
}

// Un veredicto incierto no rompe la secuencia de estados definitivos.
// Si falla la petición solo cambia last_error, sin inspección ni alerta nueva.
async function save(
  pool: Pool,
  store: Store,
  siteId: number,
  results: Awaited<ReturnType<typeof inspect>>[],
) {
  const { rows } = await pool.query<{ changes: number }>(
    `
    WITH results AS (
      SELECT r.*, CASE WHEN p.status IN ('indexed','excluded') THEN p.status ELSE (
        SELECT status FROM ${store.inspections} WHERE page_id = p.id AND status IN ('indexed','excluded')
        ORDER BY checked_at DESC, id DESC LIMIT 1
      ) END AS definitive
      FROM jsonb_to_recordset($2) AS r(id int, status text, detail jsonb, error text)
      JOIN ${store.pages} p ON p.id = r.id WHERE p.site_id = $1
    ), recorded AS (
      INSERT INTO ${store.inspections} (page_id, status, detail, previous)
      SELECT id, status, detail,
        CASE WHEN status IN ('indexed','excluded') AND status <> definitive THEN definitive END
      FROM results WHERE error IS NULL
      RETURNING previous
    ), updated AS (
      UPDATE ${store.pages} p SET last_error = r.error,
        status = coalesce(r.status, p.status), detail = coalesce(r.detail, p.detail),
        checked_at = CASE WHEN r.error IS NULL THEN now() ELSE p.checked_at END
      FROM results r WHERE p.id = r.id
    )
    SELECT count(previous)::int AS changes FROM recorded
  `,
    [siteId, JSON.stringify(results)],
  )
  if (store === stores.google) await snapshot(pool, siteId)
  return rows[0].changes
}

export async function runChecks(pool: Pool, engine: InspectionEngine, opts: Options): Promise<Report> {
  const { limits } = engine
  const store = stores[engine.provider]
  const { siteId, urlId, automatic = false, budgetMs = 240_000 } = opts
  if (!automatic && !siteId) throw new Error("Selecciona una propiedad para la revisión manual.")
  let attemptsLeft = Math.max(0, Math.floor(opts.maxChecks ?? Infinity))
  // Dejar margen para guardar la última respuesta y liberar la propiedad.
  const deadline = Date.now() + Math.floor(Math.min(240_000, budgetMs) - Math.min(2_000, budgetMs / 10))
  const summary: Report = { checked: 0, errors: 0, changes: 0, remaining: 0 }
  const { rows: queue } = await pool.query<Site>(
    `
    WITH start AS (
      SELECT CASE WHEN $1 THEN date_trunc('day', now(), 'America/Guayaquil') ELSE now() END AS cutoff
    )
    SELECT s.id, count(*)::int AS pending, max(p.id) AS last_id, cutoff::text, 0 AS ready, true AS first
    FROM ${store.sites} s JOIN ${store.pages} p ON p.site_id = s.id CROSS JOIN start
    WHERE ${store.scope} AND (NOT $1 OR ${store.enabled}) AND ($2::int IS NULL OR s.id = $2)
      AND ($3::int IS NULL OR p.id = $3) AND (p.attempted_at IS NULL OR p.attempted_at < cutoff)
      AND (NOT $4 OR p.status = 'pending')
    GROUP BY s.id, cutoff
    ORDER BY (SELECT max(attempted_at) FROM ${store.usage} WHERE site_id = s.id) NULLS FIRST, s.id
  `,
    [automatic, siteId, urlId, opts.pendingOnly ?? false],
  )
  summary.remaining = queue.reduce((sum, site) => sum + site.pending, 0)

  // Alternar propiedades por lote. Si una agota su minuto, dar paso a las demás.
  while (queue.length && attemptsLeft > 0 && Date.now() < deadline) {
    const index = queue.findIndex((site) => site.ready <= Date.now())
    if (index === -1) {
      const next = Math.min(...queue.map((site) => site.ready))
      if (next >= deadline) break
      await delay(next - Date.now())
      continue
    }
    const [site] = queue.splice(index, 1)
    const lock = randomUUID()
    const {
      rows: [owner],
    } = await pool.query<{ property: string }>(
      `
      UPDATE ${store.sites} AS s SET lock_id = $2, lock_until = now() + interval '5 minutes'
      WHERE s.id = $1 AND ${store.scope} AND (lock_until IS NULL OR lock_until <= now())
        AND (${store.enabled} OR NOT $3)
      RETURNING property
    `,
      [site.id, lock, automatic],
    )
    if (!owner) {
      summary.message ??= "La propiedad está en revisión o en pausa."
      continue
    }
    let error: string | undefined | null
    try {
      if (Date.now() >= deadline) {
        summary.message ??= "Quedaron URL pendientes por el límite de tiempo."
        break
      }
      const { pages, daily, wait_ms } = await reserve(pool, site, opts, attemptsLeft, limits, store)
      if (!pages.length) {
        if (daily >= limits.perDay)
          error = `Se alcanzó el límite de ${limits.perDay.toLocaleString("es-EC")} consultas en 24 horas para la propiedad.`
        else if (wait_ms) {
          const bing = store === stores.bing
          site.ready = Date.now() + wait_ms + (bing ? 1500 : 0)
          if ((automatic || (bing && !urlId)) && site.ready < deadline) queue.push(site)
          else
            error = `Se alcanzó el límite de ${limits.perMinute} consultas por minuto para la ${bing ? "cuenta de Bing" : "propiedad"}.`
        } else summary.remaining -= site.pending
        continue
      }

      // Probar primero una URL para detectar problemas de autorización o cuota.
      site.first = false
      attemptsLeft -= pages.length
      const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()))
      const results = await Promise.all(pages.map((page) => inspect(engine, owner.property, page, signal)))
      summary.changes += await save(pool, store, site.id, results)
      const failures = results.filter((result) => "error" in result)
      summary.errors += failures.length
      summary.checked += results.length - failures.length
      summary.remaining -= results.length
      site.pending -= results.length
      const auth = failures.find((failure) => failure.reconnect)
      const throttled = failures.find((failure) => failure.throttled)
      error = auth?.error ?? throttled?.error ?? failures.find((failure) => failure.stop)?.error ?? null
      if (auth || throttled) {
        if (auth) summary.reconnect = true
        if (throttled) summary.throttled = true
        summary.message = error ?? undefined
        // Un rechazo de la cuenta afecta a todas sus propiedades.
        break
      }
      if (!error && site.pending > 0) queue.push(site)
    } finally {
      if (error) summary.message ??= error
      await pool.query(
        `
        UPDATE ${store.sites} SET lock_id = NULL, lock_until = NULL,
          last_error = CASE WHEN $3 THEN $4 ELSE last_error END
        WHERE id = $1 AND lock_id = $2
      `,
        [site.id, lock, error !== undefined, error],
      )
    }
  }
  if (queue.length && attemptsLeft > 0) summary.message ??= "Quedaron URL pendientes por el límite de tiempo."
  return summary
}
