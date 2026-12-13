import type { Pool, PoolClient } from "pg"
import type { EngineChoice, Site } from "../shared/model.ts"
import { InputError } from "./security.ts"

type Engine = "bing" | "yandex"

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

// Solo Bing admite la variante www de la propiedad raíz.
// No se incluyen subdominios arbitrarios ni variantes de protocolo.
const matchesPrefix = `(${exactPrefix} OR (e.engine='bing' AND e.prefix ~ '^https?://[^/]+/$'
  AND e.prefix !~ '^https?://www[.]' AND starts_with(p.url,replace(e.prefix,'://','://www.'))))`

export async function engineProperties(db: Pool, site: Site, engine: Engine, properties: string[]) {
  const options = properties.map((property) => ({
    engine,
    property,
    prefix: canonicalPrefix(property),
  }))
  const { rows } = await db.query<EngineChoice>(
    `
    SELECT e.property, count(p.id)::int AS eligible, (active.id IS NOT NULL) AS "inUse"
    FROM jsonb_to_recordset($2) AS e(engine text, property text, prefix text)
    LEFT JOIN pages p ON p.site_id=$1 AND ${matchesPrefix}
    LEFT JOIN engine_sites active ON active.engine=e.engine AND active.linked AND active.prefix=e.prefix
    GROUP BY e.property, active.id ORDER BY "inUse", eligible DESC, count(*) FILTER (WHERE ${exactPrefix}) DESC, e.property
  `,
    [site.id, JSON.stringify(options)],
  )
  return { properties: rows }
}

export async function transact<T>(db: Pool, change: (conn: PoolClient) => Promise<T>) {
  const conn = await db.connect()
  try {
    await conn.query("BEGIN")
    const result = await change(conn)
    await conn.query("COMMIT")
    return result
  } catch (error) {
    await conn.query("ROLLBACK")
    throw error
  } finally {
    conn.release()
  }
}

export async function unlinkEngine(db: Pool, site: Site, engine: Engine) {
  await db.query(
    `UPDATE engine_sites SET linked=false,
      lock_id=CASE WHEN engine='bing' THEN lock_id END,
      lock_until=CASE WHEN engine='bing' THEN lock_until END
     WHERE site_id=$1 AND engine=$2 AND linked`,
    [site.id, engine],
  )
  return { done: true }
}

export async function syncEnginePages(db: PoolClient, siteId: number) {
  await db.query(
    `
    INSERT INTO engine_pages (site_id,page_id)
    SELECT e.id, p.id FROM engine_sites e JOIN pages p ON p.site_id=e.site_id
    WHERE e.site_id=$1 AND e.linked AND e.engine IN ('bing','yandex') AND ${matchesPrefix}
    ON CONFLICT DO NOTHING
  `,
    [siteId],
  )
}

// El adaptador valida acceso y alcance antes de vincular una propiedad.
export async function linkEngine(db: Pool, site: Site, engine: Engine, property: string) {
  const prefix = canonicalPrefix(property)
  return transact(db, async (conn) => {
    await conn.query("SELECT id FROM sites WHERE id=$1 FOR UPDATE", [site.id])
    try {
      const { rowCount } = await conn.query(
        `INSERT INTO engine_sites (site_id,engine,property,prefix) VALUES ($1,$2,$3,$4)
         ON CONFLICT (engine,site_id,property) DO UPDATE
           SET linked=true, last_error=NULL, stats_error=NULL
           WHERE NOT engine_sites.linked
         RETURNING id`,
        [site.id, engine, property, prefix],
      )
      if (!rowCount) throw new InputError("La propiedad ya está vinculada.")
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new InputError("La propiedad ya tiene un vínculo activo. Desvincúlala para cambiarlo.")
      throw error
    }
    await syncEnginePages(conn, site.id)
    return { done: true }
  })
}
