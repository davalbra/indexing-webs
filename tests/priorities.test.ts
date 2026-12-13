import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { getPriorities, setPriority } from "../server/priorities.ts"
import { InputError } from "../server/security.ts"
import { priorityLimit, safeInspectionLink } from "../shared/priorities.ts"

const link = "https://search.google.com/search-console/inspect?id=abc"

test("solo permite enlaces HTTPS de Search Console sin credenciales", () => {
  assert.equal(safeInspectionLink(link), link)
  for (const value of [
    null,
    {},
    "invalido",
    "javascript:alert(1)",
    link.replace("https:", "http:"),
    link.replace(".com/", ".com.ejemplo.org/"),
    link.replace("//", "//user@"),
    link.replace(".com/", ".com:8080/"),
    link.replace("console/", "console-falsa/"),
    link.replace("inspect", "../inspect"),
  ])
    assert.equal(safeInspectionLink(value), null)
})

const postgres = { skip: !process.env.TEST_DATABASE_URL?.trim() }

async function fixture(t: test.TestContext) {
  const schema = "priorities_" + randomUUID().replaceAll("-", "")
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
  await db.query(`INSERT INTO sites(property) VALUES ('sc-domain:example.org'), ('https://example.org/');
    INSERT INTO pages(site_id,url,status) VALUES
      (1,'https://example.org/','indexed'), (1,'https://example.org/a','excluded'),
      (1,'https://example.org/b','pending'), (2,'https://example.org/','pending')`)
  return db
}

test("conserva las prioridades por propiedad y refleja el estado actual de Google", postgres, async (t) => {
  const db = await fixture(t)
  assert.deepEqual(await getPriorities(db, 1), [])
  await assert.rejects(setPriority(db, 1, 1, "false"), InputError)
  await assert.rejects(setPriority(db, 1, 4, true), InputError)
  for (const id of [1, 2, 3]) assert.deepEqual(await setPriority(db, 1, id, true), { done: true })
  await db.query("UPDATE pages SET detail=jsonb_build_object('inspectionResultLink',$1::text) WHERE id=2", [
    link,
  ])
  await db.query(`UPDATE pages SET detail='{"inspectionResultLink":"https://example.org/"}' WHERE id=1`)
  assert.deepEqual(await getPriorities(db, 2), [])
  const items = await getPriorities(db, 1)
  assert.deepEqual(
    items.map((item) => item.pageId),
    [3, 2, 1],
  )
  assert.deepEqual(
    items.map((item) => item.inspectionResultLink),
    [null, link, null],
  )
  await db.query("UPDATE pages SET status='indexed' WHERE id=3")
  await setPriority(db, 1, 2, false)
  await setPriority(db, 1, 2, false)
  assert.deepEqual(
    (await getPriorities(db, 1)).map(({ pageId, status }) => [pageId, status]),
    [
      [1, "indexed"],
      [3, "indexed"],
    ],
  )
  assert.equal((await db.query("SELECT * FROM usage_log")).rowCount, 0)
})

test(
  "el límite se respeta con altas simultáneas y permite volver a marcar la misma URL",
  postgres,
  async (t) => {
    const db = await fixture(t)
    await db.query(
      `INSERT INTO pages(site_id,url,priority_at)
    SELECT 1, 'https://example.org/' || n, now() FROM generate_series(1,$1) n`,
      [priorityLimit - 1],
    )
    const results = await Promise.allSettled([setPriority(db, 1, 1, true), setPriority(db, 1, 2, true)])
    const errors = results.filter((r) => r.status === "rejected")
    assert.equal(errors.length, 1)
    assert.ok(errors[0].reason instanceof InputError)
    assert.equal(
      (await db.query("SELECT id FROM pages WHERE priority_at IS NOT NULL")).rowCount,
      priorityLimit,
    )
    await setPriority(db, 1, 5, true)
    await setPriority(db, 2, 4, true)
    await setPriority(db, 1, 5, false)
    await setPriority(db, 1, 3, true)
    assert.ok((await getPriorities(db, 1)).some((item) => item.pageId === 3))
    assert.equal((await getPriorities(db, 2))[0].pageId, 4)
  },
)
