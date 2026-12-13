import { EventEmitter } from "node:events"
import { Readable } from "node:stream"
import https from "node:https"

// Mantiene el transporte real para Next y solo simula el host de Bing.
const original = https.get
export function mockBingGet(respond) {
  return function get(url, options, callback) {
    if (!(url instanceof URL) || url.origin !== "https://ssl.bing.com")
      return original(url, options, callback)
    const client = new EventEmitter()
    queueMicrotask(async () => {
      try {
        const reply = await respond(url, options)
        const response = Readable.from([Buffer.from(await reply.arrayBuffer())])
        response.statusCode = reply.status
        callback(response)
      } catch (error) {
        client.emit("error", error)
      }
    })
    return client
  }
}
