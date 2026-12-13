import type { Pool } from "pg"
import type { Site, Summary } from "../shared/model.ts"
import { bingUrl, BingWebmaster } from "./bing.ts"
import { engineProperties, linkEngine, unlinkEngine } from "./engine-store.ts"
import { InputError } from "./security.ts"
import { normalize } from "./urls.ts"

// Solo se ofrece una propiedad verificada cuyo alcance se cruce con el
// inventario. La API recibe la cadena original, el filtro usa la URL canónica.
function compatible(site: Site, properties: string[]) {
  return properties.filter((property) => {
    const url = URL.parse(property)
    if (!url || url.search || url.hash || !normalize(property, property)) return false
    return !!(normalize(property, site.property) || bingUrl(site.property, property))
  })
}

export function bingConfigured() {
  return !!process.env.BING_WEBMASTER_API_KEY?.trim()
}

export function bingConnection() {
  const key = process.env.BING_WEBMASTER_API_KEY?.trim()
  if (!key) throw new InputError("Configura BING_WEBMASTER_API_KEY en el servidor.")
  return new BingWebmaster(key)
}

export async function bingProperties(db: Pool, site: Site, signal?: AbortSignal) {
  return engineProperties(db, site, "bing", compatible(site, await bingConnection().listSites(signal)))
}

export function unlinkBing(db: Pool, site: Site) {
  return unlinkEngine(db, site, "bing")
}

export async function linkBing(db: Pool, site: Site, property: unknown, signal?: AbortSignal) {
  const api = bingConnection()
  if (typeof property !== "string" || !compatible(site, await api.listSites(signal)).includes(property))
    throw new InputError("Elige una propiedad verificada de Bing que corresponda al sitio actual.")
  return linkEngine(db, site, "bing", property)
}

export async function bingSummary(db: Pool, siteId?: number): Promise<Summary["bing"]> {
  const {
    rows: [row],
  } = await db.query(
    `
    SELECT e.property, e.last_error AS "lastError", e.stats_error AS "statsError", e.index_stats AS "index",
      count(p.id)::int AS eligible, count(*) FILTER (WHERE p.status='pending')::int AS pending,
      count(*) FILTER (WHERE p.detail->>'verdict'='CRAWLED')::int AS crawled,
      count(*) FILTER (WHERE p.detail->>'verdict'='DISCOVERED')::int AS discovered,
      count(*) FILTER (WHERE p.detail->>'verdict'='NO_DATA')::int AS "noData",
      count(p.last_error)::int AS errors, max(p.checked_at) AS "lastCheck",
      (SELECT coalesce(sum(amount),0)::int FROM engine_usage_log
        WHERE site_id=e.id AND attempted_at > now() - interval '24 hours') AS used
    FROM engine_sites e
    LEFT JOIN engine_pages p ON p.site_id=e.id
    WHERE e.engine='bing' AND e.site_id=$1 AND e.linked GROUP BY e.id
  `,
    [siteId],
  )
  return { configured: bingConfigured(), site: row ?? null }
}
