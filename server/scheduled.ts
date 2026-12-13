import type { Pool } from "pg"
import { runBingChecks } from "./bing-monitor.ts"
import { inspectionEngine } from "./database.ts"
import { runChecks } from "./monitor.ts"

// Desconectar la cuenta de acceso pausa toda la instalación. Una vez
// autorizada, un problema de un proveedor no consume el turno del otro.
export async function runScheduled(db: Pool) {
  const google = await inspectionEngine(db)
  const [report, bing] = await Promise.all([
    runChecks(db, google, { automatic: true }),
    runBingChecks(db, { automatic: true }).catch(() => ({
      message: "No se pudo iniciar la revisión de Bing. Comprueba su conexión.",
    })),
  ])
  return bing ? { ...report, bing } : report
}
