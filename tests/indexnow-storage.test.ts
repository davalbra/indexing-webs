import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import dns from "node:dns/promises"
import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import https from "node:https"
import { Readable } from "node:stream"
import test from "node:test"
import { Pool } from "pg"
import { importPages, siteById, summary } from "../server/database.ts"
import { disableIndexNow, indexNowSummary, runIndexNow } from "../server/indexnow-monitor.ts"

const postgres = { skip: !process.env.TEST_DATABASE_URL?.trim() }
const host = "example.org"
const root = "https://" + host + "/"
const article = root + "articulo"
const added = root + "nueva"
const removed = root + "retirada"

async function fixture(t: test.TestContext) {
  const schema = "indexnow_" + randomUUID().replaceAll("-", "")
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
  const key: string = randomUUID()
  process.env = { ...previous, DATABASE_URL: url.href, INDEXNOW_HOST: host, INDEXNOW_KEY: key }
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  await db.query("INSERT INTO sites(property) VALUES ('sc-domain:example.org'),('sc-domain:example.net')")
  const site = await siteById(db, 1)
  const api = {
    key,
    urls: [root, article],
    pages: new Map<string, number | string>([
      [root, "<h1>Inicio</h1>"],
      [article, "<h1>Original</h1>"],
    ]),
    requests: [] as string[],
    submissions: [] as string[][],
    status: 200,
    beforeReceipt: undefined as (() => Promise<void>) | undefined,
  }
  t.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }])
  t.mock.method(https, "get", (url: URL, _options: https.RequestOptions, done: (res: Readable) => void) => {
    api.requests.push(url.href)
    assert.equal(url.origin + "/", root)
    let file = api.pages.get(url.href)
    let type = "text/html"
    if (url.href === root + key + ".txt") {
      file = api.key
      type = "text/plain"
    } else if (url.href === root + "sitemap.xml") {
      file = "<urlset>" + api.urls.map((page) => `<url><loc>${page}</loc></url>`).join("") + "</urlset>"
      type = "application/xml"
    }
    assert.ok(file !== undefined)
    const statusCode = typeof file === "number" ? file : 200
    const body = typeof file === "number" ? "" : file
    done(Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers: { "content-type": type } }))
    return new EventEmitter()
  })
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const request = new Request(input, init)
    assert.equal(request.url, "https://api.indexnow.org/indexnow")
    assert.equal(request.method, "POST")
    const { urlList } = await request.json()
    api.submissions.push(urlList.sort())
    await api.beforeReceipt?.()
    return new Response(null, { status: api.status })
  })
  const activate = () => runIndexNow(db, { site, activate: true })
  const inspect = () => runIndexNow(db, { site })
  const automatic = () => runIndexNow(db, { automatic: true })
  return { db, site, api, activate, inspect, automatic }
}

test(
  "IndexNow crea la referencia sin envíos y agrupa altas, cambios y bajas confirmadas",
  postgres,
  async (t) => {
    const { api, activate, inspect } = await fixture(t)
    api.urls.push(removed)
    api.pages.set(removed, "<h1>Temporal</h1>")
    assert.deepEqual(await activate(), { checked: 3, sent: 0, receipt: null, baseline: true, skipped: 0 })
    assert.deepEqual(api.submissions, [])
    api.urls = [root, article, added]
    api.pages.set(added, "<h1>Nueva</h1>")
    api.pages.set(article, "<h1>Actualizado</h1>")
    api.pages.set(removed, 410)
    api.status = 202
    const result = await inspect()
    assert.equal(result?.sent, 3)
    assert.equal(result?.receipt, 202)
    assert.equal(result?.baseline, false)
    assert.equal((await inspect())?.sent, 0)
    assert.deepEqual(api.submissions, [[added, article, removed].sort()])
  },
)

test(
  "IndexNow conserva la referencia si falla una página y espera una baja fuera del sitemap",
  postgres,
  async (t) => {
    const { api, activate, inspect } = await fixture(t)
    await activate()
    api.pages.set(article, 503)
    assert.equal((await inspect())?.skipped, 1)
    api.pages.set(article, "<h1>Original</h1>")
    assert.equal((await inspect())?.sent, 0)
    api.pages.set(article, 404)
    assert.equal((await inspect())?.sent, 0)
    api.urls = [root]
    assert.equal((await inspect())?.sent, 1)
    assert.deepEqual(api.submissions, [[article]])
  },
)

test(
  "IndexNow rechaza otra propiedad y una clave incorrecta y conserva los cambios tras errores del envío",
  postgres,
  async (t) => {
    const { db, api, activate, inspect } = await fixture(t)
    await assert.rejects(runIndexNow(db, { site: await siteById(db, 2), activate: true }))
    assert.deepEqual(api.requests, [])
    api.key = "clave-incorrecta"
    await assert.rejects(activate())
    api.key = process.env.INDEXNOW_KEY!
    assert.equal((await activate())?.baseline, true)
    api.pages.set(article, "<h1>Modificado</h1>")
    for (const status of [403, 429]) {
      api.status = status
      await assert.rejects(inspect())
    }
    api.status = 200
    assert.equal((await inspect())?.receipt, 200)
    assert.equal((await inspect())?.sent, 0)
    assert.deepEqual(api.submissions, [[article], [article], [article]])
  },
)

test(
  "IndexNow respeta el día de Guayaquil y la pausa sin alterar inspecciones ni cuotas",
  postgres,
  async (t) => {
    const { db, site, api, activate, automatic } = await fixture(t)
    const yesterday = () =>
      db.query(`
    UPDATE engine_sites SET stats_attempted_at=date_trunc('day', now(), 'America/Guayaquil') - interval '1 second'
    WHERE engine='indexnow'`)
    await db.query("INSERT INTO engine_sites(site_id,engine,property,prefix) VALUES (1,'bing',$1,$1)", [root])
    await db.query("INSERT INTO pages(site_id,url) VALUES (1,$1)", [article])
    await db.query("INSERT INTO engine_pages(site_id,page_id,status) VALUES (1,1,'indexed')")
    assert.equal(await automatic(), null)
    assert.deepEqual(api.requests, [])
    await activate()
    await yesterday()
    api.requests.length = 0
    delete process.env.INDEXNOW_KEY
    assert.equal(await automatic(), null)
    assert.deepEqual(api.requests, [])
    process.env.INDEXNOW_KEY = api.key
    api.pages.set(article, "<h1>Hoy</h1>")
    assert.equal((await automatic())?.sent, 1)
    api.requests.length = 0
    assert.equal(await automatic(), null)
    await disableIndexNow(db, site)
    await yesterday()
    assert.equal(await automatic(), null)
    assert.deepEqual(api.requests, [])
    assert.deepEqual(api.submissions, [[article]])
    const { rows } = await db.query(
      "SELECT engine,linked,status FROM engine_pages p JOIN engine_sites e ON e.id=p.site_id",
    )
    assert.deepEqual(rows, [{ engine: "bing", linked: true, status: "indexed" }])
    assert.equal(
      (await db.query("SELECT 1 FROM usage_log UNION ALL SELECT 1 FROM engine_usage_log")).rowCount,
      0,
    )
  },
)

test("Dos revisiones simultáneas de IndexNow producen un único envío", postgres, async (t) => {
  const { api, activate, inspect } = await fixture(t)
  await activate()
  api.pages.set(article, "<h1>Nuevo</h1>")
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  api.beforeReceipt = () => {
    api.beforeReceipt = undefined
    started.resolve()
    return resume.promise
  }
  const active = inspect()
  try {
    await Promise.race([started.promise, active.then(() => assert.fail("Se esperaba un envío de IndexNow"))])
    assert.equal(await inspect().catch(() => null), null)
  } finally {
    resume.resolve()
  }
  assert.equal((await active)?.sent, 1)
  assert.deepEqual(api.submissions, [[article]])
})

test("IndexNow evita referencias parciales y rechaza URLs de un segundo dominio", postgres, async (t) => {
  const { db, site, api, activate, inspect } = await fixture(t)
  api.pages.set(article, 503)
  await assert.rejects(activate())
  assert.equal((await indexNowSummary(db, site)).linked, false)
  api.pages.set(article, "<h1>Guardada</h1>")
  await activate()
  await assert.rejects(activate())
  api.urls.push("https://sub.example.org/otra")
  await assert.rejects(inspect())
  assert.equal(
    api.requests.some((u) => u.includes("sub.example.org")),
    false,
  )
  assert.ok((await indexNowSummary(db, site)).lastError)
  api.urls.pop()
  api.pages.set(article, "<h1>Actualizada</h1>")
  assert.equal((await inspect())?.sent, 1)
  assert.equal((await indexNowSummary(db, site)).lastError, null)
  assert.deepEqual(api.submissions, [[article]])
})

test("IndexNow separa el inventario, respeta la pausa global y protege las huellas", postgres, async (t) => {
  const { db, site, api, activate, automatic, inspect } = await fixture(t)
  await activate()
  await importPages(db, site, [article])
  assert.equal((await db.query("SELECT 1 FROM engine_pages")).rowCount, 0)
  await db.query("UPDATE sites SET enabled=false WHERE id=1")
  await db.query("UPDATE engine_sites SET stats_attempted_at=now()-interval '1 day'")
  api.requests.length = 0
  api.pages.set(article, "<h1>Edición</h1>")
  assert.equal(await automatic(), null)
  assert.deepEqual(api.requests, [])
  assert.equal((await inspect())?.receipt, 200)
  const state = await summary(db, site.id)
  assert.equal(state.indexNow.notification?.count, 1)
  assert.equal(state.indexNow.pages, 2)
  assert.equal(JSON.stringify(state).includes(api.key), false)
  assert.equal(JSON.stringify(state).includes('"hashes"'), false)
  assert.equal((await summary(db, 2)).indexNow.linked, false)
  process.env.INDEXNOW_HOST = "other.example.org"
  const changed = await indexNowSummary(db, site)
  assert.equal(changed.compatible, false)
  assert.equal(changed.host, host)
  await assert.rejects(inspect())
  await disableIndexNow(db, site)
  process.env.INDEXNOW_HOST = host
  api.pages.set(article, "<h1>Edición durante la pausa</h1>")
  assert.equal((await activate())?.baseline, true)
  assert.equal((await inspect())?.sent, 0)
  assert.deepEqual(api.submissions, [[article]])
})
