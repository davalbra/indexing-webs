import { createHmac, timingSafeEqual } from "node:crypto"
import type { Pool } from "pg"
import {
  crawlerBots,
  type AccessGroup,
  type CrawlerBot,
  type CrawlGroup,
  type CrawlPage,
  type CrawlReport,
} from "../shared/crawlers.ts"
import type { Site } from "../shared/model.ts"
import { normalize } from "./urls.ts"

const bodyLimit = 4096
const recentLimit = 10

function crawlerConfig() {
  const host = process.env.CRAWLER_HOST?.trim().toLowerCase()
  const secret = process.env.CRAWLER_SECRET?.trim()
  if (
    !host ||
    host.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host) ||
    URL.parse("https://" + host)?.hostname !== host ||
    !secret ||
    secret.length < 32 ||
    [process.env.APP_SECRET, process.env.CRON_SECRET, process.env.GOOGLE_CLIENT_SECRET].includes(secret)
  )
    return null
  return { host, secret }
}

function configuredHost(property: string) {
  const config = crawlerConfig()
  if (!config) return null
  const origin = "https://" + config.host
  const compatible = property.startsWith("sc-domain:")
    ? normalize(origin + "/", property)
    : URL.parse(property)?.origin === origin
  return compatible ? config.host : null
}

function crawlUrl(host: string, path: unknown) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[?#\\]|%(?:0[0-9a-f]|1[0-9a-f]|7f|2f|5c|3f|23|25)/i.test(path)
  )
    return null
  const url = "https://" + host + path
  if (normalize(url, "https://" + host + "/") !== url) return null
  decodeURIComponent(path) // Rechaza secuencias de escape incompletas y UTF-8 inválido.
  return url
}

// El cuerpo original, incluida la hora del acceso, va firmado. Solo se abre
// la conexión después de comprobar el tamaño, la firma y los cuatro campos.
export async function ingestCrawl(request: Request, database: () => Pool) {
  const config = crawlerConfig()
  if (!config) return 404
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return 415
  const signature = request.headers.get("x-crawler-signature")
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return 401
  if (Number(request.headers.get("content-length")) > bodyLimit) return 413
  const reader = request.body?.getReader()
  if (!reader) return 400

  let event: [string, CrawlerBot, number]
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.byteLength) > bodyLimit) {
        await reader.cancel()
        return 413
      }
      chunks.push(value)
    }
    const body = Buffer.concat(chunks)
    const expected = createHmac("sha256", config.secret).update(body).digest()
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return 401
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body))
    if (
      !data ||
      Object.keys(data).length !== 4 ||
      data.host !== config.host ||
      !crawlerBots.includes(data.bot) ||
      !Number.isSafeInteger(data.timestamp)
    )
      return 400
    if (Math.abs(Math.floor(Date.now() / 1000) - data.timestamp) > 120) return 401
    const url = crawlUrl(config.host, data.path)
    if (!url) return 400
    event = [url, data.bot, data.timestamp]
  } catch {
    return 400
  }

  // El minuto de la petición original impide que un reintento sume otro
  // acceso. La respuesta tampoco revela qué URLs están en el inventario.
  await database().query(
    `INSERT INTO crawl_events(page_id,bot,minute)
     SELECT p.id, $2, date_trunc('minute', to_timestamp($3))
     FROM pages p JOIN sites s ON s.id=p.site_id AND s.enabled
     WHERE p.url=$1 AND EXISTS (
       SELECT 1 FROM google_connection WHERE singleton AND nullif(encrypted_token,'') IS NOT NULL
     )
     ON CONFLICT DO NOTHING`,
    event,
  )
  return 204
}

export async function pruneCrawls(db: Pool) {
  const result = await db.query("DELETE FROM crawl_events WHERE minute < now() - interval '90 days'")
  return result.rowCount ?? 0
}

// Algunas inspecciones omiten la fecha. Conservamos la última comunicada,
// sin interpretar checked_at ni la fecha de descubrimiento como rastreo.
function lastCrawl(page: "p" | "b", history: "inspections" | "engine_inspections") {
  return `coalesce(nullif(${page}.detail->>'lastCrawlTime',''), (
    SELECT i.detail->>'lastCrawlTime' FROM ${history} i WHERE i.page_id=${page}.id
      AND nullif(i.detail->>'lastCrawlTime','') IS NOT NULL
    ORDER BY i.checked_at DESC, i.id DESC LIMIT 1
  ))`
}

type Inspection = { pageId: number; url: string; google: string | null; bing: string | null }

function engineReport(rows: Inspection[], engine: "google" | "bing"): CrawlGroup {
  const pages: CrawlPage[] = []
  for (const row of rows) {
    const stamp = row[engine]
    if (!stamp || !/^\d{4}-\d\d-\d\dT/.test(stamp) || !Number.isFinite(Date.parse(stamp))) continue
    pages.push({ pageId: row.pageId, url: row.url, lastCrawl: new Date(stamp).toISOString() })
  }
  pages.sort((a, b) => b.lastCrawl.localeCompare(a.lastCrawl) || b.pageId - a.pageId)
  return { pages: pages.length, recent: pages.slice(0, recentLimit) }
}

export async function getCrawlReport(db: Pool, site: Site): Promise<CrawlReport> {
  const [inspections, linked, accesses] = await Promise.all([
    db.query<Inspection>(
      `SELECT p.id AS "pageId", p.url, ${lastCrawl("p", "inspections")} AS google,
        ${lastCrawl("b", "engine_inspections")} AS bing
       FROM pages p LEFT JOIN engine_sites e ON e.site_id=p.site_id AND e.engine='bing' AND e.linked
       LEFT JOIN engine_pages b ON b.site_id=e.id AND b.page_id=p.id WHERE p.site_id=$1`,
      [site.id],
    ),
    db.query("SELECT 1 FROM engine_sites WHERE site_id=$1 AND engine='bing' AND linked", [site.id]),
    db.query<AccessGroup>(
      `WITH hits AS (
         SELECT c.bot, c.page_id, max(c.minute) AS latest, count(*) AS events
         FROM crawl_events c JOIN pages p ON p.id=c.page_id
         WHERE p.site_id=$1 AND c.minute >= now() - interval '28 days'
         GROUP BY c.bot,c.page_id
       ), ranked AS (
         SELECT *, row_number() OVER (PARTITION BY bot ORDER BY latest DESC,page_id DESC) AS rank FROM hits
       )
       SELECT bot, count(*)::int AS pages, sum(events)::float8 AS events,
         json_agg(json_build_object('pageId',page_id,'url',p.url,'lastCrawl',latest,'events',events)
           ORDER BY rank) FILTER (WHERE rank <= $2) AS recent
       FROM ranked JOIN pages p ON p.id=page_id GROUP BY bot ORDER BY max(latest) DESC,bot`,
      [site.id, recentLimit],
    ),
  ])
  return {
    google: engineReport(inspections.rows, "google"),
    bing: linked.rowCount ? engineReport(inspections.rows, "bing") : null,
    host: configuredHost(site.property),
    agents: accesses.rows,
  }
}
