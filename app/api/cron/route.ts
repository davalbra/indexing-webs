import { database, inspectionEngine } from "@/server/database"
import { runChecks } from "@/server/monitor"
import { validCron } from "@/server/security"

export const maxDuration = 300
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  if (!validCron(request.headers.get("authorization"))) return new Response(null, { status: 401 })
  try {
    const db = database()
    const report = await runChecks(db, await inspectionEngine(db), { automatic: true })
    return Response.json(report, { headers: { "Cache-Control": "no-store" } })
  } catch {
    return Response.json({ error: "No se pudo iniciar la revisión programada." }, { status: 503 })
  }
}
