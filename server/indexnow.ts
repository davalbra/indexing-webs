import { createHash } from "node:crypto"
import { readPublicHttps } from "./public-https.ts"

export type IndexNowConfig = { host: string; key: string }

const messages = {
  key: "Comprueba la clave de IndexNow y su archivo de texto en la raíz del sitio.",
  invalid: "Revisa el dominio y las URLs del envío a IndexNow.",
  quota: "Se alcanzó el límite de solicitudes. Inténtalo más tarde.",
  temporary: "No se pudo completar la operación de IndexNow. Inténtalo más tarde.",
}

export class IndexNowError extends Error {
  readonly kind: keyof typeof messages

  constructor(kind: keyof typeof messages) {
    super(messages[kind])
    this.name = "IndexNowError"
    this.kind = kind
  }
}

function domain(host: string) {
  if (
    typeof host !== "string" ||
    host.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i.test(host) ||
    URL.parse("https://" + host)?.hostname !== host.toLowerCase()
  )
    throw new IndexNowError("invalid")
  return host.toLowerCase()
}

function keyFile({ host, key }: IndexNowConfig) {
  if (typeof key !== "string" || !/^[a-zA-Z0-9-]{8,128}$/.test(key)) throw new IndexNowError("key")
  return new URL(`https://${domain(host)}/${key}.txt`)
}

export function indexNowConfig(): IndexNowConfig | null {
  const host = process.env.INDEXNOW_HOST?.trim().toLowerCase()
  const key = process.env.INDEXNOW_KEY?.trim()
  if (!host || !key) return null
  try {
    keyFile({ host, key })
    return { host, key }
  } catch {
    return null
  }
}

export function indexNowPageUrl(host: string, input: string) {
  // URL.parse elimina el puerto 443 explícito y oculta las consultas y fragmentos vacíos.
  if (
    typeof input !== "string" ||
    input.length > 2048 ||
    !input.isWellFormed() ||
    /[\s\\?#\u0000-\u001f]/.test(input) ||
    /^https:\/\/([^/]+)/i.exec(input)?.[1].toLowerCase() !== host
  )
    throw new IndexNowError("invalid")
  const url = URL.parse(input)
  if (!url || url.hostname !== host || url.href.length > 2048) throw new IndexNowError("invalid")
  return url
}

function deadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function download(url: URL, limit: number, signal?: AbortSignal) {
  let response
  try {
    response = await readPublicHttps(url, deadline(signal), limit)
  } catch {
    throw new IndexNowError("temporary")
  }
  if (response.statusCode === 429) throw new IndexNowError("quota")
  if (!response.statusCode || response.statusCode >= 500) throw new IndexNowError("temporary")
  return response
}

export async function verifyIndexNowKey(config: IndexNowConfig, signal?: AbortSignal): Promise<void> {
  const { statusCode, data } = await download(keyFile(config), 1024, signal)
  if (statusCode !== 200 || data.toString("utf8").trim() !== config.key) throw new IndexNowError("key")
}

export async function fingerprintIndexNowPage(
  host: string,
  url: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const { statusCode, data, headers } = await download(
    indexNowPageUrl(domain(host), url),
    5 * 1024 * 1024,
    signal,
  )
  if (statusCode === 404 || statusCode === 410) return null
  const type = headers?.["content-type"]?.split(";")[0].trim().toLowerCase()
  if (
    statusCode !== 200 ||
    (type !== "text/html" && type !== "application/xhtml+xml") ||
    !data.toString("utf8").trim()
  )
    throw new IndexNowError("temporary")
  return createHash("sha256").update(data).digest("hex")
}

export async function submitIndexNow(
  config: IndexNowConfig,
  urls: string[],
  signal?: AbortSignal,
): Promise<200 | 202> {
  if (!urls.length || urls.length > 10_000) throw new IndexNowError("invalid")
  if (signal?.aborted) throw new IndexNowError("temporary")
  const keyLocation = keyFile(config)
  const host = keyLocation.hostname
  const urlList = Array.from(urls, (url) => indexNowPageUrl(host, url).href)
  let status
  try {
    const response = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host, key: config.key, keyLocation: keyLocation.href, urlList }),
      cache: "no-store",
      redirect: "error",
      signal: deadline(signal),
    })
    status = response.status
    // La recepción queda confirmada por el estado aunque falle el cierre del cuerpo.
    void response.body?.cancel().catch(() => {})
  } catch {
    throw new IndexNowError("temporary")
  }
  if (status === 200 || status === 202) return status
  if (status === 403) throw new IndexNowError("key")
  if (status === 400 || status === 422) throw new IndexNowError("invalid")
  if (status === 429) throw new IndexNowError("quota")
  throw new IndexNowError("temporary")
}
