import https from "node:https"
import type { IncomingMessage } from "node:http"
import { bingLimits, type Inspection } from "../shared/model.ts"
import type { InspectionEngine } from "./engine.ts"
import { normalize } from "./urls.ts"

const endpoint = "https://ssl.bing.com/webmaster/api.svc/json/"
type Method = "GetUserSites" | "GetUrlInfo" | "GetCrawlStats" | "GetPageStats"
type CrawlStats = { date: string; inIndex: number }
type PageStats = { url: string; date: string; position: number | null; impressions: number; clicks: number }

const messages = {
  auth: "Bing rechazó la clave. Revisa BING_WEBMASTER_API_KEY en el servidor.",
  permission: "Comprueba que tienes acceso al sitio verificado en Bing Webmaster Tools.",
  quota: "Bing ha limitado las consultas. Inténtalo más tarde.",
  temporary: "No se pudo consultar Bing. Inténtalo de nuevo más tarde.",
  invalid: "Revisa el sitio de Bing y la URL de la consulta.",
}

export class BingError extends Error {
  readonly kind: keyof typeof messages

  constructor(kind: keyof typeof messages) {
    super(messages[kind])
    this.name = "BingError"
    this.kind = kind
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validSite(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^https?:\/\/[^/]/i.test(value) &&
    !/[\s?#]/.test(value) &&
    value.isWellFormed() &&
    normalize(value, value) !== null
  )
}

export function bingUrl(input: string, property: string) {
  const site = URL.parse(property)
  if (!site || !validSite(property)) return null
  const prefix = site.pathname
  const url = normalize(input, property)
  if (!url) {
    // Bing puede agrupar www bajo la propiedad raíz. Conservamos el protocolo,
    // el puerto y la URL original que se enviará a GetUrlInfo.
    if (prefix !== "/" || site.hostname.startsWith("www.")) return null
    site.hostname = "www." + site.hostname
    return normalize(input, site.href)
  }
  const path = new URL(url).pathname
  return prefix.endsWith("/") || path === prefix || path.startsWith(prefix + "/") ? url : null
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function instant(value: unknown) {
  if (typeof value !== "string") return
  // En JSON de .NET los milisegundos ya representan UTC, incluso con sufijo de zona.
  const match = /^\/Date\((\d+)(?:[+-]\d{4})?\)\/$/.exec(value)
  let time: number
  if (match) time = Number(match[1])
  else {
    if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return
    const day = value.slice(0, 10)
    if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) return
    time = Date.parse(value)
  }
  if (time >= Date.UTC(1990, 0, 1) && time <= Date.now()) return new Date(time).toISOString()
}

// Bing también devuelve HTTP 400 con un ApiErrorCode para autenticación y cuota.
function failure(status: number, code: unknown) {
  if (status === 429 || code === 4 || code === 5) return new BingError("quota")
  if (status === 401 || code === 3 || code === 10) return new BingError("auth")
  if (status === 403 || code === 6 || code === 13 || code === 14) return new BingError("permission")
  if (code === 1 || code === 2 || status === 408 || status >= 500) return new BingError("temporary")
  if (code === 7 || code === 8 || status >= 400) return new BingError("invalid")
  return new BingError("temporary")
}

export class BingWebmaster {
  readonly #apiKey: string

  constructor(apiKey: string) {
    if (typeof apiKey !== "string" || !/^[!-~]{1,8192}$/.test(apiKey)) throw new BingError("auth")
    this.#apiKey = apiKey
  }

  async #request(method: Method, params: Record<string, string>, signal?: AbortSignal) {
    if (signal?.aborted) throw new BingError("temporary")
    if ("siteUrl" in params && !validSite(params.siteUrl)) throw new BingError("invalid")
    const query = new URLSearchParams({ ...params, apikey: this.#apiKey })
    // El parámetro apikey es obligatorio. Evitar las trazas de fetch de Next
    // que registran la URL completa. https.get tampoco sigue redirecciones.
    let status = 0
    let data: unknown
    try {
      const timeout = AbortSignal.timeout(20_000)
      const options = {
        headers: { Accept: "application/json", "Cache-Control": "no-store" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }
      const url = new URL(endpoint + method + "?" + query)
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        https.get(url, options, resolve).on("error", reject)
      })
      status = response.statusCode ?? 0
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of response) {
        size += chunk.length
        if (size > 16 * 1024 * 1024) throw new BingError("temporary")
        chunks.push(chunk)
      }
      data = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    } catch {
      throw failure(status, undefined)
    }
    const envelope = object(data) ? data : {}
    const result = envelope.d
    const payload = object(result) ? result : {}
    const code = envelope.ErrorCode ?? payload.ErrorCode
    if (status !== 200 || code !== undefined) throw failure(status, code)
    if (result === undefined || [envelope, payload].some((part) => "Message" in part || "error" in part))
      throw new BingError("temporary")
    return result
  }

  async listSites(signal?: AbortSignal): Promise<string[]> {
    const rows = await this.#request("GetUserSites", {}, signal)
    if (!Array.isArray(rows)) throw new BingError("temporary")
    const sites = new Set<string>()
    for (const row of rows) {
      if (object(row) && row.IsVerified === true && validSite(row.Url)) sites.add(row.Url)
    }
    return [...sites]
  }

  async crawlStats(property: string, signal?: AbortSignal): Promise<CrawlStats | null> {
    const rows = await this.#request("GetCrawlStats", { siteUrl: property }, signal)
    if (!Array.isArray(rows)) throw new BingError("temporary")
    let latest: CrawlStats | null = null
    for (const row of rows) {
      if (!object(row) || !count(row.InIndex)) continue
      const date = instant(row.Date)
      if (date && (!latest || date > latest.date)) latest = { date, inIndex: row.InIndex }
    }
    return latest && { date: latest.date.slice(0, 10), inIndex: latest.inIndex }
  }

  async pageStats(property: string, signal?: AbortSignal): Promise<PageStats[]> {
    const rows = await this.#request("GetPageStats", { siteUrl: property }, signal)
    if (!Array.isArray(rows)) throw new BingError("temporary")
    const pages: PageStats[] = []
    for (const row of rows) {
      if (!object(row) || typeof row.Query !== "string" || !count(row.Clicks) || !count(row.Impressions))
        continue
      const url = bingUrl(row.Query, property)
      const date = instant(row.Date)?.slice(0, 10)
      if (!url || !date) continue
      const avg = row.AvgImpressionPosition
      const position =
        row.Impressions > 0 && typeof avg === "number" && Number.isFinite(avg) && avg > 0 ? avg : null
      pages.push({ url, date, position, clicks: row.Clicks, impressions: row.Impressions })
    }
    return pages
  }

  async inspect(property: string, input: string, signal?: AbortSignal): Promise<Inspection> {
    const url = bingUrl(input, property)
    if (!url) throw new BingError("invalid")
    const info = await this.#request("GetUrlInfo", { siteUrl: property, url }, signal)
    if (info !== null && !object(info)) throw new BingError("temporary")
    if (
      typeof info?.Url === "string" &&
      /^https?:\/\//i.test(info.Url) &&
      bingUrl(info.Url, property) !== url
    )
      throw new BingError("temporary")
    const lastCrawlTime = instant(info?.LastCrawledDate)
    const discoveryTime = instant(info?.DiscoveryDate)
    const detail: Inspection = { verdict: "NO_DATA", coverageState: "Sin datos" }
    if (lastCrawlTime) {
      detail.verdict = "CRAWLED"
      detail.coverageState = "Rastreada"
      detail.lastCrawlTime = lastCrawlTime
    } else if (discoveryTime) {
      detail.verdict = "DISCOVERED"
      detail.coverageState = "Descubierta"
    }
    if (discoveryTime) detail.discoveryTime = discoveryTime
    const status = info?.HttpStatus
    if (count(status) && status >= 100 && status <= 599) detail.httpStatus = status
    return detail
  }
}

export function bingEngine(api: BingWebmaster): InspectionEngine {
  return {
    provider: "bing",
    limits: bingLimits,
    async inspect(property, url, signal) {
      // GetUrlInfo describe el rastreo. Ni IsPage ni HttpStatus confirman indexación.
      return { status: "unknown", detail: await api.inspect(property, url, signal) }
    },
    failure(error) {
      const kind = error instanceof BingError ? error.kind : "temporary"
      return {
        error: messages[kind],
        stop: ["auth", "permission", "quota"].includes(kind),
        reconnect: kind === "auth",
        throttled: kind === "quota",
      }
    },
  }
}
