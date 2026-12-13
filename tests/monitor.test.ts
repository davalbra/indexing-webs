import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test, type TestContext } from "node:test"
import { Pool } from "pg"
import { googleEngine, GoogleError } from "../server/google.ts"
import { runChecks } from "../server/monitor.ts"

const database = process.env.TEST_DATABASE_URL
const integration = { skip: !database && "Requiere TEST_DATABASE_URL" }
const pass = { verdict: "PASS", coverageState: "Indexada" }
const google = googleEngine({ inspect: async () => pass })

async function fixture(t: TestContext) {
  const schema = "monitor_" + randomUUID().replaceAll("-", "")
  const url = new URL(database!)
  url.searchParams.set("options", "-csearch_path=" + schema)
  const pool = new Pool({ connectionString: url.href, max: 1, connectionTimeoutMillis: 3000 })
  await pool.query(`CREATE SCHEMA ${schema}`)
  t.after(async () => {
    try {
      await pool.query(`DROP SCHEMA ${schema} CASCADE`)
    } finally {
      await pool.end()
    }
  })
  await pool.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  async function add(domain: string, count: number, enabled = true) {
    const {
      rows: [site],
    } = await pool.query("INSERT INTO sites (property,enabled) VALUES ($1,$2) RETURNING id", [
      "sc-domain:" + domain,
      enabled,
    ])
    const { rows } = await pool.query(
      `
      INSERT INTO pages (site_id,url)
      SELECT $1, 'https://' || $2 || '/' || n FROM generate_series(1,$3::int) AS n RETURNING id
    `,
      [site.id, domain, count],
    )
    return { siteId: site.id as number, urlId: rows[0].id as number }
  }
  return { pool, add }
}

test("preserva el dato bueno ante un fallo y registra solo cambios definitivos", integration, async (t) => {
  const { pool, add } = await fixture(t)
  const opts = await add("a.test", 2)
  const read = async () => (await pool.query("SELECT * FROM pages WHERE id=$1", [opts.urlId])).rows[0]
  assert.deepEqual(await runChecks(pool, google, opts), { checked: 1, errors: 0, changes: 0, remaining: 0 })
  const before = await read()
  const failure = {
    inspect: async () => {
      throw new Error("token privado")
    },
  }
  assert.deepEqual(await runChecks(pool, googleEngine(failure), opts), {
    checked: 0,
    errors: 1,
    changes: 0,
    remaining: 0,
  })
  const after = await read()
  assert.equal(after.status, "indexed")
  assert.deepEqual(after.detail, pass)
  assert.deepEqual(after.checked_at, before.checked_at)
  assert.match(after.last_error, /Google/)
  assert.doesNotMatch(after.last_error, /privado/)
  const changes = []
  for (const verdict of ["VERDICT_UNSPECIFIED", "FAIL", "NEUTRAL", "PASS"]) {
    const client = { inspect: async () => ({ verdict, coverageState: "" }) }
    changes.push((await runChecks(pool, googleEngine(client), opts)).changes)
  }
  assert.deepEqual(changes, [0, 1, 0, 1])
  assert.equal((await read()).last_error, null)
  assert.deepEqual((await pool.query("SELECT status, previous FROM inspections ORDER BY id")).rows, [
    { status: "indexed", previous: null },
    { status: "unknown", previous: null },
    { status: "excluded", previous: "indexed" },
    { status: "excluded", previous: null },
    { status: "indexed", previous: "excluded" },
  ])
  assert.deepEqual((await pool.query("SELECT indexed, pending, excluded, unknown FROM daily")).rows, [
    { indexed: 1, pending: 1, excluded: 0, unknown: 0 },
  ])
  assert.equal((await pool.query("SELECT sum(amount)::int AS used FROM usage_log")).rows[0].used, 6)
})

test(
  "la revisión de pendientes cuenta el primer fallo y permite reintentarlo más tarde",
  integration,
  async (t) => {
    const { pool, add } = await fixture(t)
    const { siteId, urlId } = await add("a.test", 7)
    await pool.query(
      `UPDATE pages SET status = CASE id - $1
      WHEN 0 THEN 'indexed' WHEN 1 THEN 'excluded' WHEN 2 THEN 'unknown' ELSE 'pending' END`,
      [urlId],
    )
    const calls: string[] = []
    const client = {
      inspect: async (_property: string, url: string) => {
        calls.push(url)
        if (calls.length === 1) throw new GoogleError("temporary", "fallo")
        return pass
      },
    }
    const opts = { siteId, pendingOnly: true, maxChecks: 2 }
    assert.deepEqual(await runChecks(pool, googleEngine(client), opts), {
      checked: 1,
      errors: 1,
      changes: 0,
      remaining: 2,
    })
    assert.deepEqual(calls, ["https://a.test/4", "https://a.test/5"])
    assert.equal((await pool.query("SELECT sum(amount)::int AS used FROM usage_log")).rows[0].used, 2)
    assert.deepEqual(await runChecks(pool, googleEngine(client), opts), {
      checked: 2,
      errors: 0,
      changes: 0,
      remaining: 1,
    })
    assert.deepEqual(await runChecks(pool, googleEngine(client), opts), {
      checked: 1,
      errors: 0,
      changes: 0,
      remaining: 0,
    })
    assert.deepEqual(calls.slice(2), ["https://a.test/6", "https://a.test/7", "https://a.test/4"])
    assert.equal((await pool.query("SELECT * FROM pages WHERE last_error IS NOT NULL")).rowCount, 0)
    assert.equal((await runChecks(pool, google, { siteId, urlId })).checked, 1)
  },
)

test(
  "el límite de intentos se aplica antes de reservar cuota y se comparte entre lotes",
  integration,
  async (t) => {
    const { pool, add } = await fixture(t)
    const { siteId } = await add("a.test", 25)
    assert.deepEqual(await runChecks(pool, google, { siteId, maxChecks: 0 }), {
      checked: 0,
      errors: 0,
      changes: 0,
      remaining: 25,
    })
    assert.equal((await pool.query("SELECT * FROM usage_log")).rowCount, 0)
    assert.deepEqual(await runChecks(pool, google, { siteId, maxChecks: 23 }), {
      checked: 23,
      errors: 0,
      changes: 0,
      remaining: 2,
    })
    assert.equal((await pool.query("SELECT sum(amount)::int AS used FROM usage_log")).rows[0].used, 23)
    assert.equal((await pool.query("SELECT * FROM pages WHERE attempted_at IS NULL")).rowCount, 2)
    assert.deepEqual(await runChecks(pool, google, { siteId, pendingOnly: true, maxChecks: 1 }), {
      checked: 1,
      errors: 0,
      changes: 0,
      remaining: 1,
    })
  },
)

test(
  "el cron alterna propiedades y respeta el inicio del día en Guayaquil incluso tras fallos",
  integration,
  async (t) => {
    const { pool, add } = await fixture(t)
    const a = await add("a.test", 44)
    const b = await add("b.test", 2)
    const paused = await add("c.test", 1, false)
    await pool.query(
      `
    UPDATE pages SET attempted_at = date_trunc('day', now(), 'America/Guayaquil')
      - CASE WHEN id = $1 THEN interval '0' ELSE interval '1 second' END
  `,
      [a.urlId],
    )
    await pool.query("INSERT INTO usage_log(site_id,amount) VALUES ($1,1)", [a.siteId])
    const calls: string[] = []
    const client = {
      inspect: async (property: string, url: string) => {
        calls.push(property)
        if (url === "https://b.test/2") throw new GoogleError("temporary", "fallo")
        return pass
      },
    }
    const opts = { automatic: true }
    assert.deepEqual(await runChecks(pool, googleEngine(client), opts), {
      checked: 44,
      errors: 1,
      changes: 0,
      remaining: 0,
    })
    assert.deepEqual(calls.slice(0, 3), ["sc-domain:b.test", "sc-domain:a.test", "sc-domain:b.test"])
    assert.deepEqual(await runChecks(pool, googleEngine(client), opts), {
      checked: 0,
      errors: 0,
      changes: 0,
      remaining: 0,
    })
    assert.equal(calls.length, 45)
    assert.deepEqual((await pool.query("SELECT indexed,pending FROM daily ORDER BY site_id")).rows, [
      { indexed: 43, pending: 1 },
      { indexed: 1, pending: 1 },
    ])
    assert.equal((await runChecks(pool, google, paused)).checked, 1)
    assert.equal((await runChecks(pool, google, { siteId: b.siteId, urlId: a.urlId })).checked, 0)
  },
)

test(
  "recupera una reserva vencida y deja libre la conexión durante la inspección",
  integration,
  async (t) => {
    const { pool, add } = await fixture(t)
    const opts = await add("a.test", 1)
    await pool.query("UPDATE sites SET lock_id = gen_random_uuid(), lock_until = now() - interval '1 second'")
    let concurrent: Awaited<ReturnType<typeof runChecks>> | undefined
    const client = {
      inspect: async () => {
        concurrent = await runChecks(pool, google, opts)
        return pass
      },
    }
    assert.equal((await runChecks(pool, googleEngine(client), opts)).checked, 1)
    assert.equal(concurrent?.checked, 0)
    assert.equal(concurrent?.remaining, 1)
    assert.deepEqual((await pool.query("SELECT lock_until,lock_id FROM sites")).rows, [
      { lock_until: null, lock_id: null },
    ])
    assert.equal((await pool.query("SELECT * FROM usage_log")).rowCount, 1)
  },
)

test(
  "la cuota por propiedad persiste en ventanas móviles y deja continuar otros sitios",
  integration,
  async (t) => {
    const { pool, add } = await fixture(t)
    const a = await add("a.test", 5)
    const b = await add("b.test", 5)
    await add("c.test", 2)
    await pool.query(
      `
    INSERT INTO usage_log (site_id,amount,attempted_at)
    VALUES ($1,1998,now() - interval '2 hours'), ($2,599,now()), ($2,2000,now() - interval '25 hours')
  `,
      [a.siteId, b.siteId],
    )
    const report = await runChecks(pool, google, { automatic: true, budgetMs: 10_000 })
    assert.equal(report.checked, 5)
    assert.equal(report.remaining, 7)
    assert.deepEqual(
      (
        await pool.query(`
    SELECT sum(amount)::int AS used FROM usage_log WHERE attempted_at > now() - interval '24 hours'
    GROUP BY site_id ORDER BY site_id
  `)
      ).rows,
      [{ used: 2000 }, { used: 600 }, { used: 2 }],
    )
    assert.match((await runChecks(pool, google, a)).message!, /24 horas/)
    assert.match((await runChecks(pool, google, b)).message!, /minuto/)
    await pool.query(
      "UPDATE usage_log SET attempted_at=now()-interval '2 minutes' WHERE site_id=$1 AND amount<=599",
      [b.siteId],
    )
    const resumed = await runChecks(pool, google, { automatic: true, siteId: b.siteId })
    assert.deepEqual(resumed, { checked: 4, errors: 0, changes: 0, remaining: 0 })
    const { rows } = await pool.query(
      `
    SELECT p.url FROM pages p JOIN inspections i ON i.page_id=p.id
    WHERE p.site_id=$1 ORDER BY i.id
  `,
      [b.siteId],
    )
    assert.deepEqual(
      rows.map((row) => row.url).sort(),
      [1, 2, 3, 4, 5].map((n) => "https://b.test/" + n),
    )
  },
)

test("los errores de propiedad frenan el lote sin guardar datos del proveedor", integration, async (t) => {
  const { pool, add } = await fixture(t)
  for (const code of ["auth", "permission", "quota"] as const) {
    const { siteId } = await add(code + ".test", 10)
    const client = {
      inspect: async () => {
        throw new GoogleError(code, "token privado")
      },
    }
    const report = await runChecks(pool, googleEngine(client), { siteId })
    assert.equal(report.checked, 0)
    assert.equal(report.errors, 1)
    assert.equal(report.remaining, 9)
    assert.ok(report.message)
    assert.doesNotMatch(report.message, /privado/)
    const { rows } = await pool.query("SELECT last_error FROM sites WHERE id=$1", [siteId])
    assert.equal(rows[0].last_error, report.message)
  }
  assert.equal((await pool.query("SELECT * FROM inspections")).rowCount, 0)
  assert.equal((await pool.query("SELECT * FROM pages WHERE attempted_at IS NOT NULL")).rowCount, 3)
})

test("el cron espera a que venza el minuto solo si dispone de tiempo", integration, async (t) => {
  const { pool, add } = await fixture(t)
  const { siteId } = await add("a.test", 2)
  await pool.query(
    `
    INSERT INTO usage_log (site_id,amount,attempted_at)
    VALUES ($1,600,now() - interval '59.5 seconds')
  `,
    [siteId],
  )
  const short = await runChecks(pool, google, { automatic: true, budgetMs: 0 })
  assert.equal(short.checked, 0)
  assert.equal(short.remaining, 2)
  const complete = await runChecks(pool, google, { automatic: true, budgetMs: 5000 })
  assert.deepEqual(complete, { checked: 2, errors: 0, changes: 0, remaining: 0 })
})

test("la cola usa el estado y los límites que define el motor", integration, async (t) => {
  const { pool, add } = await fixture(t)
  const { siteId } = await add("a.test", 5)
  const engine = {
    provider: "google" as const,
    limits: { perMinute: 2, perDay: 3 },
    inspect: async () => ({
      status: "indexed" as const,
      detail: { verdict: "OK", coverageState: "Presente" },
    }),
    failure: () => assert.fail("No se esperaba ningún error"),
  }
  const first = await runChecks(pool, engine, { siteId })
  assert.equal(first.checked, 2)
  assert.match(first.message!, /2 consultas por minuto/)
  await pool.query("UPDATE usage_log SET attempted_at=now()-interval '2 minutes'")
  const second = await runChecks(pool, engine, { siteId, pendingOnly: true })
  assert.equal(second.checked, 1)
  assert.match(second.message!, /3 consultas en 24 horas/)
  assert.equal((await pool.query("SELECT id FROM pages WHERE status='indexed'")).rowCount, 3)
})

test(
  "la autorización revocada detiene la conexión antes de consumir cuota de otra propiedad",
  integration,
  async (t) => {
    const { pool, add } = await fixture(t)
    await add("a.test", 3)
    await add("b.test", 2)
    const engine = googleEngine({
      inspect: async () => {
        throw new GoogleError("auth", "privado")
      },
    })
    const report = await runChecks(pool, engine, { automatic: true })
    assert.equal(report.reconnect, true)
    assert.equal(report.remaining, 4)
    assert.equal(report.errors, 1)
    assert.doesNotMatch(report.message!, /privado/)
    assert.equal((await pool.query("SELECT * FROM usage_log")).rowCount, 1)
    assert.equal((await pool.query("SELECT id FROM sites WHERE lock_id IS NOT NULL")).rowCount, 0)
  },
)
