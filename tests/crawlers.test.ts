import assert from "node:assert/strict"
import { createHmac, randomUUID } from "node:crypto"
import test from "node:test"
import { ingestCrawl } from "../server/crawlers.ts"
import { crawlerBots, detectCrawler } from "../shared/crawlers.ts"

const host = "example.org"
const secret = randomUUID()
const noDb = () => assert.fail("Una petición rechazada no debe abrir la base de datos")

function configure(t: test.TestContext) {
  const env = process.env
  t.after(() => {
    process.env = env
  })
  process.env = { ...env, CRAWLER_HOST: host, CRAWLER_SECRET: secret }
}

function signed(body: string) {
  return new Request("https://indexa.example.org/api/crawlers", {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "X-Crawler-Signature": createHmac("sha256", secret).update(body).digest("hex"),
    },
  })
}

test("identifica solo nombres declarados completos y descarta la cadena del agente", () => {
  for (const name of crawlerBots) {
    assert.equal(
      detectCrawler("Mozilla/5.0 (compatible; " + name.toLowerCase() + "/2.1; +https://example.org)"),
      name,
    )
    assert.equal(detectCrawler(name + "-falso/1"), null)
  }
  assert.equal(detectCrawler("Navegador/1.0 https://example.org/Googlebot"), null)
  assert.equal(detectCrawler("NoGPTBot"), null)
  assert.equal(detectCrawler(""), null)
})

test("desactiva el receptor si el secreto es corto, compartido o el dominio no es válido", async (t) => {
  configure(t)
  process.env.CRAWLER_SECRET = "a".repeat(31)
  assert.equal(await ingestCrawl(signed("{}"), noDb), 404)
  process.env.CRAWLER_SECRET = secret
  process.env.APP_SECRET = secret
  assert.equal(await ingestCrawl(signed("{}"), noDb), 404)
  delete process.env.APP_SECRET
  for (const value of [
    "",
    "https://example.org",
    "localhost",
    "127.0.0.1",
    "example.org:443",
    "foo@example.org",
    "example.org/",
  ]) {
    process.env.CRAWLER_HOST = value
    assert.equal(await ingestCrawl(signed("{}"), noDb), 404)
  }
})

test("valida la firma de los bytes originales y limita el cuerpo incluso sin Content-Length", async (t) => {
  configure(t)
  for (const sig of [
    "",
    "0".repeat(63),
    "g".repeat(64),
    "00".repeat(32),
    createHmac("sha256", secret).update("{}").digest("hex"),
  ]) {
    const request = signed("{ }")
    request.headers.set("X-Crawler-Signature", sig)
    assert.equal(await ingestCrawl(request, noDb), 401)
  }
  const large = signed("{}")
  large.headers.set("content-length", "4097")
  assert.equal(await ingestCrawl(large, noDb), 413)
  assert.equal(await ingestCrawl(signed("ü".repeat(2049)), noDb), 413)
  assert.equal(await ingestCrawl(signed("ü".repeat(2048)), noDb), 400)
  const bad = signed("{}")
  bad.headers.set("Content-Type", "text/plain")
  assert.equal(await ingestCrawl(bad, noDb), 415)
  assert.equal(await ingestCrawl(signed("{"), noDb), 400)
})

test("rechaza fechas fuera de tolerancia, datos personales, rutas no canónicas y otros hosts", async (t) => {
  configure(t)
  const timestamp = Math.floor(Date.now() / 1000)
  const send = (fields: object) =>
    ingestCrawl(signed(JSON.stringify({ host, timestamp, path: "/ruta", bot: "Googlebot", ...fields })), noDb)
  for (const delta of [-121, 122]) assert.equal(await send({ timestamp: timestamp + delta }), 401)
  for (const fields of [
    { timestamp: String(timestamp) },
    { timestamp: timestamp + 0.5 },
    { ip: "127.0.0.1" },
    { userAgent: "Googlebot" },
    { host: "www.example.org" },
    { bot: "Googlebot/2.1" },
    { bot: "Desconocido" },
  ])
    assert.equal(await send(fields), 400)
  for (const path of [
    "",
    "ruta",
    "//example.org/a",
    "/ruta?",
    "/ruta#",
    "/ruta?token=dato",
    "/a/../b",
    "/a/%2E/b",
    "/a\\b",
    "/a%0Ab",
    "/a%3Fclave",
    "/a%2Fb",
    "/%ZZ",
    "/a b",
    "/" + "a".repeat(2048),
  ])
    assert.equal(await send({ path }), 400)
})
