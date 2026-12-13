import type { Inspection } from "../server/google.ts"

export type Status = "indexed" | "excluded" | "pending" | "unknown"
export type Counts = Record<Status, number>
export type Site = { id: number; property: string; enabled: boolean; lastError: string | null }
export type PageRow = {
  id: number
  url: string
  status: Status
  checkedAt: string | null
  lastCrawl: string | null
  coverage: string | null
  error: string | null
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
}
export type Summary = {
  sites: Site[]
  site: Site | null
  counts: Counts
  series: (Counts & { day: string })[]
  changes: Change[]
  lastCheck: string | null
  used: number
}
export type PageQuery = {
  search: string
  status: Status | "all" | "unconfirmed" | "errors"
  offset: number
  limit: number
}
export type PageList = { rows: PageRow[]; count: number }
export type Report = { checked: number; errors: number; changes: number; remaining: number; message?: string }
export const labels = {
  indexed: "Indexada",
  excluded: "Sin indexar",
  pending: "Pendiente",
  unknown: "Sin veredicto",
}
export const total = (c: Counts) => c.indexed + c.excluded + c.unknown + c.pending
export const siteName = (p: string) => p.replace(/^sc-domain:|^https?:\/\//, "").replace(/\/$/, "")
export const timeZone = "America/Guayaquil"
export const calendarDay = (date: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone }).format(date)
