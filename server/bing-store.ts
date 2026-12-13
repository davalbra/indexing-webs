import type { Pool, PoolClient } from "pg"
import type { BingChoice, Site, Summary } from "../shared/model.ts"
import { bingUrl, BingWebmaster } from "./bing.ts"
import { InputError, seal, unseal } from "./security.ts"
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

const matchesPrefix = `(
      starts_with(p.url,e.prefix) OR (right(e.property,1)<>'/' AND
        (p.url=left(e.prefix,-1) OR starts_with(p.url,left(e.prefix,-1)||'?')))
    )`

async function choices(db: Pool, site: Site, verified: string[]) {
  const options = compatible(site, verified).map((property) => ({
    property,
    prefix: canonicalPrefix(property),
  }))
  const { rows } = await db.query<BingChoice>(
    `
    SELECT e.property, count(p.id)::int AS eligible, (active.id IS NOT NULL) AS "inUse"
    FROM jsonb_to_recordset($2) AS e(property text, prefix text)
    LEFT JOIN pages p ON p.site_id=$1 AND ${matchesPrefix}
    LEFT JOIN engine_sites active ON active.engine='bing' AND active.linked AND active.prefix=e.prefix
    GROUP BY e.property, active.id ORDER BY "inUse", eligible DESC, e.property
  `,
    [site.id, JSON.stringify(options)],
  )
  return { properties: rows }
}

async function token(db: Pool) {
  const { rows } = await db.query("SELECT encrypted_token FROM engine_connections WHERE engine='bing'")
  return rows[0]?.encrypted_token as string | undefined
}

function client(encrypted?: string) {
  const key = unseal<string>("bing", encrypted)
  if (!key) throw new InputError("Conecta de nuevo Bing con una clave API válida.")
  return new BingWebmaster(key)
}

export async function bingConnection(db: Pool) {
  const encrypted = await token(db)
  return encrypted ? client(encrypted) : null
}

export async function connectBing(db: Pool, site: Site, key: unknown, signal?: AbortSignal) {
  if (typeof key !== "string" || !/^[!-~]{8,512}$/.test(key.trim()))
    throw new InputError("Introduce la clave API de Bing Webmaster Tools.")
  const apiKey = key.trim()
  const verified = await new BingWebmaster(apiKey).listSites(signal)
  const available = await choices(db, site, verified)
  const result = await db.query(
    "INSERT INTO engine_connections(engine, encrypted_token) VALUES ('bing',$1) ON CONFLICT DO NOTHING",
    [seal("bing", apiKey)],
  )
  if (!result.rowCount)
    throw new InputError("Bing ya está conectado. Desconéctalo antes de cambiar la clave.")
  return available
}

export async function bingProperties(db: Pool, site: Site, signal?: AbortSignal) {
  const api = client(await token(db))
  return choices(db, site, await api.listSites(signal))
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

export async function disconnectBing(db: Pool) {
  return changeLink(db, async (conn) => {
    // Esperar a que termine una vinculación simultánea antes de desactivar
    // los sitios que acaba de asociar a esta credencial.
    await conn.query("DELETE FROM engine_connections WHERE engine='bing'")
    await conn.query("UPDATE engine_sites SET linked=false WHERE engine='bing' AND linked")
  })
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
  const encrypted = await token(db)
  const api = client(encrypted)
  if (typeof property !== "string" || !compatible(site, await api.listSites(signal)).includes(property))
    throw new InputError("Elige una propiedad verificada de Bing que corresponda al sitio actual.")
  const prefix = canonicalPrefix(property)
  return changeLink(db, async (conn) => {
    const auth = await conn.query(
      "SELECT 1 FROM engine_connections WHERE engine='bing' AND encrypted_token=$1 FOR UPDATE",
      [encrypted],
    )
    if (!auth.rowCount) throw new InputError("Cambió la conexión de Bing. Actualiza el panel.")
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
      count(p.last_error)::int AS errors, max(p.checked_at) AS "lastCheck",
      (SELECT coalesce(sum(amount),0)::int FROM engine_usage_log
        WHERE site_id=e.id AND attempted_at > now() - interval '24 hours') AS used
    FROM engine_connections c
    LEFT JOIN engine_sites e ON e.engine=c.engine AND e.site_id=$1 AND e.linked
    LEFT JOIN engine_pages p ON p.site_id=e.id
    WHERE c.engine='bing' GROUP BY e.id
  `,
    [siteId],
  )
  return { connected: !!row, site: row?.property ? row : null }
}
