import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import https from "node:https"
import test from "node:test"
import { Pool } from "pg"
import { runBingChecks } from "../server/bing-monitor.ts"
import { linkBing } from "../server/bing-store.ts"
import { history, importPages, listPages, siteById, summary } from "../server/database.ts"
import { googleEngine } from "../server/google.ts"
import { runChecks } from "../server/monitor.ts"
import { InputError } from "../server/security.ts"
import { runYandexChecks } from "../server/yandex-monitor.ts"
import { linkYandex, unlinkYandex, yandexProperties } from "../server/yandex-store.ts"
import { initialQuery } from "../shared/model.ts"
import { mockBingGet } from "./bing-https.mjs"

const postgres = { skip: !process.env.TEST_DATABASE_URL?.trim() }
const root = "https://example.org/"
const www = "https://www.example.org/"
const other = "https://example.net/"
const article = root + "articulo"
const excluded = root + "excluida"
const sample = root + "muestra"
const absent = root + "sin-datos"
const date = "2025-01-01T00:00:00Z"

function host(property: string, verified: boolean) {
  const { hostname } = new URL(property)
  return {
    host_id: "https:" + hostname + ":443",
    ascii_host_url: property,
    unicode_host_url: property,
    verified,
  }
}

async function fixture(t: test.TestContext) {
  const schema = "yandex_" + randomUUID().replaceAll("-", "")
  const url = new URL(process.env.TEST_DATABASE_URL!)
  url.searchParams.set("options", "-csearch_path=" + schema)
  const db = new Pool({ connectionString: url.href, connectionTimeoutMillis: 5000 })
  const previous = process.env
  t.after(async () => {
    process.env = previous
    try {
      await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE")
    } finally {
      await db.end()
    }
  })
  await db.query("CREATE SCHEMA " + schema)
  const token = randomUUID()
  process.env = {
    ...previous,
    DATABASE_URL: url.href,
    BING_WEBMASTER_API_KEY: randomUUID(),
    YANDEX_WEBMASTER_TOKEN: token,
  }
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  await db.query("INSERT INTO sites(property) VALUES ('sc-domain:example.org'),($1),($2)", [www, root])
  const site = await siteById(db, 1)
  const api = {
    awaitingData: false,
    fail: false,
    failImportant: false,
    searchable: true as boolean | null,
    beforeImportant: undefined as (() => Promise<void>) | undefined,
    requests: [] as string[],
  }
  const important = (url: string, searchable: boolean) => ({
    url,
    search_status: { searchable },
    indexing_status: { http_code: 200, access_date: date },
  })
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const endpoint = new URL(request.url)
    assert.equal(endpoint.origin, "https://api.webmaster.yandex.net")
    assert.equal(request.method, "GET")
    assert.ok(!request.url.includes(token))
    if (request.headers.get("authorization") !== "OAuth " + token) return Response.json({}, { status: 401 })
    const path = decodeURIComponent(endpoint.pathname).replace(/\/$/, "")
    if (path === "/v4/user") return Response.json({ user_id: 42 })
    if (path === "/v4/user/42/hosts")
      return Response.json({ hosts: [host(root, true), host(www, false), host(other, true)] })
    const prefix = "/v4/user/42/hosts/" + host(root, true).host_id + "/"
    assert.ok(path.startsWith(prefix))
    const report = path.slice(prefix.length)
    api.requests.push(report)
    if (api.awaitingData)
      return Response.json({ error_code: "HOST_NOT_LOADED", error_message: token }, { status: 404 })
    if (api.fail) return Response.json({ error_message: token }, { status: 503 })
    switch (report) {
      case "summary":
        return Response.json({ searchable_pages_count: 75, excluded_pages_count: 12 })
      case "important-urls":
        await api.beforeImportant?.()
        if (api.failImportant) return Response.json({ error_message: token }, { status: 503 })
        return Response.json({
          urls: [
            ...(api.searchable === null ? [] : [important(article, api.searchable)]),
            important(excluded, false),
          ],
        })
      case "search-urls/in-search/samples":
        return Response.json({
          samples: [sample, root + "fuera-del-inventario"].map((url) => ({
            url,
            last_access: date,
            title: "Título",
          })),
          count: 2,
        })
      default:
        throw new Error("Informe inesperado de Yandex")
    }
  })
  return { db, site, token, api }
}

test("Yandex requiere el token privado y un origen verificado compatible y libre", postgres, async (t) => {
  const { db, site, token } = await fixture(t)
  process.env.YANDEX_WEBMASTER_TOKEN = "  "
  assert.equal((await summary(db, site.id)).yandex.configured, false)
  await assert.rejects(yandexProperties(db, site), InputError)
  await assert.rejects(linkYandex(db, site, root), InputError)
  await assert.rejects(runYandexChecks(db, { siteId: site.id }), InputError)
  process.env.YANDEX_WEBMASTER_TOKEN = " " + token + " "
  assert.equal(await runYandexChecks(db, { automatic: true }), null)
  await importPages(db, site, [
    article,
    www,
    "http://example.org/",
    "https://example.org:444/",
    "https://blog.example.org/",
  ])
  const choices = await yandexProperties(db, site)
  assert.deepEqual(choices.properties, [{ property: root, eligible: 1, inUse: false }])
  for (const invalid of [www, other]) await assert.rejects(linkYandex(db, site, invalid), InputError)
  const sibling = await siteById(db, 2)
  assert.deepEqual((await yandexProperties(db, sibling)).properties, [])
  await assert.rejects(linkYandex(db, sibling, root), InputError)
  await linkYandex(db, site, root)
  const nested = await siteById(db, 3)
  assert.equal((await yandexProperties(db, nested)).properties[0].inUse, true)
  await assert.rejects(linkYandex(db, nested, root), InputError)
  const current = await summary(db, site.id)
  assert.equal(current.yandex.configured, true)
  assert.equal(current.yandex.site?.property, root)
  assert.equal(current.yandex.site?.eligible, 1)
  assert.ok(!JSON.stringify({ current, choices }).includes(token))
  delete process.env.YANDEX_WEBMASTER_TOKEN
  assert.equal(await runYandexChecks(db, { automatic: true }), null)
  assert.deepEqual((await summary(db, site.id)).yandex, { configured: false, site: current.yandex.site })
})

test("Yandex espera los informes sin inventar veredictos ni borrar el historial", postgres, async (t) => {
  const { db, site, api } = await fixture(t)
  const siteId = site.id
  const current = async () => (await summary(db, siteId)).yandex.site
  const inspect = () => runYandexChecks(db, { siteId })
  await importPages(db, site, [article])
  await linkYandex(db, site, root)
  api.awaitingData = true
  assert.deepEqual(await runYandexChecks(db, { automatic: true }), {
    checked: 0,
    changes: 0,
    remaining: 1,
    errors: 0,
    awaitingData: true,
  })
  await runYandexChecks(db, { automatic: true })
  assert.deepEqual(api.requests, ["important-urls"])
  const waiting = await current()
  assert.ok(waiting?.awaitingData)
  assert.equal(waiting.lastError, null)
  assert.equal(waiting.statsError, null)
  assert.equal(waiting.lastCheck, null)
  assert.equal(waiting.pending, 1)
  assert.deepEqual((await history(db, siteId, 1)).yandexEntries, [])

  api.awaitingData = false
  assert.equal((await inspect())?.checked, 1)
  const ready = await current()
  assert.equal(ready?.awaitingData, false)
  assert.equal(ready.indexed, 1)
  const entries = (await history(db, siteId, 1)).yandexEntries
  assert.equal(entries.length, 1)
  api.awaitingData = true
  await inspect()
  assert.deepEqual(await current(), { ...ready, awaitingData: true })
  assert.deepEqual((await history(db, siteId, 1)).yandexEntries, entries)

  api.awaitingData = false
  api.fail = true
  assert.equal((await inspect())?.errors, 1)
  assert.equal((await current())?.awaitingData, false)
  assert.ok((await current())?.lastError)
})

test("Yandex revisa en bloque una vez al día y recupera el historial al revincular", postgres, async (t) => {
  const { db, site, api } = await fixture(t)
  const siteId = site.id
  await importPages(db, site, [article, excluded])
  await linkYandex(db, site, root)
  await importPages(db, site, [sample, absent, www])
  assert.equal((await summary(db, siteId)).yandex.site?.pending, 4)
  const automatic = () => runYandexChecks(db, { automatic: true })
  await db.query("UPDATE sites SET enabled=false WHERE id=$1", [siteId])
  await automatic()
  assert.deepEqual(api.requests, [])
  await db.query("UPDATE sites SET enabled=true WHERE id=$1", [siteId])
  assert.equal((await automatic())?.checked, 4)
  await automatic()
  assert.deepEqual(api.requests.sort(), ["important-urls", "search-urls/in-search/samples", "summary"])
  const current = (await summary(db, siteId)).yandex.site
  assert.ok(current?.lastCheck)
  assert.deepEqual(current.totals, { searchable: 75, excluded: 12 })
  assert.deepEqual(
    [current.eligible, current.pending, current.indexed, current.excluded, current.unknown],
    [4, 0, 2, 1, 1],
  )
  const { rows, count } = await listPages(db, siteId, initialQuery)
  assert.equal(count, 5)
  const page = (url: string) => rows.find((p) => p.url === url)!
  assert.equal(page(article).yandex?.status, "indexed")
  assert.equal(page(sample).yandex?.status, "indexed")
  assert.equal(page(excluded).yandex?.status, "excluded")
  assert.equal(page(absent).yandex?.status, "unknown")
  assert.equal(page(www).yandex, null)
  for (const [yandexStatus, expected] of [
    ["indexed", [article, sample]],
    ["excluded", [excluded]],
    ["unknown", [absent]],
    ["pending", []],
    ["outside", [www]],
  ] as const) {
    const result = await listPages(db, siteId, { ...initialQuery, yandexStatus, status: "pending" })
    assert.equal(result.count, expected.length)
    assert.deepEqual(result.rows.map((row) => row.url).sort(), [...expected].sort())
  }
  const limited = await listPages(db, siteId, { ...initialQuery, yandexStatus: "indexed", limit: 1 })
  assert.equal(limited.count, 2)
  assert.equal(limited.rows.length, 1)
  const read = () => history(db, siteId, page(article).id)
  const { yandexEntries } = await read()
  assert.deepEqual(
    yandexEntries.map((e) => e.status),
    ["indexed"],
  )
  assert.ok(yandexEntries[0].coverage && yandexEntries[0].date)
  await unlinkYandex(db, site)
  assert.equal((await summary(db, siteId)).yandex.site, null)
  const detached = await read()
  assert.equal(detached.page.yandex, null)
  assert.deepEqual(detached.yandexEntries, [])
  await importPages(db, site, [root])
  await linkYandex(db, site, root)
  assert.deepEqual((await read()).yandexEntries, yandexEntries)
  assert.equal((await summary(db, siteId)).yandex.site?.pending, 1)
})

test(
  "Los informes incompletos mantienen la última respuesta y las transiciones de Yandex",
  postgres,
  async (t) => {
    const { db, site, api, token } = await fixture(t)
    const siteId = site.id
    await importPages(db, site, [article, sample])
    await linkYandex(db, site, root)
    const inspect = () => runYandexChecks(db, { siteId })
    const read = () => history(db, siteId, 1)
    assert.equal((await inspect())?.checked, 2)
    const first = await read()
    api.failImportant = true
    const partial = await inspect()
    assert.equal(partial?.checked, 1)
    assert.equal(partial?.remaining, 1)
    assert.ok(partial?.message && !partial.message.includes(token))
    const second = await read()
    assert.equal(second.page.yandex?.status, "indexed")
    assert.equal(second.page.yandex?.checkedAt, first.page.yandex?.checkedAt)
    assert.ok(second.page.yandex?.error)
    assert.deepEqual(second.yandexEntries, first.yandexEntries)
    api.failImportant = false
    api.searchable = null
    assert.equal((await inspect())?.changes, 0)
    const missing = await read()
    assert.equal(missing.page.yandex?.status, "unknown")
    assert.equal(missing.page.yandex?.error, null)
    api.searchable = false
    assert.equal((await inspect())?.changes, 1)
    assert.deepEqual(
      (await read()).yandexEntries.map((e) => e.status),
      ["excluded", "unknown", "indexed"],
    )
    assert.deepEqual((await summary(db, siteId)).changes, [])
  },
)

test(
  "Una revisión concurrente o un vínculo reemplazado no duplica ni sobrescribe los datos de Yandex",
  postgres,
  async (t) => {
    const { db, site, api } = await fixture(t)
    const siteId = site.id
    await importPages(db, site, [article])
    await linkYandex(db, site, root)
    const inspect = () => runYandexChecks(db, { siteId })
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    api.beforeImportant = () => {
      started.resolve()
      return resume.promise
    }
    const active = inspect()
    try {
      await Promise.race([
        started.promise,
        active.then(() => {
          throw new Error("Se esperaba una consulta de Yandex")
        }),
      ])
      const concurrent = await inspect()
      assert.equal(concurrent?.checked, 0)
      assert.ok(concurrent?.message)
      assert.equal((await runYandexChecks(db, { automatic: true }))?.checked, 0)
      assert.deepEqual(api.requests, ["important-urls"])
      await unlinkYandex(db, site)
      await linkYandex(db, site, root)
    } finally {
      resume.resolve()
    }
    assert.equal((await active)?.checked, 0)
    assert.equal((await summary(db, siteId)).yandex.site?.pending, 1)
    assert.deepEqual((await history(db, siteId, 1)).yandexEntries, [])
    assert.equal((await inspect())?.checked, 1)
  },
)

test(
  "Yandex conserva resultados ante fallos y separa veredictos y cuotas de Google y Bing",
  postgres,
  async (t) => {
    const { db, site, api, token } = await fixture(t)
    t.mock.method(
      https,
      "get",
      mockBingGet((request: URL) => {
        if (request.pathname.endsWith("/GetUserSites"))
          return Response.json({ d: [{ Url: root, IsVerified: true }] })
        assert.ok(request.pathname.endsWith("/GetUrlInfo"))
        return Response.json({ d: { LastCrawledDate: "2025-01-01", HttpStatus: 200 } })
      }),
    )
    const siteId = site.id
    await importPages(db, site, [article])
    await linkBing(db, site, root)
    await linkYandex(db, site, root)
    const pageId = (await listPages(db, siteId, initialQuery)).rows[0].id
    const google = googleEngine({ inspect: async () => ({ verdict: "NEUTRAL", coverageState: "Excluida" }) })
    await runChecks(db, google, { siteId, urlId: pageId })
    await runBingChecks(db, { siteId, pageId })
    const before = await summary(db, siteId)
    assert.equal(before.used, 1)
    assert.equal(before.bing.site?.used, 1)
    assert.equal((await runYandexChecks(db, { siteId }))?.checked, 1)
    const previous = await history(db, siteId, pageId)
    assert.equal(previous.page.status, "excluded")
    assert.equal(previous.page.bing?.detail?.verdict, "CRAWLED")
    assert.equal(previous.page.yandex?.status, "indexed")
    assert.ok(previous.page.yandex?.checkedAt)
    assert.ok(previous.page.yandex.detail)
    api.fail = true
    const report = await runYandexChecks(db, { siteId })
    const after = await summary(db, siteId)
    assert.ok(after.yandex.site?.lastError || after.yandex.site?.statsError)
    assert.deepEqual(after.yandex.site?.totals, { searchable: 75, excluded: 12 })
    assert.deepEqual(after.bing, before.bing)
    assert.equal(after.used, before.used)
    assert.deepEqual(after.counts, before.counts)
    assert.equal(after.errors, 0)
    const latest = await history(db, siteId, pageId)
    assert.deepEqual(latest.page.yandex, { ...previous.page.yandex, error: latest.page.yandex?.error })
    assert.deepEqual(latest.page.bing, previous.page.bing)
    assert.deepEqual(latest.yandexEntries, previous.yandexEntries)
    assert.deepEqual(latest.entries, previous.entries)
    assert.deepEqual(latest.bingEntries, previous.bingEntries)
    assert.ok(!JSON.stringify({ report, after, latest }).includes(token))
  },
)
