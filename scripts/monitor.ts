import { database, inspectionEngine } from "../server/database.ts"
import { runChecks } from "../server/monitor.ts"
import { settings } from "../server/security.ts"
import { setTimeout as wait } from "node:timers/promises"

if (!settings()) {
  console.error("Configura .env.local y conecta Google en el panel antes de iniciar el monitor.")
  process.exit(1)
}
const db = database()
const once = process.argv.includes("--once")
try {
  do {
    try {
      const report = await runChecks(db, await inspectionEngine(db), { automatic: true })
      console.log(new Date().toISOString(), report)
    } catch {
      console.error("No se pudo revisar. Comprueba la base y la conexión con Google.")
      if (once) process.exitCode = 1
    }
    if (!once) await wait(3600000)
  } while (!once)
} finally {
  await db.end()
}
