import type { Priority } from "./priorities.ts"

export type Inspection = {
  verdict: string
  coverageState: string
  lastCrawlTime?: string
  discoveryTime?: string
  yandexSource?: "important" | "sample"
  searchDate?: string
  httpStatus?: number
  robotsTxtState?: string
  indexingState?: string
  pageFetchState?: string
  googleCanonical?: string
  userCanonical?: string
  crawledAs?: string
  inspectionResultLink?: string
  sitemap?: string[]
}

export type Status = "indexed" | "excluded" | "pending" | "unknown"
export type Counts = Record<Status, number>
export type Site = { id: number; property: string; enabled: boolean; lastError: string | null }
export type EngineChoice = { property: string; eligible: number; inUse: boolean }
export type BingPerformance = {
  date: string
  position: number | null
  impressions: number
  clicks: number
}
export type BingSite = {
  property: string
  eligible: number
  pending: number
  crawled: number
  discovered: number
  noData: number
  errors: number
  used: number
  lastCheck: string | null
  lastError: string | null
  statsError: string | null
  index: { date: string; inIndex: number } | null
}
export type BingPage = {
  checkedAt: string | null
  detail: Inspection | null
  error: string | null
  performance: BingPerformance | null
}
export type YandexSite = Counts & {
  property: string
  eligible: number
  awaitingData: boolean
  lastCheck: string | null
  lastError: string | null
  statsError: string | null
  totals: { searchable: number; excluded: number } | null
  totalsAt: string | null
}
export type YandexPage = {
  status: Status
  checkedAt: string | null
  detail: Inspection | null
  error: string | null
}
export type IndexNowReport = {
  checked: number
  sent: number
  receipt: 200 | 202 | null
  baseline: boolean
  skipped: number
}
export type BraveAccess = {
  state: "active" | "missing" | "expired" | "invalid"
  expiresAt: string | null
}
export type IndexNowStatus = {
  configured: boolean
  compatible: boolean
  host: string | null
  linked: boolean
  pages: number
  latestCheck: string | null
  lastError: string | null
  skipped: number
  notification: { count: number; receipt: 200 | 202; at: string } | null
}
export type PageRow = {
  id: number
  url: string
  status: Status
  checkedAt: string | null
  lastCrawl: string | null
  coverage: string | null
  error: string | null
  bing: BingPage | null
  yandex: YandexPage | null
}
export type Change = {
  id: number
  pageId: number
  url: string
  previous: Status
  status: Status
  date: string
  coverage: string
}
export type History = {
  page: PageRow
  detail: Inspection | null
  entries: { date: string; status: Status; coverage: string }[]
  bingEntries: { date: string; coverage: string }[]
  yandexEntries: { date: string; status: Status; coverage: string }[]
}
export type Summary = {
  sites: Site[]
  site: Site | null
  bing: { configured: boolean; site: BingSite | null }
  yandex: { configured: boolean; site: YandexSite | null }
  indexNow: IndexNowStatus
  brave: BraveAccess
  braveConfigured: boolean
  counts: Counts
  exclusions: { coverage: string; count: number }[]
  errors: number
  series: (Counts & { day: string })[]
  changes: Change[]
  unreadAlerts: number
  priorities: Priority[]
  lastCheck: string | null
  used: number
}
export type PageQuery = {
  search: string
  order?: "position"
  yandexStatus?: Status | "outside"
  coverage?: string
  status: Status | "all" | "unconfirmed" | "errors"
  offset: number
  limit: number
}
export type PageList = { rows: PageRow[]; count: number }
export const initialQuery = { status: "all", search: "", offset: 0, limit: 10 } as const
export type SearchPage = { url: string; clicks: number; impressions: number }
export type Sources = {
  startDate: string
  endDate: string
  sitemaps: string[]
  pages: SearchPage[]
  tracked: number
  sitemapError?: string
  pageError?: string
  reconnect: boolean
}
export type ImportKind = "manual" | "sitemap" | "xml"
export type Preview = { urls: string[]; available: number; duplicates: number; rejected: number }
export type ImportResult = { added: number; duplicates: number; rejected: number }
export const googleLimits = { perMinute: 600, perDay: 2_000 } as const
// Bing comparte el límite por minuto de la cuenta. El diario se aplica por propiedad.
export const bingLimits = { perMinute: 10, perDay: 1_000, batchSize: 2 } as const
export const firstBatchSize = 50
export const maxRequestBytes = 4_000_000
export type Report = {
  checked: number
  errors: number
  changes: number
  remaining: number
  awaitingData?: boolean
  message?: string
  reconnect?: boolean
  throttled?: boolean
}
export const labels = {
  indexed: "Indexada",
  excluded: "Sin indexar",
  pending: "Pendiente",
  unknown: "Sin veredicto",
}
export const total = (c: Counts) => c.indexed + c.excluded + c.unknown + c.pending
export const siteName = (p: string) => p.replace(/^sc-domain:|^https?:\/\//, "").replace(/\/$/, "")
export const propertyType = (property: string) =>
  property.startsWith("sc-domain:")
    ? "Dominio y subdominios"
    : "Prefijo de URL · " + new URL(property).protocol.replace(":", "").toUpperCase()
export const timeZone = "America/Guayaquil"
export const calendarDay = (date: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone }).format(date)
