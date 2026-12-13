import { cookies } from "next/headers"
import { NextResponse, type NextRequest } from "next/server"
import { InputError, integer, seal, settings } from "@/server/security"
import { GoogleConsole, GoogleError } from "@/server/google"
import { BingError } from "@/server/bing"
import { YandexError } from "@/server/yandex"
import { BraveError } from "@/server/brave"
import { IndexNowError } from "@/server/indexnow"
import { cookieOptions, oauthName, session, sessionName } from "@/server/session"
import { connection, database, listStoredSites, summary } from "@/server/database"
import { siteAction } from "@/server/site-actions"
import { SitemapError } from "@/server/sitemap"
import { maxRequestBytes } from "@/shared/model"

export const maxDuration = 300
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } })

async function body(request: NextRequest) {
  const bad = new InputError("Envía un objeto JSON de hasta 4 MB.")
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw bad
  const reader = request.body?.getReader()
  if (!reader) throw bad
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if ((size += value.byteLength) > maxRequestBytes) {
      await reader.cancel()
      throw bad
    }
    chunks.push(value)
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw bad
  return parsed as Record<string, unknown>
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  try {
    const { action } = await params
    const config = settings()
    if (!config) return json({ error: "La conexión aún no está configurada en el servidor." }, 503)
    if (request.headers.get("origin") !== config.origin)
      return json({ error: "Abre el panel desde la dirección configurada en APP_URL." }, 403)
    if (action === "connect") {
      const data = request.body ? await body(request) : {}
      const siteId = data.siteId === undefined ? undefined : integer(data.siteId)
      const { url, state, verifier } = new GoogleConsole(config).begin(config.redirectUri)
      const response = json({ url })
      response.cookies.set(
        oauthName,
        seal("oauth", { state, verifier, siteId, expires: Date.now() + 600000 }),
        cookieOptions(600),
      )
      return response
    }
    const subject = await session()
    if (!subject) return json({ error: "Tu sesión terminó. Vuelve a conectar Google." }, 401)
    const data = await body(request)
    const db = database()
    if (action === "logout" || action === "disconnect") {
      if (action === "disconnect")
        await db.query("UPDATE google_connection SET encrypted_token=NULL WHERE subject=$1", [subject])
      const jar = await cookies()
      jar.delete(sessionName)
      jar.delete(oauthName)
      return json({ done: true })
    }
    if (action === "sites") return json({ sites: await listStoredSites(db) })
    if (action === "summary") return json(await summary(db, data.siteId ? integer(data.siteId) : undefined))
    if (action === "properties" || action === "add-site") {
      const properties = await (await connection(db)).listSites()
      if (action === "properties") return json({ properties })
      if (typeof data.property !== "string" || !properties.includes(data.property))
        throw new InputError("La cuenta no tiene acceso a esta propiedad.")
      const { rows } = await db.query(
        "INSERT INTO sites(property) VALUES ($1) ON CONFLICT (property) DO UPDATE SET property=$1 RETURNING id",
        [data.property],
      )
      return json(rows[0])
    }
    const result = await siteAction(db, action, data, request.signal)
    return result === undefined ? json({ error: "Operación desconocida." }, 404) : json(result)
  } catch (error) {
    if (
      error instanceof InputError ||
      error instanceof SitemapError ||
      error instanceof GoogleError ||
      error instanceof BingError ||
      error instanceof BraveError ||
      error instanceof IndexNowError ||
      error instanceof YandexError
    )
      return json({ error: error.message }, 400)
    if (error instanceof SyntaxError) return json({ error: "Los datos enviados no son válidos." }, 400)
    return json(
      { error: "No se pudo completar la operación. Comprueba la conexión y el esquema de Postgres." },
      500,
    )
  }
}
