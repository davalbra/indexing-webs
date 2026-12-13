import type { Pool, PoolClient } from "pg"
import type { BingChoice, Site, Summary } from "../shared/model.ts"
import { bingUrl, BingWebmaster } from "./bing.ts"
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

// pages.url se normaliza antes de insertarla. El prefijo termina en / para
// impedir que una propiedad /blog incluya por accidente URLs de /blogroll.
function canonicalPrefix(property: string) {
  const url = new URL(property)
  if (!url.pathname.endsWith("/")) url.pathname += "/"
  return url.href
}

const exactPrefix = `(
      starts_with(p.url,e.prefix) OR (right(e.property,1)<>'/' AND
        (p.url=left(e.prefix,-1) OR starts_with(p.url,left(e.prefix,-1)||'?')))
    )`

// Mismo alcance que bingUrl, también para las futuras importaciones.
// No se incluyen subdominios arbitrarios ni variantes de protocolo.
const matchesPrefix = `(${exactPrefix} OR (e.engine='bing' AND e.prefix ~ '^https?://[^/]+/$'
  AND e.prefix !~ '^https?://www[.]' AND starts_with(p.url,replace(e.prefix,'://','://www.'))))`

async function choices(db: Pool, site: Site, verified: string[]) {
  const options = compatible(site, verified).map((property) => ({
    engine: "bing",
    property,
    prefix: canonicalPrefix(property),
  }))
  const { rows } = await db.query<BingChoice>(
    `
    SELECT e.property, count(p.id)::int AS eligible, (active.id IS NOT NULL) AS "inUse"
    FROM jsonb_to_recordset($2) AS e(engine text, property text, prefix text)
    LEFT JOIN pages p ON p.site_id=$1 AND ${matchesPrefix}
    LEFT JOIN engine_sites active ON active.engine='bing' AND active.linked AND active.prefix=e.prefix
    GROUP BY e.property, active.id ORDER BY "inUse", eligible DESC, count(*) FILTER (WHERE ${exactPrefix}) DESC, e.property
  `,
    [site.id, JSON.stringify(options)],
  )
  return { properties: rows }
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
  return choices(db, site, await bingConnection().listSites(signal))
}

async function changeLink(db: Pool, change: (conn: PoolClient) => Promise<void>) {
  const conn = await db.connect()
  try {
    await conn.query("BEGIN")
    await change(conn)
    await conn.query("COMMIT")
    return { done: true }
  } catch (error) {
    await conn.query("ROLLBACK")
    throw error
  } finally {
    conn.release()
  }
}

export async function unlinkBing(db: Pool, site: Site) {
  await db.query("UPDATE engine_sites SET linked=false WHERE site_id=$1 AND engine='bing' AND linked", [
    site.id,
  ])
  return { done: true }
}

export async function syncEnginePages(db: PoolClient, siteId: number) {
  await db.query(
    `
    INSERT INTO engine_pages (site_id,page_id)
    SELECT e.id, p.id FROM engine_sites e JOIN pages p ON p.site_id=e.site_id
    WHERE e.site_id=$1 AND e.linked AND ${matchesPrefix}
    ON CONFLICT DO NOTHING
  `,
    [siteId],
  )
}

export async function linkBing(db: Pool, site: Site, property: unknown, signal?: AbortSignal) {
  const api = bingConnection()
  if (typeof property !== "string" || !compatible(site, await api.listSites(signal)).includes(property))
    throw new InputError("Elige una propiedad verificada de Bing que corresponda al sitio actual.")
  const prefix = canonicalPrefix(property)
  return changeLink(db, async (conn) => {
    // Serializar la vinculación con las importaciones de este inventario.
    await conn.query("SELECT id FROM sites WHERE id=$1 FOR UPDATE", [site.id])
    const active = await conn.query(
      "SELECT 1 FROM engine_sites WHERE engine='bing' AND linked AND (site_id=$1 OR prefix=$2)",
      [site.id, prefix],
    )
    if (active.rowCount)
      throw new InputError("La propiedad ya tiene un vínculo activo. Desvincúlala para cambiarlo.")
    await conn.query(
      `
      INSERT INTO engine_sites (site_id,engine,property,prefix) VALUES ($1,'bing',$2,$3)
      ON CONFLICT (engine,site_id,property) DO UPDATE SET linked=true, last_error=NULL, stats_error=NULL
    `,
      [site.id, property, prefix],
    )
    await syncEnginePages(conn, site.id)
  })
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
