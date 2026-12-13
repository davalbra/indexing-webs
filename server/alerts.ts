import type { Pool, PoolClient } from "pg"
import { alertsPerPage, type AlertKey, type AlertList } from "../shared/alerts.ts"
import { InputError } from "./security.ts"

// previous ya salta errores y resultados sin veredicto. Cada inspección que
// confirma la salida identifica una alerta, incluso si la URL se recupera.
const losses = `
  SELECT 'google' AS engine, i.id, i.page_id AS source, p.id AS "pageId",
    i.checked_at AS date, i.alert_read_at IS NULL AS unread
  FROM inspections i JOIN pages p ON p.id=i.page_id
  WHERE p.site_id=$1 AND i.previous='indexed' AND i.status='excluded'
  UNION ALL
  SELECT 'yandex', i.id, i.page_id, p.id, i.checked_at, i.alert_read_at IS NULL
  FROM engine_inspections i
  JOIN engine_pages ep ON ep.id=i.page_id
  JOIN engine_sites e ON e.id=ep.site_id AND e.engine='yandex' AND e.linked
  JOIN pages p ON p.id=ep.page_id AND p.site_id=e.site_id
  WHERE p.site_id=$1 AND i.previous='indexed' AND i.status='excluded'
`

export async function unreadAlerts(db: Pool | PoolClient, siteId: number) {
  const { rows } = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM (${losses}) alerts WHERE unread`,
    [siteId],
  )
  return rows[0].count
}

// La primera recuperación posterior resuelve solo esa salida. Si hay otra,
// conserva su propia fecha y estado de lectura.
function recovery(table: "inspections" | "engine_inspections") {
  return `(SELECT checked_at FROM ${table}
    WHERE page_id=a.source AND status='indexed' AND (checked_at,id)>(a.date,a.id)
    ORDER BY checked_at,id LIMIT 1)`
}

export async function listAlerts(
  db: Pool | PoolClient,
  siteId: number,
  offset: number,
  unread = false,
): Promise<AlertList> {
  const { rows } = await db.query<AlertList>(
    `WITH filtered AS (
      SELECT * FROM (${losses}) alerts WHERE NOT $2 OR unread
    ), visible AS (
      SELECT * FROM filtered ORDER BY date DESC, id DESC, engine LIMIT $3 OFFSET $4
    )
    SELECT count(*)::int AS count, ARRAY(
      SELECT json_build_object(
        'engine',a.engine, 'id',a.id, 'pageId',a."pageId", 'url',p.url,
        'date',a.date, 'unread',a.unread, 'coverage',coalesce(g.detail,y.detail)->>'coverageState',
        'recoveredAt',CASE WHEN a.engine='google' THEN ${recovery("inspections")}
          ELSE ${recovery("engine_inspections")} END
      )
      FROM visible a JOIN pages p ON p.id=a."pageId"
      LEFT JOIN inspections g ON a.engine='google' AND g.id=a.id
      LEFT JOIN engine_inspections y ON a.engine='yandex' AND y.id=a.id
      ORDER BY a.date DESC, a.id DESC, a.engine
    ) AS rows FROM filtered`,
    [siteId, unread, alertsPerPage, offset],
  )
  return rows[0]
}

function isAlertKey(item: unknown): item is AlertKey {
  if (!item || typeof item !== "object" || !("engine" in item) || !("id" in item)) return false
  return (
    (item.engine === "google" || item.engine === "yandex") &&
    typeof item.id === "number" &&
    Number.isInteger(item.id) &&
    item.id > 0 &&
    item.id <= 2147483647
  )
}

export async function readAlerts(db: Pool | PoolClient, siteId: number, items: unknown) {
  if (!Array.isArray(items) || !items.length || items.length > alertsPerPage || !items.every(isAlertKey))
    throw new InputError("Selecciona las alertas que quieres marcar como leídas.")

  // Limitar la escritura a las claves visibles evita silenciar nuevas pérdidas
  // registradas mientras la bandeja estaba abierta.
  await db.query(
    `WITH selected AS (
      SELECT engine,id FROM (${losses}) alerts
      JOIN jsonb_to_recordset($2) AS wanted(engine text,id integer) USING(engine,id)
      WHERE unread
    ), google AS (
      UPDATE inspections i SET alert_read_at=now() FROM selected s
      WHERE s.engine='google' AND i.id=s.id AND i.alert_read_at IS NULL
    )
    UPDATE engine_inspections i SET alert_read_at=now() FROM selected s
    WHERE s.engine='yandex' AND i.id=s.id AND i.alert_read_at IS NULL`,
    [siteId, JSON.stringify(items.map(({ engine, id }) => ({ engine, id })))],
  )
  return { done: true }
}
