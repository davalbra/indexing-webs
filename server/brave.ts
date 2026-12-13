import type { Pool } from "pg"
import type { BraveAccess, Site } from "../shared/model.ts"
import { InputError } from "./security.ts"
import { normalize, trackedUrls } from "./urls.ts"

const messages = {
  auth: "Brave Search rechazó la clave. Revisa la configuración del servidor.",
  quota: "Brave Search ha limitado las consultas. Inténtalo más tarde.",
  temporary: "No se pudo consultar Brave Search. Inténtalo de nuevo más tarde.",
}

export class BraveError extends Error {
  readonly kind: keyof typeof messages

  constructor(kind: keyof typeof messages) {
    super(messages[kind])
    this.name = "BraveError"
    this.kind = kind
  }
}

function apiKey() {
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim()
  return key && /^[!-~]+$/.test(key) ? key : null
}

// El corte es absoluto. El reinicio del proceso y la renovación del saldo en
// Brave no deben prolongar el plazo de las consultas.
export function braveAccess(): BraveAccess {
  const value = process.env.BRAVE_SEARCH_EXPIRES_AT?.trim()
  let expiresAt = null
  if (value) {
    const end = Date.parse(value)
    if (!Number.isFinite(end)) return { state: "invalid", expiresAt: null }
    expiresAt = new Date(end).toISOString()
    if (value !== expiresAt && value !== expiresAt.replace(".000Z", "Z"))
      return { state: "invalid", expiresAt: null }
    if (Date.now() >= end) return { state: "expired", expiresAt }
  }
  return { state: apiKey() ? "active" : "missing", expiresAt }
}

export function braveConfigured(access = braveAccess()) {
  return access.state === "active"
}

async function search(q: string, key: string, signal?: AbortSignal): Promise<string[]> {
  const url = new URL("https://api.search.brave.com/res/v1/web/search")
  url.search = new URLSearchParams({
    q,
    count: "20",
    country: "ALL",
    search_lang: "es",
    result_filter: "web",
  }).toString()
  const timeout = AbortSignal.timeout(10000)
  try {
    signal?.throwIfAborted()
    const response = await fetch(url, {
      headers: { "X-Subscription-Token": key },
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status === 429 || response.status === 402) throw new BraveError("quota")
    if (response.status === 401 || response.status === 403) throw new BraveError("auth")
    if (!response.ok) {
      const failure = await response.json().catch(() => null)
      if (failure?.error?.code === "SUBSCRIPTION_TOKEN_INVALID") throw new BraveError("auth")
      throw new BraveError("temporary")
    }
    const data = await response.json()
    if (data?.type === "search" && data.web == null) return []
    const results = data?.web?.results
    if (!Array.isArray(results)) throw new BraveError("temporary")
    return results.slice(0, 20).map((result) => {
      if (typeof result?.url !== "string") throw new BraveError("temporary")
      return result.url
    })
  } catch (error) {
    if (error instanceof BraveError) throw error
    throw new BraveError("temporary")
  }
}

export async function checkBrave(db: Pool, site: Site, query: unknown, signal?: AbortSignal) {
  const { state } = braveAccess()
  if (state === "expired") throw new InputError("El periodo de consultas de Brave Search terminó.")
  if (state === "invalid") throw new InputError("La fecha de corte de Brave Search no es válida.")
  const key = apiKey()
  if (!key) throw new InputError("Configura la clave de Brave Search en el servidor.")
  if (
    typeof query !== "string" ||
    !query.trim() ||
    query.length > 200 ||
    /\p{Cc}/u.test(query) ||
    query.trim().split(/\s+/).length > 75
  )
    throw new InputError("Escribe una consulta de hasta 200 caracteres y 75 palabras en una sola línea.")

  const results = await search(query.trim(), key, signal)
  const positions = new Map<string, number>()
  results.forEach((value, index) => {
    const url = normalize(value, site.property)
    if (url && !positions.has(url)) positions.set(url, index + 1)
  })
  const tracked = await trackedUrls(db, site.id, [...positions.keys()])
  const matches = [...positions]
    .filter(([url]) => tracked.has(url))
    .map(([url, position]) => ({ url, position }))
  return { examined: results.length, matches }
}
