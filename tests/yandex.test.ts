import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { YandexError, YandexWebmaster } from "../server/yandex.ts"

const token = "private-token+&"
const site = "https://example.org/"
const host = { verified: true, host_id: "https:example.org:443", ascii_host_url: site }
const endpoint = "https://api.webmaster.yandex.net/v4/user"
const base = endpoint + "/42/hosts/" + host.host_id
const user = { user_id: 42 }
const hosts = { hosts: [host] }
const summary = { searchable_pages_count: 13, excluded_pages_count: 0 }
const unavailable = () => new Response("private-body", { status: 503 })

function fixture(t: TestContext, ...responses: unknown[]) {
  const calls: Request[] = []
  const api = new YandexWebmaster(token)
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    calls.push(new Request(input, init))
    const data = responses.shift()
    if (data instanceof Error) throw data
    return data instanceof Response ? data : Response.json(data)
  })
  return { api, calls }
}

test("Yandex usa OAuth solo en la cabecera y conserva el identificador de cada origen verificado", async (t) => {
  const { api, calls } = fixture(
    t,
    user,
    {
      hosts: [
        { ...host, ascii_host_url: "https://EXAMPLE.org:443" },
        host,
        { ...host, ascii_host_url: "http://example.org:8080", host_id: "http:example.org:8080" },
        { ...host, ascii_host_url: "http://example.org", host_id: "http:example.org:80", verified: false },
        { ...host, ascii_host_url: "https://other.org", host_id: "https:other.org:443", verified: "true" },
        { ...host, ascii_host_url: "https://www.example.org" },
        { ...host, ascii_host_url: "https://user@example.org/" },
        { ...host, ascii_host_url: "ftp://other.org", host_id: "ftp:other.org:21" },
        { ...host, ascii_host_url: "https://other.org/path", host_id: "https:other.org:443" },
        { ...host, ascii_host_url: "https://other.org", host_id: "https:other.org:443/../" },
        null,
      ],
    },
    { urls: [{ url: site, search_status: { searchable: true } }] },
    summary,
  )
  assert.deepEqual(await api.listSites(), [site, "http://example.org:8080/"])
  assert.equal(JSON.stringify(api), "{}")
  await assert.rejects(api.report("http://example.org/", [site]), { kind: "permission" })
  const result = await api.report("https://example.org", [site])
  assert.equal(result.pages.get(site)?.status, "indexed")
  assert.deepEqual(result.totals, { searchable: 13, excluded: 0 })
  assert.deepEqual(
    calls.map((call) => call.url),
    [endpoint, endpoint + "/42/hosts", base + "/important-urls", base + "/summary"],
  )
  for (const request of calls) {
    assert.equal(request.method, "GET")
    assert.equal(request.headers.get("authorization"), "OAuth " + token)
    assert.equal(request.redirect, "error")
    assert.equal(request.cache, "no-store")
  }
})

test("Yandex distingue el rastreo de la versión en búsqueda y respeta el veredicto explícito", async (t) => {
  const a = site + "a?id=2"
  const b = site + "b"
  const c = site + "c"
  const d = site + "d"
  const indexing_status = { http_code: 200, access_date: "2025-01-01T00:00:00.000+03:00" }
  const last_access = "2024-09-02T00:00:00,000+0300"
  const other = "https://www.example.org/c"
  const { api, calls } = fixture(
    t,
    user,
    hosts,
    {
      urls: [
        {
          url: a,
          indexing_status,
          search_status: { searchable: false, excluded_url_status: "NO_INDEX", last_access },
        },
        { url: b, indexing_status, search_status: { searchable: "false" } },
        { url: c, indexing_status: { http_code: 404 } },
        { url: d, indexing_status: { http_code: 999, access_date: "2024-09-31T00:00:00Z" } },
        { url: other, search_status: { searchable: true } },
      ],
    },
    {
      samples: [
        { url: a },
        { url: b, last_access },
        { url: other },
        { url: site + "extra" },
        { url: site, last_access },
      ],
      count: 5,
    },
    summary,
  )
  const { pages, warning } = await api.report(site, [a + "#fragment", b, c, d, other, site, site + "missing"])
  assert.equal(warning, undefined)
  assert.deepEqual([...pages.keys()], [a, b, c, site])
  assert.deepEqual(pages.get(a), {
    status: "excluded",
    detail: {
      verdict: "EXCLUDED",
      coverageState: "Directiva noindex",
      yandexSource: "important",
      httpStatus: 200,
      lastCrawlTime: "2024-12-31T21:00:00.000Z",
      searchDate: "2024-09-01T21:00:00.000Z",
    },
  })
  assert.equal(pages.get(b)?.status, "indexed")
  assert.equal(pages.get(b)?.detail.yandexSource, "sample")
  assert.equal(pages.get(b)?.detail.lastCrawlTime, "2024-12-31T21:00:00.000Z")
  assert.equal(pages.get(c)?.status, "unknown")
  assert.equal(pages.get(c)?.detail.httpStatus, 404)
  assert.equal(pages.get(site)?.detail.searchDate, "2024-09-01T21:00:00.000Z")
  assert.equal(pages.get(site)?.detail.lastCrawlTime, undefined)
  assert.equal(calls.length, 5)
})

test("Yandex deja de paginar al encontrar los objetivos o al llegar al límite de la muestra", async (t) => {
  const batch = { count: 5000, samples: Array.from({ length: 100 }, (_, i) => ({ url: site + i })) }
  const { api, calls } = fixture(
    t,
    user,
    hosts,
    { urls: [] },
    batch,
    { ...batch, samples: [{ url: site }] },
    summary,
    { urls: [] },
    ...Array(10).fill(batch),
    summary,
  )
  const found = await api.report(site, [site])
  assert.equal(found.pages.get(site)?.status, "indexed")
  assert.equal(found.warning, undefined)
  assert.equal(calls[3].url, base + "/search-urls/in-search/samples?offset=0&limit=100")
  assert.equal(calls[4].url, base + "/search-urls/in-search/samples?offset=100&limit=100")
  const limited = await api.report(site, [site, site + "0"])
  assert.equal(limited.pages.size, 1)
  assert.equal(limited.incomplete, true)
  assert.match(limited.warning ?? "", /1000/)
  assert.equal(calls.at(-2)?.url, base + "/search-urls/in-search/samples?offset=900&limit=100")
  assert.equal(calls.length, 18)
})

test("Yandex conserva datos parciales y distingue errores de páginas y totales", async (t) => {
  const samples = [{ url: site }]
  const { api } = fixture(
    t,
    user,
    hosts,
    unavailable(),
    { count: 1, samples },
    summary,
    { urls: [] },
    { count: 2, samples },
    unavailable(),
    summary,
    { urls: [] },
    { count: 0, samples: [] },
    { ...summary, excluded_pages_count: -1 },
    { urls: null },
    unavailable(),
  )
  for (let i = 0; i < 2; i++) {
    const result = await api.report(site, [site, site + "missing"])
    assert.equal(result.pages.get(site)?.status, "indexed")
    assert.equal(result.incomplete, true)
    assert.ok(result.warning)
    assert.doesNotMatch(result.warning, /private-/)
    assert.deepEqual(result.totals, { searchable: 13, excluded: 0 })
  }
  const result = await api.report(site, [site])
  assert.equal(result.totals, null)
  assert.match(result.warning ?? "", /totales/)
  assert.equal(result.incomplete, undefined)
  assert.equal(result.pages.size, 0)
  await assert.rejects(api.report(site, [site]), { kind: "temporary" })
})

test("Yandex distingue un sitio recién verificado de un recurso inexistente", async (t) => {
  const { api, calls } = fixture(
    t,
    user,
    hosts,
    Response.json({ error_code: "HOST_NOT_LOADED", error_message: token }, { status: 404 }),
    Response.json({ error_code: "HOST_NOT_FOUND" }, { status: 404 }),
  )
  await assert.rejects(api.report(site, [site]), (error: unknown) => {
    assert.ok(error instanceof YandexError)
    assert.equal(error.kind, "notReady")
    assert.doesNotMatch(error.message, /private-/)
    return true
  })
  assert.equal(calls.length, 3)
  await assert.rejects(api.report(site, [site]), { kind: "permission" })
})

test("Yandex bloquea entradas inválidas y propaga cancelaciones sin exponer secretos", async (t) => {
  assert.throws(() => new YandexWebmaster(""), { kind: "auth" })
  assert.throws(() => new YandexWebmaster("token\nprivate-"), { kind: "auth" })
  const { api, calls } = fixture(t, { user_id: "../" }, new Error(token), new Response("private-html"))
  await assert.rejects(api.report(site + "subdir", [site]), { kind: "invalid" })
  await assert.rejects(api.listSites(AbortSignal.abort(token)), { kind: "temporary" })
  assert.equal(calls.length, 0)
  for (let i = 0; i < 3; i++) {
    await assert.rejects(api.listSites(), (error: unknown) => {
      assert.ok(error instanceof YandexError)
      assert.equal(error.kind, "temporary")
      assert.doesNotMatch(String(error) + JSON.stringify(error), /private-/)
      return true
    })
  }
  assert.equal(calls.length, 3)
})

test("Los errores de autorización y cuota de Yandex detienen incluso un informe parcial", async (t) => {
  const failure = (status: number, error_code?: string) =>
    Response.json({ error_code, error_message: token }, { status })
  const { api, calls } = fixture(
    t,
    user,
    hosts,
    failure(403, "INVALID_OAUTH_TOKEN"),
    failure(404, "HOST_NOT_VERIFIED"),
    { urls: [] },
    failure(429),
    { urls: [] },
    { count: 0, samples: [] },
    failure(200, "QUOTA_EXCEEDED"),
    failure(401),
  )
  for (const kind of ["auth", "permission", "quota", "quota", "auth"]) {
    await assert.rejects(api.report(site, [site]), (error: unknown) => {
      assert.ok(error instanceof YandexError)
      assert.equal(error.kind, kind)
      assert.doesNotMatch(String(error) + JSON.stringify(error), /private-/)
      return true
    })
  }
  assert.equal(calls.length, 10)
})

test("Yandex avisa cuando faltan lotes y respeta la cancelación durante el informe", async (t) => {
  const { api, calls } = fixture(t, user, hosts, { urls: [] }, { count: 1, samples: [] }, summary)
  const result = await api.report(site, [site])
  assert.equal(result.incomplete, true)
  assert.match(result.warning ?? "", /muestra/)
  assert.equal(result.pages.size, 0)
  assert.equal(calls.length, 5)

  const controller = new AbortController()
  t.mock.method(globalThis, "fetch", async (_input: string, init: RequestInit) => {
    controller.abort(token)
    init.signal?.throwIfAborted()
    return Response.json({ urls: [] })
  })
  await assert.rejects(api.report(site, [site], controller.signal), {
    name: "YandexError",
    kind: "temporary",
  })
})
