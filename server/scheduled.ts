import type { Pool } from "pg"
import { runBingChecks } from "./bing-monitor.ts"
import { pruneCrawls } from "./crawlers.ts"
import { inspectionEngine } from "./database.ts"
import { runIndexNow } from "./indexnow-monitor.ts"
import { runChecks } from "./monitor.ts"
import { runScheduledSitemaps } from "./sitemap-sync.ts"
import { runYandexChecks } from "./yandex-monitor.ts"

// Desconectar la cuenta de acceso pausa toda la instalación. Una vez
// autorizada, cada proveedor dispone de su propio turno.
export async function runScheduled(db: Pool) {
  const google = await inspectionEngine(db)
  // El inventario debe quedar confirmado antes de reservar los lotes de los motores.
  const sitemaps = await runScheduledSitemaps(db).catch(() => ({
    message: "No se pudo iniciar la sincronización de sitemaps. Consulta la configuración del sitio.",
  }))
  const [report, bing, yandex, indexNow, pruned] = await Promise.all([
    runChecks(db, google, { automatic: true }),
    runBingChecks(db, { automatic: true }).catch(() => ({
      message: "No se pudo iniciar la revisión de Bing. Comprueba su conexión.",
    })),
    runYandexChecks(db, { automatic: true }).catch(() => ({
      message: "No se pudo iniciar la revisión de Yandex. Comprueba su conexión.",
    })),
    runIndexNow(db, { automatic: true }).catch(() => ({
      message: "No se pudo completar la revisión de IndexNow. Consulta el panel del sitio.",
    })),
    pruneCrawls(db).catch(() => null),
  ])
  return {
    ...report,
    ...(sitemaps && { sitemaps }),
    ...(bing && { bing }),
    ...(yandex && { yandex }),
    ...(indexNow && { indexNow }),
    ...(pruned === null
      ? { crawlError: "No se pudieron depurar los accesos antiguos." }
      : pruned
        ? { pruned }
        : {}),
  }
}
