import { Pool, type PoolClient } from "pg"
import { attachDatabasePool } from "@vercel/functions"
import { GoogleConsole, googleEngine, GoogleError } from "./google.ts"
import { InputError, seal, settings, unseal } from "./security.ts"
import { bingSummary } from "./bing-store.ts"
import { unreadAlerts } from "./alerts.ts"
import { getPriorities } from "./priorities.ts"
import { braveAccess, braveConfigured } from "./brave.ts"
import { syncEnginePages, transact } from "./engine-store.ts"
import { indexNowSummary } from "./indexnow-monitor.ts"
import { yandexSummary } from "./yandex-store.ts"
import { snapshot } from "./snapshot.ts"
import { collect } from "./urls.ts"
import type { Counts, History, PageList, PageQuery, Site, Summary } from "../shared/model.ts"

let pool: Pool | undefined
export function database() {
  if (!process.env.DATABASE_URL) throw new Error("Falta la conexión a Postgres.")
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 6,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 10000,
    })
    pool.on("error", () => console.error("Se interrumpió una conexión inactiva de Postgres."))
    if (process.env.VERCEL) attachDatabasePool(pool)
  }
  return pool
}

export async function saveConnection(db: Pool, subject: string, refreshToken: string) {
  const result = await db.query(
    `
    INSERT INTO google_connection (subject, encrypted_token) VALUES ($1,$2)
    ON CONFLICT (singleton) DO UPDATE SET encrypted_token = EXCLUDED.encrypted_token, connected_at = now()
    WHERE google_connection.subject = EXCLUDED.subject
  `,
    [subject, seal("google", refreshToken)],
  )
  if (!result.rowCount) throw new GoogleError("permission", "Esta base ya pertenece a otra cuenta.")
}

export async function connection(db: Pool) {
  const { rows } = await db.query("SELECT encrypted_token FROM google_connection WHERE singleton")
  const refreshToken = unseal<string>("google", rows[0]?.encrypted_token)
  const config = settings()
  if (!config || !refreshToken) throw new GoogleError("auth", "Vuelve a conectar tu cuenta de Google.")
  return new GoogleConsole({ clientId: config.clientId, clientSecret: config.clientSecret, refreshToken })
}

export async function inspectionEngine(db: Pool) {
  return googleEngine(await connection(db))
}

const siteFields = 'id, property, enabled, last_error AS "lastError"'
const reason = "coalesce(nullif(p.detail->>'coverageState', ''), 'Google no indicó el motivo')"
const pageFields = `p.id, p.url, p.status, p.checked_at AS "checkedAt", p.detail->>'lastCrawlTime' AS "lastCrawl",
  p.detail->>'coverageState' AS coverage, p.last_error AS error,
  CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('checkedAt',b.checked_at,
    'detail',b.detail,'error',b.last_error,'performance',b.performance) END AS bing,
  CASE WHEN y.id IS NOT NULL THEN jsonb_build_object('checkedAt',y.checked_at,
    'detail',y.detail,'error',y.last_error,'status',y.status) END AS yandex`
const yandexJoin = `LEFT JOIN engine_sites ys ON ys.site_id=p.site_id AND ys.engine='yandex' AND ys.linked
  LEFT JOIN engine_pages y ON y.site_id=ys.id AND y.page_id=p.id`
const pageSource = `FROM pages p
  LEFT JOIN engine_sites e ON e.site_id=p.site_id AND e.engine='bing' AND e.linked
  LEFT JOIN engine_pages b ON b.site_id=e.id AND b.page_id=p.id
  ${yandexJoin}`

export async function siteById(db: Pool, id: number) {
  const { rows } = await db.query<Site>(`SELECT ${siteFields} FROM sites WHERE id=$1`, [id])
  if (!rows[0]) throw new InputError("El sitio seleccionado no existe.")
  return rows[0]
}

export async function listStoredSites(db: Pool) {
  const { rows } = await db.query<Site>(`SELECT ${siteFields} FROM sites ORDER BY id`)
  return rows
}

export async function summary(db: Pool, id?: number): Promise<Summary> {
  const sites = await listStoredSites(db)
  const site = sites.find((s) => s.id === id) ?? sites[0] ?? null
  const brave = braveAccess()
  const base = { sites, site, brave, braveConfigured: braveConfigured(brave), unreadAlerts: 0 }
  if (!site)
    return {
      ...base,
      bing: await bingSummary(db),
      yandex: await yandexSummary(db),
      indexNow: await indexNowSummary(db),
      counts: { indexed: 0, excluded: 0, unknown: 0, pending: 0 },
      exclusions: [],
      errors: 0,
      priorities: [],
      series: [],
      changes: [],
      lastCheck: null,
      used: 0,
    }
  const args = [site.id]
  const [counts, history, changes, last, bing, yandex, indexNow, unread, priorities] = await Promise.all([
    db.query<{ status: keyof Counts; count: number; errors: number; coverage: string | null }>(
      `SELECT status, count(*)::int AS count, count(last_error)::int AS errors,
        CASE WHEN status='excluded' THEN ${reason} END AS coverage
       FROM pages p WHERE site_id=$1 GROUP BY status, coverage ORDER BY count DESC, coverage`,
      args,
    ),
    db.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, indexed, excluded, pending, unknown
      FROM daily WHERE site_id=$1 AND day > (now() AT TIME ZONE 'America/Guayaquil')::date - 90 ORDER BY day`,
      args,
    ),
    db.query(
      `SELECT i.id, p.id AS "pageId", p.url, i.previous, i.status, i.checked_at AS date, i.detail->>'coverageState' AS coverage
      FROM inspections i JOIN pages p ON p.id=i.page_id
      WHERE p.site_id=$1 AND i.previous IS NOT NULL ORDER BY i.checked_at DESC, i.id DESC LIMIT 100`,
      args,
    ),
    db.query(
      `SELECT max(checked_at) AS stamp, (SELECT coalesce(sum(amount),0)::int FROM usage_log
      WHERE site_id=$1 AND attempted_at > now() - interval '24 hours') AS used FROM pages WHERE site_id=$1`,
      args,
    ),
    bingSummary(db, site.id),
    yandexSummary(db, site.id),
    indexNowSummary(db, site),
    unreadAlerts(db, site.id),
    getPriorities(db, site.id),
  ])
  const current: Counts = { indexed: 0, excluded: 0, unknown: 0, pending: 0 }
  const exclusions: Summary["exclusions"] = []
  let errors = 0
  for (const row of counts.rows) {
    current[row.status] += row.count
    errors += row.errors
    if (row.coverage) exclusions.push({ coverage: row.coverage, count: row.count })
  }
  return {
    ...base,
    unreadAlerts: unread,
    priorities,
    bing,
    yandex,
    indexNow,
    counts: current,
    exclusions,
    errors,
    series: history.rows,
    changes: changes.rows,
    lastCheck: last.rows[0].stamp,
    used: last.rows[0].used,
  }
}

export async function listPages(db: Pool, siteId: number, q: PageQuery): Promise<PageList> {
  const filter = `WHERE p.site_id=$1 AND strpos(lower(p.url),lower($2))>0
    AND ($3='all' OR p.status=$3 OR ($3='unconfirmed' AND p.status IN ('pending','unknown')) OR ($3='errors' AND p.last_error IS NOT NULL))
    AND ($4::text IS NULL OR ${reason}=$4)
    AND ($5::text IS NULL OR y.status=$5 OR ($5='outside' AND ys.id IS NOT NULL AND y.id IS NULL))`
  const order =
    q.order === "position" ? "(b.performance->>'position')::float ASC NULLS LAST, p.id DESC" : "p.id DESC"
  const args = [siteId, q.search, q.status, q.coverage ?? null, q.yandexStatus ?? null]
  const [list, count] = await Promise.all([
    db.query(`SELECT ${pageFields} ${pageSource} ${filter} ORDER BY ${order} LIMIT $6 OFFSET $7`, [
      ...args,
      q.limit,
      q.offset,
    ]),
    db.query(`SELECT count(*)::int AS n FROM pages p ${yandexJoin} ${filter}`, args),
  ])
  return { rows: list.rows, count: count.rows[0].n }
}

export async function history(db: Pool, siteId: number, pageId: number): Promise<History> {
  const { rows } = await db.query(
    `SELECT ${pageFields}, p.detail,
      ARRAY(SELECT jsonb_build_object('date',i.checked_at,'coverage',i.detail->>'coverageState')
        FROM engine_inspections i WHERE i.page_id=b.id ORDER BY i.checked_at DESC, i.id DESC LIMIT 30) AS "bingEntries",
      ARRAY(SELECT jsonb_build_object('date',i.checked_at,'status',i.status,'coverage',i.detail->>'coverageState')
        FROM engine_inspections i WHERE i.page_id=y.id ORDER BY i.checked_at DESC, i.id DESC LIMIT 30) AS "yandexEntries"
    ${pageSource} WHERE p.site_id=$1 AND p.id=$2`,
    [siteId, pageId],
  )
  if (!rows.length) throw new InputError("La URL ya no está en el monitor.")
  const { detail, bingEntries, yandexEntries, ...page } = rows[0]
  const entries = await db.query(
    `SELECT checked_at AS date, status, detail->>'coverageState' AS coverage
    FROM inspections WHERE page_id=$1 ORDER BY checked_at DESC, id DESC LIMIT 30`,
    [pageId],
  )
  return { page, detail, entries: entries.rows, bingEntries, yandexEntries }
}

export async function editPages<T>(db: Pool, siteId: number, edit: (client: PoolClient) => Promise<T>) {
  return transact(db, async (client) => {
    const site = await client.query(
      `SELECT lock_until > now() OR EXISTS (
        SELECT 1 FROM engine_sites WHERE site_id=$1 AND engine<>'indexnow' AND lock_until > now()
      ) AS busy FROM sites WHERE id=$1 FOR UPDATE`,
      [siteId],
    )
    if (site.rows[0]?.busy) throw new InputError("Hay una revisión en curso. Inténtalo al terminar.")
    const result = await edit(client)
    await snapshot(client, siteId)
    return result
  })
}

export async function importPages(db: Pool, site: Site, inputs: string[]) {
  const { urls, rejected } = collect(inputs, site.property)
  return editPages(db, site.id, async (client) => {
    const { rowCount } = await client.query(
      `
      INSERT INTO pages(site_id,url) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING
    `,
      [site.id, urls],
    )
    const added = rowCount ?? 0
    if (added) await syncEnginePages(client, site.id)
    return { added, rejected, duplicates: inputs.length - rejected - added }
  })
}

export async function removePage(db: Pool, siteId: number, pageId: number) {
  return editPages(db, siteId, async (client) => {
    const { rows } = await client.query<{ url: string }>(
      "DELETE FROM pages WHERE site_id=$1 AND id=$2 RETURNING url",
      [siteId, pageId],
    )
    if (!rows.length) throw new InputError("La URL ya no está en el monitor.")
    // Una baja manual se respeta incluso si el sitemap publica la URL más adelante.
    await client.query("INSERT INTO sitemap_seen(site_id,url) VALUES($1,$2) ON CONFLICT DO NOTHING", [
      siteId,
      rows[0].url,
    ])
    return { removed: true }
  })
}
