import { transact } from "./engine-store.ts"
import type { Pool, PoolClient } from "pg"
import { priorityLimit, safeInspectionLink, type Priority } from "../shared/priorities.ts"
import { InputError } from "./security.ts"

export async function getPriorities(db: Pool | PoolClient, siteId: number): Promise<Priority[]> {
  const { rows } = await db.query<Priority>(
    `SELECT id AS "pageId", url, status, detail->>'inspectionResultLink' AS "inspectionResultLink"
     FROM pages WHERE site_id=$1 AND priority_at IS NOT NULL
     ORDER BY (status='indexed'), (status='pending') DESC, priority_at, id LIMIT $2`,
    [siteId, priorityLimit],
  )
  return rows.map((row) => ({ ...row, inspectionResultLink: safeInspectionLink(row.inspectionResultLink) }))
}

export async function setPriority(
  db: Pool,
  siteId: number,
  pageId: number,
  enabled: unknown,
): Promise<{ done: true }> {
  if (typeof enabled !== "boolean") throw new InputError("Indica si quieres priorizar la URL.")
  return transact(db, async (client) => {
    // Serializa las altas por propiedad para respetar el límite incluso entre pestañas.
    await client.query("SELECT id FROM sites WHERE id=$1 FOR NO KEY UPDATE", [siteId])
    const { rows } = await client.query<{ active: boolean }>(
      "SELECT priority_at IS NOT NULL AS active FROM pages WHERE site_id=$1 AND id=$2 FOR UPDATE",
      [siteId, pageId],
    )
    if (!rows.length) throw new InputError("La URL ya no está en el monitor.")
    if (enabled !== rows[0].active) {
      if (enabled) {
        const count = await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pages WHERE site_id=$1 AND priority_at IS NOT NULL",
          [siteId],
        )
        if (count.rows[0].n >= priorityLimit)
          throw new InputError(
            `Ya tienes ${priorityLimit} prioridades en esta propiedad. Quita una para agregar otra.`,
          )
      }
      await client.query(
        "UPDATE pages SET priority_at=CASE WHEN $3 THEN now() END WHERE site_id=$1 AND id=$2",
        [siteId, pageId, enabled],
      )
    }
    return { done: true as const }
  })
}
