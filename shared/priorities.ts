import type { Status } from "./model.ts"

export const priorityLimit = 25

export type Priority = {
  pageId: number
  url: string
  status: Status
  inspectionResultLink: string | null
}

export function safeInspectionLink(value: unknown): string | null {
  if (typeof value !== "string") return null
  const url = URL.parse(value)
  if (
    !url ||
    url.origin !== "https://search.google.com" ||
    url.username ||
    url.password ||
    !url.pathname.startsWith("/search-console/")
  )
    return null
  return url.href
}
