import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import type { Pool } from "pg"
import { braveAccess, braveConfigured, BraveError, checkBrave } from "../server/brave.ts"
import { InputError } from "../server/security.ts"

const site = { id: 42, property: "sc-domain:example.org", enabled: true, lastError: null }
const first = "https://example.org/a"
const second = "https://blog.example.org/b?id=2"
const key = "private-token+&"

function fixture(t: TestContext, data: unknown) {
  const previous = process.env.BRAVE_SEARCH_API_KEY
  const previousExpiry = process.env.BRAVE_SEARCH_EXPIRES_AT
  t.after(() => {
    if (previous === undefined) delete process.env.BRAVE_SEARCH_API_KEY
    else process.env.BRAVE_SEARCH_API_KEY = previous
    if (previousExpiry === undefined) delete process.env.BRAVE_SEARCH_EXPIRES_AT
    else process.env.BRAVE_SEARCH_EXPIRES_AT = previousExpiry
  })
  process.env.BRAVE_SEARCH_API_KEY = key
  delete process.env.BRAVE_SEARCH_EXPIRES_AT
  const calls: Request[] = []
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    calls.push(new Request(input, init))
    if (data instanceof Error) throw data
    return data instanceof Response ? data : Response.json(data)
  })
  const db = {
    async query(sql: string, [id, urls]: [number, string[]]) {
      assert.match(sql, /SELECT url FROM pages WHERE site_id=\$1 AND url=ANY/)
      assert.equal(id, site.id)
      return { rows: [second, first].filter((url) => urls.includes(url)).map((url) => ({ url })) }
    },
  } as unknown as Pool
  return { db, calls }
}

test("Brave consulta una vez y conserva la primera posición web de cada URL del sitio", async (t) => {
  const results = [
    "https://example.org.evil/a",
    "http://example.org/a",
    "https://EXAMPLE.org:443/a#nota",
    first,
    "https://example.org/otra",
    "https://blog.example.org/b",
    second,
  ].map((url) => ({ url, description: "private" }))
  const { db, calls } = fixture(t, {
    web: { results },
    news: { results: [{ url: second }] },
    query: { more_results_available: true },
  })
  const q = "café & té + azúcar"
  assert.deepEqual(braveAccess(), { state: "active", expiresAt: null })
  assert.equal(braveConfigured(), true)
  assert.deepEqual(await checkBrave(db, site, " " + q + " "), {
    examined: 7,
    matches: [
      { url: first, position: 3 },
      { url: second, position: 7 },
    ],
  })
  assert.equal(calls.length, 1)
  const [request] = calls
  const url = new URL(request.url)
  assert.equal(url.origin + url.pathname, "https://api.search.brave.com/res/v1/web/search")
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    q,
    count: "20",
    country: "ALL",
    search_lang: "es",
    result_filter: "web",
  })
  assert.equal(request.method, "GET")
  assert.equal(request.redirect, "error")
  assert.equal(request.cache, "no-store")
  assert.deepEqual([...request.headers], [["x-subscription-token", key]])
})

test("Brave limita el análisis a 20 resultados y respeta el prefijo de la propiedad", async (t) => {
  const results = [...Array(20).fill({ url: second }), { url: first }]
  const { db } = fixture(t, { web: { results } })
  assert.deepEqual(await checkBrave(db, { ...site, property: "https://example.org/" }, "prueba"), {
    examined: 20,
    matches: [],
  })
})

test("Brave admite una búsqueda sin sección web", async (t) => {
  const { db } = fixture(t, { type: "search", news: { results: [{ url: first }] } })
  process.env.BRAVE_SEARCH_EXPIRES_AT = ""
  assert.deepEqual(braveAccess(), { state: "active", expiresAt: null })
  assert.deepEqual(await checkBrave(db, site, "prueba"), { examined: 0, matches: [] })
})

for (const cutoff of ["2027-01-13T18:00:00Z", "2027-01-13T18:00:00.123Z"]) {
  test(`Brave bloquea nuevas consultas desde el instante de vencimiento ${cutoff}`, async (t) => {
    const { db, calls } = fixture(t, { web: { results: [] } })
    process.env.BRAVE_SEARCH_EXPIRES_AT = cutoff
    const deadline = Date.parse(cutoff)
    const expiresAt = new Date(deadline).toISOString()
    let now = deadline - 1
    t.mock.method(Date, "now", () => now)
    assert.deepEqual(braveAccess(), { state: "active", expiresAt })
    assert.equal(braveConfigured(), true)
    await checkBrave(db, site, "prueba")
    assert.equal(calls.length, 1)

    for (now of [deadline, deadline + 1]) {
      await assert.rejects(checkBrave(db, site, "prueba"), InputError)
      assert.equal(calls.length, 1)
      assert.deepEqual(braveAccess(), { state: "expired", expiresAt })
      assert.equal(braveConfigured(), false)
    }
  })
}

test("Brave no consulta si el vencimiento es imposible o carece de zona horaria", async (t) => {
  const { db, calls } = fixture(t, null)
  t.mock.method(Date, "now", () => Date.parse("2027-01-01T00:00:00Z"))
  for (const cutoff of ["2027-02-29T18:00:00Z", "2027-02-28T18:00:00"]) {
    process.env.BRAVE_SEARCH_EXPIRES_AT = cutoff
    assert.deepEqual(braveAccess(), { state: "invalid", expiresAt: null })
    assert.equal(braveConfigured(), false)
    await assert.rejects(checkBrave(db, site, "prueba"), InputError)
  }
  assert.equal(calls.length, 0)
})

test("Brave rechaza consultas y credenciales inválidas antes de gastar cuota", async (t) => {
  const { db, calls } = fixture(t, null)
  for (const query of [undefined, {}, 42, "", "  ", "a\nb", "a\0b", "a".repeat(201), "a ".repeat(76)])
    await assert.rejects(checkBrave(db, site, query), InputError)
  await assert.rejects(checkBrave(db, site, "prueba", AbortSignal.abort()), BraveError)
  for (const value of ["   ", "abc\ndef"]) {
    process.env.BRAVE_SEARCH_API_KEY = value
    assert.deepEqual(braveAccess(), { state: "missing", expiresAt: null })
    assert.equal(braveConfigured(), false)
    await assert.rejects(checkBrave(db, site, "prueba"), InputError)
  }
  assert.equal(calls.length, 0)
})

for (const [data, kind] of [
  [new Response(key, { status: 401 }), "auth"],
  [Response.json({ error: { code: "SUBSCRIPTION_TOKEN_INVALID", detail: key } }, { status: 422 }), "auth"],
  [new Response(key, { status: 402 }), "quota"],
  [new Response(key, { status: 429 }), "quota"],
  [new Response(key, { status: 503 }), "temporary"],
  [new Response(key), "temporary"],
  [{ web: { results: [null] } }, "temporary"],
  [new Error(key), "temporary"],
] as const) {
  test(`Brave protege los datos ante errores de tipo ${kind} (${data instanceof Response ? data.status : data.constructor.name})`, async (t) => {
    const { db, calls } = fixture(t, data)
    await assert.rejects(
      checkBrave(db, site, "prueba"),
      (error) => error instanceof BraveError && error.kind === kind && !error.message.includes(key),
    )
    assert.equal(calls.length, 1)
  })
}
