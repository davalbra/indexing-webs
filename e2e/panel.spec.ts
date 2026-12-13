import { test, expect } from "@playwright/test"

test("sin configurar, el panel arranca sin URLs ni métricas", async ({ page }) => {
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Monitor de indexación" })).toBeVisible()
  await expect(page.getByText("Configuración inicial")).toBeVisible()
  await expect(page.getByRole("table")).toHaveCount(0)
  await expect(page.getByText("URLs monitoreadas")).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath("desktop.png") })
  await page.getByText("Conectar Neon Postgres").click()
  await expect(page.getByText("pnpm db:migrate")).toBeVisible()
  await page.getByText("Configurar el acceso a Google").click()
  await expect(page.getByText("/api/google/callback")).toBeVisible()
  await page.getByRole("button", { name: "Verificar configuración" }).click()
  await expect(page.getByText("Aún faltan variables de entorno en el servidor.")).toBeVisible()
  expect(errors).toEqual([])
})

test("la configuración se adapta a móvil y tema oscuro", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  await page.getByLabel("Cambiar tema").click()
  await expect(page.locator("html")).toHaveClass(/dark/)
  await page.screenshot({
    path: test.info().outputPath("mobile.png"),
    fullPage: true,
    animations: "disabled",
  })
  for (const width of [320, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 820 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
})

test("sin autorización no se puede iniciar el cron ni acceder a datos privados", async ({
  request,
  baseURL,
}) => {
  const cron = await request.get("/api/cron")
  expect(cron.status()).toBe(401)
  for (const action of [
    "summary",
    "properties",
    "add-site",
    "sources",
    "preview",
    "pages",
    "history",
    "inspect",
    "brave-check",
    "indexnow-enable",
    "indexnow-disable",
    "indexnow-check",
    "import",
    "schedule",
    "remove",
    "disconnect",
    "logout",
  ]) {
    const result = await request.post("/api/" + action, {
      data: { siteId: 1 },
      headers: { origin: baseURL! },
    })
    expect([401, 503]).toContain(result.status())
    expect(await result.text()).not.toMatch(/postgres:|refresh_token|encrypted_token/)
  }
})
