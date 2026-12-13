import { createHash } from "node:crypto"

const original = globalThis.fetch
const siteUrl = "sc-domain:example.org"
const sites = "https://www.googleapis.com/webmasters/v3/sites"
const property = sites + "/" + encodeURIComponent(siteUrl)
const page = "https://example.org/guia"
const denied = () => Response.json({ error: "invalid_grant" }, { status: 401 })
let needsConsent = false
let renewed = false

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return original(input, init)

  const request = new Request(input, init)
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
