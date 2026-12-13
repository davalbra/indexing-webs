import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import dns from "node:dns/promises"
import { EventEmitter } from "node:events"
import https from "node:https"
import { Readable } from "node:stream"
import { test, type TestContext } from "node:test"
import { gzipSync } from "node:zlib"
import {
  fingerprintIndexNowPage,
  IndexNowError,
  submitIndexNow,
  verifyIndexNowKey,
} from "../server/indexnow.ts"

const config = { host: "example.org", key: "Abcd-123" }
const site = "https://example.org/"
const keyLocation = site + config.key + ".txt"
const html = "<html><title>Índice</title></html>"

type File = { status?: number; body?: string | Buffer; type?: string; encoding?: string }

function fixtures(t: TestContext, files: File[] = [], statuses: (number | Error)[] = []) {
  const requests: string[] = []
  const submissions: Request[] = []
  const address = "93.184.216.34"
  const lookup = t.mock.method(dns, "lookup", async () => [{ address, family: 4 }])
  t.mock.method(https, "get", (url: URL, options: https.RequestOptions, done: (res: Readable) => void) => {
    requests.push(url.href)
    assert.equal(options.agent, false)
    assert.ok(options.signal)
    assert.ok(options.lookup)
    options.lookup(url.hostname, {}, (error, pinned, family) => {
      assert.ifError(error)
      assert.equal(pinned, address)
      assert.equal(family, 4)
    })
    const file = files.shift()
    assert.ok(file)
    const headers = {
      "content-type": file.type,
      "content-encoding": file.encoding,
      location: "https://elsewhere.example/",
    }
    done(
      Object.assign(Readable.from([Buffer.from(file.body ?? "")]), {
        statusCode: file.status ?? 200,
        headers,
      }),
    )
    return new EventEmitter()
  })
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    submissions.push(new Request(url, options))
    const status = statuses.shift()
    if (status instanceof Error) throw status
    return new Response("private-body", { status })
  })
  return { lookup, requests, submissions }
}

test("IndexNow comprueba el archivo de la raíz sin redirigir y compara toda la clave", async (t) => {
  const { requests, submissions } = fixtures(t, [
    { body: " \n" + config.key + "\r\n" },
    { body: config.key + "-extra" },
    { body: config.key.toLowerCase() },
    { status: 302 },
    { status: 404 },
    { status: 503 },
    { body: " ".repeat(1024) + config.key },
  ])
  await verifyIndexNowKey(config)
  for (const kind of ["key", "key", "key", "key", "temporary", "temporary"]) {
    await assert.rejects(verifyIndexNowKey(config), { kind })
  }
  assert.deepEqual(requests, Array(7).fill(keyLocation))
  assert.deepEqual(submissions, [])
})

test("IndexNow toma el SHA-256 del HTML descomprimido y solo considera bajas los 404 y 410", async (t) => {
  const { requests } = fixtures(t, [
    { type: "Text/HTML; charset=utf-8", body: html },
    { type: "text/html", body: gzipSync(html), encoding: "gzip" },
    { type: "application/xhtml+xml", body: html + " " },
    { status: 404 },
    { status: 410 },
    { status: 301 },
    { status: 500 },
    { type: "application/json", body: html },
    { type: "text/html", body: "   " },
    { type: "text/html", body: "incorrecto", encoding: "gzip" },
    { type: "text/html", body: "incorrecto", encoding: "br" },
    { type: "text/html", body: gzipSync("x".repeat(5 * 1024 * 1024 + 1)) },
  ])
  const check = () => fingerprintIndexNowPage(config.host, site)
  const hash = createHash("sha256").update(html).digest("hex")
  assert.equal(await check(), hash)
  assert.equal(await check(), hash)
  assert.notEqual(await check(), hash)
  assert.equal(await check(), null)
  assert.equal(await check(), null)
  for (let i = 0; i < 7; i++) await assert.rejects(check(), { kind: "temporary" })
  assert.deepEqual(requests, Array(12).fill(site))
})

test("IndexNow descarta claves, dominios, URLs y lotes inválidos antes de usar la red", async (t) => {
  const { lookup, submissions } = fixtures(t)
  for (const key of ["short", "a".repeat(129), "secret_123", "../secret"]) {
    await assert.rejects(verifyIndexNowKey({ ...config, key }), { kind: "key" })
    await assert.rejects(submitIndexNow({ ...config, key }, [site]), { kind: "key" })
  }
  for (const host of ["localhost", "127.0.0.1", "example.org:443", "example.org/path", "user@example.org"]) {
    await assert.rejects(verifyIndexNowKey({ ...config, host }), { kind: "invalid" })
  }
  for (const url of [
    "http://example.org/",
    "https://example.org:443/",
    "https://example.org:8443/",
    "https://user:pass@example.org/",
    "https://@example.org/",
    "https://www.example.org/",
    "https://example.org.evil.test/",
    "/page",
    site + "?token=test",
    site + "#hash",
    site + "?",
    site + "#",
  ]) {
    await assert.rejects(fingerprintIndexNowPage(config.host, url), { kind: "invalid" })
    await assert.rejects(submitIndexNow(config, [site, url]), { kind: "invalid" })
  }
  await assert.rejects(submitIndexNow(config, []), { kind: "invalid" })
  await assert.rejects(submitIndexNow(config, Array(10_001).fill(site)), { kind: "invalid" })
  assert.equal(lookup.mock.callCount(), 0)
  assert.deepEqual(submissions, [])
})

test("IndexNow bloquea DNS mixto y respeta la cancelación incluso durante la resolución", async (t) => {
  const { lookup, requests, submissions } = fixtures(t)
  lookup.mock.mockImplementation(async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "::1", family: 6 },
  ])
  await assert.rejects(verifyIndexNowKey(config), IndexNowError)
  await assert.rejects(fingerprintIndexNowPage(config.host, site), IndexNowError)
  const controller = new AbortController()
  lookup.mock.mockImplementation(() => new Promise<never>(() => {}))
  const result = verifyIndexNowKey(config, controller.signal)
  controller.abort()
  await assert.rejects(result, { kind: "temporary" })
  await assert.rejects(fingerprintIndexNowPage(config.host, site, controller.signal), { kind: "temporary" })
  await assert.rejects(submitIndexNow(config, [site], controller.signal), { kind: "temporary" })
  assert.equal(lookup.mock.callCount(), 3)
  assert.deepEqual(requests, [])
  assert.deepEqual(submissions, [])
})

test("IndexNow envía un único POST por lote al endpoint global y conserva el 202 pendiente", async (t) => {
  const { submissions, requests } = fixtures(t, [], [202, 200])
  const urls = Array.from({ length: 10_000 }, (_, i) => site + i)
  assert.equal(await submitIndexNow(config, [site, site + "día"]), 202)
  assert.equal(await submitIndexNow(config, urls), 200)
  assert.deepEqual(requests, [])
  assert.equal(submissions.length, 2)
  for (const request of submissions) {
    assert.equal(request.url, "https://api.indexnow.org/indexnow")
    assert.equal(request.method, "POST")
    assert.equal(request.redirect, "error")
    assert.equal(request.cache, "no-store")
    assert.equal(request.headers.get("content-type"), "application/json; charset=utf-8")
  }
  assert.deepEqual(await submissions[0].json(), {
    ...config,
    keyLocation,
    urlList: [site, site + "d%C3%ADa"],
  })
  assert.deepEqual(await submissions[1].json(), { ...config, keyLocation, urlList: urls })
})

test("IndexNow clasifica errores sin reintentos ni datos de la respuesta o de red", async (t) => {
  const statuses = [400, 403, 422, 429, 500, 302, new Error(config.key)]
  const { submissions } = fixtures(t, [], statuses)
  for (const kind of ["invalid", "key", "invalid", "quota", "temporary", "temporary", "temporary"]) {
    await assert.rejects(submitIndexNow(config, [site]), (error) => {
      assert.ok(error instanceof IndexNowError)
      assert.equal(error.kind, kind)
      assert.ok(!error.message.includes(config.key))
      assert.ok(!error.message.includes("private-body"))
      return true
    })
  }
  assert.equal(submissions.length, 7)
})
