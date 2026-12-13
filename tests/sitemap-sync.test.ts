import assert from "node:assert/strict"
import dns from "node:dns/promises"
import test from "node:test"
import { Pool } from "pg"
import { readSitemap } from "../server/sitemap.ts"
import { enableSitemapSync } from "../server/sitemap-sync.ts"

test("valida protocolo, credenciales, puerto y prefijo del sitemap antes de guardar nada", async (t) => {
  const db = new Pool()
  t.after(() => db.end())
  const queries = t.mock.method(db, "query", () => assert.fail("No debe guardar esta dirección"))
  const site = { id: 1, property: "https://example.org/blog/", enabled: true, lastError: null }
  for (const input of [
    undefined,
    false,
    "",
    [],
    "https://example.org/sitemap.xml",
    "https://example.org/blog/../a",
    "https://example.org/blog2/",
    "https://user:pass@example.org/blog/",
    "https://example.org:8443/blog/",
    "http://example.org/blog/",
    "https://example.org.evil.test/blog/",
    site.property + "x".repeat(2048),
  ]) {
    await assert.rejects(enableSitemapSync(db, site, input), /URL HTTPS/)
  }
  const domain = { ...site, property: "sc-domain:example.org" }
  for (const input of ["http://example.org/", "https://example.org:8443/", "https://notexample.org/"])
    await assert.rejects(enableSitemapSync(db, domain, input), /URL HTTPS/)
  assert.equal(queries.mock.callCount(), 0)
})

test("el plazo compartido interrumpe la resolución del sitemap en curso y las siguientes", async (t) => {
  const lookup = t.mock.method(dns, "lookup", () => new Promise<never>(() => {}))
  const controller = new AbortController()
  const read = () => readSitemap("https://example.org/sitemap.xml", () => true, controller.signal)
  const active = read()
  controller.abort()
  await assert.rejects(active, /tiempo de descarga/)
  await assert.rejects(read(), /tiempo de descarga/)
  assert.equal(lookup.mock.callCount(), 1)
})
