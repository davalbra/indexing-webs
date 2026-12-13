import { expect, test, type Page } from "@playwright/test"
import { createHmac, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { Client } from "pg"

test.skip(!process.env.TEST_DATABASE_URL, "Requiere un Postgres de pruebas")
test.use({ baseURL: "http://127.0.0.1:3411" })

const schema = process.env.INDEXA_E2E_SCHEMA!
const db = new Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 5000 })
let created = false

test.beforeAll(async () => {
  expect(schema).toMatch(/^e2e_[a-f0-9]{32}$/)
  await db.connect()
})

test.beforeEach(async () => {
  await db.query("CREATE SCHEMA " + schema)
  created = true
  await db.query("SET search_path TO " + schema)
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
})

test.afterEach(async () => {
  if (created) await db.query("DROP SCHEMA " + schema + " CASCADE")
  created = false
})

test.afterAll(async () => {
  await db.end()
})

test("el retorno cancelado consume el estado y mantiene privadas las fuentes de Google", async ({
  request,
  baseURL,
}) => {
  const headers = { origin: baseURL! }
  const denied = await request.post("/api/connect", {
    data: {},
    headers: { origin: "https://other.example.org" },
  })
  expect(denied.status()).toBe(403)
  const start = await request.post("/api/connect", { headers, data: { siteId: 7 } })
  const url = new URL((await start.json()).url)
  const callback = new URL("/api/google/callback", baseURL)
  callback.searchParams.set("state", url.searchParams.get("state")!)
  callback.searchParams.set("error", "access_denied")
  const cancelled = await request.get(callback.href, { maxRedirects: 0 })
  expect(cancelled.status()).toBe(303)
  expect(cancelled.headers().location).toBe(baseURL + "/?google=cancelled&site=7")
  const repeated = await request.get(callback.href, { maxRedirects: 0 })
  expect(repeated.headers().location).toBe(baseURL + "/?google=expired")
  for (const action of [
    "sites",
    "properties",
    "sources",
    "preview",
    "inspect",
    "performance",
    "ai-visibility",
    "sitemap-enable",
    "sitemap-check",
    "sitemap-disable",
    "sitemap-status",
    "alerts",
    "alerts-read",
    "priority",
    "crawl-report",
    "bing-properties",
    "bing-link",
    "bing-inspect",
    "bing-unlink",
    "yandex-properties",
    "yandex-link",
    "yandex-inspect",
    "yandex-unlink",
    "brave-check",
    "indexnow-enable",
    "indexnow-check",
    "indexnow-disable",
  ]) {
    const response = await request.post("/api/" + action, { headers, data: { siteId: 1 } })
    expect(response.status()).toBe(401)
  }
  expect((await db.query("SELECT 1 FROM google_connection")).rowCount).toBe(0)
})

async function openProperty(page: Page, baseURL: string) {
  await page.route(/^https:/, async (route) => {
    const auth = new URL(route.request().url())
    expect(auth.origin + auth.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth")
    expect(auth.searchParams.get("redirect_uri")).toBe(baseURL + "/api/google/callback")
    const callback = new URL(auth.searchParams.get("redirect_uri")!)
    callback.searchParams.set("state", auth.searchParams.get("state")!)
    callback.searchParams.set("code", auth.searchParams.get("code_challenge")!)
    await route.fulfill({ status: 302, headers: { location: callback.href } })
  })

  await page.goto("/")
  await page.getByRole("button", { name: "Continuar con Google" }).click()
  await page.getByRole("button", { name: /example\.org/ }).click()
  await expect(page.getByText("73 impresiones · 4 clics")).toBeVisible()
  await page.getByRole("checkbox", { name: /example\.org\/otra/ }).uncheck()
}

test("conecta Google, importa y revisa una página y conserva el historial al desconectar", async ({
  page,
  baseURL,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await openProperty(page, baseURL!)
  const inspect = page.waitForRequest("**/api/inspect")
  await page.getByRole("button", { name: "Añadir y revisar (1)" }).click()
  expect((await inspect).postDataJSON()).toMatchObject({ pendingOnly: true, firstBatch: true, siteId: 1 })
  await expect(page.getByText(/^Última revisión /)).toBeVisible()

  await page.reload()
  await expect(page).toHaveURL(baseURL + "/?site=1")
  await page.getByRole("button", { name: "URLs", exact: true }).click()
  const detail = page.getByRole("button", { name: "Ver detalle de https://example.org/guia" })
  await expect(page.getByRole("row").filter({ has: detail })).toContainText("Indexada")
  await expect(page.getByRole("button", { name: /^Ver detalle de / })).toHaveCount(1)
  await detail.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "Últimas revisiones" })).toBeVisible()
  await expect(dialog.getByText("URL en Google")).toHaveCount(2)
  await page.keyboard.press("Escape")

  await page.getByRole("button", { name: "Configuración" }).click()
  await page.getByRole("button", { name: "Desconectar" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Desconectar" }).click()
  await expect(page.getByRole("button", { name: "Continuar con Google" })).toBeVisible()
  expect(errors).toEqual([])
  expect((await db.query("SELECT encrypted_token FROM google_connection")).rows).toEqual([
    { encrypted_token: null },
  ])
  expect((await db.query("SELECT status FROM inspections")).rows).toEqual([{ status: "indexed" }])
})

const bingKey = "a".repeat(32)
const yandexToken = "test-yandex-server-token"

async function engineResponse(page: Page, action: string) {
  const response = await page.waitForResponse("**/api/" + action)
  expect(response.status()).toBe(200)
  const body = await response.text()
  const headers = JSON.stringify(await response.request().allHeaders())
  for (const secret of [bingKey, yandexToken, "test-indexnow-proof", "test-brave-server-token"]) {
    expect(body).not.toContain(secret)
    expect(headers).not.toContain(secret)
    expect(response.request().postData()).not.toContain(secret)
  }
  return response.request().postDataJSON()
}

const bingResponse = (page: Page, action: string) => engineResponse(page, "bing-" + action)

const guide = "https://example.org/guia"
const mobile = { width: 360, height: 790 }
async function checkWidth(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(page.viewportSize()!.width)
}

async function reviewGuide(page: Page, baseURL: string) {
  await openProperty(page, baseURL)
  await page.getByRole("button", { name: "Añadir y revisar (1)" }).click()
  await expect(page.getByText(/^Última revisión /)).toBeVisible()
}

test("el selector muestra propiedades añadidas con el panel abierto", async ({ page, baseURL }) => {
  await reviewGuide(page, baseURL!)
  const selector = page.getByRole("button", { name: /^Elegir propiedad, actual / })
  await expect(selector).toBeEnabled()
  await expect(page.getByRole("button", { name: "Ver detalle de " + guide })).toBeVisible()
  await db.query("INSERT INTO sites (property, enabled) VALUES ('sc-domain:otro.example', false)")
  await db.query("INSERT INTO pages (site_id, url) VALUES (2, 'https://otro.example/')")

  const calls: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith("/api/")) calls.push(path)
  })
  await selector.click()
  const added = page.getByRole("menuitem", { name: /otro\.example/ })
  await expect(added).toBeVisible()
  expect(calls).toEqual(["/api/sites"])
  await added.click()
  await expect(page).toHaveURL(baseURL + "/?site=2")
  await expect(selector).toHaveAccessibleName("Elegir propiedad, actual otro.example")
  await expect(page.getByText("En pausa", { exact: true }).first()).toBeVisible()
  await expect(page.getByRole("button", { name: /Pendientes 1/ })).toBeVisible()
  await expect(page.getByRole("button", { name: "Ver detalle de https://otro.example/" })).toBeVisible()
})

test("conserva la lista si falla y la vuelve a consultar al reabrir en móvil", async ({ page, baseURL }) => {
  await page.setViewportSize(mobile)
  await reviewGuide(page, baseURL!)
  const selector = page.getByRole("button", { name: /^Elegir propiedad, actual / })
  await page.route("**/api/sites", (route) => route.abort("failed"), { times: 1 })
  await selector.click()
  const error = page.getByText(/Se muestra la última lista disponible/)
  await expect(error).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /example\.org/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await db.query(
    "INSERT INTO sites (property) SELECT 'sc-domain:sitio' || n || '.example' FROM generate_series(1, 4) n",
  )

  const response = page.waitForResponse("**/api/sites")
  await selector.click()
  expect((await response).headers()["cache-control"]).toContain("no-store")
  await expect(page.getByRole("menuitem", { name: /sitio4\.example/ })).toBeVisible()
  await expect(page.getByRole("menuitem")).toHaveCount(6)
  await expect(error).toHaveCount(0)
  await checkWidth(page)
  await page.keyboard.press("Escape")
  await expect(selector).toHaveAccessibleName(/example\.org/)
})

test("una respuesta atrasada del selector no sustituye la propiedad elegida", async ({ page, baseURL }) => {
  await reviewGuide(page, baseURL!)
  await db.query("INSERT INTO sites (property) VALUES ('sc-domain:segundo.example')")
  await db.query("INSERT INTO pages (site_id, url) VALUES (2, 'https://segundo.example/')")
  await page.reload()
  const selector = page.getByRole("button", { name: /^Elegir propiedad, actual / })
  const delayed = Promise.withResolvers<void>()
  await page.route(
    "**/api/sites",
    async (route) => {
      await delayed.promise
      await route.fulfill({ json: { sites: [] } })
    },
    { times: 1 },
  )
  const request = page.waitForRequest("**/api/sites")
  await selector.click()
  await request
  try {
    await page.getByRole("menuitem", { name: /segundo\.example/ }).click()
    await expect(page).toHaveURL(baseURL + "/?site=2")
  } finally {
    delayed.resolve()
  }
  await expect(selector).toHaveAccessibleName(/segundo\.example/)
  await expect(page.getByRole("button", { name: "Ver detalle de https://segundo.example/" })).toBeVisible()
  await page.route("**/api/sites", (route) => route.abort("failed"), { times: 1 })
  await selector.click()
  await expect(page.getByText(/Se muestra la última lista disponible/)).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /segundo\.example/ })).toBeVisible()
})

test("filtra oportunidades por consulta y página y separa las métricas de IA", async ({ page, baseURL }) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await reviewGuide(page, baseURL!)
  await button("Rendimiento").click()
  await button("Consultar rendimiento").click()
  const report = page.getByRole("region", { name: "Rendimiento en Google" })
  await expect(report.getByRole("columnheader", { name: "Posición media" })).toBeVisible()
  const clicked = report.getByRole("row").filter({ hasText: "guía de ejemplo" })
  await expect(clicked).toContainText("Sube 2")
  await button("Sin clics").click()
  await expect(clicked).toHaveCount(0)
  await expect(report.getByRole("row").filter({ hasText: "otra guía" })).toContainText("11")
  await button("Páginas").click()
  const other = "https://example.org/otra"
  const detail = button("Ver consultas de " + other)
  await expect(detail).toBeVisible()
  await expect(button("Ver consultas de " + guide)).toHaveCount(0)

  await page.setViewportSize(mobile)
  await expect(report.getByRole("row").filter({ has: detail })).toContainText("Posición media")
  await checkWidth(page)
  const query = engineResponse(page, "performance")
  await detail.click()
  expect(await query).toEqual({ siteId: 1, page: other })
  await expect(report.getByText("consulta específica de otra")).toBeVisible()
  await button("Volver a todas las páginas").click()
  await expect(button("Sin clics")).toHaveAttribute("aria-pressed", "true")
  await expect(detail).toBeVisible()

  await button("Visibilidad IA").click()
  const response = page.waitForResponse("**/api/ai-visibility")
  await button("Consultar visibilidad en IA").click()
  const data = await (await response).json()
  expect(data.current.total).toEqual({ clicks: 2, impressions: 25, ctr: 0.08 })
  expect(data.previous.total.impressions).toBe(10)
  expect(JSON.stringify(data)).not.toContain('"position"')
  const ai = page.getByRole("region", { name: "Visibilidad en IA de Google" })
  await expect(ai.getByRole("link", { name: guide })).toHaveAttribute("href", guide)
  await expect(ai.getByText("Posición media", { exact: true })).toHaveCount(0)
  const days = ai.getByRole("group", { name: "Actividad diaria en IA" })
  await expect(days.getByRole("button")).toHaveCount(28)
  await expect(days.getByRole("button", { name: /25 impresiones · 2 clics/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  const selectedDay = days.getByRole("button", { pressed: true })
  const initialDay = await selectedDay.getAttribute("aria-label")
  await selectedDay.press("ArrowLeft")
  await expect(selectedDay).not.toHaveAttribute("aria-label", initialDay!)
  await selectedDay.press("ArrowRight")
  await expect(selectedDay).toHaveAttribute("aria-label", initialDay!)
  await checkWidth(page)
  await button("Rendimiento").click()
  await expect(button("Consultar rendimiento")).toBeVisible()
  await button("Visibilidad IA").click()
  await expect(button("Consultar visibilidad en IA")).toBeVisible()
  await expect(days).toHaveCount(0)
})

test("guarda y quita una prioridad sin solicitar otra inspección", async ({ page, baseURL }) => {
  await reviewGuide(page, baseURL!)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const detail = button("Ver detalle de " + guide)
  await button("URLs").click()
  await detail.click()
  const add = button("Priorizar en Google")
  const remove = button("Quitar prioridad")
  await add.click()
  await expect(remove).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Escape")
  await page.setViewportSize(mobile)
  await page.reload()
  const title = page.getByText(/Prioridades para Google · 1 de/)
  await expect(title).toBeVisible()
  const link = page.getByRole("link", { name: "Inspeccionar " + guide + " en Search Console" })
  await expect(link).toHaveAttribute("href", /^https:\/\/search\.google\.com\/search-console\//)
  await checkWidth(page)
  await page
    .getByRole("listitem")
    .filter({ has: link })
    .getByRole("button", { name: "Ver detalle de " + guide })
    .click()
  await remove.click()
  await expect(add).toHaveAttribute("aria-pressed", "false")
  await page.keyboard.press("Escape")
  await expect(title).toHaveCount(0)
  expect((await db.query("SELECT priority_at FROM pages")).rows).toEqual([{ priority_at: null }])
  expect((await db.query("SELECT 1 FROM inspections")).rowCount).toBe(1)
})

test("conserva la lectura de una alerta incluso si la página volvió al índice", async ({ page, baseURL }) => {
  await reviewGuide(page, baseURL!)
  // La URL recién revisada ya había sufrido una pérdida durante el día anterior.
  await db.query(`INSERT INTO inspections(page_id,checked_at,status,previous,detail)
    SELECT id,now()-interval '1 day','excluded','indexed','{"coverageState":"Página con noindex"}'
    FROM pages`)
  await page.reload()
  await expect(page.getByRole("button", { name: "Ver alertas", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Alertas, 1 sin leer" }).click()
  await expect(page.getByText("Volvió al índice")).toBeVisible()
  const unread = page.getByRole("checkbox", { name: "Solo no leídas" })
  await unread.check()
  await expect(page.getByText("Página con noindex")).toBeVisible()
  await page.setViewportSize(mobile)
  await checkWidth(page)
  await page.getByRole("button", { name: "Marcar como leída" }).click()
  await expect(page.getByText("No tienes alertas sin leer.")).toBeVisible()
  await page.reload()
  await page.getByRole("button", { name: "Alertas", exact: true }).click()
  await expect(unread).not.toBeChecked()
  await expect(page.getByRole("listitem").filter({ hasText: guide })).toContainText("Leída")
})

test("el cron sincroniza el sitemap antes de inspeccionar y respeta la desactivación", async ({
  page,
  baseURL,
}) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const settings = page.locator("#sitemap-settings")
  const outcome = settings.getByRole("status", { name: "Resultado de la sincronización" })
  const url = "https://example.org/diario.xml?lote=" + randomUUID()
  const newDay = () => db.query("UPDATE sitemap_sync SET attempted_at=now()-interval '1 day'")
  const cron = async () => {
    const response = await page.request.get("/api/cron", {
      headers: { authorization: "Bearer " + process.env.INDEXA_E2E_CRON },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await button("Añadir al monitor (1)").click()
  await expect(button("Revisar pendientes")).toBeEnabled()
  await button("Configuración").click()
  await settings.getByLabel("URL del sitemap").fill(url)
  await button("Activar y sincronizar").click()
  await expect(outcome).toContainText("URLs encontradas · 2 · Añadidas · 1")
  await expect(button("Sincronizar ahora")).toBeEnabled()
  await newDay()
  expect(await cron()).toMatchObject({
    sitemaps: { attempted: 1, added: 1, failed: 0 },
    checked: 3,
    errors: 0,
  })
  expect(await cron()).not.toHaveProperty("sitemaps")
  await page.reload()
  await button("URLs").click()
  await expect(page.getByRole("row").filter({ hasText: "/nueva" })).toContainText("Indexada")
  await page.setViewportSize(mobile)
  await button("Configuración").click()
  await expect(outcome).toContainText("URLs encontradas · 3 · Añadidas · 1")
  await checkWidth(page)
  await button("Sincronizar ahora").click()
  await expect(outcome).toContainText("URLs encontradas · 3 · Añadidas · 0")
  await button("Desactivar sincronización").click()
  await expect(button("Activar y sincronizar")).toBeEnabled()
  await expect(settings.getByLabel("URL del sitemap")).toHaveValue(url)
  await newDay()
  expect(await cron()).not.toHaveProperty("sitemaps")
  expect((await db.query("SELECT 1 FROM pages")).rowCount).toBe(3)
})

test("Rastreo separa la fecha de Google de los accesos firmados y descarta duplicados", async ({
  page,
  request,
  baseURL,
}) => {
  await reviewGuide(page, baseURL!)
  const secret = "test-crawler-secret-".repeat(3)
  const data = JSON.stringify({
    host: "example.org",
    path: "/guia",
    bot: "GPTBot",
    timestamp: Math.floor(Date.now() / 1000),
  })
  const send = (body: string, signature = createHmac("sha256", secret).update(body).digest("hex")) =>
    request.post("/api/crawlers", {
      data: body,
      headers: { "content-type": "application/json", "x-crawler-signature": signature },
    })
  expect((await send(data, "0".repeat(64))).status()).toBe(401)
  expect((await send(data.replace("/guia", "/guia?dato=privado"))).status()).toBe(400)
  expect((await send(data)).status()).toBe(204)
  expect((await send(data)).status()).toBe(204)
  const response = page.waitForResponse("**/api/crawl-report")
  await page.getByRole("button", { name: "Rastreo", exact: true }).click()
  const report = await response
  expect(await report.text()).not.toContain(secret)
  expect(await report.json()).toMatchObject({
    host: "example.org",
    google: { pages: 1, recent: [{ url: guide }] },
    bing: null,
    agents: [{ bot: "GPTBot", events: 1, pages: 1, recent: [{ url: guide, events: 1 }] }],
  })
  const region = page.getByRole("region", { name: "Rastreadores" })
  const agent = region.locator("details").filter({ hasText: "GPTBot" })
  await expect(agent.locator("summary")).toContainText("1 registro · 1 URL")
  await page.setViewportSize(mobile)
  await checkWidth(page)
  await agent.getByRole("button", { name: "Ver detalle de " + guide }).click()
  await expect(page.getByRole("dialog")).toContainText("Último rastreo")
  expect(await page.content()).not.toContain(secret)
})

test("vincula, revisa y desvincula Bing con la clave del servidor sin alterar Google", async ({
  page,
  baseURL,
}) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await openProperty(page, baseURL!)
  await button("Añadir y revisar (1)").click()
  await expect(page.getByText(/^Última revisión /)).toBeVisible()
  const invalidKey = "b".repeat(32)
  for (const action of ["bing-connect", "bing-disconnect"]) {
    const rejected = await page.request.post("/api/" + action, {
      headers: { origin: baseURL! },
      data: { siteId: 1, apiKey: invalidKey },
    })
    expect(rejected.status()).toBe(404)
    const body = await rejected.text()
    expect(body).not.toContain(invalidKey)
    expect(body).not.toContain(bingKey)
  }

  const properties = bingResponse(page, "properties")
  await button("Configuración").click()
  expect(await properties).toEqual({ siteId: 1 })
  await expect(page.getByLabel("Clave API de Bing")).toHaveCount(0)
  await expect(button("Conectar Bing")).toHaveCount(0)
  await expect(button("Desconectar Bing")).toHaveCount(0)
  expect(await page.content()).not.toContain(bingKey)
  await expect(button("Vincular propiedad")).toBeEnabled()
  await expect(page.getByRole("combobox", { name: "Propiedad de Bing" })).toContainText(
    "https://example.org/ · 1 URL",
  )
  const link = bingResponse(page, "link")
  await button("Vincular propiedad").click()
  expect(await link).toEqual({ property: "https://example.org/", siteId: 1 })
  await button("Resumen").click()
  const inspected = bingResponse(page, "inspect")
  await button("Revisar en Bing").click()
  expect(await inspected).toMatchObject({ siteId: 1 })
  await expect(page.getByText("17", { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 375, height: 795 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await button("URLs").click()
  const detail = button("Ver detalle de https://example.org/guia")
  const row = page.getByRole("row").filter({ has: detail })
  await expect(row).toContainText("Rastreada")
  await button("Posición en Bing").click()
  await expect(button("Posición en Bing")).toHaveAttribute("aria-pressed", "true")
  await expect(row).toContainText(/Pos\. 6[.,]5/)
  await expect(row).toContainText("Indexada")
  await detail.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(/posición media.*6[,.]5/is)
  const review = bingResponse(page, "inspect")
  await dialog.getByRole("button", { name: "Revisar en Bing" }).click()
  expect(await review).toMatchObject({ siteId: 1, pageId: 1 })
  await dialog.getByText("Historial de Bing").click()
  await expect(dialog.getByText("Rastreada", { exact: true })).toHaveCount(3)
  await dialog.getByText("Historial de Bing").click()
  await expect(dialog).toContainText("URL en Google")
  await expect(dialog.getByText("Posición media", { exact: true })).toBeInViewport()
  await page.setViewportSize({ width: 1280, height: 920 })
  await page.keyboard.press("Escape")
  await expect(page.getByRole("columnheader", { name: "Bing", exact: true })).toBeVisible()
  await expect(row).toContainText("Rastreada")

  await button("Configuración").click()
  await button("Desvincular propiedad").click()
  const unlink = bingResponse(page, "unlink")
  await page.getByRole("alertdialog").getByRole("button", { name: "Desvincular" }).click()
  expect(await unlink).toEqual({ siteId: 1 })
  await expect(button("Vincular propiedad")).toBeEnabled()
  await page.reload()
  await button("URLs").click()
  await expect(row).toContainText("Indexada")
  expect((await db.query("SELECT status FROM inspections")).rows).toEqual([{ status: "indexed" }])
})

test("la guía de Yandex prepara el enlace OAuth sin pedir el token en el panel", async ({
  page,
  baseURL,
}) => {
  await page.route("**/api/summary", async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    await route.fulfill({ response, json: { ...data, yandex: { configured: false, site: null } } })
  })
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await page.getByRole("button", { name: "Añadir al monitor (1)" }).click()
  await page.setViewportSize({ width: 360, height: 790 })
  await page.getByRole("button", { name: "Configurar Yandex" }).click()
  const guide = page.getByText("Cómo obtener el token de Yandex")
  await expect(guide).toBeInViewport()
  await guide.click()
  await expect(page.getByRole("link", { name: "Yandex OAuth", exact: true })).toHaveAttribute(
    "href",
    "https://oauth.yandex.com/client/new/api",
  )
  const id = page.getByRole("textbox", { name: "Client ID público de Yandex" })
  await id.fill("id&redirect_uri=otro")
  await expect(page.getByRole("button", { name: "Autorizar en Yandex" })).toBeDisabled()
  await id.fill("b".repeat(32))
  const link = page.getByRole("link", { name: "Autorizar en Yandex" })
  const auth = new URL((await link.getAttribute("href"))!)
  expect(auth.origin + auth.pathname).toBe("https://oauth.yandex.com/authorize")
  expect(auth.searchParams.get("client_id")).toBe("b".repeat(32))
  expect(auth.searchParams.get("response_type")).toBe("token")
  expect(auth.searchParams.get("redirect_uri")).toBe("https://oauth.yandex.com/verification_code")
  await expect(page.getByRole("textbox", { name: /token/i })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test("vincula Yandex, sincroniza todas las URLs y desvincula sin exponer el token", async ({
  page,
  baseURL,
}) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const property = "https://example.org/"
  const summary = async () => {
    const response = await page.request.post("/api/summary", {
      headers: { origin: baseURL! },
      data: { siteId: 1 },
    })
    expect(response.status()).toBe(200)
    expect(await response.text()).not.toContain(yandexToken)
    return (await response.json()).yandex
  }
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /example\.org\/otra/ }).check()
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await button("Añadir al monitor (2)").click()
  await expect(button("Revisar pendientes")).toBeEnabled()
  const properties = engineResponse(page, "yandex-properties")
  await button("Configuración").click()
  expect(await properties).toEqual({ siteId: 1 })
  await expect(page.getByRole("combobox", { name: "Propiedad de Yandex", exact: true })).toContainText(
    property,
  )
  expect(await page.content()).not.toContain(yandexToken)
  const link = engineResponse(page, "yandex-link")
  await button("Vincular Yandex").click()
  expect(await link).toEqual({ siteId: 1, property })
  await expect(button("Desvincular Yandex")).toBeVisible()
  await db.query(`UPDATE engine_sites SET index_stats='{"awaitingData":true}' WHERE engine='yandex'`)
  await button("Resumen").click()
  await page.reload()
  const waiting = page.getByRole("status").filter({ hasText: "Yandex está preparando" })
  await expect(waiting).toContainText("La propiedad ya está verificada")
  await expect(page.getByText("Informe en preparación", { exact: true })).toBeVisible()
  await expect(page.getByText("2 pendientes", { exact: true })).toBeVisible()
  const inspect = engineResponse(page, "yandex-inspect")
  await button("Revisar en Yandex").click()
  expect(await inspect).toEqual({ siteId: 1 })
  await expect(waiting).toHaveCount(0)
  await expect(page.getByText("En la búsqueda de Yandex").first()).toBeVisible()
  expect(await summary()).toMatchObject({
    configured: true,
    site: { property, eligible: 2, indexed: 1, excluded: 1, unknown: 0, pending: 0 },
  })
  await button("URLs").click()
  await expect(page.getByRole("columnheader", { name: "Yandex", exact: true })).toBeVisible()
  const filter = page.getByRole("combobox", { name: "Filtrar por estado de Yandex" })
  await filter.click()
  await page.getByRole("option", { name: "Yandex · Sin indexar", exact: true }).click()
  const details = button("Ver detalle de https://example.org/otra")
  await expect(details).toBeVisible()
  await expect(button("Ver detalle de https://example.org/guia")).toHaveCount(0)
  await page.setViewportSize({ width: 375, height: 800 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await expect(page.getByRole("row").filter({ has: details })).toContainText("Yandex · Sin indexar")
  await details.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("URL bloqueada por robots.txt")
  await dialog.getByText("Historial de Yandex").click()
  await expect(dialog.getByText("URL bloqueada por robots.txt", { exact: true })).toHaveCount(2)
  await page.keyboard.press("Escape")
  await button("Limpiar filtros").click()
  await expect(button("Ver detalle de https://example.org/guia")).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 920 })
  expect(await page.content()).not.toContain(yandexToken)
  await button("Configuración").click()
  await button("Desvincular Yandex").click()
  const unlink = engineResponse(page, "yandex-unlink")
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: /Desvincular/ })
    .click()
  expect(await unlink).toEqual({ siteId: 1 })
  await expect(button("Vincular Yandex")).toBeEnabled()
  expect(await summary()).toMatchObject({ configured: true, site: null })
  expect((await db.query("SELECT status FROM pages")).rows).toEqual([
    { status: "pending" },
    { status: "pending" },
  ])
})

test("el cron comparte el horario y conserva la cuota y el historial de cada motor", async ({
  page,
  baseURL,
}) => {
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await page.getByRole("button", { name: "Añadir al monitor (1)" }).click()
  await expect(page.getByRole("button", { name: "Revisar pendientes" })).toBeEnabled()
  async function post(action: string, data: Record<string, unknown>) {
    const response = await page.request.post("/api/" + action, {
      headers: { origin: baseURL! },
      data: { ...data, siteId: 1 },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const headers = { authorization: "Bearer " + process.env.INDEXA_E2E_CRON }
  const property = "https://example.org/"
  expect(await post("bing-properties", {})).toEqual({
    properties: [{ property, eligible: 1, inUse: false }],
  })
  await post("bing-link", { property })
  expect(await post("yandex-properties", {})).toMatchObject({
    properties: [{ property, eligible: 1, inUse: false }],
  })
  await post("yandex-link", { property })
  await post("schedule", { enabled: false })
  const run = async (checked: number) => {
    const result = await page.request.get("/api/cron", { headers })
    expect(result.status()).toBe(200)
    expect(await result.text()).not.toContain(yandexToken)
    expect(await result.json()).toMatchObject({
      checked,
      errors: 0,
      bing: { checked, errors: 0 },
      yandex: { checked, errors: 0, changes: 0, remaining: 0 },
    })
  }
  await run(0)
  await post("schedule", { enabled: true })
  await run(1)
  await run(0)
  const summary = await post("summary", {})
  expect(JSON.stringify(summary)).not.toContain(bingKey)
  expect(JSON.stringify(summary)).not.toContain(yandexToken)
  expect(summary).toMatchObject({
    used: 1,
    counts: { indexed: 1 },
    bing: { site: { eligible: 1, crawled: 1, used: 1, index: { inIndex: 17 } } },
    yandex: { configured: true, site: { property, eligible: 1, indexed: 1, pending: 0 } },
  })
  await page.reload()
  await expect(page.getByRole("columnheader", { name: "Bing", exact: true })).toBeVisible()
  await expect(page.getByRole("columnheader", { name: "Yandex", exact: true })).toBeVisible()
  await page.setViewportSize({ width: 360, height: 790 })
  const row = page.getByRole("row").filter({ hasText: "guia" })
  await expect(row).toContainText("Bing · Rastreada")
  await expect(row).toContainText("Yandex · Indexada")
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await post("disconnect", {})
  expect((await page.request.get("/api/cron", { headers })).status()).toBe(503)
  const history = await db.query(`
    SELECT s.engine, i.status FROM engine_inspections i
    JOIN engine_pages p ON p.id = i.page_id
    JOIN engine_sites s ON s.id = p.site_id
    ORDER BY s.engine
  `)
  expect(history.rows).toEqual([
    { engine: "bing", status: "unknown" },
    { engine: "yandex", status: "indexed" },
  ])
  expect((await db.query("SELECT status FROM inspections")).rows).toEqual([{ status: "indexed" }])
})

test("si falla el resumen tras importar, se puede actualizar el panel sin repetir la importación", async ({
  page,
  baseURL,
}) => {
  await openProperty(page, baseURL!)
  let writes = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/import") writes++
  })
  await page.route("**/api/summary", (route) => route.abort("failed"), { times: 1 })
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  const add = page.getByRole("button", { name: "Añadir al monitor (1)" })
  await add.click()
  const refresh = page.getByRole("button", { name: "Actualizar panel" })
  await expect(refresh).toBeVisible()
  await expect(add).toBeEnabled()
  await refresh.click()
  await expect(page.getByRole("button", { name: "Revisar pendientes" })).toBeEnabled()
  await expect(page.getByRole("row").filter({ hasText: "/guia" })).toContainText("Pendiente")
  expect(writes).toBe(1)
  expect((await db.query("SELECT 1 FROM usage_log")).rowCount).toBe(0)
})

test("el cron revisa las pendientes tras cerrar sesión y evita repetirlas el mismo día", async ({
  page,
  request,
  baseURL,
}) => {
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await page.getByRole("button", { name: "Añadir al monitor (1)" }).click()
  await page.getByRole("button", { name: "Cerrar sesión" }).click()
  await expect(page.getByRole("button", { name: "Continuar con Google" })).toBeVisible()
  expect((await request.get("/api/cron")).status()).toBe(401)
  const headers = { authorization: "Bearer " + process.env.INDEXA_E2E_CRON }
  for (const checked of [1, 0]) {
    const result = await request.get("/api/cron", { headers })
    expect(result.status()).toBe(200)
    expect(await result.json()).toEqual({ checked, errors: 0, changes: 0, remaining: 0 })
  }
  expect((await db.query("SELECT status FROM inspections")).rows).toEqual([{ status: "indexed" }])
})

test("si Google rechaza la inspección se puede renovar el acceso en la misma propiedad", async ({
  page,
  baseURL,
}) => {
  await openProperty(page, baseURL!)
  // La segunda página simula una revocación que también impide refrescar el token.
  await page.getByRole("checkbox", { name: /example\.org\/otra/ }).check()
  await page.getByRole("checkbox", { name: /example\.org\/guia/ }).uncheck()
  await page.getByRole("button", { name: "Añadir y revisar (1)" }).click()
  const renew = page.getByRole("dialog").getByRole("button", { name: "Continuar con Google" })
  await renew.click()
  await expect(page.getByText("Google conectado", { exact: true })).toBeVisible()
  await expect(page).toHaveURL(baseURL + "/?site=1")
  await expect(page.getByRole("button", { name: "Revisar pendientes" })).toBeEnabled()
  expect((await db.query("SELECT status FROM pages")).rows).toEqual([{ status: "pending" }])
  expect((await db.query("SELECT 1 FROM inspections")).rowCount).toBe(0)
  await page.getByRole("button", { name: "Revisar pendientes" }).click()
  await expect(page.getByRole("row").filter({ hasText: "/otra" })).toContainText("Indexada")
  await expect(page.getByText("Revisión pendiente", { exact: true })).toHaveCount(0)
})

test("Brave muestra solo las URLs en seguimiento y consulta únicamente al enviar el formulario", async ({
  page,
  baseURL,
}) => {
  const token = "test-brave-server-token"
  let checks = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/brave-check") checks++
  })
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  const summary = page.waitForResponse("**/api/summary")
  await page.getByRole("button", { name: "Añadir al monitor (1)" }).click()
  expect(await (await summary).text()).not.toContain(token)
  const region = page.getByRole("region", { name: "Brave Search" })
  const query = region.getByRole("textbox", { name: "Frase para buscar en Brave" })
  const submit = region.getByRole("button", { name: "Buscar · 1 consulta" })
  await expect(submit).toBeDisabled()
  await query.fill("guía de ejemplo")
  expect(checks).toBe(0)
  const response = page.waitForResponse("**/api/brave-check")
  await submit.click()
  const result = await response
  expect(result.status()).toBe(200)
  expect(result.request().method()).toBe("POST")
  expect(result.request().postDataJSON()).toEqual({ siteId: 1, query: "guía de ejemplo" })
  expect(JSON.stringify(await result.request().allHeaders())).not.toContain(token)
  expect(await result.json()).toEqual({
    examined: 3,
    matches: [{ position: 3, url: "https://example.org/guia" }],
  })
  await expect(region.getByRole("listitem")).toContainText("#3")
  await expect(region.getByRole("listitem")).toContainText("https://example.org/guia")
  await expect(region.getByRole("status")).toContainText("Resultados web revisados: 3")
  expect(checks).toBe(1)

  await query.fill("otra búsqueda")
  await expect(region.getByRole("listitem")).toHaveCount(0)
  await query.press("Enter")
  await expect(region.getByRole("status")).toContainText("Ninguna de tus URLs apareció")
  await expect(region.getByRole("status")).toContainText("no significa que Brave la haya excluido")
  expect(checks).toBe(2)

  await query.fill("límite")
  const failure = page.waitForResponse("**/api/brave-check")
  await submit.click()
  expect(await (await failure).text()).not.toContain(token)
  await expect(region.getByRole("alert")).toContainText("Brave Search ha limitado las consultas")
  await expect(submit).toBeEnabled()
  await page.getByRole("button", { name: "URLs", exact: true }).click()
  await page.getByRole("button", { name: "Resumen", exact: true }).click()
  await expect(query).toHaveValue("")
  await expect(region.getByRole("alert")).toHaveCount(0)
  expect(await page.content()).not.toContain(token)
  await expect(page).toHaveURL(baseURL + "/?site=1")
  expect(checks).toBe(3)
  expect((await db.query("SELECT status FROM pages")).rows).toEqual([{ status: "pending" }])
  expect((await db.query("SELECT 1 FROM usage_log")).rowCount).toBe(0)
})

test("sin clave de Brave ofrece la búsqueda pública y configuración privada", async ({ page, baseURL }) => {
  await page.route("**/api/summary", async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    await route.fulfill({ response, json: { ...data, brave: { state: "missing", expiresAt: null } } })
  })
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await page.getByRole("button", { name: "Añadir al monitor (1)" }).click()
  await page.setViewportSize({ width: 360, height: 790 })
  const region = page.getByRole("region", { name: "Brave Search" })
  await expect(region.getByRole("link", { name: "Buscar en Brave" })).toHaveAttribute(
    "href",
    "https://search.brave.com/search?q=site%3Aexample.org",
  )
  await expect(region.getByRole("textbox")).toHaveCount(0)
  await region.getByRole("button", { name: "Configurar Brave" }).click()
  const settings = page.locator("#brave-settings")
  await expect(settings).toBeInViewport()
  await expect(settings).toContainText("BRAVE_SEARCH_API_KEY")
  await expect(settings.getByRole("link", { name: "Brave Search API" })).toHaveAttribute(
    "href",
    "https://api-dashboard.search.brave.com/",
  )
  await expect(settings.locator("input")).toHaveCount(0)
})

test("IndexNow crea la referencia, notifica un cambio por cron y permite pausar en móvil", async ({
  page,
  baseURL,
}) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const confirm = (name: string) => page.getByRole("alertdialog").getByRole("button", { name, exact: true })
  const region = page.getByRole("region", { name: "IndexNow" })
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await button("Añadir al monitor (1)").click()
  await button("Configurar IndexNow").click()
  await expect(page.locator("#indexnow-settings")).toBeInViewport()
  await button("Activar IndexNow").click()
  await confirm("Cancelar").click()
  expect((await db.query("SELECT 1 FROM engine_sites")).rowCount).toBe(0)
  await button("Activar IndexNow").click()
  const enable = engineResponse(page, "indexnow-enable")
  await confirm("Activar").click()
  expect(await enable).toEqual({ siteId: 1 })
  await expect(button("Pausar IndexNow")).toBeEnabled()
  await button("Resumen").click()
  await expect(region).toContainText("1 URL")
  await expect(region).toContainText("Aún no se han enviado")
  const cron = async () => {
    const response = await page.request.get("/api/cron", {
      headers: { authorization: "Bearer " + process.env.INDEXA_E2E_CRON },
    })
    expect(response.status()).toBe(200)
    expect(await response.text()).not.toContain("test-indexnow-proof")
    return (await response.json()).indexNow
  }
  expect(await cron()).toBeUndefined()
  await db.query(`UPDATE engine_sites SET stats_attempted_at=now()-interval '1 day',
    index_stats=jsonb_set(index_stats, ARRAY['hashes','https://example.org/guia'], '"anterior"')
    WHERE engine='indexnow'`)
  expect(await cron()).toEqual({ checked: 1, baseline: false, skipped: 0, sent: 1, receipt: 202 })
  expect(await cron()).toBeUndefined()
  await page.reload()
  await expect(region).toContainText("clave pendiente de validación")
  const result = page.waitForResponse("**/api/indexnow-check")
  const summary = page.waitForResponse("**/api/summary")
  await button("Comprobar y avisar").click()
  expect(await (await result).json()).toEqual({
    checked: 1,
    baseline: false,
    skipped: 0,
    sent: 0,
    receipt: null,
  })
  expect(await (await summary).text()).not.toMatch(/test-indexnow-proof|"hashes"|test-brave-server-token/)
  await expect(button("Comprobar y avisar")).toBeEnabled()
  await page.setViewportSize({ width: 360, height: 790 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await button("Configurar IndexNow").click()
  await button("Pausar IndexNow").click()
  const pause = engineResponse(page, "indexnow-disable")
  await confirm("Pausar").click()
  expect(await pause).toEqual({ siteId: 1 })
  await expect(button("Activar IndexNow")).toBeEnabled()
  expect((await db.query("SELECT linked FROM engine_sites WHERE engine='indexnow'")).rows).toEqual([
    { linked: false },
  ])
  expect((await db.query("SELECT 1 FROM engine_pages")).rowCount).toBe(0)
  expect(await page.content()).not.toContain("test-indexnow-proof")
})

test("Brave cierra las consultas al vencer el plazo aunque el panel siga abierto", async ({
  page,
  baseURL,
}) => {
  const expiresAt = "2030-04-15T18:09:00.000Z"
  let calls = 0
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/brave-check") calls++
  })
  await page.route("**/api/summary", async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    expect(data.brave).toEqual({ state: "active", expiresAt: null })
    expect(data.braveConfigured).toBe(true)
    await route.fulfill({ response, json: { ...data, brave: { state: "active", expiresAt } } })
  })
  await page.clock.install({ time: new Date("2030-04-15T18:08:00.000Z") })
  await openProperty(page, baseURL!)
  await page.getByRole("checkbox", { name: /Revisar al añadir/ }).uncheck()
  await page.getByRole("button", { name: "Añadir al monitor (1)" }).click()
  const region = page.getByRole("region", { name: "Brave Search" })
  await expect(region.getByRole("textbox")).toBeVisible()
  await expect(region).toContainText("Consultas de Indexa hasta el")
  await expect(region).toContainText("13:09")
  await expect(region.locator("time")).toHaveAttribute("datetime", expiresAt)
  await region.getByRole("textbox").fill("una consulta sin enviar")
  await page.clock.fastForward(61_000)
  await expect(region).toContainText("Las consultas de Indexa terminaron")
  await expect(region.getByRole("textbox")).toHaveCount(0)
  await expect(region.getByRole("link", { name: "Buscar en Brave" })).toBeVisible()
  await region.getByRole("button", { name: "Configurar Brave" }).click()
  const settings = page.locator("#brave-settings")
  await expect(settings).toContainText("Periodo finalizado")
  await expect(settings.getByRole("link", { name: "Límites de Brave" })).toHaveAttribute(
    "href",
    "https://api-dashboard.search.brave.com/app/subscriptions/usage-limits",
  )
  expect(calls).toBe(0)
})
