import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import type { IndexNowReport, IndexNowStatus, Site } from "../shared/model.ts"
import {
  fingerprintIndexNowPage,
  indexNowConfig,
  type IndexNowConfig,
  IndexNowError,
  indexNowPageUrl,
  submitIndexNow,
  verifyIndexNowKey,
} from "./indexnow.ts"
import { InputError } from "./security.ts"
import { readSitemap, SitemapError } from "./sitemap.ts"
import { normalize } from "./urls.ts"

type Snapshot = Pick<IndexNowStatus, "pages" | "latestCheck" | "skipped" | "notification"> & {
  hashes: Record<string, string>
}
type Options = { automatic: true } | { site: Site; activate?: boolean; automatic?: false }
const busy = "Hay una revisión de IndexNow en curso o el vínculo cambió. Actualiza el panel."

export async function indexNowSummary(db: Pool, site?: Site): Promise<IndexNowStatus> {
  const config = indexNowConfig()
  const root = config && `https://${config.host}/`
  // Ni la clave ni las huellas del contenido llegan al navegador.
  const active =
    site &&
    (
      await db.query(
        `SELECT property, last_error AS "lastError", (index_stats->>'pages')::int AS pages,
      index_stats->>'latestCheck' AS "latestCheck", (index_stats->>'skipped')::int AS skipped,
      index_stats->'notification' AS notification
     FROM engine_sites WHERE engine='indexnow' AND site_id=$1 AND linked`,
        [site.id],
      )
    ).rows[0]
  return {
    configured: !!config,
    compatible: !!(site && root && normalize(root, site.property) && (!active || active.property === root)),
    host: active ? new URL(active.property).hostname : (config?.host ?? null),
    linked: !!active,
    pages: active?.pages ?? 0,
    latestCheck: active?.latestCheck ?? null,
    lastError: active?.lastError ?? null,
    skipped: active?.skipped ?? 0,
    notification: active?.notification ?? null,
  }
}

async function compare(config: IndexNowConfig, signal: AbortSignal, previous?: Snapshot) {
  await verifyIndexNowKey(config, signal)
  const root = `https://${config.host}/`
  const urls = await readSitemap(root + "sitemap.xml", (url) => url.startsWith(root))
  const current = new Set(urls.map((url) => indexNowPageUrl(config.host, url).href))
  const hashes = { ...previous?.hashes }
  const queue = new Set([...current, ...Object.keys(hashes)]).values()
  const changes: string[] = []
  let checked = 0
  let skipped = 0
  async function worker() {
    for (const url of queue) {
      if (signal.aborted) return
      let hash
      try {
        hash = await fingerprintIndexNowPage(config.host, url, signal)
      } catch {
        // Una interrupción no debe borrar la última huella confirmada.
        skipped++
        continue
      }
      if (hash && current.has(url)) {
        if (previous && hashes[url] !== hash) changes.push(url)
        hashes[url] = hash
      } else if (hash === null && !current.has(url)) {
        // Solo una baja confirmada por el sitemap y por un 404 o 410.
        changes.push(url)
        delete hashes[url]
      } else {
        skipped++
        continue
      }
      checked++
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  if (signal.aborted || (!previous && skipped)) throw new IndexNowError("temporary")
  const snapshot: Snapshot = {
    hashes,
    pages: Object.keys(hashes).length,
    latestCheck: new Date().toISOString(),
    skipped,
    notification: previous?.notification ?? null,
  }
  return { changes, snapshot, checked }
}

async function activate(
  db: Pool,
  site: Site,
  config: IndexNowConfig,
  signal: AbortSignal,
): Promise<IndexNowReport> {
  const root = `https://${config.host}/`
  const duplicate = new InputError("Ya hay un vínculo activo de IndexNow para el sitio o el dominio.")
  const linked = await db.query(
    "SELECT 1 FROM engine_sites WHERE engine='indexnow' AND linked AND (site_id=$1 OR prefix=$2)",
    [site.id, root],
  )
  if (linked.rowCount) throw duplicate
  const { snapshot, checked } = await compare(config, signal)
  try {
    const result = await db.query(
      `INSERT INTO engine_sites(site_id, engine, property, prefix, index_stats, stats_attempted_at)
       VALUES ($1, 'indexnow', $2, $2, $3, now())
       ON CONFLICT (engine, site_id, property) DO UPDATE
       SET linked=true, index_stats=EXCLUDED.index_stats, stats_attempted_at=now(), last_error=NULL,
         lock_id=NULL, lock_until=NULL WHERE NOT engine_sites.linked`,
      [site.id, root, snapshot],
    )
    if (!result.rowCount) throw duplicate
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw duplicate
    throw error
  }
  return { checked, sent: 0, receipt: null, baseline: true, skipped: 0 }
}

export async function disableIndexNow(db: Pool, site: Site) {
  const result = await db.query(
    `UPDATE engine_sites SET linked=false, lock_id=NULL, lock_until=NULL
     WHERE engine='indexnow' AND site_id=$1 AND linked AND (lock_until IS NULL OR lock_until<=now())`,
    [site.id],
  )
  if (!result.rowCount) throw new InputError(busy)
  return { done: true }
}

export async function runIndexNow(db: Pool, options: Options): Promise<IndexNowReport | null> {
  const config = indexNowConfig()
  if (!config) {
    if (options.automatic) return null
    throw new InputError("Configura el dominio y la clave de IndexNow en el servidor.")
  }
  const root = `https://${config.host}/`
  const signal = AbortSignal.timeout(205_000)
  if (!options.automatic) {
    if (!normalize(root, options.site.property))
      throw new InputError("El dominio de IndexNow no pertenece a esta propiedad.")
    if (options.activate) return activate(db, options.site, config, signal)
  }
  const lock = randomUUID()
  const automatic = !!options.automatic
  const { rows } = await db.query<{ id: number; property: string; previous: Snapshot }>(
    `UPDATE engine_sites e SET lock_id=$1, lock_until=now()+interval '5 minutes', stats_attempted_at=now()
     FROM sites s WHERE e.engine='indexnow' AND e.site_id=s.id AND e.linked AND e.property=$2
       AND ($3::int IS NULL OR e.site_id=$3) AND (e.lock_until IS NULL OR e.lock_until<=now())
       AND (NOT $4 OR (s.enabled AND (e.stats_attempted_at IS NULL OR
         e.stats_attempted_at<date_trunc('day',now(),'America/Guayaquil'))))
     RETURNING e.id, s.property, e.index_stats AS previous`,
    [lock, root, options.automatic ? null : options.site.id, automatic],
  )
  const record = rows[0]
  if (!record) {
    if (automatic) return null
    throw new InputError(busy)
  }
  try {
    if (!normalize(root, record.property) || !record.previous?.hashes) throw new IndexNowError("invalid")
    const { snapshot, changes, checked } = await compare(config, signal, record.previous)
    let receipt = null
    if (changes.length) {
      const active = await db.query(
        `SELECT 1 FROM engine_sites e JOIN sites s ON s.id=e.site_id
         WHERE e.id=$1 AND e.linked AND e.lock_id=$2 AND e.lock_until>now() AND (NOT $3 OR s.enabled)`,
        [record.id, lock, automatic],
      )
      if (!active.rowCount) throw new InputError(busy)
      receipt = await submitIndexNow(config, changes, signal)
      snapshot.notification = { count: changes.length, receipt, at: new Date().toISOString() }
    }
    const saved = await db.query(
      `UPDATE engine_sites SET index_stats=$3, last_error=NULL, lock_id=NULL, lock_until=NULL
       WHERE id=$1 AND lock_id=$2 AND linked`,
      [record.id, lock, snapshot],
    )
    if (!saved.rowCount) throw new InputError(busy)
    return { checked, sent: changes.length, receipt, baseline: false, skipped: snapshot.skipped }
  } catch (error) {
    const failure =
      error instanceof IndexNowError || error instanceof SitemapError || error instanceof InputError
        ? error
        : new IndexNowError("temporary")
    await db.query(
      "UPDATE engine_sites SET last_error=$3, lock_id=NULL, lock_until=NULL WHERE id=$1 AND lock_id=$2",
      [record.id, lock, failure.message],
    )
    throw failure
  }
}
