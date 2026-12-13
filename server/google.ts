import { createHash, randomBytes } from "node:crypto"
import { googleLimits, type Inspection, type SearchPage } from "../shared/model.ts"
import type { Metrics, SearchPeriod } from "../shared/performance.ts"
import type { InspectionEngine } from "./engine.ts"
import { normalize } from "./urls.ts"

const readScope = "https://www.googleapis.com/auth/webmasters.readonly"
const scope = "openid email " + readScope
const tokenEndpoint = "https://oauth2.googleapis.com/token"
const sitesEndpoint = "https://www.googleapis.com/webmasters/v3/sites"
const inspectEndpoint = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect"
const pageLimit = 100

type ErrorCode = "auth" | "quota" | "permission" | "temporary" | "invalid"

export class GoogleError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = "GoogleError"
    this.code = code
  }
}

type Client = { clientId: string; clientSecret: string; refreshToken?: string }
type Context = { state: string; verifier: string; redirectUri: string }
type AnalyticsOptions = {
  scope?: "generativeAi"
  dimension?: "date" | "query" | "page"
  rowLimit?: number
  dataState?: "all" | "final"
  page?: string
}
export type AnalyticsRow = Metrics & { key: string }

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function token(value: unknown): value is string {
  return typeof value === "string" && /^[!-~]{1,8192}$/.test(value)
}

function checkRedirect(value: string) {
  const url = URL.parse(value)
  if (url && !url.username && !url.password && !url.hash && !url.search) {
    if (url.protocol === "https:") return
    if (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) return
  }
  throw new GoogleError("invalid", "Usa HTTPS para el retorno de Google o HTTP en el servidor local.")
}

function webUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return false
  const url = URL.parse(value)
  return !!url && !url.username && !url.password
}

function validProperty(property: string) {
  const prefix = webUrl(property) && property.endsWith("/") && !/[?#]/.test(property)
  return property.isWellFormed() && (prefix || /^sc-domain:[^\s/:?#@]+$/.test(property))
}

function propertyEndpoint(property: string) {
  if (!validProperty(property)) throw new GoogleError("invalid", "Revisa la propiedad de Search Console.")
  return sitesEndpoint + "/" + encodeURIComponent(property)
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function authError() {
  return new GoogleError("auth", "La autorización de Google no es válida. Vuelve a conectar Search Console.")
}

function temporaryError() {
  return new GoogleError("temporary", "No se pudo consultar Google. Inténtalo de nuevo más tarde.")
}

function googleFailure(status: number, body: unknown, oauth: boolean) {
  const error = object(body) && object(body.error) ? body.error : {}
  const quota =
    Array.isArray(error.errors) &&
    error.errors.some(
      (item) =>
        object(item) &&
        typeof item.reason === "string" &&
        /^(quotaExceeded|.*LimitExceeded.*)$/i.test(item.reason),
    )
  if (status === 429 || error.status === "RESOURCE_EXHAUSTED" || quota) {
    return new GoogleError("quota", "Google ha limitado las consultas. Espera antes de volver a intentarlo.")
  }
  if (status >= 500 || status === 408) return temporaryError()
  if (oauth || status === 401) return authError()
  if (status === 403) {
    return new GoogleError(
      "permission",
      "Comprueba los permisos de la propiedad y que la API de Search Console esté habilitada.",
    )
  }
  return new GoogleError("invalid", "Google rechazó la consulta. Revisa la propiedad y la URL.")
}

export class GoogleConsole {
  readonly #client: Client
  readonly #fetch: typeof fetch
  #access: { value: string; expires: number } | undefined
  #refreshing: Promise<string> | undefined

  constructor(client: Client, fetcher: typeof fetch = fetch) {
    if (!token(client.clientId) || !token(client.clientSecret)) {
      throw new GoogleError("invalid", "Configura el cliente OAuth web de Google.")
    }
    this.#client = { ...client }
    this.#fetch = fetcher
  }

  begin(redirectUri: string): { url: string; state: string; verifier: string } {
    checkRedirect(redirectUri)
    const state = randomBytes(32).toString("base64url")
    const verifier = randomBytes(32).toString("base64url")
    const query = new URLSearchParams({
      client_id: this.#client.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope,
      access_type: "offline",
      prompt: "consent",
      state,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    })
    return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + query, state, verifier }
  }

  // El servidor consume el contexto temporal de la cookie antes de canjear el código.
  async finish(params: URLSearchParams, context: Context, owner: string) {
    const { state, verifier, redirectUri } = context
    const code = params.get("code")
    if (
      !token(state) ||
      params.getAll("state").length !== 1 ||
      params.get("state") !== state ||
      !token(verifier) ||
      !/^[\w.~-]{43,128}$/.test(verifier) ||
      params.has("error") ||
      params.getAll("code").length !== 1 ||
      !token(code)
    ) {
      throw authError()
    }
    checkRedirect(redirectUri)
    const { access, refresh } = await this.#exchange({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    })
    if (!token(refresh)) throw authError()
    const identity = await this.#request("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: "Bearer " + access.value },
    })
    if (
      !owner ||
      identity.email_verified !== true ||
      typeof identity.email !== "string" ||
      identity.email.toLowerCase() !== owner.toLowerCase() ||
      !token(identity.sub)
    ) {
      throw new GoogleError("permission", "Esta cuenta no tiene acceso al panel.")
    }
    return { refreshToken: refresh, subject: identity.sub }
  }

  async #request(endpoint: string, init: RequestInit, signal?: AbortSignal) {
    if (signal?.aborted) throw temporaryError()
    let response: Response
    let data: unknown
    try {
      response = await this.#fetch(endpoint, {
        ...init,
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
      })
      data = await response.json().catch(() => null)
    } catch {
      throw temporaryError()
    }
    if (!response.ok) throw googleFailure(response.status, data, endpoint === tokenEndpoint)
    if (!object(data)) throw temporaryError()
    return data
  }

  async #exchange(fields: Record<string, string>, signal?: AbortSignal) {
    const body = new URLSearchParams({
      client_id: this.#client.clientId,
      client_secret: this.#client.clientSecret,
      ...fields,
    })
    const data = await this.#request(tokenEndpoint, { method: "POST", body }, signal)
    if (
      !token(data.access_token) ||
      typeof data.expires_in !== "number" ||
      data.expires_in <= 0 ||
      (data.token_type !== undefined && data.token_type !== "Bearer") ||
      (fields.grant_type === "authorization_code" && data.scope === undefined) ||
      (data.scope !== undefined &&
        (typeof data.scope !== "string" ||
          !data.scope.split(" ").includes(readScope) ||
          !data.scope
            .split(" ")
            .every((item) =>
              [readScope, "openid", "email", "https://www.googleapis.com/auth/userinfo.email"].includes(item),
            )))
    )
      throw authError()
    return {
      access: { value: data.access_token, expires: Date.now() + data.expires_in * 1000 },
      refresh: data.refresh_token,
    }
  }

  async #refresh(refreshToken: string, signal?: AbortSignal) {
    try {
      const { access } = await this.#exchange(
        { grant_type: "refresh_token", refresh_token: refreshToken },
        signal,
      )
      this.#access = access
      return access.value
    } finally {
      this.#refreshing = undefined
    }
  }

  async #api(endpoint: string, body?: string, signal?: AbortSignal) {
    if (!token(this.#client.refreshToken)) throw authError()
    for (let attempt = 0; ; attempt++) {
      const value =
        this.#access && this.#access.expires > Date.now() + 60_000
          ? this.#access.value
          : await (this.#refreshing ??= this.#refresh(this.#client.refreshToken, signal))
      const headers = new Headers({ Authorization: "Bearer " + value })
      if (body) headers.set("Content-Type", "application/json")
      try {
        return await this.#request(endpoint, body ? { headers, method: "POST", body } : { headers }, signal)
      } catch (error) {
        if (!(error instanceof GoogleError) || error.code !== "auth" || attempt) throw error
        if (this.#access?.value === value) this.#access = undefined
      }
    }
  }

  async listSites(): Promise<string[]> {
    const { siteEntry = [] } = await this.#api(sitesEndpoint)
    if (!Array.isArray(siteEntry)) throw temporaryError()
    const sites = new Set<string>()
    for (const entry of siteEntry) {
      if (!object(entry) || typeof entry.siteUrl !== "string") continue
      const { siteUrl, permissionLevel } = entry
      if (
        permissionLevel !== "siteOwner" &&
        permissionLevel !== "siteFullUser" &&
        permissionLevel !== "siteRestrictedUser"
      )
        continue
      if (validProperty(siteUrl)) sites.add(siteUrl)
    }
    return [...sites]
  }

  async listSitemaps(property: string, signal?: AbortSignal): Promise<string[]> {
    const { sitemap = [] } = await this.#api(propertyEndpoint(property) + "/sitemaps", undefined, signal)
    if (!Array.isArray(sitemap)) throw temporaryError()
    const urls = new Set<string>()
    for (const entry of sitemap) {
      if (!object(entry) || typeof entry.path !== "string") continue
      const url = normalize(entry.path, property)
      if (url?.startsWith("https://") && !new URL(url).port) urls.add(url)
    }
    return [...urls]
  }

  async analytics(
    property: string,
    { startDate, endDate }: SearchPeriod,
    { scope, dimension, rowLimit = 1000, dataState = "final", page }: AnalyticsOptions = {},
    signal?: AbortSignal,
  ): Promise<{ rows: AnalyticsRow[]; firstIncompleteDate?: string }> {
    if (!validDate(startDate) || !validDate(endDate) || startDate > endDate)
      throw new GoogleError("invalid", "Revisa las fechas de la consulta de Search Console.")
    if (page !== undefined && !normalize(page, property))
      throw new GoogleError("invalid", "Revisa la propiedad de Search Console y la URL.")
    if (!Number.isInteger(rowLimit) || rowLimit < 1 || rowLimit > 25000 || (scope && dimension === "query"))
      throw new GoogleError("invalid", "Revisa las opciones del informe de Search Console.")
    const { rows = [], metadata } = await this.#api(
      propertyEndpoint(property) + "/searchAnalytics/query",
      JSON.stringify({
        startDate,
        endDate,
        type: "web",
        scope,
        dimensions: dimension ? [dimension] : [],
        dimensionFilterGroups: page
          ? [{ filters: [{ dimension: "page", operator: "equals", expression: page }] }]
          : undefined,
        dataState,
        rowLimit: dimension ? rowLimit : 1,
      }),
      signal,
    )
    if (!Array.isArray(rows)) throw temporaryError()
    // El informe de IA no incluye posición. Si Google ignora el alcance, no atribuyamos
    // a la IA los resultados generales de la búsqueda web.
    if (scope === "generativeAi" && rows.some((row) => object(row) && typeof row.position === "number"))
      throw new GoogleError("temporary", "Google no devolvió un informe específico de IA.")
    const firstIncompleteDate = object(metadata)
      ? (metadata.firstIncompleteDate ?? metadata.first_incomplete_date)
      : undefined
    if (
      firstIncompleteDate !== undefined &&
      (typeof firstIncompleteDate !== "string" ||
        !validDate(firstIncompleteDate) ||
        firstIncompleteDate < startDate ||
        firstIncompleteDate > endDate)
    )
      throw temporaryError()

    const result = new Map<string, AnalyticsRow>()
    for (const row of rows) {
      if (!object(row)) continue
      const key = dimension ? (Array.isArray(row.keys) ? row.keys[0] : null) : ""
      if (typeof key !== "string" || result.has(key)) continue
      if (dimension === "page" && !normalize(key, property)) continue
      if (dimension === "date" && (!validDate(key) || key < startDate || key > endDate)) continue
      if (dimension === "query" && (!key.trim() || key.length > 4096)) continue
      const { clicks, impressions, position } = row
      if (typeof impressions !== "number" || !Number.isSafeInteger(impressions) || impressions <= 0) continue
      if (typeof clicks !== "number" || !Number.isSafeInteger(clicks) || clicks < 0) continue
      const ctr = row.ctr ?? clicks / impressions
      if (typeof ctr !== "number" || !Number.isFinite(ctr) || ctr < 0 || ctr > 1) continue
      result.set(key, {
        key,
        clicks,
        impressions,
        ctr,
        position:
          !scope && typeof position === "number" && Number.isFinite(position) && position >= 1
            ? position
            : null,
      })
      if (!dimension || result.size >= rowLimit) break
    }
    return { rows: [...result.values()], firstIncompleteDate }
  }

  async topPages(
    property: string,
    range: { startDate: string; endDate: string },
    signal?: AbortSignal,
  ): Promise<SearchPage[]> {
    const { startDate, endDate } = range
    if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) {
      throw new GoogleError("invalid", "Revisa las fechas de la consulta de Search Console.")
    }
    const { rows = [] } = await this.#api(
      propertyEndpoint(property) + "/searchAnalytics/query",
      JSON.stringify({ startDate, endDate, dimensions: ["page"], rowLimit: pageLimit, dataState: "final" }),
      signal,
    )
    if (!Array.isArray(rows)) throw temporaryError()
    const pages = new Map<string, SearchPage>()
    for (const row of rows) {
      if (!object(row) || !Array.isArray(row.keys) || typeof row.keys[0] !== "string") continue
      const { clicks, impressions } = row
      if (typeof impressions !== "number" || !Number.isSafeInteger(impressions) || impressions <= 0) continue
      if (typeof clicks !== "number" || !Number.isSafeInteger(clicks) || clicks < 0) continue
      const url = normalize(row.keys[0], property)
      if (url && !pages.has(url)) pages.set(url, { url, clicks, impressions })
      if (pages.size === pageLimit) break
    }
    return [...pages.values()]
  }

  async inspect(site: string, url: string, signal?: AbortSignal): Promise<Inspection> {
    const inspectionUrl = validProperty(site) && normalize(url, site)
    if (!inspectionUrl) throw new GoogleError("invalid", "Revisa la propiedad de Search Console y la URL.")
    const { inspectionResult } = await this.#api(
      inspectEndpoint,
      JSON.stringify({
        siteUrl: site,
        inspectionUrl,
        languageCode: "es",
      }),
      signal,
    )
    if (!object(inspectionResult) || !object(inspectionResult.indexStatusResult)) throw temporaryError()
    const status = inspectionResult.indexStatusResult
    const result: Inspection = {
      verdict: typeof status.verdict === "string" ? status.verdict : "VERDICT_UNSPECIFIED",
      coverageState: typeof status.coverageState === "string" ? status.coverageState : "",
    }
    for (const key of [
      "lastCrawlTime",
      "robotsTxtState",
      "indexingState",
      "pageFetchState",
      "crawledAs",
    ] as const) {
      if (typeof status[key] === "string") result[key] = status[key]
    }
    if (webUrl(status.googleCanonical)) result.googleCanonical = status.googleCanonical
    if (webUrl(status.userCanonical)) result.userCanonical = status.userCanonical
    if (Array.isArray(status.sitemap)) result.sitemap = status.sitemap.filter(webUrl)
    const link = inspectionResult.inspectionResultLink
    if (webUrl(link) && new URL(link).origin === "https://search.google.com")
      result.inspectionResultLink = link
    return result
  }
}

const messages = {
  auth: "Google rechazó la autorización en la última revisión. Puedes renovar el acceso en Configuración.",
  permission: "Comprueba los permisos de la propiedad y la API de Search Console.",
  quota: "Google ha limitado las consultas. Inténtalo más tarde.",
  temporary: "No se pudo consultar Google. Inténtalo de nuevo más tarde.",
  invalid: "Google rechazó la consulta. Revisa la propiedad y la URL.",
}

function status(verdict: string) {
  if (verdict === "PASS") return "indexed"
  if (verdict === "FAIL" || verdict === "NEUTRAL") return "excluded"
  return "unknown"
}

export function googleEngine(client: Pick<GoogleConsole, "inspect">): InspectionEngine {
  return {
    provider: "google",
    limits: googleLimits,
    async inspect(property, url, signal) {
      const detail = await client.inspect(property, url, signal)
      return { status: status(detail.verdict), detail }
    },
    failure(error) {
      const code = error instanceof GoogleError ? error.code : "temporary"
      return {
        error: messages[code],
        stop: ["auth", "permission", "quota"].includes(code),
        reconnect: code === "auth",
      }
    },
  }
}
