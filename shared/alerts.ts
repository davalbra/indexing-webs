export const alertsPerPage = 20
export type AlertKey = { engine: "google" | "yandex"; id: number }
export type IndexAlert = AlertKey & {
  pageId: number
  url: string
  date: string
  coverage: string | null
  recoveredAt: string | null
  unread: boolean
}
export type AlertList = { rows: IndexAlert[]; count: number }
