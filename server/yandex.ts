import type { Inspection } from "../shared/model.ts"
import { normalize } from "./urls.ts"

const endpoint = "https://api.webmaster.yandex.net/v4/user"
const batchSize = 100
const maxBatches = 10
type Page = { status: "indexed" | "excluded" | "unknown"; detail: Inspection }
type YandexReport = {
  pages: Map<string, Page>
  totals: { searchable: number; excluded: number } | null
  warning?: string
  incomplete?: boolean
}

const messages = {
  auth: "Yandex rechazó el token OAuth. Revisa la configuración del servidor.",
  permission: "Comprueba que tienes acceso al sitio verificado en Yandex Webmaster.",
  notReady: "Yandex está preparando los datos del sitio.",
  quota: "Yandex ha limitado las consultas. Inténtalo más tarde.",
  temporary: "No se pudo consultar Yandex. Inténtalo de nuevo más tarde.",
  invalid: "Revisa el sitio de Yandex y las URLs de la consulta.",
}

export class YandexError extends Error {
  readonly kind: keyof typeof messages

  constructor(kind: keyof typeof messages) {
    super(messages[kind])
    this.name = "YandexError"
    this.kind = kind
  }
}

function failure(status: number, code: unknown) {
  if (status === 429 || code === "QUOTA_EXCEEDED" || code === "TOO_MANY_REQUESTS_ERROR")
    return new YandexError("quota")
  if (status === 401 || code === "INVALID_OAUTH_TOKEN" || code === "INVALID_USER_ID")
    return new YandexError("auth")
  if (status === 404 && code === "HOST_NOT_LOADED") return new YandexError("notReady")
  if (
    status === 403 ||
    code === "ACCESS_FORBIDDEN" ||
    code === "HOST_NOT_VERIFIED" ||
    code === "HOST_NOT_FOUND"
  )
    return new YandexError("permission")
  if (status === 400 || status === 422) return new YandexError("invalid")
  return new YandexError("temporary")
}

function recover(error: unknown, signal?: AbortSignal) {
  if (!(error instanceof YandexError) || error.kind !== "temporary" || signal?.aborted) throw error
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function siteOrigin(value: unknown) {
  if (typeof value !== "string" || !/^https?:\/\/[^/?#@\s\\]+\/?$/i.test(value)) return null
  return normalize(value, value)
}

function instant(value: unknown) {
  // Yandex también devuelve fracciones con coma y zonas como +0300.
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)$/.test(value)
  )
    return
  const day = value.slice(0, 10)
  const time = Date.parse(value.replace(",", "."))
  if (time >= Date.UTC(1990, 0, 1) && time <= Date.now() && new Date(day).toISOString().startsWith(day))
    return new Date(time).toISOString()
}

const reasons = new Map([
  ["NOTHING_FOUND", "Página desconocida o no disponible"],
  ["HOST_ERROR", "Error de conexión con el servidor"],
  ["REDIRECT_NOTSEARCHABLE", "Redirección a otra página"],
  ["HTTP_ERROR", "Error HTTP"],
  ["NOT_CANONICAL", "Otra URL es la canónica"],
  ["NOT_MAIN_MIRROR", "Sitio secundario"],
  ["PARSER_ERROR", "Error al procesar la página"],
  ["ROBOTS_HOST_ERROR", "Sitio bloqueado por robots.txt"],
  ["ROBOTS_URL_ERROR", "URL bloqueada por robots.txt"],
  ["DUPLICATE", "Página duplicada"],
  ["LOW_QUALITY", "Contenido de baja calidad"],
  ["CLEAN_PARAMS", "Directiva Clean-param"],
  ["NO_INDEX", "Directiva noindex"],
])

function importantPage(row: Record<string, unknown>): Page | null {
  const crawl = object(row.indexing_status) ? row.indexing_status : {}
  const search = object(row.search_status) ? row.search_status : {}
  const detail: Inspection = { verdict: "UNKNOWN", coverageState: "Sin veredicto", yandexSource: "important" }
  const lastCrawlTime = instant(crawl.access_date)
  const searchDate = instant(search.last_access)
  if (lastCrawlTime) detail.lastCrawlTime = lastCrawlTime
  if (searchDate) detail.searchDate = searchDate
  if (count(crawl.http_code) && crawl.http_code >= 100 && crawl.http_code <= 599)
    detail.httpStatus = crawl.http_code
  if (search.searchable === true)
    return { status: "indexed", detail: { ...detail, verdict: "INDEXED", coverageState: "En la búsqueda" } }
  if (search.searchable === false) {
    const reason = typeof search.excluded_url_status === "string" && reasons.get(search.excluded_url_status)
    return {
      status: "excluded",
      detail: { ...detail, verdict: "EXCLUDED", coverageState: reason || "Fuera de la búsqueda" },
    }
  }
  if (!lastCrawlTime && !searchDate && !detail.httpStatus) return null
  return { status: "unknown", detail }
}

export class YandexWebmaster {
  readonly #token: string
  #sites?: Map<string, string>

  constructor(token: string) {
    if (typeof token !== "string" || !/^[!-~]{1,8192}$/.test(token)) throw new YandexError("auth")
    this.#token = token
  }

  async #request(path: string, signal?: AbortSignal) {
    if (signal?.aborted) throw new YandexError("temporary")
    let status = 0
    let data: unknown
    try {
      const timeout = AbortSignal.timeout(15_000)
      const response = await fetch(endpoint + path, {
        headers: { Accept: "application/json", Authorization: "OAuth " + this.#token },
        cache: "no-store",
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      status = response.status
      data = await response.json()
    } catch {
      throw failure(status, undefined)
    }
    if (!object(data)) throw failure(status, undefined)
    if (status !== 200 || "error_code" in data || "error_message" in data || "error" in data)
      throw failure(status, data.error_code)
    return data
  }

  async listSites(signal?: AbortSignal): Promise<string[]> {
    this.#sites = undefined
    const { user_id: id } = await this.#request("", signal)
    if (!(count(id) && id > 0) && !(typeof id === "string" && /^[1-9]\d{0,18}$/.test(id)))
      throw new YandexError("temporary")
    const path = `/${id}/hosts`
    const { hosts } = await this.#request(path, signal)
    if (!Array.isArray(hosts)) throw new YandexError("temporary")
    const sites = new Map<string, string>()
    for (const host of hosts) {
      if (!object(host) || host.verified !== true || typeof host.host_id !== "string") continue
      const origin = siteOrigin(host.ascii_host_url ?? host.unicode_host_url)
      if (!origin) continue
      const { protocol, hostname, port } = new URL(origin)
      const expected = `${protocol}${hostname}:${port || (protocol === "https:" ? 443 : 80)}`
      if (host.host_id.toLowerCase() === expected) sites.set(origin, path + "/" + host.host_id)
    }
    this.#sites = sites
    return [...sites.keys()]
  }

  async report(property: string, urls: string[], signal?: AbortSignal): Promise<YandexReport> {
    const origin = siteOrigin(property)
    if (!origin) throw new YandexError("invalid")
    const wanted = new Set<string>()
    for (const input of urls) {
      const url = normalize(input, origin)
      if (url) wanted.add(url)
    }
    if (!this.#sites) await this.listSites(signal)
    const path = this.#sites?.get(origin)
    if (!path) throw new YandexError("permission")

    const pages = new Map<string, Page>()
    const report: YandexReport = { pages, totals: null }
    const warnings: string[] = []
    let hasPageSource = false
    try {
      const { urls } = await this.#request(path + "/important-urls", signal)
      if (!Array.isArray(urls)) throw new YandexError("temporary")
      hasPageSource = true
      for (const row of urls) {
        if (!object(row) || typeof row.url !== "string") continue
        const url = normalize(row.url, origin)
        if (!url || !wanted.has(url)) continue
        const page = importantPage(row)
        if (!page) continue
        pages.set(url, page)
        // Solo un veredicto explícito prevalece sobre la muestra.
        if (page.status !== "unknown") wanted.delete(url)
      }
    } catch (error) {
      recover(error, signal)
      warnings.push("No se pudieron consultar las páginas importantes de Yandex.")
    }

    try {
      let offset = 0
      for (let batch = 0; wanted.size && batch < maxBatches; batch++) {
        const query = `/search-urls/in-search/samples?offset=${offset}&limit=${batchSize}`
        const { samples, count: available } = await this.#request(path + query, signal)
        if (
          !Array.isArray(samples) ||
          samples.length > batchSize ||
          (count(available) && available > offset && !samples.length)
        )
          throw new YandexError("temporary")
        hasPageSource = true
        for (const row of samples) {
          if (!object(row) || typeof row.url !== "string") continue
          const url = normalize(row.url, origin)
          if (!url || !wanted.delete(url)) continue
          const detail: Inspection = {
            ...pages.get(url)?.detail,
            verdict: "INDEXED",
            coverageState: "En la búsqueda",
            yandexSource: "sample",
          }
          const date = instant(row.last_access)
          if (date) detail.searchDate = date
          pages.set(url, { status: "indexed", detail })
        }
        offset += samples.length
        if (
          !wanted.size ||
          !samples.length ||
          (count(available) ? offset >= available : samples.length < batchSize)
        )
          break
        if (batch === maxBatches - 1)
          warnings.push(`Se revisaron ${offset} ejemplos de Yandex. Quedan más por consultar.`)
      }
    } catch (error) {
      recover(error, signal)
      warnings.push("No se pudo completar la muestra de páginas en la búsqueda de Yandex.")
    }
    if (!hasPageSource) throw new YandexError("temporary")
    if (warnings.length) report.incomplete = true

    try {
      const { searchable_pages_count: searchable, excluded_pages_count: excluded } = await this.#request(
        path + "/summary",
        signal,
      )
      if (!count(searchable) || !count(excluded)) throw new YandexError("temporary")
      report.totals = { searchable, excluded }
    } catch (error) {
      recover(error, signal)
      warnings.push("No se pudieron consultar los totales del sitio en Yandex.")
    }
    if (warnings.length) report.warning = warnings.join(" ")
    return report
  }
}
