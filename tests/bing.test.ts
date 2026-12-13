import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import https from "node:https"
import { mockBingGet } from "./bing-https.mjs"
import { bingEngine, BingError, BingWebmaster } from "../server/bing.ts"

const apiKey = "private-key+&"
const site = "https://Example.org"
const page = "https://example.org/page?id=42&lang=es"
const endpoint = "https://ssl.bing.com/webmaster/api.svc/json/"

function fixture(t: TestContext, ...replies: (Response | Error)[]) {
  const calls: Request[] = []
  const api = new BingWebmaster(apiKey)
  t.mock.method(
    https,
    "get",
    mockBingGet((url: URL, init: RequestInit) => {
      calls.push(new Request(url, init))
      const reply = replies.shift()
      if (!reply || reply instanceof Error) throw reply
      return reply
    }),
  )
  return { api, calls, engine: bingEngine(api) }
}

function result(d: unknown) {
  return Response.json({ d })
}

test("Bing conserva el identificador exacto de cada sitio web verificado", async (t) => {
  const verified = (Url: string) => ({ Url, IsVerified: true, AuthenticationCode: "private-code" })
  const second = "http://blog.example.org/folder/"
  const { api, calls } = fixture(
    t,
    result([
      verified(site),
      verified(site),
      verified(second),
      null,
      verified("https://someone@example.net/"),
      verified("ftp://example.org"),
      verified("https://example.org/?id=1"),
      verified("https://example.org/#a"),
      verified("https:///example.org"),
      verified("https://example.org/ with spaces"),
      { Url: "https://bad.example.org", IsVerified: "true" },
      { Url: "https://other.example.org", IsVerified: false },
    ]),
  )
  assert.deepEqual(await api.listSites(), [site, second])
  assert.equal(JSON.stringify(api), "{}")
  const [request] = calls
  const url = new URL(request.url)
  assert.equal(url.origin + url.pathname, endpoint + "GetUserSites")
  assert.deepEqual([...url.searchParams], [["apikey", apiKey]])
  assert.equal(request.method, "GET")
  assert.equal(request.headers.get("cache-control"), "no-store")
})

test("GetCrawlStats elige la cifra más reciente válida aunque sea cero", async (t) => {
  const { api, calls } = fixture(
    t,
    result([
      { Date: "2011-09-16T03:00:00Z", InIndex: 54 },
      { Date: "/Date(1316156400000-0700)/", InIndex: 0 },
      { Date: "2011-09-15", InIndex: 44 },
      { Date: "2011-09-17", InIndex: -1 },
      { Date: "2011-09-18", InIndex: 2.2 },
      { Date: "2011-09-31", InIndex: 99 },
      { Date: "9999-12-31", InIndex: 99 },
    ]),
    result([]),
  )
  assert.deepEqual(await api.crawlStats(site), { date: "2011-09-16", inIndex: 0 })
  assert.equal(await api.crawlStats(site), null)
  const url = new URL(calls[0].url)
  assert.equal(url.origin + url.pathname, endpoint + "GetCrawlStats")
  assert.equal(url.searchParams.get("siteUrl"), site)
})

test("GetPageStats interpreta Query como URL del sitio y conserva fechas y posiciones de impresiones", async (t) => {
  const row = {
    Query: page,
    Date: "/Date(1316156400000-0700)/",
    AvgClickPosition: 7,
    AvgImpressionPosition: 4.2,
    Impressions: 31,
    Clicks: 0,
  }
  const { api, calls } = fixture(
    t,
    result([
      row,
      { ...row, Date: "2011-09-23", AvgImpressionPosition: 0 },
      { ...row, Query: "private-query" },
      { ...row, Query: "https://other.org/page" },
      { ...row, Clicks: -1 },
      { ...row, Impressions: "31" },
      { ...row, Date: "/Date(0)/" },
    ]),
  )
  assert.deepEqual(await api.pageStats(site), [
    { url: page, date: "2011-09-16", position: 4.2, impressions: 31, clicks: 0 },
    { url: page, date: "2011-09-23", position: null, impressions: 31, clicks: 0 },
  ])
  const url = new URL(calls[0].url)
  assert.equal(url.origin + url.pathname, endpoint + "GetPageStats")
  assert.equal(url.searchParams.get("siteUrl"), site)
})

test("GetUrlInfo conserva el rastreo sin inferir la indexación por IsPage, el código HTTP o la ausencia de datos", async (t) => {
  const DiscoveryDate = "/Date(1315349995266-0700)/"
  const discoveryTime = "2011-09-06T22:59:55.266Z"
  const { engine, calls } = fixture(
    t,
    result({ DiscoveryDate, LastCrawledDate: "/Date(1316213995266-0700)/", HttpStatus: 200, IsPage: true }),
    result({ DiscoveryDate, LastCrawledDate: "/Date(-62135596800000)/", HttpStatus: 404, IsPage: false }),
    result({
      DiscoveryDate: "0001-01-01T00:00:00Z",
      LastCrawledDate: "/Date(0)/",
      HttpStatus: 200,
      IsPage: true,
    }),
    result({ LastCrawledDate: "invalid", HttpStatus: 0 }),
    result(null),
  )
  assert.equal(engine.provider, "bing")
  assert.deepEqual(engine.limits, { perMinute: 10, perDay: 1000, batchSize: 2 })
  const inspect = () => engine.inspect(site, page, new AbortController().signal)
  assert.deepEqual(await inspect(), {
    status: "unknown",
    detail: {
      verdict: "CRAWLED",
      coverageState: "Rastreada",
      discoveryTime,
      lastCrawlTime: "2011-09-16T22:59:55.266Z",
      httpStatus: 200,
    },
  })
  assert.deepEqual(await inspect(), {
    status: "unknown",
    detail: { verdict: "DISCOVERED", coverageState: "Descubierta", discoveryTime, httpStatus: 404 },
  })
  const noData = { verdict: "NO_DATA", coverageState: "Sin datos" }
  assert.deepEqual(await inspect(), { status: "unknown", detail: { ...noData, httpStatus: 200 } })
  assert.deepEqual(await inspect(), { status: "unknown", detail: noData })
  assert.deepEqual(await inspect(), { status: "unknown", detail: noData })
  const url = new URL(calls[0].url)
  assert.equal(url.origin + url.pathname, endpoint + "GetUrlInfo")
  assert.deepEqual(Object.fromEntries(url.searchParams), { siteUrl: site, url: page, apikey: apiKey })
})

test("Bing descarta entradas no válidas y cancelaciones antes de consultar", async (t) => {
  assert.throws(() => new BingWebmaster(""), { name: "BingError", kind: "auth" })
  const { api, calls } = fixture(t)
  await assert.rejects(api.inspect(site, "https://other.org/"), { kind: "invalid" })
  await assert.rejects(api.pageStats("sc-domain:example.org"), { kind: "invalid" })
  await assert.rejects(api.crawlStats("https://user@example.org/"), { kind: "invalid" })
  await assert.rejects(api.listSites(AbortSignal.abort()), { kind: "temporary" })
  assert.equal(calls.length, 0)
})

test("Bing distingue errores HTTP y ApiErrorCode sin propagar respuestas ni secretos", async (t) => {
  const response = (status: number, ErrorCode?: number) =>
    Response.json({ Message: "private-message", ErrorCode }, { status })
  const cases = [
    [Response.redirect("https://example.net/"), "temporary"],
    [response(401), "auth"],
    [response(403), "permission"],
    [response(429), "quota"],
    [response(400, 3), "auth"],
    [response(400, 4), "quota"],
    [response(400, 5), "quota"],
    [response(400, 14), "permission"],
    [response(400, 7), "invalid"],
    [response(503), "temporary"],
    [response(200, 3), "auth"],
    [result({ ErrorCode: 4 }), "quota"],
    [result({ error: "private-body" }), "temporary"],
    [result({ Url: "https://example.org/otra", IsPage: true }), "temporary"],
    [new Response("private-body"), "temporary"],
    [result(["private-body"]), "temporary"],
    [new Error(endpoint + "?apikey=" + apiKey), "temporary"],
  ] as const
  const { api, engine } = fixture(t, ...cases.map((c) => c[0]))
  for (const [, kind] of cases) {
    await assert.rejects(api.inspect(site, page), (error: unknown) => {
      assert.ok(error instanceof BingError)
      assert.equal(error.kind, kind)
      const failure = engine.failure(error)
      assert.equal(failure.stop, ["auth", "permission", "quota"].includes(kind))
      assert.equal(failure.reconnect, kind === "auth")
      assert.doesNotMatch(String(error) + JSON.stringify({ error, failure }), /private-|apikey/)
      return true
    })
    assert.doesNotMatch(engine.failure(new Error(apiKey)).error, /private-/)
  }
})
