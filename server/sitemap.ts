import { XMLParser, XMLValidator } from "fast-xml-parser"
import { PublicHttpsError, readPublicHttps } from "./public-https.ts"

const MAX_FILES = 20
const MAX_URLS = 10_000
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_BYTES = 16 * 1024 * 1024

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

export async function readSitemap(
  url: string,
  belongs: (url: string) => boolean,
  signal?: AbortSignal,
): Promise<string[]> {
  const files = new Set([sitemapUrl(url, belongs)])
  const pages = new Set<string>()
  const timeout = AbortSignal.timeout(30_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  let remaining = MAX_TOTAL_BYTES
  // Set visita también los enlaces que se añaden al recorrer cada índice.
  for (const file of files) {
    if (remaining <= 0) throw new SitemapError("El conjunto de sitemaps supera los 16 MiB.")
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(10_000)])
    let data
    try {
      const response = await readPublicHttps(new URL(file), signal, Math.min(remaining, MAX_FILE_BYTES))
      if (response.statusCode !== 200) {
        throw new SitemapError("El servidor debe responder con HTTP 200 sin redirecciones.")
      }
      data = response.data
    } catch (error) {
      if (signal.aborted) throw new SitemapError("Se agotó el tiempo de descarga del sitemap.")
      if (error instanceof SitemapError) throw error
      if (error instanceof PublicHttpsError) throw new SitemapError(error.message)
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
