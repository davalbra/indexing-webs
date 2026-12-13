import { ingestCrawl } from "@/server/crawlers"
import { database } from "@/server/database"

export async function POST(request: Request) {
  const status = await ingestCrawl(request, database).catch(() => 503)
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } })
}
