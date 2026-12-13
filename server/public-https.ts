import dns from "node:dns/promises"
import { once } from "node:events"
import type { IncomingMessage } from "node:http"
import https from "node:https"
import { gunzipSync } from "node:zlib"
import ipaddr from "ipaddr.js"

const GLOBAL_IPV6 = ipaddr.IPv6.parseCIDR("2000::/3")

export class PublicHttpsError extends Error {}

function isPublic(address: string): boolean {
  const ip = ipaddr.parse(address)
  return ip.range() === "unicast" && (ip instanceof ipaddr.IPv4 || ip.match(GLOBAL_IPV6))
}

// Solo lee el cuerpo si hay un 200. Nunca sigue redirecciones.
export async function readPublicHttps(url: URL, signal: AbortSignal, limit: number) {
  signal.throwIfAborted()
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new PublicHttpsError("Usa una URL HTTPS sin credenciales y con el puerto predeterminado.")
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "")
  const addresses = await Promise.race([
    dns.lookup(hostname, { all: true }),
    once(signal, "abort").then((): never => {
      throw signal.reason
    }),
  ])
  if (!addresses.length || !addresses.every((item) => isPublic(item.address))) {
    throw new PublicHttpsError("El servidor debe tener una dirección IP pública.")
  }
  // Conserva el nombre para TLS y fija la IP verificada sin reutilizar conexiones.
  const { address, family } = addresses.find((item) => item.family === 4) ?? addresses[0]
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    https
      .get(
        url,
        {
          signal,
          agent: false,
          family,
          lookup: (_host, _options, done) => done(null, address, family),
        },
        resolve,
      )
      .on("error", reject)
  })
  const { statusCode, headers } = response
  if (statusCode !== 200) {
    response.destroy()
    return { statusCode, headers, data: Buffer.alloc(0) }
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > limit) throw new PublicHttpsError("La descarga supera el tamaño permitido.")
    chunks.push(chunk)
  }
  let data = Buffer.concat(chunks)
  const encoding = headers?.["content-encoding"]?.toLowerCase()
  if (encoding && encoding !== "identity" && encoding !== "gzip") {
    throw new PublicHttpsError("El servidor usó una compresión no admitida.")
  }
  if (encoding === "gzip" || (data[0] === 0x1f && data[1] === 0x8b)) {
    try {
      data = gunzipSync(data, { maxOutputLength: limit })
    } catch {
      throw new PublicHttpsError("El archivo gzip no es válido o supera el tamaño permitido.")
    }
  }
  return { statusCode, headers, data }
}
