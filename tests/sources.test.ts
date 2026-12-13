import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test, type TestContext } from "node:test"
import { Pool } from "pg"
import { GoogleError } from "../server/google.ts"
import { InputError } from "../server/security.ts"
import { discover, previewUrls, searchWindow, sourceUrls } from "../server/sources.ts"

const site = { id: 1, property: "sc-domain:example.org", enabled: true, lastError: null }
const tracked = "https://example.org/uno"
const fresh = "https://example.org/dos"
const sitemap = "https://example.org/sitemap.xml"
const database = process.env.TEST_DATABASE_URL
const integration = { skip: !database && "Requiere TEST_DATABASE_URL" }

async function fixture(t: TestContext) {
  const schema = "sources_" + randomUUID().replaceAll("-", "")
  const url = new URL(database!)
  url.searchParams.set("options", "-csearch_path=" + schema)
  const db = new Pool({ connectionString: url.href, max: 1, connectionTimeoutMillis: 5000 })
  await db.query(`CREATE SCHEMA ${schema}`)
  t.after(async () => {
    try {
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
    } finally {
      await db.end()
    }
  })
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  await db.query("INSERT INTO sites (property) VALUES ($1), ('https://example.org/')", [site.property])
  await db.query("INSERT INTO pages (site_id,url) VALUES (1,$1), (2,$2)", [tracked, fresh])
  return db
}

test("las 28 fechas completas cambian a medianoche del Pacífico incluso con horario de verano", () => {
  assert.deepEqual(searchWindow(new Date("2024-03-11T06:59:59Z")), {
    startDate: "2024-02-11",
    endDate: "2024-03-09",
  })
  assert.deepEqual(searchWindow(new Date("2024-03-11T07:00:00Z")), {
    startDate: "2024-02-12",
    endDate: "2024-03-10",
  })
})

test("extrae líneas manuales y URLs de XML, y rechaza índices pegados o entradas inválidas", async () => {
  assert.deepEqual(await sourceUrls(site, "manual", ` ${tracked}\r\n\n ${fresh} `), [tracked, fresh])
  const xml = `<urlset><url><loc>${fresh}?a=1&amp;b=2</loc></url></urlset>`
  assert.deepEqual(await sourceUrls(site, "xml", xml), [fresh + "?a=1&b=2"])
  const index = `<sitemapindex><sitemap><loc>${sitemap}</loc></sitemap></sitemapindex>`
  await assert.rejects(sourceUrls(site, "xml", index), /índice/)
  await assert.rejects(sourceUrls(site, "manual", "  "), InputError)
  await assert.rejects(sourceUrls(site, "manual", [fresh]), InputError)
  await assert.rejects(sourceUrls(site, "otro", fresh), InputError)
})

test("conserva los sitemaps y pide reconectar si falla la autorización de páginas", async (t) => {
  const db = new Pool()
  t.mock.method(db, "query", () => assert.fail("Sin páginas no hay URLs que consultar"))
  t.after(() => db.end())
  const result = await discover(db, site, {
    listSitemaps: async () => [sitemap],
    topPages: async () => {
      throw new GoogleError("auth", "Conecta de nuevo Google.")
    },
  })
  assert.deepEqual(result.sitemaps, [sitemap])
  assert.deepEqual(result.pages, [])
  assert.equal(result.tracked, 0)
  assert.equal(result.pageError, "Conecta de nuevo Google.")
  assert.equal(result.sitemapError, undefined)
  assert.equal(result.reconnect, true)
})

test(
  "filtra solo las páginas seguidas en esta propiedad aunque fallen los sitemaps",
  integration,
  async (t) => {
    const db = await fixture(t)
    const page = { url: fresh, clicks: 3, impressions: 42 }
    const signal = new AbortController().signal
    const topPages = t.mock.fn(async () => [{ url: tracked, clicks: 10, impressions: 80 }, page])
    const result = await discover(
      db,
      site,
      {
        listSitemaps: async () => {
          throw new Error("detalle privado")
        },
        topPages,
      },
      signal,
    )
    assert.deepEqual(topPages.mock.calls[0].arguments, [
      site.property,
      { startDate: result.startDate, endDate: result.endDate },
      signal,
    ])
    assert.deepEqual(result.pages, [page])
    assert.equal(result.tracked, 1)
    assert.deepEqual(result.sitemaps, [])
    assert.equal(result.sitemapError, "No se pudo consultar Search Console.")
    assert.equal(result.pageError, undefined)
    assert.equal(result.reconnect, false)
  },
)

test(
  "la vista previa separa duplicadas, ya seguidas y ajenas sin importar páginas",
  integration,
  async (t) => {
    const db = await fixture(t)
    const inputs = [tracked, fresh + "#ancla", fresh, "https://example.net/"]
    assert.deepEqual(await previewUrls(db, site, inputs), {
      urls: [fresh],
      available: 1,
      duplicates: 2,
      rejected: 1,
    })
    const urls = Array.from({ length: 101 }, (_, i) => "https://example.org/" + i)
    assert.deepEqual((await previewUrls(db, site, urls.slice(0, 100))).urls, urls.slice(0, 100))
    assert.deepEqual(await previewUrls(db, site, urls), {
      urls: urls.slice(0, 5),
      available: 101,
      duplicates: 0,
      rejected: 0,
    })
    assert.deepEqual((await db.query("SELECT url FROM pages WHERE site_id=1")).rows, [{ url: tracked }])
  },
)
