import type { Pool, PoolClient } from "pg"
import type { Inspection, Status } from "../shared/model.ts"
import { snapshot } from "./snapshot.ts"

export type InspectionResult = { id: number } & (
  { status: Exclude<Status, "pending">; detail: Inspection } | { error: string }
)

// Un veredicto incierto no rompe la secuencia de estados definitivos.
// Si falla la petición solo cambia last_error, sin inspección ni alerta nueva.
export async function recordInspections(
  pool: Pool | PoolClient,
  provider: "google" | "bing" | "yandex",
  siteId: number,
  results: InspectionResult[],
) {
  const pages = provider === "google" ? "pages" : "engine_pages"
  const inspections = provider === "google" ? "inspections" : "engine_inspections"
  const { rows } = await pool.query<{ changes: number }>(
    `
    WITH results AS (
      SELECT r.*, CASE WHEN p.status IN ('indexed','excluded') THEN p.status ELSE (
        SELECT status FROM ${inspections} WHERE page_id = p.id AND status IN ('indexed','excluded')
        ORDER BY checked_at DESC, id DESC LIMIT 1
      ) END AS definitive
      FROM jsonb_to_recordset($2) AS r(id int, status text, detail jsonb, error text)
      JOIN ${pages} p ON p.id = r.id WHERE p.site_id = $1
    ), recorded AS (
      INSERT INTO ${inspections} (page_id, status, detail, previous)
      SELECT id, status, detail,
        CASE WHEN status IN ('indexed','excluded') AND status <> definitive THEN definitive END
      FROM results WHERE error IS NULL
      RETURNING previous
    ), updated AS (
      UPDATE ${pages} p SET last_error = r.error,
        status = coalesce(r.status, p.status), detail = coalesce(r.detail, p.detail),
        checked_at = CASE WHEN r.error IS NULL THEN now() ELSE p.checked_at END
      FROM results r WHERE p.id = r.id
    )
    SELECT count(previous)::int AS changes FROM recorded
  `,
    [siteId, JSON.stringify(results)],
  )
  if (provider === "google") await snapshot(pool, siteId)
  return rows[0].changes
}
