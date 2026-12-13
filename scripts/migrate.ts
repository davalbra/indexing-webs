import { readFile } from "node:fs/promises"
import { Client } from "pg"

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
if (!connectionString || new URL(connectionString).hostname.includes("-pooler.")) {
  throw new Error("Configura DATABASE_URL_UNPOOLED con la conexión directa a Postgres.")
}
const client = new Client({ connectionString, connectionTimeoutMillis: 10000 })
try {
  await client.connect()
  await client.query("BEGIN")
  await client.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"))
  await client.query("COMMIT")
  console.log("Esquema de indexación preparado.")
} catch {
  console.error("No se pudo aplicar el esquema. Comprueba la conexión directa y los permisos de Postgres.")
  process.exitCode = 1
} finally {
  await client.end()
}
