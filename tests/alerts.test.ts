import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { Pool } from "pg"
import { listAlerts, readAlerts, unreadAlerts } from "../server/alerts.ts"
import { recordInspections } from "../server/inspections.ts"
import { InputError } from "../server/security.ts"
import { alertsPerPage } from "../shared/alerts.ts"

const postgres = { skip: !process.env.TEST_DATABASE_URL?.trim() }

async function fixture(t: test.TestContext) {
  const schema = "alerts_" + randomUUID().replaceAll("-", "")
  const url = new URL(process.env.TEST_DATABASE_URL!)
  url.searchParams.set("options", "-csearch_path=" + schema)
  const db = new Pool({ connectionString: url.href, connectionTimeoutMillis: 5000 })
  t.after(async () => {
    try {
      await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE")
    } finally {
      await db.end()
    }
  })
  await db.query("CREATE SCHEMA " + schema)
  await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  await db.query(`
    INSERT INTO sites(property) VALUES ('sc-domain:example.org'),('sc-domain:example.net');
    INSERT INTO pages(site_id,url) VALUES (1,'https://example.org/'),(2,'https://example.net/');
    INSERT INTO engine_sites(site_id,engine,property,prefix)
      VALUES (1,'yandex','https://example.org/','https://example.org/'),
             (1,'bing','https://example.org/','https://example.org/');
    INSERT INTO engine_pages(site_id,page_id) VALUES (1,1),(2,1);
  `)
  return db
}

test("El marcado valida los motores, identificadores y el tamaño del lote antes de consultar", async () => {
  const db = new Pool()
  const item = { engine: "google", id: 1 }
  try {
    for (const invalid of [
      null,
      [],
      [null],
      [{ ...item, engine: "bing" }],
      ...[0, 3.4, "1", 2147483648].map((id) => [{ ...item, id }]),
      Array(alertsPerPage + 1).fill(item),
    ])
      await assert.rejects(readAlerts(db, 1, invalid), InputError)
  } finally {
    await db.end()
  }
})

test(
  "Cada salida confirmada crea una alerta que conserva la primera recuperación posterior",
  postgres,
  async (t) => {
    const db = await fixture(t)
    const check = (status: "indexed" | "excluded" | "unknown" | "error") =>
      recordInspections(db, "google", 1, [
        status === "error"
          ? { id: 1, error: "Sin conexión" }
          : { id: 1, status, detail: { verdict: status, coverageState: "Motivo de " + status } },
      ])
    await check("excluded")
    await check("indexed")
    await check("error")
    await check("unknown")
    assert.equal(await unreadAlerts(db, 1), 0)
    await check("excluded")
    await check("unknown")
    await check("excluded")
    await check("error")
    const first = await listAlerts(db, 1, 0)
    assert.equal(first.count, 1)
    const [loss] = first.rows
    assert.equal(loss.coverage, "Motivo de excluded")
    assert.equal(loss.recoveredAt, null)
    assert.equal(loss.url, "https://example.org/")
    assert.equal(loss.pageId, 1)
    assert.equal(loss.unread, true)
    await check("indexed")
    await check("unknown")
    await check("excluded")
    await readAlerts(db, 1, [loss])
    await readAlerts(db, 1, [loss])
    const all = await listAlerts(db, 1, 0)
    assert.equal(all.count, 2)
    const [latest, earlier] = all.rows
    assert.ok(earlier.recoveredAt)
    assert.equal(earlier.unread, false)
    assert.equal(latest.unread, true)
    assert.equal(latest.recoveredAt, null)
    assert.equal(await unreadAlerts(db, 1), 1)
    assert.deepEqual(await listAlerts(db, 1, 0, true), { rows: [latest], count: 1 })
    await check("indexed")
    assert.equal((await listAlerts(db, 1, 0)).rows[1].recoveredAt, earlier.recoveredAt)
    await db.query("DELETE FROM pages WHERE id=1")
    assert.equal(await unreadAlerts(db, 1), 0)
  },
)

test(
  "Las alertas separan propiedades, motores y vínculos de Yandex aunque coincidan los ID",
  postgres,
  async (t) => {
    const db = await fixture(t)
    for (const [engine, site] of [
      ["google", 1],
      ["google", 2],
      ["yandex", 1],
      ["bing", 2],
    ] as const)
      for (const status of ["indexed", "excluded"] as const)
        await recordInspections(db, engine, site, [
          { id: site, status, detail: { verdict: status, coverageState: engine } },
        ])
    const { rows, count } = await listAlerts(db, 1, 0)
    assert.equal(count, 2)
    const google = rows.find((r) => r.engine === "google")!
    const yandex = rows.find((r) => r.engine === "yandex")!
    assert.equal(google.id, yandex.id)
    assert.equal(yandex.coverage, "yandex")
    assert.equal(yandex.pageId, 1)
    const other = await listAlerts(db, 2, 0)
    await readAlerts(db, 1, [google, ...other.rows])
    assert.equal(await unreadAlerts(db, 2), 1)
    assert.deepEqual((await listAlerts(db, 1, 0, true)).rows, [yandex])
    await db.query("UPDATE engine_sites SET linked=false WHERE engine='yandex'")
    assert.equal(await unreadAlerts(db, 1), 0)
    await readAlerts(db, 1, [yandex])
    await db.query("UPDATE engine_sites SET linked=true WHERE engine='yandex'")
    assert.equal(await unreadAlerts(db, 1), 1)
    await recordInspections(db, "yandex", 1, [
      { id: 1, status: "indexed", detail: { verdict: "indexed", coverageState: "En búsqueda" } },
    ])
    assert.ok((await listAlerts(db, 1, 0, true)).rows[0].recoveredAt)
    await readAlerts(db, 1, rows)
    assert.equal(await unreadAlerts(db, 1), 0)
  },
)

test("El recuento incluye alertas antiguas y marcar las visibles respeta el resto", postgres, async (t) => {
  const db = await fixture(t)
  await db.query(`INSERT INTO inspections(page_id,previous,status,detail)
    SELECT 1,'indexed','excluded','{}' FROM generate_series(1,101)`)
  const first = await listAlerts(db, 1, 0)
  assert.equal(first.count, 101)
  assert.equal(first.rows.length, alertsPerPage)
  assert.equal(first.rows[0].id, 101)
  await readAlerts(db, 1, first.rows)
  assert.equal(await unreadAlerts(db, 1), 101 - alertsPerPage)
  assert.deepEqual((await listAlerts(db, 1, alertsPerPage)).rows, (await listAlerts(db, 1, 0, true)).rows)
  assert.deepEqual(await listAlerts(db, 1, 101), { rows: [], count: 101 })
})
