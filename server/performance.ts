import type { Site } from "../shared/model.ts"
import {
  analyticsLimit,
  type Metrics,
  type PerformanceReport,
  type PerformanceRow,
  type SearchPeriod,
} from "../shared/performance.ts"
import type { AnalyticsRow, GoogleConsole } from "./google.ts"
import { InputError } from "./security.ts"
import { normalize } from "./urls.ts"

type Analytics = Pick<GoogleConsole, "analytics">

// Se restan días de calendario a la fecha del Pacífico, sin convertir medianoches locales.
function before(day: string, days: number) {
  return new Date(Date.parse(day) - days * 86_400_000).toISOString().slice(0, 10)
}

export async function performancePeriods(
  site: Site,
  google: Analytics,
  signal?: AbortSignal,
  now = new Date(),
) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(now)
  const { firstIncompleteDate } = await google.analytics(
    site.property,
    { startDate: before(today, 9), endDate: today },
    { dimension: "date", dataState: "all" },
    signal,
  )
  // Las propiedades sin tráfico reciente pueden carecer de metadatos. Reservamos tres días
  // de margen y solicitamos siempre los informes con dataState final.
  const endDate = firstIncompleteDate ? before(firstIncompleteDate, 1) : before(today, 3)
  return {
    current: { startDate: before(endDate, 27), endDate },
    previous: { startDate: before(endDate, 55), endDate: before(endDate, 28) },
  }
}

function metrics({ clicks, impressions, ctr, position }: AnalyticsRow): Metrics {
  return { clicks, impressions, ctr, position }
}

function compare(current: AnalyticsRow[], previous: AnalyticsRow[]) {
  const history = new Map(previous.map((row) => [row.key, metrics(row)]))
  const rows: PerformanceRow[] = []
  // Reserva espacio por desglose para que las URL o consultas largas no superen los 4 MB.
  let available = 1_900_000
  for (const row of current.sort((a, b) => b.impressions - a.impressions)) {
    const match = { key: row.key, current: metrics(row), previous: history.get(row.key) ?? null }
    available -= Buffer.byteLength(JSON.stringify(match)) + 1
    if (available < 0) break
    rows.push(match)
  }
  return rows
}

export async function getPerformance(
  site: Site,
  google: Analytics,
  input?: unknown,
  signal?: AbortSignal,
  now = new Date(),
): Promise<PerformanceReport> {
  const page = typeof input === "string" ? (normalize(input, site.property) ?? undefined) : undefined
  if (input !== undefined && !page) throw new InputError("Elige una página de la propiedad seleccionada.")
  const { current, previous } = await performancePeriods(site, google, signal, now)

  async function period(range: SearchPeriod) {
    // El total sin dimensiones incluye las consultas anónimas. Se filtra por la URL
    // exacta en el detalle, donde Google agrega por página en vez de por propiedad.
    const [totals, queries, pages] = await Promise.all([
      google.analytics(site.property, range, { page }, signal),
      google.analytics(site.property, range, { page, dimension: "query", rowLimit: analyticsLimit }, signal),
      page
        ? undefined
        : google.analytics(site.property, range, { dimension: "page", rowLimit: analyticsLimit }, signal),
    ])
    const total = totals.rows[0] ? metrics(totals.rows[0]) : null
    return { summary: { ...range, total }, queries: queries.rows, pages: pages?.rows ?? [] }
  }

  const [recent, prior] = await Promise.all([period(current), period(previous)])
  return {
    current: recent.summary,
    previous: prior.summary,
    page: page ?? null,
    queries: compare(recent.queries, prior.queries),
    pages: compare(recent.pages, prior.pages),
  }
}
