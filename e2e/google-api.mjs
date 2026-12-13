import https from "node:https"
import dns from "node:dns/promises"
import { EventEmitter } from "node:events"
import { Readable } from "node:stream"
import { mockBingGet } from "../tests/bing-https.mjs"
import { createHash } from "node:crypto"

const original = globalThis.fetch
const siteUrl = "sc-domain:example.org"
const sites = "https://www.googleapis.com/webmasters/v3/sites"
const property = sites + "/" + encodeURIComponent(siteUrl)
const page = "https://example.org/guia"
const denied = () => Response.json({ error: "invalid_grant" }, { status: 401 })
let needsConsent = false
let renewed = false

function bingResponse(url) {
  const param = (name) => url.searchParams.get(name)?.replace(/^['"]|['"]$/g, "")
  if (param("apikey") !== "a".repeat(32)) {
    return Response.json({ ErrorCode: 3, Message: "Invalid API key" }, { status: 400 })
  }
  const site = "https://example.org/"
  const method = url.pathname.split("/").at(-1)
  if (method === "GetUserSites") {
    return Response.json({
      d: [
        { Url: "https://blog.example.org/", IsVerified: false },
        { Url: site, IsVerified: true },
      ],
    })
  }
  if (param("siteUrl") !== site) return denied()
  const date = (daysAgo) => `/Date(${Date.now() - daysAgo * 86_400_000})/`
  switch (method) {
    case "GetUrlInfo":
      if (param("url") !== page) return denied()
      return Response.json({
        d: { Url: page, LastCrawledDate: date(1), DiscoveryDate: date(7), HttpStatus: 200, IsPage: true },
      })
    case "GetPageStats":
      return Response.json({
        d: [{ Query: page, AvgImpressionPosition: 6.5, Impressions: 42, Clicks: 3, Date: date(1) }],
      })
    case "GetCrawlStats":
      return Response.json({ d: [{ InIndex: 17, Date: date(1) }] })
    default:
      throw new Error("Consulta inesperada a Bing en E2E: " + url.pathname)
  }
}

const lookup = dns.lookup
dns.lookup = async (host, options) =>
  host === "example.org" ? [{ address: "93.184.216.34", family: 4 }] : lookup(host, options)
const bingGet = mockBingGet(bingResponse)
const proof = "test-indexnow-proof"
const dailySitemaps = new Set()
let notified = false
https.get = (url, options, done) => {
  if (!(url instanceof URL) || url.origin !== "https://example.org") return bingGet(url, options, done)
  const files = new Map([
    ["/" + proof + ".txt", proof],
    ["/sitemap.xml", `<urlset><url><loc>${page}</loc></url></urlset>`],
    ["/guia", "<h1>Guía</h1>"],
  ])
  if (url.pathname === "/diario.xml") {
    // Cada prueba usa una URL distinta. La segunda descarga incorpora una publicación.
    const urls = [page, "https://example.org/blog"]
    if (dailySitemaps.has(url.href)) urls.push("https://example.org/nueva")
    dailySitemaps.add(url.href)
    files.set(url.pathname, `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`)
  }
  const body = files.get(url.pathname)
  const reply = Readable.from([Buffer.from(body || "")])
  const type = url.pathname === "/guia" ? "text/html" : "text/plain"
  done(Object.assign(reply, { statusCode: body ? 200 : 404, headers: { "content-type": type } }))
  return new EventEmitter()
}

function yandexResponse(url, request) {
  if (
    request.method !== "GET" ||
    request.headers.get("authorization") !== "OAuth test-yandex-server-token" ||
    url.href.includes("test-yandex-server-token")
  ) {
    return denied()
  }
  const hosts = "/v4/user/42/hosts"
  const host = hosts + "/https:example.org:443"
  const date = new Date().toISOString()
  switch (decodeURIComponent(url.pathname).replace(/\/$/, "")) {
    case "/v4/user":
      return Response.json({ user_id: 42 })
    case hosts:
      return Response.json({
        hosts: [
          {
            host_id: "https:blog.example.org:443",
            ascii_host_url: "https://blog.example.org/",
            verified: false,
          },
          { host_id: "https:example.org:443", ascii_host_url: "https://example.org/", verified: true },
        ],
      })
    case host + "/summary":
      return Response.json({
        sqi: 10,
        excluded_pages_count: 4,
        searchable_pages_count: 23,
        site_problems: {},
      })
    case host + "/important-urls":
      return Response.json({
        urls: [
          {
            url: "https://example.org/otra",
            update_date: date,
            change_indicators: [],
            search_status: { searchable: false, excluded_url_status: "ROBOTS_URL_ERROR" },
          },
        ],
      })
    case host + "/search-urls/in-search/samples":
      return Response.json({ count: 1, samples: [{ url: page, last_access: date, title: "Guía" }] })
    default:
      throw new Error("Consulta inesperada a Yandex en E2E: " + url.pathname)
  }
}

function braveResponse(url, request) {
  const token = "test-brave-server-token"
  const q = url.searchParams.get("q")
  if (
    request.method !== "GET" ||
    url.pathname !== "/res/v1/web/search" ||
    request.headers.get("x-subscription-token") !== token ||
    request.headers.has("authorization") ||
    request.headers.has("cookie") ||
    url.href.includes(token) ||
    url.searchParams.get("count") !== "20" ||
    url.searchParams.get("country") !== "ALL" ||
    url.searchParams.get("search_lang") !== "es" ||
    url.searchParams.get("result_filter") !== "web" ||
    url.searchParams.size !== 5
  )
    return denied()
  if (q === "límite") return new Response(token, { status: 429 })
  const results = [{ url: "https://other.example.com/" }, { url: "https://example.org/otra" }]
  if (q === "guía de ejemplo") results.push({ url: page + "#inicio" })
  return Response.json({ web: { results }, news: { results: [{ url: page }] } })
}

function analyticsResponse({ dimensions, dimensionFilterGroups, scope, dataState, endDate }) {
  const [dimension] = dimensions
  if (dimension === "date" && dataState === "all")
    return Response.json({ metadata: { firstIncompleteDate: endDate } })

  const previous = Date.now() - Date.parse(endDate) > 14 * 86_400_000
  if (scope === "generativeAi") {
    if (dimension === "query" || dimensionFilterGroups) return denied()
    const keys = dimension === "date" ? [endDate] : dimension === "page" ? [page] : []
    return Response.json({ rows: [{ keys, clicks: 2, impressions: previous ? 10 : 25 }] })
  }

  const other = "https://example.org/otra"
  const guide = { clicks: 4, impressions: 73, position: previous ? 9 : 7 }
  const opportunity = { clicks: 0, impressions: 11, position: 15 }
  const filter = dimensionFilterGroups?.[0]?.filters[0]
  if (filter) {
    if (filter.dimension !== "page" || filter.operator !== "equals" || filter.expression !== other)
      return denied()
    return Response.json({
      rows: [{ keys: dimension === "query" ? ["consulta específica de otra"] : [], ...opportunity }],
    })
  }
  if (!dimension) return Response.json({ rows: [{ clicks: 4, impressions: 84, position: 8 }] })
  return Response.json({
    rows: [
      { keys: [dimension === "page" ? page : "guía de ejemplo"], ...guide },
      { keys: [dimension === "page" ? other : "otra guía"], ...opportunity },
    ],
  })
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return original(input, init)

  const request = new Request(input, init)
  if (url.href === "https://api.indexnow.org/indexnow") {
    const { host, key, keyLocation, urlList } = await request.json()
    if (
      request.method !== "POST" ||
      host !== "example.org" ||
      key !== proof ||
      keyLocation !== "https://example.org/" + proof + ".txt" ||
      urlList.length !== 1 ||
      urlList[0] !== page ||
      notified
    )
      return denied()
    notified = true
    return new Response(null, { status: 202 })
  }
  if (url.origin === "https://api.search.brave.com") return braveResponse(url, request)
  if (url.origin === "https://api.webmaster.yandex.net") return yandexResponse(url, request)
  if (url.href === "https://oauth2.googleapis.com/token") {
    const body = new URLSearchParams(await request.text())
    const access = { access_token: "test-access", expires_in: 3600 }
    if (body.get("grant_type") === "authorization_code") {
      // El navegador devuelve el desafío PKCE como código de prueba.
      const challenge = createHash("sha256").update(body.get("code_verifier")).digest("base64url")
      if (challenge !== body.get("code")) return denied()
      renewed = needsConsent
      needsConsent = false
      return Response.json({
        ...access,
        refresh_token: "test-refresh",
        scope:
          "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/webmasters.readonly",
      })
    }
    return !needsConsent && body.get("refresh_token") === "test-refresh" ? Response.json(access) : denied()
  }

  if (request.headers.get("authorization") !== "Bearer test-access") return denied()
  switch (url.href) {
    case "https://openidconnect.googleapis.com/v1/userinfo":
      return Response.json({ sub: "owner", email_verified: true, email: "owner@example.org" })
    case sites:
      return Response.json({ siteEntry: [{ siteUrl, permissionLevel: "siteOwner" }] })
    case property + "/sitemaps":
      return Response.json({ sitemap: [] })
    case property + "/searchAnalytics/query":
      return analyticsResponse(await request.json())
    case "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect": {
      const body = await request.json()
      if (body.siteUrl !== siteUrl) return denied()
      if (body.inspectionUrl === "https://example.org/otra" && !renewed) {
        needsConsent = true
        return denied()
      }
      return Response.json({
        inspectionResult: {
          inspectionResultLink:
            "https://search.google.com/search-console/inspect?resource_id=sc-domain%3Aexample.org",
          indexStatusResult: {
            verdict: "PASS",
            coverageState: "URL en Google",
            lastCrawlTime: new Date(Date.now() - 86_400_000).toISOString(),
            googleCanonical: body.inspectionUrl,
          },
        },
      })
    }
    default:
      throw new Error("Consulta externa inesperada en E2E: " + url.pathname)
  }
}
