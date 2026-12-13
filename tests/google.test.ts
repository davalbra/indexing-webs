import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { GoogleConsole, GoogleError } from "../server/google.ts"

const redirect = "https://example.org/api/google/callback"
const scope = "openid email https://www.googleapis.com/auth/webmasters.readonly"
const owner = "owner@example.org"
const identity = { email: owner, email_verified: true, sub: "owner-id" }
const client = { clientId: "web.apps.googleusercontent.com", clientSecret: "private-client" }
const tokens = {
  access_token: "private-access",
  expires_in: 3600,
  refresh_token: "private-refresh",
  token_type: "Bearer",
  scope,
}

function fixture() {
  const calls: Request[] = []
  const replies: Array<Response | Promise<Response> | Error> = []
  const fetcher: typeof fetch = async (url, init) => {
    calls.push(new Request(url, init))
    const reply = replies.shift()
    if (!reply || reply instanceof Error) throw reply
    return reply
  }
  const google = new GoogleConsole({ ...client, refreshToken: tokens.refresh_token }, fetcher)
  const open = () => new GoogleConsole(client, fetcher)
  return { google, open, calls, replies }
}

function authorize(google: GoogleConsole) {
  const { url, state, verifier } = google.begin(redirect)
  const callback = new URLSearchParams({ code: "private-code", state })
  return { url: new URL(url), callback, context: { state, verifier, redirectUri: redirect } }
}

function failure(code: GoogleError["code"]) {
  return (error: unknown) => {
    assert.ok(error instanceof GoogleError)
    assert.equal(error.code, code)
    assert.doesNotMatch(String(error), /private-/)
    return true
  }
}

test("OAuth web usa PKCE y canjea el código en otra instancia sin conservar credenciales", async () => {
  const { open, calls, replies } = fixture()
  const { url, callback, context } = authorize(open())
  const query = url.searchParams
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth")
  assert.equal(query.get("scope"), scope)
  assert.equal(query.get("access_type"), "offline")
  assert.equal(query.get("prompt"), "consent")
  assert.equal(query.get("redirect_uri"), redirect)
  assert.equal(query.get("code_challenge_method"), "S256")
  assert.doesNotMatch(url.href, /private-|code_verifier/)
  assert.equal(query.get("state"), context.state)
  replies.push(Response.json(tokens), Response.json(identity))
  assert.deepEqual(await open().finish(callback, context, owner), {
    refreshToken: tokens.refresh_token,
    subject: identity.sub,
  })
  const exchange = calls[0]
  assert.equal(exchange.url, "https://oauth2.googleapis.com/token")
  assert.equal(exchange.redirect, "error")
  assert.equal(exchange.method, "POST")
  const form = new URLSearchParams(await exchange.text())
  assert.equal(form.get("redirect_uri"), redirect)
  assert.equal(form.get("code"), "private-code")
  assert.equal(form.get("grant_type"), "authorization_code")
  assert.equal(form.get("client_secret"), client.clientSecret)
  const verifier = form.get("code_verifier")!
  assert.match(verifier, /^[\w-]{43,128}$/)
  assert.equal(query.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"))
  assert.equal(verifier, context.verifier)
  assert.equal(JSON.stringify(open()), "{}")
  await assert.rejects(open().listSites(), failure("auth"))
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, "https://openidconnect.googleapis.com/v1/userinfo")
})

test("solo la cuenta configurada con correo verificado puede entrar", async () => {
  const { open, replies } = fixture()
  for (const patch of [{ email: "other@example.org" }, { email_verified: false }, { sub: "" }]) {
    const { callback, context } = authorize(open())
    replies.push(Response.json(tokens), Response.json({ ...identity, ...patch }))
    await assert.rejects(open().finish(callback, context, owner), failure("permission"))
  }
})

test("rechaza clientes incompletos, retornos inseguros, estados ambiguos y consentimientos denegados", async () => {
  const { open, calls } = fixture()
  const google = open()
  assert.throws(() => new GoogleConsole({ ...client, clientSecret: "" }), failure("invalid"))
  for (const bad of ["invalid", "http://example.org/", "https://user@example.org/", "javascript:alert(1)"]) {
    assert.throws(() => google.begin(bad), failure("invalid"))
  }
  for (const local of ["http://127.0.0.1:3000/", "http://localhost:3000/", "http://[::1]/callback"]) {
    assert.equal(new URL(google.begin(local).url).searchParams.get("redirect_uri"), local)
  }
  const { callback, context } = authorize(google)
  const other = authorize(google)
  assert.notEqual(context.verifier, other.context.verifier)
  await assert.rejects(google.finish(callback, other.context, owner), failure("auth"))
  for (const key of ["code", "state", "error"]) {
    const duplicate = new URLSearchParams(callback)
    duplicate.append(key, "private-other")
    await assert.rejects(google.finish(duplicate, context, owner), failure("auth"))
  }
  await assert.rejects(google.finish(callback, { ...context, verifier: "" }, owner), failure("auth"))
  assert.equal(calls.length, 0)
})

test("un canje incompleto o con otro permiso falla sin exponer la respuesta", async () => {
  const { open, replies } = fixture()
  for (const patch of [
    { scope: undefined },
    { scope: "other" },
    { scope: scope + " https://www.googleapis.com/auth/webmasters" },
    { refresh_token: "" },
    { access_token: "" },
    { expires_in: -1 },
  ]) {
    const { callback, context } = authorize(open())
    replies.push(Response.json({ ...tokens, ...patch }))
    await assert.rejects(open().finish(callback, context, owner), failure("auth"))
  }
})

test("filtra propiedades y conserva el resultado de indexación en español", async () => {
  const { google, calls, replies } = fixture()
  const site = "sc-domain:example.org"
  const url = "https://www.example.org/item"
  const link = "https://search.google.com/search-console/inspect?id=abc"
  const status = {
    verdict: "NEUTRAL",
    coverageState: "Página con redirección",
    lastCrawlTime: "2026-01-02T13:00:00Z",
    indexingState: "INDEXING_ALLOWED",
    robotsTxtState: "ALLOWED",
    pageFetchState: "SUCCESSFUL",
    googleCanonical: url + "/",
    userCanonical: url,
    crawledAs: "MOBILE",
    sitemap: ["https://www.example.org/sitemap.xml"],
  }
  replies.push(
    Response.json(tokens),
    Response.json({
      siteEntry: [
        { siteUrl: site, permissionLevel: "siteOwner" },
        { siteUrl: site, permissionLevel: "siteRestrictedUser" },
        { siteUrl: "https://example.org/sub/", permissionLevel: "siteFullUser" },
        { siteUrl: "sc-domain:unverified.org", permissionLevel: "siteUnverifiedUser" },
        { siteUrl: "sc-creator-profile:example.org/person", permissionLevel: "siteOwner" },
      ],
    }),
    Response.json({
      inspectionResult: {
        inspectionResultLink: link,
        ampResult: { verdict: "PASS" },
        indexStatusResult: { ...status, referringUrls: ["private-unneeded"] },
      },
    }),
  )
  assert.deepEqual(await google.listSites(), [site, "https://example.org/sub/"])
  assert.deepEqual(await google.inspect(site, url), { ...status, inspectionResultLink: link })
  assert.equal(calls[1].url, "https://www.googleapis.com/webmasters/v3/sites")
  assert.equal(calls[1].method, "GET")
  assert.equal(calls[2].url, "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect")
  assert.equal(calls[2].headers.get("authorization"), "Bearer private-access")
  assert.equal(calls[2].method, "POST")
  assert.deepEqual(await calls[2].json(), { siteUrl: site, inspectionUrl: url, languageCode: "es" })
  replies.push(
    Response.json({
      inspectionResult: { indexStatusResult: {}, inspectionResultLink: "javascript:alert(1)" },
    }),
  )
  assert.deepEqual(await google.inspect(site, url), { verdict: "VERDICT_UNSPECIFIED", coverageState: "" })
  replies.push(Response.json({ inspectionResult: {} }))
  await assert.rejects(google.inspect(site, url), failure("temporary"))
})

const property = "sc-domain:example.org"
const range = { startDate: "2026-01-01", endDate: "2026-01-31" }

test("descubre los sitemaps HTTPS de la propiedad en una consulta y elimina duplicados", async () => {
  const { google, calls, replies } = fixture()
  const index = "https://example.org/index.xml"
  const child = "https://blog.example.org/posts.xml?lang=es"
  replies.push(
    Response.json(tokens),
    Response.json({
      sitemap: [
        { path: index, isSitemapsIndex: true },
        { path: "https://EXAMPLE.org:443/index.xml#top" },
        { path: child },
        { path: "http://example.org/old.xml" },
        { path: "https://example.org:8443/private.xml" },
        { path: "https://example.org.bad.test/index.xml" },
        { path: "https://user@example.org/list.xml" },
        { path: "/other.xml" },
        { path: 1 },
        null,
      ],
    }),
  )
  assert.deepEqual(await google.listSitemaps(property), [index, child])
  assert.equal(calls.length, 2)
  assert.equal(calls[1].method, "GET")
  assert.equal(
    calls[1].url,
    "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.org/sitemaps",
  )
  assert.equal(calls[1].headers.get("authorization"), "Bearer private-access")
  assert.equal(calls[1].body, null)
})

test("consulta datos finales por página, conserva las fechas y admite impresiones sin clics", async () => {
  const { google, calls, replies } = fixture()
  const prefix = "https://example.org/blog/"
  const article = prefix + "noticias?id=1"
  const row = { keys: [article], clicks: 3, impressions: 27 }
  replies.push(
    Response.json(tokens),
    Response.json({
      rows: [
        row,
        { ...row, keys: [article + "#section"], clicks: 1 },
        { ...row, keys: [prefix], clicks: 0 },
        { ...row, keys: [prefix + "sin-vistas"], impressions: 0 },
        { ...row, keys: [prefix + "error"], impressions: "27" },
        { ...row, keys: [prefix + "otro"], clicks: -1 },
        { ...row, keys: [prefix + "../fuera"] },
        { ...row, keys: ["javascript:alert(1)"] },
        { ...row, keys: [] },
        null,
      ],
    }),
  )
  assert.deepEqual(await google.topPages(prefix, range), [
    { url: article, clicks: 3, impressions: 27 },
    { url: prefix, clicks: 0, impressions: 27 },
  ])
  assert.equal(calls.length, 2)
  assert.equal(calls[1].method, "POST")
  assert.equal(
    calls[1].url,
    "https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fexample.org%2Fblog%2F/searchAnalytics/query",
  )
  assert.equal(calls[1].headers.get("content-type"), "application/json")
  assert.deepEqual(await calls[1].json(), {
    ...range,
    dimensions: ["page"],
    rowLimit: 100,
    dataState: "final",
  })
})

test("limita a 100 las páginas con impresiones sin paginar y permite un solo día", async () => {
  const { google, calls, replies } = fixture()
  const rows = Array.from({ length: 101 }, (_, i) => ({
    keys: ["http://example.org/" + i],
    clicks: 0,
    impressions: 1,
  }))
  replies.push(Response.json(tokens), Response.json({ rows }))
  const pages = await google.topPages(property, { startDate: range.endDate, endDate: range.endDate })
  assert.equal(pages.length, 100)
  assert.equal(pages[99].url, "http://example.org/99")
  assert.equal(calls.length, 2)
})

test("distingue respuestas vacías, fallos de Google y formatos inesperados al descubrir URLs", async () => {
  const { google, calls, replies } = fixture()
  replies.push(
    Response.json(tokens),
    Response.json({}),
    Response.json({ responseAggregationType: "byPage" }),
    Response.json({ sitemap: {} }),
    Response.json({ rows: "private-error" }),
    new Response("private-error", { status: 403 }),
    new Response("private-error", { status: 429 }),
  )
  assert.deepEqual(await Promise.all([google.listSitemaps(property), google.topPages(property, range)]), [
    [],
    [],
  ])
  await assert.rejects(google.listSitemaps(property), failure("temporary"))
  await assert.rejects(google.topPages(property, range), failure("temporary"))
  await assert.rejects(google.listSitemaps(property), failure("permission"))
  await assert.rejects(google.topPages(property, range), failure("quota"))
  assert.equal(calls.length, 7)
})

test("evita solicitudes de descubrimiento sin autorización, canceladas o con parámetros inválidos", async () => {
  const { google, open, calls } = fixture()
  await assert.rejects(open().listSitemaps(property), failure("auth"))
  await assert.rejects(google.listSitemaps(".."), failure("invalid"))
  await assert.rejects(google.topPages(property, { ...range, endDate: "2026-02-30" }), failure("invalid"))
  await assert.rejects(google.topPages(property, { ...range, endDate: "2025-12-31" }), failure("invalid"))
  const cancelled = AbortSignal.abort("private-reason")
  await assert.rejects(google.listSitemaps(property, cancelled), failure("temporary"))
  await assert.rejects(google.topPages(property, range, cancelled), failure("temporary"))
  assert.equal(calls.length, 0)
})

test("comparte la renovación entre consultas y reintenta un 401 una sola vez", async () => {
  const { google, calls, replies } = fixture()
  replies.push(
    Response.json({ ...tokens, refresh_token: undefined }),
    Response.json({}),
    Response.json({}),
    new Response(null, { status: 401 }),
    Response.json({ ...tokens, access_token: "another", refresh_token: undefined }),
    new Response(null, { status: 401 }),
  )
  await Promise.all([google.listSites(), google.listSites()])
  assert.equal(calls.length, 3)
  const form = new URLSearchParams(await calls[0].text())
  assert.equal(form.get("grant_type"), "refresh_token")
  assert.equal(form.get("refresh_token"), tokens.refresh_token)
  assert.equal(calls[1].headers.get("authorization"), "Bearer private-access")
  assert.equal(calls[2].headers.get("authorization"), "Bearer private-access")
  await assert.rejects(google.listSites(), failure("auth"))
  assert.equal(calls[5].headers.get("authorization"), "Bearer another")
  assert.equal(calls.length, 6)
})

test("renueva ante caducidad y comunica la revocación sin filtrar detalles", async () => {
  const { google, replies } = fixture()
  replies.push(
    Response.json({ ...tokens, expires_in: 1 }),
    Response.json({}),
    Response.json({ error: "invalid_grant", error_description: "private-grant" }, { status: 400 }),
  )
  assert.deepEqual(await google.listSites(), [])
  await assert.rejects(google.listSites(), failure("auth"))
})

test("los errores de Google y red se clasifican sin filtrar la respuesta", async () => {
  const { google, replies } = fixture()
  replies.push(Response.json(tokens))
  for (const [status, expected, reason] of [
    [403, "quota", "userRateLimitExceeded"],
    [403, "permission", "forbidden"],
    [429, "quota"],
    [500, "temporary"],
    [400, "invalid"],
  ] as const) {
    replies.push(Response.json({ error: { message: "private-error", errors: [{ reason }] } }, { status }))
    await assert.rejects(google.listSites(), failure(expected))
  }
  replies.push(new Error("private-network"), new Response("private-html"))
  await assert.rejects(google.listSites(), failure("temporary"))
  await assert.rejects(google.listSites(), failure("temporary"))
})

test("la inspección valida la propiedad antes de usar el token y elimina fragmentos", async () => {
  const { google, calls, replies } = fixture()
  const prefix = "https://example.org/blog/"
  for (const [site, page] of [
    [property, "https://example.org.other.test/"],
    [property, "/incompleta"],
    [prefix, "https://example.org/otra/"],
    [prefix.slice(0, -1), prefix],
    ["..", prefix],
  ])
    await assert.rejects(google.inspect(site, page), failure("invalid"))
  assert.equal(calls.length, 0)
  replies.push(
    Response.json({ ...tokens, scope: undefined }),
    Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS" } } }),
  )
  await google.inspect(prefix, prefix + "post?lang=es#titulo")
  assert.deepEqual(await calls[1].json(), {
    siteUrl: prefix,
    inspectionUrl: prefix + "post?lang=es",
    languageCode: "es",
  })
})
