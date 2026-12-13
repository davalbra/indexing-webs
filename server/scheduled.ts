import type { Pool } from "pg"
import { runBingChecks } from "./bing-monitor.ts"
import { inspectionEngine } from "./database.ts"
import { runIndexNow } from "./indexnow-monitor.ts"
import { runChecks } from "./monitor.ts"
import { runYandexChecks } from "./yandex-monitor.ts"

// Desconectar la cuenta de acceso pausa toda la instalación. Una vez
// autorizada, cada proveedor dispone de su propio turno.
export async function runScheduled(db: Pool) {
  const google = await inspectionEngine(db)
  const [report, bing, yandex, indexNow] = await Promise.all([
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
  ])
  return { ...report, ...(bing && { bing }), ...(yandex && { yandex }), ...(indexNow && { indexNow }) }
}
