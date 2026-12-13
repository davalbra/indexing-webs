import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import type { Site } from "../shared/model.ts"
import type { SitemapSyncResult } from "../shared/sitemap-sync.ts"
import { editPages } from "./database.ts"
import { syncEnginePages } from "./engine-store.ts"
import { InputError } from "./security.ts"
import { readSitemap, SitemapError } from "./sitemap.ts"
import { collect, normalize } from "./urls.ts"

const fields = `json_build_object('url',url, 'enabled',enabled, 'attemptedAt',attempted_at,
  'syncedAt',synced_at, 'lastError',last_error, 'found',found, 'added',added, 'rejected',rejected) AS status`
const due = `s.enabled AND m.attempted_at < date_trunc('day',now(),'America/Guayaquil')`

export async function sitemapSyncStatus(db: Pool, site: Site): Promise<SitemapSyncResult> {
  const { rows } = await db.query<SitemapSyncResult>(`SELECT ${fields} FROM sitemap_sync WHERE site_id=$1`, [
    site.id,
  ])
  return rows[0] ?? { status: null }
}

export async function disableSitemapSync(db: Pool, site: Site) {
  const { rows } = await db.query<SitemapSyncResult>(
    `UPDATE sitemap_sync SET enabled=false, lock_id=NULL, lock_until=NULL
     WHERE site_id=$1 RETURNING ${fields}`,
    [site.id],
  )
  return rows[0] ?? { status: null }
}

export async function enableSitemapSync(db: Pool, site: Site, input: unknown) {
  const url = typeof input === "string" && normalize(input, site.property)
  if (!url || !url.startsWith("https://") || new URL(url).port)
    throw new InputError("Usa una URL HTTPS de esta propiedad sin credenciales ni puertos especiales.")

  // Solo se habilita tras la primera lectura completa. Una URL nueva no hereda cifras de otra.
  const lock = randomUUID()
  const { rowCount } = await db.query(
    `INSERT INTO sitemap_sync AS m(site_id,url,lock_id,lock_until)
     VALUES ($1,$2,$3,now()+interval '1 minute')
     ON CONFLICT (site_id) DO UPDATE SET url=$2, lock_id=$3, lock_until=excluded.lock_until,
       attempted_at=now(), last_error=NULL, synced_at=CASE WHEN m.url=$2 THEN m.synced_at END,
       found=CASE WHEN m.url=$2 THEN m.found ELSE 0 END,
       added=CASE WHEN m.url=$2 THEN m.added ELSE 0 END,
       rejected=CASE WHEN m.url=$2 THEN m.rejected ELSE 0 END
     WHERE NOT m.enabled AND (m.lock_until IS NULL OR m.lock_until<=now())`,
    [site.id, url, lock],
  )
  if (!rowCount) throw new InputError("Ya hay un sitemap activo o en proceso de sincronización.")
  return synchronize(db, site, url, lock)
}

type Property = Pick<Site, "id" | "property">

async function check(db: Pool, site: Property, signal?: AbortSignal) {
  const lock = randomUUID()
  // El intento diario queda reservado antes de descargar, incluso si falla el servidor.
  const { rows } = await db.query<{ url: string }>(
    `UPDATE sitemap_sync m SET lock_id=$2, lock_until=now()+interval '1 minute', attempted_at=now()
     FROM sites s WHERE s.id=m.site_id AND s.id=$1 AND m.enabled
       AND (m.lock_until IS NULL OR m.lock_until<=now()) AND (NOT $3 OR (${due}))
     RETURNING m.url`,
    [site.id, lock, !!signal],
  )
  if (!rows[0]) return null
  return synchronize(db, site, rows[0].url, lock, signal)
}

export async function checkSitemapSync(db: Pool, site: Site) {
  const result = await check(db, site)
  if (!result) throw new InputError("Activa un sitemap o espera a que termine la sincronización en curso.")
  return result
}

async function synchronize(db: Pool, site: Property, url: string, lock: string, signal?: AbortSignal) {
  try {
    const inputs = await readSitemap(url, (link) => !!normalize(link, site.property), signal)
    const { urls, rejected } = collect(inputs, site.property)
    return await editPages(db, site.id, async (client) => {
      // Comprobar de nuevo la reserva y la pausa tras la descarga, bajo el bloqueo de la propiedad.
      const owner = await client.query(
        `SELECT site_id FROM sitemap_sync WHERE site_id=$1 AND lock_id=$2 AND lock_until>now()
           AND (NOT $3 OR (SELECT enabled FROM sites WHERE id=$1)) FOR UPDATE`,
        [site.id, lock, !!signal],
      )
      if (!owner.rowCount) throw new InputError("La sincronización se canceló o la propiedad está en pausa.")
      const { rowCount } = await client.query(
        `WITH fresh AS (
           INSERT INTO sitemap_seen(site_id,url) SELECT $1, unnest($2::text[])
           ON CONFLICT DO NOTHING RETURNING site_id,url
         )
         INSERT INTO pages(site_id,url) SELECT site_id,url FROM fresh ON CONFLICT DO NOTHING`,
        [site.id, urls],
      )
      if (rowCount) await syncEnginePages(client, site.id)
      const result = await client.query<SitemapSyncResult>(
        `UPDATE sitemap_sync SET enabled=true, synced_at=now(), last_error=NULL,
           found=$2, added=$3, rejected=$4, lock_id=NULL, lock_until=NULL
         WHERE site_id=$1 RETURNING ${fields}`,
        [site.id, inputs.length, rowCount, rejected],
      )
      return result.rows[0]
    })
  } catch (error) {
    const message =
      error instanceof InputError || error instanceof SitemapError
        ? error.message
        : "No se pudo guardar la sincronización. Vuelve a intentarlo."
    await db.query(
      `UPDATE sitemap_sync SET last_error=$3, lock_id=NULL, lock_until=NULL WHERE site_id=$1 AND lock_id=$2`,
      [site.id, lock, message],
    )
    throw error
  }
}

export async function runScheduledSitemaps(db: Pool) {
  const signal = AbortSignal.timeout(25_000)
  const { rows } = await db.query<Property>(
    `SELECT s.id, s.property FROM sites s JOIN sitemap_sync m ON m.site_id=s.id
     WHERE m.enabled AND ${due} ORDER BY m.attempted_at,s.id`,
  )
  const report = { attempted: 0, added: 0, failed: 0 }
  // Dos descargas simultáneas comparten el plazo para dejar tiempo a los motores.
  const queue = rows.values()
  async function worker() {
    for (const site of queue) {
      if (signal.aborted) return
      try {
        const result = await check(db, site, signal)
        if (!result?.status) continue
        report.added += result.status.added
      } catch {
        report.failed++
      }
      report.attempted++
    }
  }
  await Promise.all([worker(), worker()])
  return report.attempted ? report : null
}
