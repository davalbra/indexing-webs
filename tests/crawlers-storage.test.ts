import assert from "node:assert/strict"
import { createHmac, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { getCrawlReport, ingestCrawl, pruneCrawls } from "../server/crawlers.ts"
import { siteById } from "../server/database.ts"
import { recordInspections } from "../server/inspections.ts"

const postgres = { skip: !process.env.TEST_DATABASE_URL?.trim() }
const host = "example.org"
const secret = randomUUID()

async function fixture(t: test.TestContext) {
  const env = process.env
  t.after(() => {
    process.env = env
  })
  process.env = { ...env, CRAWLER_HOST: host, CRAWLER_SECRET: secret }
  const schema = "crawlers_" + randomUUID().replaceAll("-", "")
  const url = new URL(process.env.TEST_DATABASE_URL!)
  url.searchParams.set("options", "-csearch_path=" + schema)
  const db = new Pool({ connectionString: url.href, connectionTimeoutMillis: 5000 })
  t.after(async () => {
    try {
      await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE")
    } finally {
      await db.end()
    }
  })
  await db.query("CREATE SCHEMA " + schema)
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  await db.query(`INSERT INTO sites(property, enabled) VALUES ('sc-domain:example.org',true), ('https://example.org/',false), ('sc-domain:example.net',true);
    INSERT INTO pages(site_id,url) VALUES
    (1,'https://example.org/'),(1,'https://example.org/d%C3%ADa'),(1,'http://example.org/http'),
    (1,'https://example.org/ruta?x=1'),(2,'https://example.org/'),(3,'https://example.net/')`)
  const site = await siteById(db, 1)
  const report = () => getCrawlReport(db, site)
  const timestamp = Math.floor(Date.now() / 60000) * 60
  const send = (bot = "Googlebot", path = "/", offset = 0) => {
    const body = JSON.stringify({ host, path, bot, timestamp: timestamp + offset })
    return ingestCrawl(
      new Request("https://indexa.example.org/api/crawlers", {
        method: "POST",
        body,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "X-Crawler-Signature": createHmac("sha256", secret).update(body).digest("hex"),
        },
      }),
      () => db,
    )
  }
  return { db, report, send, timestamp }
}

test("cuenta por página, agente y minuto solo en sitios activos y conectados", postgres, async (t) => {
  const { db, report, send, timestamp } = await fixture(t)
  const events = async () => (await db.query("SELECT * FROM crawl_events ORDER BY minute,bot,page_id")).rows
  assert.equal(await send(), 204)
  assert.deepEqual(await events(), [])
  await db.query("INSERT INTO google_connection(subject,encrypted_token) VALUES ('owner','token')")
  for (const path of ["/http", "/ruta", "/sin-registro"]) assert.equal(await send("Googlebot", path), 204)
  assert.deepEqual(await events(), [])
  await Promise.all([send(), send(), send("Googlebot", "/", 1)])
  assert.deepEqual(await events(), [{ page_id: 1, bot: "Googlebot", minute: new Date(timestamp * 1000) }])
  await send("Googlebot", "/", -60)
  await send("Applebot")
  await send("Googlebot", "/d%C3%ADa")
  await db.query("UPDATE google_connection SET encrypted_token=NULL")
  await send("GPTBot")
  assert.equal((await events()).length, 4)
  const data = await report()
  assert.equal(data.host, host)
  assert.deepEqual(
    data.agents.map((a) => [a.bot, a.events, a.pages]),
    [
      ["Applebot", 1, 1],
      ["Googlebot", 3, 2],
    ],
  )
  assert.equal(data.agents[1].recent[1].events, 2)
  assert.equal(Date.parse(data.agents[1].recent[1].lastCrawl), timestamp * 1000)
  assert.deepEqual(data.google, { pages: 0, recent: [] })
  assert.equal(data.bing, null)
  assert.deepEqual((await getCrawlReport(db, await siteById(db, 3))).agents, [])
  await db.query("DELETE FROM pages WHERE id=1")
  assert.equal((await events()).length, 1)
})

test("la ventana de 28 días y la limpieza de 90 días se aplican por separado", postgres, async (t) => {
  const { db, report } = await fixture(t)
  await db.query(
    `INSERT INTO crawl_events VALUES (1,'Applebot',now()-interval '27 days'),(1,'GPTBot',now()-interval '29 days'),(1,'Bingbot',now()-interval '91 days')`,
  )
  assert.deepEqual(
    (await report()).agents.map((a) => a.bot),
    ["Applebot"],
  )
  assert.equal(await pruneCrawls(db), 1)
  assert.equal(await pruneCrawls(db), 0)
  assert.equal((await db.query("SELECT * FROM crawl_events")).rowCount, 2)
})

test(
  "cada motor conserva la última fecha disponible sin convertir inspecciones ni descubrimientos en rastreos",
  postgres,
  async (t) => {
    const { db, report } = await fixture(t)
    await db.query(`INSERT INTO engine_sites(site_id,engine,property,prefix)
    VALUES (1,'bing','https://example.org/','https://example.org/');
    INSERT INTO engine_pages(site_id,page_id) VALUES (1,2)`)
    const google = "2025-06-10T10:21:00.000Z"
    const bing = "2025-06-11T12:59:00.000Z"
    const result = (id: number, lastCrawlTime?: string) => ({
      id,
      status: "unknown" as const,
      detail: { verdict: "NO_DATA", coverageState: "", lastCrawlTime, discoveryTime: bing },
    })
    await recordInspections(db, "google", 1, [result(1, google), result(2), result(3, "error")])
    await recordInspections(db, "bing", 1, [result(1, bing)])
    await recordInspections(db, "google", 1, [result(1)])
    await recordInspections(db, "bing", 1, [result(1)])
    const data = await report()
    assert.deepEqual(data.google, {
      pages: 1,
      recent: [{ pageId: 1, url: "https://example.org/", lastCrawl: google }],
    })
    assert.deepEqual(data.bing, {
      pages: 1,
      recent: [{ pageId: 2, url: "https://example.org/d%C3%ADa", lastCrawl: bing }],
    })
    assert.deepEqual(data.agents, [])
    await db.query("UPDATE engine_sites SET linked=false")
    assert.equal((await report()).bing, null)
  },
)

test("limita las listas recientes sin reducir los totales de páginas y accesos", postgres, async (t) => {
  const { db, report } = await fixture(t)
  await db.query(`
    WITH added AS (
      INSERT INTO pages(site_id,url,detail)
      SELECT 1,'https://example.org/articulo-' || n,
        jsonb_build_object('lastCrawlTime', now()- n * interval '1 day')
      FROM generate_series(1,12) n RETURNING id,url
    )
    INSERT INTO crawl_events(page_id,bot,minute)
      SELECT id,'GPTBot', date_trunc('minute', now()) - split_part(url, '-',2)::int * interval '1 day'
      FROM added`)
  const data = await report()
  assert.equal(data.google.pages, 12)
  assert.equal(data.agents[0].events, 12)
  for (const group of [data.google, data.agents[0]]) {
    assert.equal(group.pages, 12)
    assert.equal(group.recent.length, 10)
    assert.equal(group.recent[0].url, "https://example.org/articulo-1")
    assert.equal(group.recent[9].url, "https://example.org/articulo-10")
  }
})
