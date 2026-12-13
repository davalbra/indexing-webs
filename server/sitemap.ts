import dns from "node:dns/promises"
import { once } from "node:events"
import type { IncomingMessage } from "node:http"
import https from "node:https"
import { gunzipSync } from "node:zlib"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import ipaddr from "ipaddr.js"

const MAX_FILES = 20
const MAX_URLS = 10_000
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_BYTES = 16 * 1024 * 1024
const GLOBAL_IPV6 = ipaddr.IPv6.parseCIDR("2000::/3")

export class SitemapError extends Error {}

type Sitemap = { type: "urlset" | "sitemapindex"; urls: string[] }

export function parseSitemap(xml: string): Sitemap {
  if (Buffer.byteLength(xml) > MAX_FILE_BYTES) {
    throw new SitemapError("El sitemap supera los 5 MiB.")
  }
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new SitemapError("El sitemap no puede incluir un DTD ni declarar entidades.")
  }
  const parser = new XMLParser({
    ignoreDeclaration: true,
    ignorePiTags: true,
    removeNSPrefix: true,
    parseTagValue: false,
    htmlEntities: true,
    maxNestedTags: 32,
    isArray: (name) => name === "url" || name === "sitemap",
  })
  let document
  try {
    if (XMLValidator.validate(xml) !== true) throw new Error()
    document = parser.parse(xml)
  } catch {
    throw new SitemapError("El sitemap contiene XML no válido.")
  }
  const [type] = Object.keys(document)
  if (type !== "urlset" && type !== "sitemapindex") {
    throw new SitemapError("El XML debe contener un urlset o un sitemapindex.")
  }
  const entries = document[type][type === "urlset" ? "url" : "sitemap"]
  if (!Array.isArray(entries) || !entries.length) {
    throw new SitemapError("El sitemap no contiene entradas.")
  }
  if (entries.length > MAX_URLS) throw new SitemapError("El sitemap supera las 10 000 entradas.")
  const urls = entries.map((entry) => {
    if (typeof entry.loc !== "string" || !entry.loc.trim()) {
      throw new SitemapError("Cada entrada del sitemap debe incluir una sola etiqueta loc con su URL.")
    }
    return entry.loc.trim()
  })
  return { type, urls }
}

function sitemapUrl(input: string, belongs: (url: string) => boolean): string {
  const url = URL.parse(input)
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new SitemapError("Usa una URL HTTPS sin credenciales y con el puerto predeterminado.")
  }
  url.hash = ""
  if (!belongs(url.href)) throw new SitemapError("El sitemap no pertenece a la propiedad seleccionada.")
  return url.href
}

function isPublic(address: string): boolean {
  const ip = ipaddr.parse(address)
  return ip.range() === "unicast" && (ip instanceof ipaddr.IPv4 || ip.match(GLOBAL_IPV6))
}

async function download(url: URL, signal: AbortSignal, limit: number): Promise<Buffer> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "")
  const addresses = await Promise.race([
    dns.lookup(hostname, { all: true }),
    once(signal, "abort").then((): never => {
      throw signal.reason
    }),
  ])
  if (!addresses.length || !addresses.every((item) => isPublic(item.address))) {
    throw new SitemapError("El sitemap debe estar alojado en una dirección IP pública.")
  }
  // Conserva el nombre para TLS y fija la IP verificada sin reutilizar conexiones.
  const { address, family } = addresses.find((item) => item.family === 4) ?? addresses[0]
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    https
      .get(
        url,
        {
          signal,
          agent: false,
          family,
          lookup: (_host, _options, done) => done(null, address, family),
        },
        resolve,
      )
      .on("error", reject)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw new SitemapError("El servidor debe responder con HTTP 200 sin redirecciones.")
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > limit) throw new SitemapError("La descarga de sitemaps supera el tamaño permitido.")
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  if (data[0] !== 0x1f || data[1] !== 0x8b) return data
  try {
    return gunzipSync(data, { maxOutputLength: limit })
  } catch {
    throw new SitemapError("El sitemap gzip no es válido o supera el tamaño permitido.")
  }
}

export async function readSitemap(url: string, belongs: (url: string) => boolean): Promise<string[]> {
  const files = new Set([sitemapUrl(url, belongs)])
  const pages = new Set<string>()
  const deadline = AbortSignal.timeout(30_000)
  let remaining = MAX_TOTAL_BYTES
  // Set visita también los enlaces que se añaden al recorrer cada índice.
  for (const file of files) {
    if (remaining <= 0) throw new SitemapError("El conjunto de sitemaps supera los 16 MiB.")
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(10_000)])
    let data
    try {
      signal.throwIfAborted()
      data = await download(new URL(file), signal, Math.min(remaining, MAX_FILE_BYTES))
    } catch (error) {
      if (signal.aborted) throw new SitemapError("Se agotó el tiempo de descarga del sitemap.")
      if (error instanceof SitemapError) throw error
      throw new SitemapError("No se pudo descargar el sitemap. Comprueba que sea público y accesible.")
    }
    remaining -= data.length
    const result = parseSitemap(data.toString("utf8"))
    for (const loc of result.urls) {
      if (result.type === "sitemapindex") {
        files.add(sitemapUrl(loc, belongs))
        if (files.size > MAX_FILES) throw new SitemapError("La importación supera los 20 archivos.")
      } else {
        pages.add(loc)
        if (pages.size > MAX_URLS) throw new SitemapError("La importación supera las 10 000 URLs.")
      }
    }
  }
  if (!pages.size) throw new SitemapError("El índice no contiene URLs de páginas.")
  return [...pages]
}
