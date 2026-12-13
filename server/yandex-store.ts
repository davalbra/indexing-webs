import type { Pool } from "pg"
import type { Site, Summary } from "../shared/model.ts"
import { engineProperties, linkEngine, unlinkEngine } from "./engine-store.ts"
import { InputError } from "./security.ts"
import { normalize } from "./urls.ts"
import { YandexWebmaster } from "./yandex.ts"

export function yandexConfigured() {
  return !!process.env.YANDEX_WEBMASTER_TOKEN?.trim()
}

export function yandexConnection() {
  const token = process.env.YANDEX_WEBMASTER_TOKEN?.trim()
  if (!token) throw new InputError("Configura YANDEX_WEBMASTER_TOKEN en el servidor.")
  return new YandexWebmaster(token)
}

// Yandex distingue los orígenes incluso cuando un dominio de Google los agrupa.
async function compatible(site: Site, signal?: AbortSignal) {
  const verified = await yandexConnection().listSites(signal)
  return verified.filter((origin) => normalize(origin, site.property) || normalize(site.property, origin))
}

export async function yandexProperties(db: Pool, site: Site, signal?: AbortSignal) {
  return engineProperties(db, site, "yandex", await compatible(site, signal))
}

export async function linkYandex(db: Pool, site: Site, property: unknown, signal?: AbortSignal) {
  if (typeof property !== "string" || !(await compatible(site, signal)).includes(property))
    throw new InputError("Elige una propiedad verificada de Yandex que corresponda al sitio actual.")
  return linkEngine(db, site, "yandex", property)
}

export function unlinkYandex(db: Pool, site: Site) {
  return unlinkEngine(db, site, "yandex")
}

export async function yandexSummary(db: Pool, siteId?: number): Promise<Summary["yandex"]> {
  const configured = yandexConfigured()
  if (!siteId) return { configured, site: null }
  const { rows } = await db.query(
    `SELECT e.property, e.last_error AS "lastError", e.stats_error AS "statsError",
      coalesce(e.index_stats @> '{"awaitingData":true}'::jsonb, false) AS "awaitingData",
      e.index_stats->'totals' AS totals, e.index_stats->>'updatedAt' AS "totalsAt",
      count(p.id)::int AS eligible, max(p.checked_at) AS "lastCheck",
      count(*) FILTER (WHERE p.status='pending')::int AS pending,
      count(*) FILTER (WHERE p.status='indexed')::int AS indexed,
      count(*) FILTER (WHERE p.status='excluded')::int AS excluded,
      count(*) FILTER (WHERE p.status='unknown')::int AS unknown
    FROM engine_sites e LEFT JOIN engine_pages p ON p.site_id=e.id
    WHERE e.engine='yandex' AND e.site_id=$1 AND e.linked GROUP BY e.id`,
    [siteId],
  )
  return { configured, site: rows[0] ?? null }
}
