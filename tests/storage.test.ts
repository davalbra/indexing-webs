import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { randomBytes, randomUUID } from "node:crypto"
import { Pool } from "pg"
import { collect, normalize } from "../server/urls.ts"
import { InputError, seal, settings, unseal, validCron } from "../server/security.ts"
import {
  history,
  importPages,
  listPages,
  removePage,
  saveConnection,
  siteById,
  summary,
} from "../server/database.ts"
import { runChecks } from "../server/monitor.ts"
import { googleEngine, GoogleError } from "../server/google.ts"

const domain = "sc-domain:example.org"
test("restringe dominios y prefijos, preserva parámetros y elimina fragmentos y duplicados", () => {
  assert.equal(
    normalize("https://WWW.Example.org/p?a=1&b=2#section", domain),
    "https://www.example.org/p?a=1&b=2",
  )
  assert.equal(normalize("http://a.b.example.org", domain), "http://a.b.example.org/")
  const prefix = "https://example.org/blog/"
  assert.equal(normalize(prefix + "artículo", prefix), prefix + "art%C3%ADculo")
  for (const url of [
    "https://example.org.evil.example",
    "https://notexample.org",
    "file:///tmp/a",
    "https://user@example.org/",
    "https://example.org/foto a",
    "https://example.org/" + "a".repeat(2049),
  ])
    assert.equal(normalize(url, domain), null)
  for (const url of [
    "http://example.org/blog/a",
    "https://example.org/blog2/",
    prefix + "../a",
    "https://sub.example.org/blog/",
    "https://example.org:8443/blog/",
  ])
    assert.equal(normalize(url, prefix), null)
  assert.deepEqual(collect([prefix, prefix + "#seccion", "incorrecta"], prefix), {
    urls: [prefix],
    rejected: 1,
  })
  assert.throws(() => collect([], prefix), InputError)
})

function isolatedConfig(t: test.TestContext) {
  const previous = process.env
  const secret = () => randomBytes(32).toString("hex")
  process.env = {
    ...previous,
    APP_URL: "http://127.0.0.1:3400",
    ADMIN_EMAIL: "owner@example.org",
    APP_SECRET: secret(),
    CRON_SECRET: secret(),
    GOOGLE_CLIENT_ID: "client",
    GOOGLE_CLIENT_SECRET: secret(),
    DATABASE_URL: "postgres://localhost",
  }
  t.after(() => {
    process.env = previous
  })
}

test("separa los secretos de contexto, sesión y Google y rechaza modificaciones", (t) => {
  isolatedConfig(t)
  const raw = randomUUID()
  const encrypted = seal("google", raw)
  assert.ok(!encrypted.includes(raw))
  assert.equal(unseal("google", encrypted), raw)
  assert.notEqual(seal("google", raw), encrypted)
  assert.equal(unseal("session", encrypted), null)
  assert.equal(unseal("oauth", encrypted), null)
  const altered = Buffer.from(encrypted, "base64url")
  altered[15] ^= 1
  assert.equal(unseal("google", altered.toString("base64url")), null)
  assert.equal(validCron(null), false)
  assert.equal(validCron("Bearer undefined"), false)
  assert.equal(validCron("Bearer " + process.env.CRON_SECRET), true)
  process.env.ADMIN_EMAIL = "other@example.org"
  assert.equal(unseal("google", encrypted), null)
  process.env.APP_URL = "http://example.org"
  assert.equal(settings(), null)
  delete process.env.CRON_SECRET
  assert.equal(validCron("Bearer undefined"), false)
})

test(
  "Postgres vacío, conexión cifrada, listado, importación, aislamiento y cambios",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = new URL(process.env.TEST_DATABASE_URL!)
    const schema = "storage_" + randomUUID().replaceAll("-", "")
    url.searchParams.set("options", "-csearch_path=" + schema)
    const db = new Pool({ connectionString: url.href, connectionTimeoutMillis: 5000 })
    await db.query("CREATE SCHEMA " + schema)
    t.after(async () => {
      try {
        await db.query("DROP SCHEMA " + schema + " CASCADE")
      } finally {
        await db.end()
      }
    })
    isolatedConfig(t)
    const sql = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8")
    await db.query(sql)
    await db.query(sql)
    const empty = await summary(db)
    assert.deepEqual(empty.sites, [])
    assert.equal(empty.site, null)
    assert.deepEqual(empty.changes, [])
    assert.deepEqual(empty.series, [])
    const refresh = randomUUID()
    await saveConnection(db, "owner", refresh)
    const {
      rows: [saved],
    } = await db.query("SELECT encrypted_token FROM google_connection")
    assert.notEqual(saved.encrypted_token, refresh)
    assert.equal(unseal("google", saved.encrypted_token), refresh)
    await assert.rejects(saveConnection(db, "other", refresh), GoogleError)
    await db.query("INSERT INTO sites(property) VALUES ($1),('sc-domain:example.net')", [domain])
    const site = await siteById(db, 1)
    const a = "https://example.org/uno"
    const b = "https://example.org/dos"
    const added = await importPages(db, site, [a, b, b + "#anchor", "https://example.net/out"])
    assert.deepEqual(added, { added: 2, duplicates: 1, rejected: 1 })
    assert.deepEqual(await importPages(db, site, [a]), { added: 0, rejected: 0, duplicates: 1 })
    const query = { search: "", status: "all" as const, limit: 1, offset: 0 }
    const first = await listPages(db, 1, query)
    assert.equal(first.count, 2)
    assert.equal(first.rows.length, 1)
    assert.equal(first.rows[0].url, b)
    assert.equal(first.rows[0].status, "pending")
    assert.equal((await listPages(db, 1, { ...query, search: "UNO" })).count, 1)
    assert.equal((await listPages(db, 1, { ...query, search: "%" })).count, 0)
    assert.equal((await listPages(db, 2, query)).count, 0)
    const pageId = first.rows[0].id
    await assert.rejects(history(db, 2, pageId), InputError)
    await assert.rejects(removePage(db, 2, pageId), InputError)
    const options = { siteId: 1 }
    await runChecks(
      db,
      googleEngine({ inspect: async () => ({ verdict: "PASS", coverageState: "Indexada" }) }),
      options,
    )
    await runChecks(
      db,
      googleEngine({ inspect: async () => ({ verdict: "NEUTRAL", coverageState: "Excluida" }) }),
      { ...options, urlId: pageId },
    )
    const current = await summary(db, 1)
    assert.deepEqual(current.counts, { indexed: 1, excluded: 1, pending: 0, unknown: 0 })
    assert.deepEqual(current.exclusions, [{ coverage: "Excluida", count: 1 }])
    assert.equal(current.errors, 0)
    const filtered = await listPages(db, 1, { ...query, status: "excluded", coverage: "Excluida" })
    assert.equal(filtered.count, 1)
    assert.equal(filtered.rows[0].url, b)
    assert.equal((await listPages(db, 1, { ...query, coverage: "Otro motivo" })).count, 0)
    assert.equal(current.changes[0].url, b)
    assert.equal(current.series.length, 1)
    assert.equal(current.series[0].indexed, 1)
    assert.equal(current.used, 3)
    assert.equal((await history(db, 1, pageId)).entries.length, 2)
    assert.ok(!JSON.stringify(current).includes(refresh))
    assert.ok(!JSON.stringify(current).includes(saved.encrypted_token))
    await db.query("UPDATE sites SET lock_until=now()+interval '1 minute' WHERE id=1")
    await assert.rejects(removePage(db, 1, pageId), InputError)
    await db.query("UPDATE sites SET lock_until=NULL WHERE id=1")
    await removePage(db, 1, pageId)
    const after = await summary(db, 1)
    assert.equal(after.changes.length, 0)
    assert.equal(after.series[0].excluded, 0)
    assert.equal(after.used, 3)
  },
)
