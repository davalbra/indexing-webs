import test from "node:test"
import assert from "node:assert/strict"
import { getAIVisibility } from "../server/ai.ts"
import { GoogleConsole, GoogleError } from "../server/google.ts"
import { aiPageLimit } from "../shared/ai.ts"

const site = { id: 11, property: "sc-domain:example.org", enabled: true, lastError: null }
const now = new Date("2026-12-13T17:00:00Z")

function source(empty = false, code = 200) {
  const calls: Record<string, unknown>[] = []
  const google = new GoogleConsole(
    { clientId: "id", clientSecret: "fake", refreshToken: "fake-refresh" },
    async (url, init) => {
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ access_token: "fake-access", expires_in: 3600 })
      assert.equal(
        url,
        "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.org/searchAnalytics/query",
      )
      const body = JSON.parse(String(init?.body))
      calls.push(body)
      if (body.dataState === "all") return Response.json({ metadata: { firstIncompleteDate: "2026-12-12" } })
      if (code !== 200) return Response.json({ error: "private-error" }, { status: code })
      if (empty) return Response.json({ responseAggregationType: "byProperty" })
      const current = body.endDate === "2026-12-11"
      const row = (key: string, impressions: number) => ({ keys: [key], clicks: 0, impressions })
      switch (body.dimensions[0]) {
        case "page":
          return Response.json({
            rows: current
              ? [
                  row("https://example.org/two", 4),
                  row("https://example.org/one", 7),
                  row("https://outside.example/", 121),
                ]
              : [row("https://example.org/previous", 3), row("https://example.org/one", 2)],
          })
        case "date":
          return Response.json({ rows: [row("2026-11-22", 3), row("2026-11-18", 5), row("2026-12-12", 101)] })
        default:
          return Response.json({ rows: [{ clicks: current ? 1 : 0, impressions: current ? 8 : 4 }] })
      }
    },
  )
  return { calls, google }
}
test("IA usa el total de la propiedad, dos periodos cerrados y fechas sin mezclar consultas ni posiciones", async () => {
  const { calls, google } = source()
  const report = await getAIVisibility(site, google, undefined, now)
  assert.equal(calls.length, 6)
  for (const query of calls.slice(1)) {
    assert.equal(query.scope, "generativeAi")
    assert.equal(query.dataState, "final")
    assert.equal(query.type, "web")
    assert.ok([undefined, "date", "page"].includes((query.dimensions as string[])[0]))
    if ((query.dimensions as string[])[0] === "page") assert.equal(query.rowLimit, aiPageLimit)
  }
  assert.deepEqual(report.current, {
    startDate: "2026-11-14",
    endDate: "2026-12-11",
    total: { impressions: 8, clicks: 1, ctr: 0.125 },
  })
  assert.deepEqual(report.previous, {
    startDate: "2026-10-17",
    endDate: "2026-11-13",
    total: { impressions: 4, clicks: 0, ctr: 0 },
  })
  assert.deepEqual(
    report.pages.map(({ url, current, previous }) => [url, current?.impressions, previous?.impressions]),
    [
      ["https://example.org/one", 7, 2],
      ["https://example.org/two", 4, undefined],
      ["https://example.org/previous", undefined, 3],
    ],
  )
  assert.deepEqual(
    report.days.map((d) => d.day),
    ["2026-11-18", "2026-11-22"],
  )
  assert.doesNotMatch(JSON.stringify(report), /position|private-|fake-/)
})
test("IA conserva la ausencia de datos y distingue cuotas y propiedades no compatibles", async () => {
  const report = await getAIVisibility(site, source(true).google, undefined, now)
  assert.equal(report.current.total, null)
  assert.equal(report.previous.total, null)
  assert.deepEqual(report.pages, [])
  assert.deepEqual(report.days, [])
  for (const code of [400, 429, 503])
    await assert.rejects(getAIVisibility(site, source(false, code).google, undefined, now), (error) => {
      assert.ok(error instanceof GoogleError)
      assert.equal(error.code, code === 400 ? "invalid" : code === 429 ? "quota" : "temporary")
      if (code === 400) assert.match(error.message, /informe de IA/)
      assert.doesNotMatch(error.message, /private-error/)
      return true
    })
})
