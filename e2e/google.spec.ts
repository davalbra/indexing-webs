import { expect, test, type Page } from "@playwright/test"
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
  for (const action of ["properties", "sources", "preview", "inspect"]) {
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
