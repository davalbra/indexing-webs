import https from "node:https"
import { mockBingGet } from "./bing-https.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { runBingChecks } from "../server/bing-monitor.ts"
import { bingProperties, linkBing, unlinkBing } from "../server/bing-store.ts"
import { history, importPages, listPages, removePage, siteById, summary } from "../server/database.ts"
import { googleEngine } from "../server/google.ts"
import { runChecks } from "../server/monitor.ts"
import { InputError } from "../server/security.ts"
import { initialQuery } from "../shared/model.ts"

const postgres = { skip: !process.env.TEST_DATABASE_URL }
const blog = "https://example.org/blog"
const sibling = blog + "roll/"
const other = "https://example.net/"
const unverified = "https://example.org/news/"
const article = blog + "/guia"
const date = "2025-01-01"

async function fixture(t: test.TestContext, property = blog) {
  const schema = "bing_" + randomUUID().replaceAll("-", "")
  const url = new URL(process.env.TEST_DATABASE_URL!)
  url.searchParams.set("options", "-csearch_path=" + schema)
  const db = new Pool({ connectionString: url.href, connectionTimeoutMillis: 5000 })
  await db.query("CREATE SCHEMA " + schema)
  const previous = process.env
  t.after(async () => {
    process.env = previous
    try {
      await db.query("DROP SCHEMA " + schema + " CASCADE")
    } finally {
      await db.end()
    }
  })
  process.env = {
    ...previous,
    DATABASE_URL: url.href,
    APP_URL: "http://127.0.0.1:3400",
    ADMIN_EMAIL: "owner@example.org",
    APP_SECRET: randomUUID(),
    GOOGLE_CLIENT_ID: "test",
    GOOGLE_CLIENT_SECRET: randomUUID(),
  }
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  await db.query("INSERT INTO sites(property) VALUES ('sc-domain:example.org'),($1),($2)", [
    sibling,
    blog + "/guia/",
  ])
  const site = await siteById(db, 1)
  const key = randomUUID()
  process.env.BING_WEBMASTER_API_KEY = key
  const api = { alternatives: [] as string[], fail: false, throttled: false, urls: [] as string[], stats: 0 }
  const rank = (Query: string, AvgImpressionPosition: number, Date = date) => ({
    Query,
    AvgImpressionPosition,
    Date,
    Impressions: 20,
    Clicks: 2,
  })
  t.mock.method(
    https,
    "get",
    mockBingGet((request: URL) => {
      const params = request.searchParams
      if (params.get("apikey") !== key) return Response.json({}, { status: 401 })
      if (request.pathname.endsWith("/GetUserSites"))
        return Response.json({
          d: [
            { Url: property, IsVerified: true },
            ...api.alternatives.map((Url) => ({ Url, IsVerified: true })),
            { Url: other, IsVerified: true },
            { Url: unverified, IsVerified: false },
          ],
        })
      if (![property, ...api.alternatives].includes(params.get("siteUrl") ?? ""))
        return Response.json({}, { status: 403 })
      if (api.fail) return Response.json({ Message: key }, { status: 503 })
      switch (request.pathname.split("/").at(-1)) {
        case "GetUrlInfo":
          api.urls.push(params.get("url")!)
          if (api.throttled) return Response.json({ ErrorCode: 4 }, { status: 400 })
          return Response.json({ d: { LastCrawledDate: date, HttpStatus: 200 } })
        case "GetCrawlStats":
          api.stats++
          return Response.json({ d: [{ Date: date, InIndex: 42 }] })
        case "GetPageStats":
          api.stats++
          return Response.json({ d: [rank(blog, 10), rank(article, 2.5), rank(article, 30, "2024-01-01")] })
        default:
          throw new Error("Consulta inesperada")
      }
    }),
  )
  return { db, site, key, api }
}

test(
  "Bing usa solo la clave del entorno y vincula propiedades verificadas compatibles",
  postgres,
  async (t) => {
    const { db, site, key } = await fixture(t)
    assert.equal((await db.query("SELECT to_regclass('engine_connections') AS name")).rows[0].name, null)
    process.env.BING_WEBMASTER_API_KEY = "   "
    assert.equal((await summary(db, site.id)).bing.configured, false)
    await assert.rejects(bingProperties(db, site), InputError)
    await assert.rejects(linkBing(db, site, blog), InputError)
    await assert.rejects(runBingChecks(db, { siteId: site.id }), InputError)
    assert.equal(await runBingChecks(db, { automatic: true }), null)
    process.env.BING_WEBMASTER_API_KEY = randomUUID()
    await assert.rejects(bingProperties(db, site), { kind: "auth" })
    process.env.BING_WEBMASTER_API_KEY = "  " + key + "  "
    const connected = await bingProperties(db, site)
    assert.deepEqual(connected, { properties: [{ property: blog, eligible: 0, inUse: false }] })
    assert.equal(await runBingChecks(db, { automatic: true }), null)
    for (const invalid of [other, unverified]) await assert.rejects(linkBing(db, site, invalid), InputError)
    const adjacent = await siteById(db, 2)
    assert.deepEqual(await bingProperties(db, adjacent), { properties: [] })
    await assert.rejects(linkBing(db, adjacent, blog), InputError)
    const narrow = await siteById(db, 3)
    assert.deepEqual(await bingProperties(db, narrow), connected)
    await linkBing(db, narrow, blog)
    assert.equal((await bingProperties(db, site)).properties[0].inUse, true)
    await assert.rejects(linkBing(db, site, blog), InputError)
    const current = await summary(db, narrow.id)
    assert.equal(current.bing.site?.property, blog)
    assert.equal(current.bing.configured, true)
    assert.ok(!JSON.stringify({ current, connected }).includes(key))
    delete process.env.BING_WEBMASTER_API_KEY
    assert.deepEqual((await summary(db, narrow.id)).bing, { configured: false, site: current.bing.site })
    await assert.rejects(runBingChecks(db, { siteId: narrow.id }), InputError)
    assert.equal(await runBingChecks(db, { automatic: true }), null)
  },
)

test("Bing respeta la barra final del prefijo al seleccionar las URL", postgres, async (t) => {
  const prefix = blog + "/"
  const { db, site, api } = await fixture(t, prefix)
  await importPages(db, site, [blog, blog + "?p=1", prefix, article])
  const { properties } = await bingProperties(db, site)
  assert.deepEqual(properties, [{ property: prefix, eligible: 2, inUse: false }])
  await linkBing(db, site, prefix)
  assert.equal((await summary(db, site.id)).bing.site?.eligible, 2)
  assert.equal((await runBingChecks(db, { siteId: site.id }))?.checked, 2)
  assert.deepEqual(api.urls.sort(), [prefix, article])
})

test(
  "Bing sincroniza el inventario por segmento, respeta la pausa y recupera el vínculo",
  postgres,
  async (t) => {
    const { db, site, api } = await fixture(t)
    const nested = await siteById(db, 3)
    await importPages(db, site, [article, sibling])
    await importPages(db, nested, [article + "/otro"])
    await linkBing(db, site, blog)
    await importPages(db, site, [blog + "?p=1", sibling + "otro"])
    const { rows } = await listPages(db, site.id, initialQuery)
    const outside = rows.filter((p) => p.url.startsWith(sibling))
    assert.equal(outside.length, 2)
    assert.ok(outside.every((p) => p.bing === null))
    const foreign = (await listPages(db, nested.id, initialQuery)).rows[0]
    for (const { id } of [...outside, foreign])
      await assert.rejects(runBingChecks(db, { siteId: site.id, pageId: id }), InputError)

    const automatic = () => runBingChecks(db, { automatic: true })
    await db.query("UPDATE sites SET enabled=false WHERE id=$1", [site.id])
    assert.equal((await automatic())?.checked, 0)
    assert.deepEqual(api.urls, [])
    assert.equal(api.stats, 0)
    await db.query("UPDATE sites SET enabled=true WHERE id=$1", [site.id])
    assert.equal((await automatic())?.checked, 2)
    assert.equal((await automatic())?.checked, 0)
    assert.deepEqual(api.urls.sort(), [article, blog + "?p=1"].sort())
    assert.equal(api.stats, 2)

    const page = rows.find((p) => p.url === article)!
    await unlinkBing(db, site)
    assert.deepEqual((await history(db, site.id, page.id)).bingEntries, [])
    await importPages(db, site, [blog])
    await linkBing(db, site, blog)
    assert.equal((await history(db, site.id, page.id)).bingEntries.length, 1)
    assert.equal((await summary(db, site.id)).bing.site?.pending, 1)
    await removePage(db, site.id, page.id)
    const after = (await summary(db, site.id)).bing.site
    assert.equal(after?.eligible, 2)
    assert.equal(after?.used, 2)
    assert.equal((await db.query("SELECT id FROM engine_inspections")).rowCount, 1)
  },
)

test(
  "Bing separa rastreo, posición, historial y cuota de Google y conserva los datos al fallar",
  postgres,
  async (t) => {
    const { db, site, key, api } = await fixture(t)
    const siteId = site.id
    const noRank = blog + "/sin-posicion"
    await importPages(db, site, [article, blog, noRank, sibling])
    await linkBing(db, site, blog)
    const pageId = (await listPages(db, siteId, { ...initialQuery, search: article })).rows[0].id
    const google = googleEngine({ inspect: async () => ({ verdict: "NEUTRAL", coverageState: "Excluida" }) })
    await runChecks(db, google, { siteId, urlId: pageId })
    assert.equal((await runBingChecks(db, { siteId }))?.checked, 3)
    const current = await summary(db, siteId)
    assert.deepEqual(current.counts, { indexed: 0, excluded: 1, pending: 3, unknown: 0 })
    assert.equal(current.used, 1)
    assert.equal(current.bing.site?.used, 3)
    assert.equal(current.bing.site?.crawled, 3)
    assert.deepEqual(current.bing.site?.index, { date, inIndex: 42 })
    const { rows } = await listPages(db, siteId, { ...initialQuery, order: "position" })
    assert.deepEqual(
      rows.map((p) => p.url),
      [article, blog, sibling, noRank],
    )
    const previous = await history(db, siteId, pageId)
    assert.equal(previous.page.bing?.detail?.verdict, "CRAWLED")
    assert.deepEqual(previous.page.bing?.performance, { date, position: 2.5, impressions: 20, clicks: 2 })
    assert.deepEqual(
      previous.entries.map((e) => e.coverage),
      ["Excluida"],
    )
    assert.deepEqual(
      previous.bingEntries.map((e) => e.coverage),
      ["Rastreada"],
    )

    api.fail = true
    const report = await runBingChecks(db, { siteId })
    assert.equal(report?.errors, 3)
    const after = await summary(db, siteId)
    assert.equal(after.used, 1)
    assert.equal(after.errors, 0)
    assert.equal(after.bing.site?.used, 6)
    assert.ok(after.bing.site?.statsError)
    assert.deepEqual(after.bing.site?.index, current.bing.site?.index)
    const latest = await history(db, siteId, pageId)
    assert.ok(latest.page.bing?.error)
    assert.deepEqual(latest.page.bing, { ...previous.page.bing, error: latest.page.bing.error })
    assert.deepEqual(latest.bingEntries, previous.bingEntries)
    assert.deepEqual(latest.entries, previous.entries)
    assert.ok(!JSON.stringify({ report, after, latest }).includes(key))
  },
)

test(
  "al limitar Bing la cuenta se detiene el lote antes de pedir más URLs o informes",
  postgres,
  async (t) => {
    const { db, site, api } = await fixture(t)
    await importPages(db, site, [blog, article])
    await linkBing(db, site, blog)
    api.throttled = true
    const report = await runBingChecks(db, { siteId: site.id })
    assert.equal(report?.throttled, true)
    assert.equal(report?.remaining, 1)
    assert.equal(report?.errors, 1)
    assert.equal(api.urls.length, 1)
    assert.equal(api.stats, 0)
    assert.equal((await summary(db, site.id)).used, 0)
  },
)

test(
  "la vista previa prioriza el prefijo que cubre más URLs, distinguiendo www y protocolo",
  postgres,
  async (t) => {
    const { db, site, api } = await fixture(t, "https://example.org/")
    const www = "https://www.example.org/"
    api.alternatives = [www, "http://www.example.org/", www + "articulos/"]
    await importPages(db, site, [www, www + "articulos/primera", www + "precios"])
    const { properties } = await bingProperties(db, site)
    assert.deepEqual(
      properties.map((p) => [p.property, p.eligible]),
      [
        [www, 3],
        ["https://example.org/", 3],
        [www + "articulos/", 1],
        ["http://www.example.org/", 0],
      ],
    )
    await linkBing(db, site, www)
    assert.equal((await summary(db, site.id)).bing.site?.eligible, 3)
  },
)

test(
  "Bing admite www desde la raíz verificada y mantiene aislados los demás subdominios",
  postgres,
  async (t) => {
    const root = "https://example.org/"
    const { db, site, api } = await fixture(t, root)
    const url = "https://www.example.org/blog/articulo?lang=es"
    await importPages(db, site, [
      url,
      root,
      "https://admin.example.org/",
      "https://www.example.org:444/",
      "http://www.example.org/",
    ])
    const { properties } = await bingProperties(db, site)
    assert.equal(properties[0].eligible, 2)
    await linkBing(db, site, root)
    await importPages(db, site, ["https://www.example.org/precios", "https://tienda.example.org/"])
    const result = await runBingChecks(db, { siteId: site.id })
    assert.equal(result?.checked, 3)
    assert.deepEqual(api.urls.sort(), [root, url, "https://www.example.org/precios"].sort())
  },
)

test(
  "el último turno de Bing se reserva una sola vez ante dos propiedades simultáneas",
  postgres,
  async (t) => {
    const { db, site, api } = await fixture(t)
    const second = await siteById(db, 2)
    api.alternatives = [sibling]
    await importPages(db, site, [article])
    await importPages(db, second, [sibling + "otra"])
    await linkBing(db, site, blog)
    await linkBing(db, second, sibling)
    await db.query(
      "INSERT INTO engine_usage_log (site_id,amount) SELECT id,9 FROM engine_sites WHERE site_id=$1",
      [site.id],
    )
    const start = async (id: number) => {
      const pageId = (await listPages(db, id, initialQuery)).rows[0].id
      return runBingChecks(db, { siteId: id, pageId })
    }
    const results = await Promise.all([start(site.id), start(second.id)])
    assert.deepEqual(results.map((r) => r?.checked).sort(), [0, 1])
    assert.match(
      results.find((r) => r?.message)?.message ?? "",
      /10 consultas por minuto para la cuenta de Bing/,
    )
    assert.equal(api.urls.length, 1)
    assert.equal((await db.query("SELECT sum(amount)::int AS n FROM engine_usage_log")).rows[0].n, 10)
    assert.equal((await summary(db, site.id)).used, 0)
  },
)
