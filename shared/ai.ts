import type { Metrics, SearchPeriod } from "./performance.ts"

export type AIMetrics = Omit<Metrics, "position">
export type AIPeriod = SearchPeriod & { total: AIMetrics | null }
export type AIReport = {
  current: AIPeriod
  previous: AIPeriod
  pages: { url: string; current: AIMetrics | null; previous: AIMetrics | null }[]
  days: { day: string; metrics: AIMetrics }[]
}

export const aiPageLimit = 250
