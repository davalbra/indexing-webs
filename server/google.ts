import { createHash, randomBytes } from "node:crypto"

const readScope = "https://www.googleapis.com/auth/webmasters.readonly"
const scope = "openid email " + readScope
const tokenEndpoint = "https://oauth2.googleapis.com/token"
const sitesEndpoint = "https://www.googleapis.com/webmasters/v3/sites"
const inspectEndpoint = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect"

export type Inspection = {
  verdict: string
  coverageState: string
  lastCrawlTime?: string
  robotsTxtState?: string
  indexingState?: string
  pageFetchState?: string
  googleCanonical?: string
  userCanonical?: string
  crawledAs?: string
  inspectionResultLink?: string
  sitemap?: string[]
}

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
      if (webUrl(siteUrl) || /^sc-domain:[^\s/:?#@]+$/.test(siteUrl)) sites.add(siteUrl)
    }
    return [...sites]
  }

  async inspect(site: string, url: string, signal?: AbortSignal): Promise<Inspection> {
    const { inspectionResult } = await this.#api(
      inspectEndpoint,
      JSON.stringify({
        siteUrl: site,
        inspectionUrl: url,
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
