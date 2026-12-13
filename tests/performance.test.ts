import assert from "node:assert/strict"
import { test } from "node:test"
import { GoogleConsole, GoogleError } from "../server/google.ts"
import { getPerformance, performancePeriods } from "../server/performance.ts"
import { InputError } from "../server/security.ts"
import { analyticsLimit } from "../shared/performance.ts"

const site = { id: 7, property: "https://example.org/blog/", enabled: false, lastError: null }
const page = site.property + "viajes?idioma=es"
const now = new Date("2026-03-12T06:59:00Z") // Aún es el 11 en el Pacífico.
const current = { startDate: "2026-02-10", endDate: "2026-03-09" }
const previous = { startDate: "2026-01-13", endDate: "2026-02-09" }
const cutoff = { metadata: { firstIncompleteDate: "2026-03-10" } }
const total = { clicks: 20, impressions: 1000, ctr: 0.02, position: 6.75 }
const query = { keys: ["turismo"], impressions: 100, clicks: 1, position: 10 }
const opportunity = { keys: ["viajes"], impressions: 500, clicks: 0, position: 3.5 }

function fixture(...responses: unknown[]) {
  const calls: Request[] = []
  const google = new GoogleConsole(
    { clientId: "client", clientSecret: "secret", refreshToken: "refresh" },
    async (url, init) => {
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ access_token: "private-token", expires_in: 3600 })
      calls.push(new Request(url, init))
      const response = responses.shift()
      return response instanceof Response ? response : Response.json(response)
    },
  )
  return { calls, google }
}

test("compara dos periodos consecutivos de 28 días al cambiar la hora del Pacífico", async () => {
  for (const metadata of [cutoff.metadata, { first_incomplete_date: "2026-03-10" }]) {
    const { google, calls } = fixture({ metadata })
    assert.deepEqual(await performancePeriods(site, google, undefined, now), { current, previous })
    assert.deepEqual(await calls[0].json(), {
      startDate: "2026-03-02",
      endDate: "2026-03-11",
      type: "web",
      dimensions: ["date"],
      rowLimit: 1000,
      dataState: "all",
    })
  }
})

test("sin metadatos reserva tres días y evita desplazar el periodo hasta la última impresión", async () => {
  const { google } = fixture({ rows: [{ ...total, keys: ["2026-03-03"] }] })
  const result = await performancePeriods(site, google, undefined, now)
  assert.deepEqual(result.current, { startDate: "2026-02-09", endDate: "2026-03-08" })
})

test("obtiene totales independientes, compara por clave y conserva las impresiones sin clics", async () => {
  const { google, calls } = fixture(
    cutoff,
    { rows: [total] },
    { rows: [query, opportunity, query] },
    { rows: [{ ...query, keys: [page] }] },
    { rows: [{ ...total, position: 7.25 }] },
    {
      rows: [
        { ...query, keys: ["anterior"] },
        { ...query, clicks: 3 },
      ],
    },
    {},
  )
  const report = await getPerformance(site, google, undefined, undefined, now)
  assert.deepEqual(report.current, { ...current, total })
  assert.deepEqual(report.previous, { ...previous, total: { ...total, position: 7.25 } })
  assert.equal(report.page, null)
  assert.equal(report.queries.length, 2)
  assert.deepEqual(report.queries[0], {
    key: "viajes",
    current: { clicks: 0, impressions: 500, position: 3.5, ctr: 0 },
    previous: null,
  })
  assert.deepEqual(report.queries[1].previous, { clicks: 3, impressions: 100, position: 10, ctr: 0.03 })
  assert.equal(report.pages[0].key, page)
  assert.equal(report.pages[0].previous, null)
  assert.equal(calls.length, 7)
  for (const [i, request] of calls.slice(1).entries()) {
    assert.equal(
      request.url,
      "https://www.googleapis.com/webmasters/v3/sites/" +
        encodeURIComponent(site.property) +
        "/searchAnalytics/query",
    )
    assert.equal(request.method, "POST")
    assert.equal(request.redirect, "error")
    assert.equal(request.headers.get("authorization"), "Bearer private-token")
    assert.deepEqual(await request.json(), {
      ...(i < 3 ? current : previous),
      type: "web",
      dimensions: [[], ["query"], ["page"]][i % 3],
      rowLimit: i % 3 === 0 ? 1 : analyticsLimit,
      dataState: "final",
    })
  }
})

test("filtra por página exacta en ambos periodos y distingue las filas omitidas de los ceros", async () => {
  const { calls, google } = fixture(cutoff, { rows: [total] }, {}, {}, {})
  const report = await getPerformance(site, google, page + "#contenido", undefined, now)
  assert.equal(report.page, page)
  assert.deepEqual(report.queries, [])
  assert.deepEqual(report.pages, [])
  assert.equal(report.previous.total, null)
  assert.deepEqual(report.current.total, total)
  assert.equal(calls.length, 5)
  for (const request of calls.slice(1)) {
    const data = await request.json()
    assert.deepEqual(data.dimensionFilterGroups, [
      { filters: [{ dimension: "page", operator: "equals", expression: page }] },
    ])
    assert.ok(!data.dimensions.includes("page"))
  }
})

test("rechaza filtros ajenos o inválidos y cancelaciones antes de consultar Google", async () => {
  const { calls, google } = fixture()
  for (const value of [
    "",
    1,
    null,
    {},
    "javascript:alert(1)",
    site.property + "../otro",
    "https://example.org.evil/blog/",
  ])
    await assert.rejects(getPerformance(site, google, value), InputError)
  await assert.rejects(getPerformance(site, google, undefined, AbortSignal.abort()), GoogleError)
  await assert.rejects(
    google.analytics(site.property, current, { page: "https://example.org/" }),
    GoogleError,
  )
  assert.equal(calls.length, 0)
})

test("no mezcla dominios ni conserva filas duplicadas o métricas imposibles", async () => {
  const { google } = fixture({
    rows: [
      { ...query, keys: ["https://example.net/blog/"] },
      { ...query, keys: [site.property], clicks: -1 },
      { ...query, keys: [site.property], impressions: 0 },
      { ...query, keys: [site.property], ctr: 1.1 },
      { ...query, keys: [page], position: 0 },
      { ...query, keys: [page] },
      null,
    ],
  })
  const { rows } = await google.analytics(site.property, current, { dimension: "page" })
  assert.deepEqual(rows, [{ key: page, clicks: 1, impressions: 100, ctr: 0.01, position: null }])
})

test("rechaza datos provisionales con fecha inválida, errores y respuestas corruptas sin filtrar secretos", async () => {
  const { google } = fixture(
    { metadata: { firstIncompleteDate: "2026-02-30" } },
    { rows: "private-error" },
    Response.json({ error: "private-token" }, { status: 429 }),
  )
  for (const code of ["temporary", "temporary", "quota"]) {
    await assert.rejects(getPerformance(site, google, undefined, undefined, now), (error) => {
      assert.ok(error instanceof GoogleError)
      assert.equal(error.code, code)
      assert.doesNotMatch(error.message, /private-/)
      return true
    })
  }
})

test("rechaza resultados web generales que traen posición al pedir el alcance de IA", async () => {
  const { google, calls } = fixture({ rows: [{ ...total, position: undefined }] }, { rows: [total] })
  const options = { scope: "generativeAi" } as const
  const { rows } = await google.analytics(site.property, current, options)
  assert.equal((await calls[0].json()).scope, "generativeAi")
  assert.equal(rows[0].position, null)
  await assert.rejects(google.analytics(site.property, current, options), /específico de IA/)
  await assert.rejects(
    google.analytics(site.property, current, { ...options, dimension: "query" }),
    GoogleError,
  )
  assert.equal(calls.length, 2)
})

test("las consultas largas se recortan por tamaño sin modificar el total de Google", async () => {
  const rows = Array.from({ length: 950 }, (_, index) => ({
    keys: [String(index) + "ñ".repeat(1200)],
    impressions: 1000 + index,
    clicks: 0,
    position: 20,
  }))
  const { google } = fixture(cutoff, { rows: [total] }, { rows }, {}, {}, {}, {})
  const report = await getPerformance(site, google, undefined, undefined, now)
  assert.ok(report.queries.length < rows.length)
  assert.equal(report.queries[0].current.impressions, 1949)
  assert.ok(Buffer.byteLength(JSON.stringify(report.queries)) <= 1_900_000)
  assert.deepEqual(report.current.total, total)
})
