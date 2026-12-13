import type { Pool } from "pg"
import { firstBatchSize, type PageQuery } from "../shared/model.ts"
import { InputError, integer } from "./security.ts"
import {
  connection,
  history,
  importPages,
  inspectionEngine,
  listPages,
  removePage,
  siteById,
} from "./database.ts"
import { getPerformance } from "./performance.ts"
import { getAIVisibility } from "./ai.ts"
import { getCrawlReport } from "./crawlers.ts"
import { setPriority } from "./priorities.ts"
import { listAlerts, readAlerts } from "./alerts.ts"
import { sitemapSyncStatus, enableSitemapSync, checkSitemapSync, disableSitemapSync } from "./sitemap-sync.ts"
import { bingProperties, linkBing, unlinkBing } from "./bing-store.ts"
import { runBingChecks } from "./bing-monitor.ts"
import { linkYandex, unlinkYandex, yandexProperties } from "./yandex-store.ts"
import { runYandexChecks } from "./yandex-monitor.ts"
import { checkBrave } from "./brave.ts"
import { disableIndexNow, runIndexNow } from "./indexnow-monitor.ts"
import { discover, previewUrls, sourceUrls } from "./sources.ts"
import { runChecks } from "./monitor.ts"

type Payload = Record<string, unknown>

function pageQuery(data: Payload): PageQuery {
  if (
    typeof data.search !== "string" ||
    data.search.length > 2048 ||
    (data.order !== undefined && data.order !== "position") ||
    (data.yandexStatus !== undefined &&
      (typeof data.yandexStatus !== "string" ||
        !["indexed", "excluded", "pending", "unknown", "outside"].includes(data.yandexStatus))) ||
    (data.coverage !== undefined && (typeof data.coverage !== "string" || data.coverage.length > 2048)) ||
    typeof data.status !== "string" ||
    !["all", "indexed", "excluded", "pending", "unknown", "unconfirmed", "errors"].includes(data.status)
  )
    throw new InputError("Filtro no válido.")
  return {
    search: data.search,
    order: data.order,
    yandexStatus: data.yandexStatus as PageQuery["yandexStatus"],
    coverage: data.coverage,
    status: data.status as PageQuery["status"],
    offset: integer(data.offset, 0),
    limit: integer(data.limit, 1, 100),
  }
}

// La ruta ya validó origen y sesión. Las operaciones que llaman a otros servicios
// solo utilizan la propiedad guardada en el servidor para este identificador.
export async function siteAction(db: Pool, action: string, data: Payload, signal: AbortSignal) {
  const id = integer(data.siteId)
  if (action === "pages") return listPages(db, id, pageQuery(data))
  if (action === "history") return history(db, id, integer(data.pageId))
  const site = await siteById(db, id)
  switch (action) {
    case "priority":
      return setPriority(db, id, integer(data.pageId), data.enabled)
    case "crawl-report":
      return getCrawlReport(db, site)
    case "performance":
      return getPerformance(site, await connection(db), data.page, signal)
    case "ai-visibility":
      return getAIVisibility(site, await connection(db), signal)
    case "alerts":
      return listAlerts(db, id, integer(data.offset, 0), data.unread === true)
    case "alerts-read":
      return readAlerts(db, id, data.items)
    case "sitemap-status":
      return sitemapSyncStatus(db, site)
    case "sitemap-enable":
      return enableSitemapSync(db, site, data.url)
    case "sitemap-check":
      return checkSitemapSync(db, site)
    case "sitemap-disable":
      return disableSitemapSync(db, site)
    case "brave-check":
      return checkBrave(db, site, data.query, signal)
    case "indexnow-enable":
      return runIndexNow(db, { site, activate: true })
    case "indexnow-check":
      return runIndexNow(db, { site })
    case "indexnow-disable":
      return disableIndexNow(db, site)
    case "yandex-properties":
      return yandexProperties(db, site, signal)
    case "yandex-link":
      return linkYandex(db, site, data.property, signal)
    case "yandex-unlink":
      return unlinkYandex(db, site)
    case "yandex-inspect":
      return runYandexChecks(db, { siteId: id })
    case "bing-properties":
      return bingProperties(db, site, signal)
    case "bing-link":
      return linkBing(db, site, data.property, signal)
    case "bing-unlink":
      return unlinkBing(db, site)
    case "bing-inspect":
      return runBingChecks(db, {
        siteId: id,
        pageId: data.pageId === undefined ? undefined : integer(data.pageId),
        pendingOnly: data.pendingOnly === true,
      })
    case "schedule": {
      if (typeof data.enabled !== "boolean") throw new InputError("Indica si quieres activar el monitoreo.")
      await db.query("UPDATE sites SET enabled=$1 WHERE id=$2", [data.enabled, id])
      return { enabled: data.enabled }
    }
    case "sources":
      return discover(db, site, await connection(db), signal)
    case "import":
    case "preview": {
      const urls = await sourceUrls(site, data.kind, data.input)
      return action === "preview" ? previewUrls(db, site, urls) : importPages(db, site, urls)
    }
    case "remove":
      return removePage(db, id, integer(data.pageId))
    case "inspect": {
      const urlId = data.pageId === undefined ? undefined : integer(data.pageId)
      const pendingOnly = data.pendingOnly === true && urlId === undefined
      const firstBatch = pendingOnly && data.firstBatch === true
      return runChecks(db, await inspectionEngine(db), {
        siteId: id,
        urlId,
        pendingOnly,
        maxChecks: firstBatch ? firstBatchSize : undefined,
        budgetMs: firstBatch ? 90000 : 240000,
      })
    }
  }
}
