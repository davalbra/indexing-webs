import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto"

export class InputError extends Error {}

export function settings() {
  const env = process.env
  const url = URL.parse(env.APP_URL || "")
  if (
    !url ||
    url.origin !== env.APP_URL?.replace(/\/$/, "") ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))
    ) ||
    !env.DATABASE_URL ||
    !env.ADMIN_EMAIL?.trim() ||
    !env.GOOGLE_CLIENT_ID ||
    !env.GOOGLE_CLIENT_SECRET ||
    !env.APP_SECRET ||
    env.APP_SECRET.length < 32
  )
    return null
  return {
    origin: url.origin,
    owner: env.ADMIN_EMAIL.trim().toLowerCase(),
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: url.origin + "/api/google/callback",
    secret: env.APP_SECRET,
  }
}

type Purpose = "oauth" | "session" | "google"

function key(purpose: Purpose) {
  const config = settings()
  if (!config) throw new Error("Configuración incompleta")
  return createHash("sha256")
    .update(JSON.stringify([purpose, config.owner, config.clientId, config.secret]))
    .digest()
}

export function seal(purpose: Purpose, value: unknown) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key(purpose), iv)
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url")
}

export function unseal<T>(purpose: Purpose, token?: string): T | null {
  if (!token) return null
  try {
    const data = Buffer.from(token, "base64url")
    const decipher = createDecipheriv("aes-256-gcm", key(purpose), data.subarray(0, 12))
    decipher.setAuthTag(data.subarray(12, 28))
    const decoded = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()])
    return JSON.parse(decoded.toString("utf8"))
  } catch {
    return null
  }
}

export function validCron(header: string | null) {
  const secret = process.env.CRON_SECRET
  if (!secret || secret.length < 32 || !header) return false
  const expected = Buffer.from("Bearer " + secret)
  return expected.length === Buffer.byteLength(header) && timingSafeEqual(expected, Buffer.from(header))
}

export function integer(value: unknown, min = 1, max = 2147483647) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new InputError("Número no válido.")
  return value
}
