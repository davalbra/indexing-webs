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
let notified = false
https.get = (url, options, done) => {
  if (!(url instanceof URL) || url.origin !== "https://example.org") return bingGet(url, options, done)
  const files = new Map([
    ["/" + proof + ".txt", proof],
    ["/sitemap.xml", `<urlset><url><loc>${page}</loc></url></urlset>`],
    ["/guia", "<h1>Guía</h1>"],
  ])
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
      return Response.json({
        rows: [
          { keys: [page], clicks: 4, impressions: 73 },
          { keys: ["https://example.org/otra"], clicks: 0, impressions: 11 },
        ],
      })
    case "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect": {
      const body = await request.json()
      if (body.siteUrl !== siteUrl) return denied()
      if (body.inspectionUrl === "https://example.org/otra" && !renewed) {
        needsConsent = true
        return denied()
      }
      return Response.json({
        inspectionResult: {
          indexStatusResult: {
            verdict: "PASS",
            coverageState: "URL en Google",
            googleCanonical: body.inspectionUrl,
          },
        },
      })
    }
    default:
      throw new Error("Consulta externa inesperada en E2E: " + url.pathname)
  }
}
