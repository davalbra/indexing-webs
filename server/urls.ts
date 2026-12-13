import type { Pool } from "pg"
import { InputError } from "./security.ts"

export function normalize(input: string, property: string): string | null {
  const value = input.trim()
  if (!/^https?:\/\//i.test(value) || /[\s\\\u0000-\u001f]/.test(value) || value.length > 2048) return null
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.href.length > 2048) return null
  url.hash = ""
  if (property.startsWith("sc-domain:")) {
    const domain = property.slice(10).toLowerCase()
    if (url.hostname !== domain && !url.hostname.endsWith("." + domain)) return null
  } else {
    const prefix = URL.parse(property)
    if (!prefix || url.origin !== prefix.origin || !url.href.startsWith(prefix.href)) return null
  }
  return url.href
}

export function collect(inputs: string[], property: string) {
  if (inputs.length > 10_000) throw new InputError("Puedes añadir hasta 10 000 URLs por importación.")
  const urls = new Set<string>()
  let rejected = 0
  for (const input of inputs) {
    const url = normalize(input, property)
    if (!url) rejected++
    else urls.add(url)
  }
  if (!urls.size)
    throw new InputError("Usa URLs completas de la propiedad seleccionada, con http:// o https://.")
  return { urls: [...urls], rejected }
}

export async function trackedUrls(db: Pool, siteId: number, urls: string[]) {
  if (!urls.length) return new Set<string>()
  const { rows } = await db.query<{ url: string }>(
    "SELECT url FROM pages WHERE site_id=$1 AND url=ANY($2::text[])",
    [siteId, urls],
  )
  return new Set(rows.map((row) => row.url))
}
