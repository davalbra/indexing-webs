export type Metrics = {
  clicks: number
  impressions: number
  ctr: number
  position: number | null
}

export type SearchPeriod = { startDate: string; endDate: string }
export type PerformanceRow = { key: string; current: Metrics; previous: Metrics | null }
export type PerformanceReport = {
  current: SearchPeriod & { total: Metrics | null }
  previous: SearchPeriod & { total: Metrics | null }
  page: string | null
  queries: PerformanceRow[]
  pages: PerformanceRow[]
}

export const analyticsLimit = 5000
