import https from "node:https"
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

https.get = mockBingGet(bingResponse)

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

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return original(input, init)

  const request = new Request(input, init)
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
