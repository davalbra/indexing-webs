import type { Pool } from "pg"
import { trackedUrls } from "./database.ts"
import { GoogleError, type GoogleConsole } from "./google.ts"
import { InputError } from "./security.ts"
import { parseSitemap, readSitemap } from "./sitemap.ts"
import { collect, normalize } from "./urls.ts"
import type { Preview, Site, Sources } from "../shared/model.ts"

// Search Analytics usa fechas inclusivas en la zona del Pacífico. Se excluye hoy.
export function searchWindow(now = new Date()) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(now)
  const previous = (days: number) => new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10)
  return { startDate: previous(28), endDate: previous(1) }
}

export async function discover(
  db: Pool,
  site: Site,
  client: Pick<GoogleConsole, "listSitemaps" | "topPages">,
  signal?: AbortSignal,
): Promise<Sources> {
  const range = searchWindow()
  const [maps, pages] = await Promise.allSettled([
    client.listSitemaps(site.property, signal),
    client.topPages(site.property, range, signal),
  ])
  const candidates = pages.status === "fulfilled" ? pages.value : []
  const tracked = await trackedUrls(
    db,
    site.id,
    candidates.map((p) => p.url),
  )
  const message = (error: unknown) =>
    error instanceof GoogleError ? error.message : "No se pudo consultar Search Console."
  return {
    ...range,
    sitemaps: maps.status === "fulfilled" ? maps.value : [],
    pages: candidates.filter((p) => !tracked.has(p.url)),
    tracked: tracked.size,
    sitemapError: maps.status === "rejected" ? message(maps.reason) : undefined,
    pageError: pages.status === "rejected" ? message(pages.reason) : undefined,
    reconnect: [maps, pages].some(
      (r) => r.status === "rejected" && r.reason instanceof GoogleError && r.reason.code === "auth",
    ),
  }
}

export async function sourceUrls(site: Site, kind: unknown, input: unknown) {
  if (typeof input !== "string" || !input.trim()) throw new InputError("Añade al menos una URL.")
  if (kind === "sitemap") return readSitemap(input.trim(), (url) => !!normalize(url, site.property))
  if (kind === "manual")
    return input
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  if (kind === "xml") {
    const sitemap = parseSitemap(input)
    if (sitemap.type !== "urlset")
      throw new InputError("Para cargar un índice introduce su dirección HTTPS en Sitemap.")
    return sitemap.urls
  }
  throw new InputError("Elige un método de importación.")
}

export async function previewUrls(db: Pool, site: Site, inputs: string[]): Promise<Preview> {
  const { urls, rejected } = collect(inputs, site.property)
  const existing = await trackedUrls(db, site.id, urls)
  const available = urls.length - existing.size
  return {
    // Para listas grandes se devuelve una muestra y se importa desde el origen.
    urls: urls.filter((u) => !existing.has(u)).slice(0, available > 100 ? 5 : 100),
    available,
    rejected,
    duplicates: inputs.length - rejected - available,
  }
}
