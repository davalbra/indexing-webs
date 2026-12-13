import { aiPageLimit, type AIMetrics, type AIReport } from "../shared/ai.ts"
import type { Site } from "../shared/model.ts"
import type { SearchPeriod } from "../shared/performance.ts"
import { GoogleError, type AnalyticsRow, type GoogleConsole } from "./google.ts"
import { performancePeriods } from "./performance.ts"

function metrics(row: AnalyticsRow): AIMetrics {
  const { clicks, impressions, ctr } = row
  return { clicks, impressions, ctr }
}

// La consulta sin dimensiones mide la propiedad. Google puede agrupar varios enlaces
// en una sola impresión, así que la suma de páginas no sirve de total.
export async function getAIVisibility(
  site: Site,
  google: Pick<GoogleConsole, "analytics">,
  signal?: AbortSignal,
  now = new Date(),
): Promise<AIReport> {
  const { current, previous } = await performancePeriods(site, google, signal, now)
  async function request(range: SearchPeriod, dimension?: "date" | "page") {
    try {
      const { rows } = await google.analytics(
        site.property,
        range,
        {
          scope: "generativeAi",
          dimension,
          rowLimit: dimension === "date" ? 28 : aiPageLimit,
        },
        signal,
      )
      return rows
    } catch (error) {
      if (error instanceof GoogleError && error.code === "invalid") {
        throw new GoogleError(
          "invalid",
          "Google no admite el informe de IA para esta propiedad. Puedes seguir consultando el rendimiento general.",
        )
      }
      throw error
    }
  }

  async function period(range: SearchPeriod) {
    const [total, pages] = await Promise.all([request(range), request(range, "page")])
    return {
      report: { ...range, total: total[0] ? metrics(total[0]) : null },
      pages: new Map(pages.map((row) => [row.key, metrics(row)])),
    }
  }
  const [recent, prior, dates] = await Promise.all([
    period(current),
    period(previous),
    request(current, "date"),
  ])
  const urls = new Set([...recent.pages.keys(), ...prior.pages.keys()])
  return {
    current: recent.report,
    previous: prior.report,
    pages: [...urls]
      .map((url) => ({ url, current: recent.pages.get(url) ?? null, previous: prior.pages.get(url) ?? null }))
      .sort(
        (a, b) =>
          (b.current?.impressions ?? 0) - (a.current?.impressions ?? 0) ||
          (b.previous?.impressions ?? 0) - (a.previous?.impressions ?? 0) ||
          a.url.localeCompare(b.url),
      ),
    days: dates
      .map((row) => ({ day: row.key, metrics: metrics(row) }))
      .sort((a, b) => a.day.localeCompare(b.day)),
  }
}
