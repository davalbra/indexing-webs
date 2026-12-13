export type SitemapSyncStatus = {
  url: string
  enabled: boolean
  attemptedAt: string
  syncedAt: string | null
  lastError: string | null
  found: number
  added: number
  rejected: number
}

export type SitemapSyncResult = { status: SitemapSyncStatus | null }
