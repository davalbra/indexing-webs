import type { Pool, PoolClient } from "pg"

export async function snapshot(db: Pool | PoolClient, siteId: number) {
  // El conteo se toma del estado vigente de cada URL. Repetir una revisión
  // durante el mismo día actualiza el punto, sin sumar la URL dos veces.
  await db.query(
    `
    INSERT INTO daily (site_id, day, indexed, excluded, pending, unknown)
    SELECT $1, (now() AT TIME ZONE 'America/Guayaquil')::date,
      count(*) FILTER (WHERE status = 'indexed'),
      count(*) FILTER (WHERE status = 'excluded'),
      count(*) FILTER (WHERE status = 'pending'),
      count(*) FILTER (WHERE status = 'unknown')
    FROM pages WHERE site_id = $1
    ON CONFLICT (site_id, day) DO UPDATE SET
      indexed = EXCLUDED.indexed, excluded = EXCLUDED.excluded,
      pending = EXCLUDED.pending, unknown = EXCLUDED.unknown
  `,
    [siteId],
  )
}
