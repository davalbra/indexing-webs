import { cookies } from "next/headers"
import { NextResponse, type NextRequest } from "next/server"
import { InputError, seal, settings } from "@/server/security"
import { GoogleConsole, GoogleError } from "@/server/google"
import { BingError } from "@/server/bing"
import { bingProperties, linkBing, unlinkBing } from "@/server/bing-store"
import { runBingChecks } from "@/server/bing-monitor"
import { YandexError } from "@/server/yandex"
import { linkYandex, unlinkYandex, yandexProperties } from "@/server/yandex-store"
import { runYandexChecks } from "@/server/yandex-monitor"
import { BraveError, checkBrave } from "@/server/brave"
import { IndexNowError } from "@/server/indexnow"
import { disableIndexNow, runIndexNow } from "@/server/indexnow-monitor"
import { cookieOptions, oauthName, session, sessionName } from "@/server/session"
import {
  connection,
  database,
  history,
  importPages,
  inspectionEngine,
  listPages,
  removePage,
  siteById,
  summary,
} from "@/server/database"
import { SitemapError } from "@/server/sitemap"
import { discover, previewUrls, sourceUrls } from "@/server/sources"
import { runChecks } from "@/server/monitor"
import { firstBatchSize, maxRequestBytes, type PageQuery } from "@/shared/model"

export const maxDuration = 300
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } })

function number(value: unknown, min = 1, max = 2147483647) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new InputError("Número no válido.")
  return value
}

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
      const siteId = data.siteId === undefined ? undefined : number(data.siteId)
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
    if (action === "summary") return json(await summary(db, data.siteId ? number(data.siteId) : undefined))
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
    const id = number(data.siteId)
    if (action === "pages") {
      if (
        typeof data.search !== "string" ||
        data.search.length > 2048 ||
        (data.order !== undefined && data.order !== "position") ||
        (data.yandexStatus !== undefined &&
          (typeof data.yandexStatus !== "string" ||
            !["indexed", "excluded", "pending", "unknown", "outside"].includes(data.yandexStatus))) ||
        (data.coverage !== undefined && (typeof data.coverage !== "string" || data.coverage.length > 2048)) ||
        typeof data.status !== "string" ||
        !["all", "indexed", "excluded", "pending", "unknown", "unconfirmed", "errors"].includes(data.status)
      )
        throw new InputError("Filtro no válido.")
      return json(
        await listPages(db, id, {
          search: data.search,
          order: data.order,
          yandexStatus: data.yandexStatus as PageQuery["yandexStatus"],
          coverage: data.coverage,
          status: data.status as PageQuery["status"],
          offset: number(data.offset, 0),
          limit: number(data.limit, 1, 100),
        }),
      )
    }
    if (action === "history") return json(await history(db, id, number(data.pageId)))
    const site = await siteById(db, id)
    if (action === "brave-check") return json(await checkBrave(db, site, data.query, request.signal))
    if (action === "indexnow-enable") return json(await runIndexNow(db, { site, activate: true }))
    if (action === "indexnow-check") return json(await runIndexNow(db, { site }))
    if (action === "indexnow-disable") return json(await disableIndexNow(db, site))
    if (action === "yandex-properties") return json(await yandexProperties(db, site, request.signal))
    if (action === "yandex-link") return json(await linkYandex(db, site, data.property, request.signal))
    if (action === "yandex-unlink") return json(await unlinkYandex(db, site))
    if (action === "yandex-inspect") return json(await runYandexChecks(db, { siteId: id }))
    if (action === "bing-properties") return json(await bingProperties(db, site, request.signal))
    if (action === "bing-link") return json(await linkBing(db, site, data.property, request.signal))
    if (action === "bing-unlink") return json(await unlinkBing(db, site))
    if (action === "bing-inspect") {
      return json(
        await runBingChecks(db, {
          siteId: id,
          pageId: data.pageId === undefined ? undefined : number(data.pageId),
          pendingOnly: data.pendingOnly === true,
        }),
      )
    }
    if (action === "schedule") {
      if (typeof data.enabled !== "boolean") throw new InputError("Indica si quieres activar el monitoreo.")
      await db.query("UPDATE sites SET enabled=$1 WHERE id=$2", [data.enabled, id])
      return json({ enabled: data.enabled })
    }
    if (action === "sources") return json(await discover(db, site, await connection(db), request.signal))
    if (action === "import" || action === "preview") {
      const urls = await sourceUrls(site, data.kind, data.input)
      if (action === "preview") return json(await previewUrls(db, site, urls))
      return json(await importPages(db, site, urls))
    }
    if (action === "remove") return json(await removePage(db, id, number(data.pageId)))
    if (action === "inspect") {
      const urlId = data.pageId === undefined ? undefined : number(data.pageId)
      const pendingOnly = data.pendingOnly === true && urlId === undefined
      const firstBatch = pendingOnly && data.firstBatch === true
      return json(
        await runChecks(db, await inspectionEngine(db), {
          siteId: id,
          urlId,
          pendingOnly,
          maxChecks: firstBatch ? firstBatchSize : undefined,
          budgetMs: firstBatch ? 90000 : 240000,
        }),
      )
    }
    return json({ error: "Operación desconocida." }, 404)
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
