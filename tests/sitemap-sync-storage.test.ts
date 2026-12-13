import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import dns from "node:dns/promises"
import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import https from "node:https"
import { Readable } from "node:stream"
import test from "node:test"
import { Pool } from "pg"
import { importPages, removePage, siteById } from "../server/database.ts"
import {
  checkSitemapSync,
  disableSitemapSync,
  enableSitemapSync,
  runScheduledSitemaps,
  sitemapSyncStatus,
} from "../server/sitemap-sync.ts"

const postgres = { skip: !process.env.TEST_DATABASE_URL?.trim() }
const root = "https://example.org/"
const map = root + "sitemap.xml"
const other = "https://example.net/"
const xml = (...urls: string[]) =>
  "<urlset>" + urls.map((url) => "<url><loc>" + url + "</loc></url>").join("") + "</urlset>"

async function fixture(t: test.TestContext) {
  const schema = "sitemap_" + randomUUID().replaceAll("-", "")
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
  await db.query("INSERT INTO sites(property) VALUES ('sc-domain:example.org'), ('sc-domain:example.net')")
  const site = await siteById(db, 1)
  const files = new Map([[map, xml(root)]])
  const requests: string[] = []
  const lookup = t.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }])
  t.mock.method(https, "get", (url: URL, _options: https.RequestOptions, done: (res: Readable) => void) => {
    requests.push(url.href)
    const body = files.get(url.href)
    done(Object.assign(Readable.from([Buffer.from(body ?? "")]), { statusCode: body ? 200 : 503 }))
    return new EventEmitter()
  })
  const yesterday = () =>
    db.query(
      `UPDATE sitemap_sync SET attempted_at=date_trunc('day', now(), 'America/Guayaquil') - interval '1 second'`,
    )
  const pages = async () =>
    (await db.query("SELECT url FROM pages WHERE site_id=1 ORDER BY url")).rows.map((row) => row.url)
  const status = async () => (await sitemapSyncStatus(db, site)).status
  const enable = () => enableSitemapSync(db, site, map + "#fragmento")
  const check = () => checkSitemapSync(db, site)
  return { db, site, files, requests, lookup, yesterday, pages, status, enable, check }
}

test(
  "el sitemap añade solo altas válidas y actualiza los motores y la gráfica en la misma transacción",
  postgres,
  async (t) => {
    const { db, site, files, pages, status, enable, check } = await fixture(t)
    assert.equal(await status(), null)
    await importPages(db, site, [root, root + "manual", root + "quitada"])
    const remove = async (url: string) =>
      removePage(db, site.id, (await db.query("SELECT id FROM pages WHERE url=$1", [url])).rows[0].id)
    await remove(root + "quitada")
    await db.query("UPDATE pages SET status='indexed' WHERE url=$1", [root])
    await db.query(
      `INSERT INTO engine_sites(site_id,engine,property,prefix)
    VALUES (1,'bing',$1,$1), (1,'yandex',$2,$2), (1,'indexnow',$1,$1)`,
      [root, root + "blog/"],
    )
    files.set(map, xml(root, root + "a", root + "a#otra", root + "blog/b", other, root + "quitada"))
    const first = (await enable()).status
    assert.equal(first?.url, map)
    assert.equal(first?.enabled, true)
    assert.equal(first?.found, 6)
    assert.equal(first?.added, 2)
    assert.equal(first?.rejected, 1)
    assert.ok(first?.syncedAt)
    await assert.rejects(enable(), /activo/)
    assert.deepEqual(await pages(), [root, root + "a", root + "blog/b", root + "manual"])
    assert.deepEqual((await db.query("SELECT indexed,pending FROM daily")).rows, [{ indexed: 1, pending: 3 }])
    assert.deepEqual(
      (
        await db.query(
          `SELECT engine,count(*)::int AS n FROM engine_pages p JOIN engine_sites e ON e.id=p.site_id GROUP BY engine ORDER BY engine`,
        )
      ).rows,
      [
        { engine: "bing", n: 4 },
        { engine: "yandex", n: 1 },
      ],
    )
    await remove(root + "a")
    files.set(map, xml(root + "c"))
    assert.equal((await check()).status?.added, 1)
    files.set(map, xml(root + "a", root + "quitada", root + "c"))
    assert.equal((await check()).status?.added, 0)
    assert.deepEqual(await pages(), [root, root + "blog/b", root + "c", root + "manual"])
    assert.equal(
      (await db.query("SELECT 1 FROM usage_log UNION ALL SELECT 1 FROM engine_usage_log")).rowCount,
      0,
    )
    await disableSitemapSync(db, site)
    await assert.rejects(check(), /Activa/)
    assert.equal((await enable()).status?.added, 0)
    assert.equal((await importPages(db, site, [root + "a"])).added, 1)
  },
)

test(
  "el cron aísla fallos, respeta la pausa e intenta cada propiedad una vez por día de Ecuador",
  postgres,
  async (t) => {
    const { db, site, files, requests, yesterday, status, enable, check } = await fixture(t)
    const second = await siteById(db, 2)
    files.set(other, xml(other))
    await enable()
    await enableSitemapSync(db, second, other)
    assert.equal(await runScheduledSitemaps(db), null)
    const synced = (await status())?.syncedAt
    await yesterday()
    await db.query("UPDATE sites SET enabled=false")
    assert.equal(await runScheduledSitemaps(db), null)
    await db.query("UPDATE sites SET enabled=true")
    files.set(other, xml(other, other + "nuevo"))
    files.delete(map)
    requests.length = 0
    assert.deepEqual(await runScheduledSitemaps(db), { attempted: 2, added: 1, failed: 1 })
    assert.equal(await runScheduledSitemaps(db), null)
    assert.deepEqual(requests.sort(), [map, other].sort())
    assert.equal((await status())?.syncedAt, synced)
    assert.match((await status())?.lastError ?? "", /HTTP 200/)
    files.set(map, xml(root + "reintento"))
    assert.equal((await check()).status?.lastError, null)
    await disableSitemapSync(db, site)
    await disableSitemapSync(db, second)
    await yesterday()
    assert.equal(await runScheduledSitemaps(db), null)
  },
)

test(
  "un índice incompleto, el bloqueo de otro motor o un fallo al guardar no dejan cambios parciales",
  postgres,
  async (t) => {
    const { db, files, status, enable, pages, check } = await fixture(t)
    files.set(
      map,
      `<sitemapindex><sitemap><loc>${root}</loc></sitemap><sitemap><loc>${root}falta</loc></sitemap></sitemapindex>`,
    )
    files.set(root, xml(root))
    await assert.rejects(enable(), /HTTP 200/)
    assert.equal((await status())?.enabled, false)
    assert.deepEqual(await pages(), [])
    files.set(map, xml(root))
    await enable()
    files.set(map, xml(root + "nueva"))
    await db.query(
      `INSERT INTO engine_sites(site_id,engine,property,prefix,lock_until) VALUES (1,'bing',$1,$1,now()+interval '1 minute')`,
      [root],
    )
    await assert.rejects(check(), /en curso/)
    await db.query("UPDATE engine_sites SET lock_until=NULL")
    await db.query("ALTER TABLE daily ADD CONSTRAINT falla CHECK(pending<2)")
    await assert.rejects(check(), /falla/)
    assert.deepEqual(await pages(), [root])
    assert.equal((await db.query("SELECT 1 FROM engine_pages")).rowCount, 0)
    assert.equal((await db.query("SELECT 1 FROM sitemap_seen")).rowCount, 1)
    assert.doesNotMatch((await status())?.lastError ?? "", /falla/)
    await db.query("ALTER TABLE daily DROP CONSTRAINT falla")
    assert.equal((await check()).status?.added, 1)
  },
)

test(
  "las reservas excluyen sincronizaciones simultáneas y descartan una descarga desactivada",
  postgres,
  async (t) => {
    const { db, site, lookup, files, yesterday, enable, check, status, pages } = await fixture(t)
    await enable()
    files.set(map, xml(root + "tarde"))
    await yesterday()
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    lookup.mock.mockImplementation(async () => {
      started.resolve()
      await resume.promise
      return [{ address: "93.184.216.34", family: 4 }]
    })
    const cron = runScheduledSitemaps(db)
    try {
      await Promise.race([started.promise, cron.then(() => assert.fail("No inició el cron"))])
      assert.equal(await runScheduledSitemaps(db), null)
      await assert.rejects(check(), /en curso/)
      await disableSitemapSync(db, site)
    } finally {
      resume.resolve()
    }
    assert.deepEqual(await cron, { attempted: 1, added: 0, failed: 1 })
    assert.equal((await status())?.enabled, false)
    assert.equal((await status())?.lastError, null)
    assert.deepEqual(await pages(), [root])
  },
)

test("pausar la propiedad durante la descarga cancela la importación diaria", postgres, async (t) => {
  const { db, lookup, files, yesterday, enable, status, pages } = await fixture(t)
  await enable()
  await yesterday()
  files.set(map, xml(root + "pendiente"))
  lookup.mock.mockImplementation(async () => {
    await db.query("UPDATE sites SET enabled=false WHERE id=1")
    return [{ address: "93.184.216.34", family: 4 }]
  })
  assert.deepEqual(await runScheduledSitemaps(db), { attempted: 1, added: 0, failed: 1 })
  assert.deepEqual(await pages(), [root])
  assert.match((await status())?.lastError ?? "", /pausa/)
})
