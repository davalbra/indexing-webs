import assert from "node:assert/strict"
import dns from "node:dns/promises"
import { EventEmitter } from "node:events"
import https from "node:https"
import { Readable } from "node:stream"
import { test, type TestContext } from "node:test"
import { gzipSync } from "node:zlib"
import { parseSitemap, readSitemap, SitemapError } from "../server/sitemap.ts"

const site = "https://example.org/"
const belongs = (input: string) => input.startsWith(site)
const index = (...urls: string[]) =>
  `<sitemapindex>${urls.map((url) => `<sitemap><loc>${url}</loc></sitemap>`).join("")}</sitemapindex>`
const pages = (...urls: string[]) =>
  `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`

function fixtures(t: TestContext, files: Record<string, string | Buffer | number>) {
  const requests: string[] = []
  const address = "93.184.216.34"
  const lookup = t.mock.method(dns, "lookup", async () => [{ address, family: 4 }])
  t.mock.method(https, "get", (url: URL, options: https.RequestOptions, done: (res: Readable) => void) => {
    requests.push(url.href)
    assert.equal(options.agent, false)
    assert.ok(options.lookup)
    options.lookup(url.hostname, {}, (error, pinned, family) => {
      assert.ifError(error)
      assert.equal(pinned, address)
      assert.equal(family, 4)
    })
    const file = files[url.pathname]
    assert.ok(file !== undefined)
    const statusCode = typeof file === "number" ? file : 200
    const body = typeof file === "number" ? Buffer.alloc(0) : Buffer.from(file)
    done(Object.assign(Readable.from([body]), { statusCode }))
    return new EventEmitter()
  })
  return { requests, lookup }
}

test("lee solo loc directos, con espacios de nombres, entidades y CDATA", () => {
  const xml = `<?xml version="1.0"?>
    <sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="urn:image">
      <sm:url><sm:loc> https://example.org/?a=1&amp;b=2 </sm:loc>
        <image:image><image:loc>https://example.org/imagen</image:loc></image:image>
      </sm:url>
      <sm:url><sm:loc><![CDATA[https://example.org/día]]></sm:loc></sm:url>
    </sm:urlset>`
  assert.deepEqual(parseSitemap(xml), {
    type: "urlset",
    urls: ["https://example.org/?a=1&b=2", "https://example.org/día"],
  })
  assert.deepEqual(parseSitemap(index(site)), { type: "sitemapindex", urls: [site] })
})

test("rechaza XML inválido, DTD, entidades declaradas y entradas ambiguas", () => {
  for (const xml of [
    "",
    "<html/>",
    "<urlset/>",
    "<urlset><url></urlset>",
    "<urlset><url><loc> </loc></url></urlset>",
    "<urlset><url><loc>a</loc><loc>b</loc></url></urlset>",
    '<!DOCTYPE urlset [<!ENTITY link SYSTEM "file:///invalid">]>' + pages("&link;"),
  ])
    assert.throws(() => parseSitemap(xml), SitemapError)
  assert.throws(() => parseSitemap(" ".repeat(5 * 1024 * 1024 + 1)), /5 MiB/)
  assert.throws(() => parseSitemap(pages(...Array(10_001).fill(site))), /10 000/)
})

test("fija la IP y recorre índices y gzip sin repetir descargas ni páginas", async (t) => {
  const { requests, lookup } = fixtures(t, {
    "/": index(site + "a.xml", site + "a.xml#fragment", site + "sub.xml"),
    "/a.xml": pages(site, site + "a"),
    "/sub.xml": index(site, site + "b.xml.gz"),
    "/b.xml.gz": gzipSync(pages(site + "a", site + "b")),
  })
  assert.deepEqual(await readSitemap(site, belongs), [site, site + "a", site + "b"])
  assert.deepEqual(requests, [site, site + "a.xml", site + "sub.xml", site + "b.xml.gz"])
  assert.equal(lookup.mock.callCount(), requests.length)
})

test("comprueba el alcance y el protocolo antes de resolver cualquier host", async (t) => {
  const { requests, lookup } = fixtures(t, { "/": index("https://example.org.other.test/") })
  for (const url of [
    "http://example.org/",
    "https://user@example.org/",
    "https://example.org:8443/",
    "file:///tmp/site.xml",
    "/site.xml",
    "https://example.com/",
  ]) {
    await assert.rejects(readSitemap(url, belongs), SitemapError)
  }
  assert.equal(lookup.mock.callCount(), 0)
  await assert.rejects(readSitemap(site, belongs), /propiedad/)
  assert.deepEqual(requests, [site])
})

test("bloquea resoluciones privadas, reservadas y mixtas antes de conectar", async (t) => {
  const { requests, lookup } = fixtures(t, {})
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.1",
    "192.0.2.1",
    "::1",
    "fc00::1",
    "::ffff:127.0.0.1",
    "2001:db8::1",
  ]) {
    lookup.mock.mockImplementation(async () => [
      { address: "93.184.216.34", family: 4 },
      { address, family: address.includes(":") ? 6 : 4 },
    ])
    await assert.rejects(readSitemap(site, belongs), /IP pública/)
  }
  assert.deepEqual(requests, [])
})

test("no sigue redirecciones ni devuelve páginas parciales si un archivo falla", async (t) => {
  const { requests } = fixtures(t, { "/": index(site + "a", site + "b"), "/a": pages(site), "/b": 302 })
  await assert.rejects(readSitemap(site, belongs), /redirecciones/)
  assert.deepEqual(requests, [site, site + "a", site + "b"])
})

test("cuenta el índice en el máximo de archivos y limita la salida gzip", async (t) => {
  const { requests } = fixtures(t, {
    "/": index(...Array.from({ length: 20 }, (_, i) => site + i)),
    "/big.gz": gzipSync("a".repeat(5 * 1024 * 1024 + 1)),
  })
  await assert.rejects(readSitemap(site, belongs), /20 archivos/)
  assert.deepEqual(requests, [site])
  await assert.rejects(readSitemap(site + "big.gz", belongs), /tamaño/)
})

test("aplica el límite de URLs al conjunto completo, incluso entre archivos", async (t) => {
  fixtures(t, {
    "/": index(site + "a", site + "b"),
    "/a": pages(...Array.from({ length: 10_000 }, (_, i) => site + i)),
    "/b": pages(site + "extra"),
  })
  await assert.rejects(readSitemap(site, belongs), /10 000 URLs/)
})

test("el tiempo máximo de descarga incluye la resolución DNS", async (t) => {
  const { requests, lookup } = fixtures(t, {})
  const controller = new AbortController()
  t.mock.method(AbortSignal, "timeout", () => controller.signal)
  lookup.mock.mockImplementation(() => new Promise<never>(() => {}))
  const result = readSitemap(site, belongs)
  controller.abort()
  await assert.rejects(result, /tiempo de descarga/)
  assert.deepEqual(requests, [])
})
