export const crawlerBots = [
  "Googlebot",
  "Googlebot-Image",
  "Googlebot-Video",
  "GoogleOther",
  "Bingbot",
  "YandexBot",
  "Applebot",
  "DuckDuckBot",
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "PerplexityBot",
  "Perplexity-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
] as const

export type CrawlerBot = (typeof crawlerBots)[number]

// Solo identifica el nombre declarado en la petición. El adaptador descarta el resto del agente.
const product = new RegExp("(?:^|[\\s(;])(" + crawlerBots.join("|") + ")(?=$|[\\s/;)])", "i")
export function detectCrawler(userAgent: string): CrawlerBot | null {
  const name = product.exec(userAgent)?.[1].toLowerCase()
  return crawlerBots.find((bot) => bot.toLowerCase() === name) ?? null
}

export type CrawlPage = { pageId: number; url: string; lastCrawl: string }
export type CrawlGroup = { pages: number; recent: CrawlPage[] }
export type AccessGroup = {
  bot: CrawlerBot
  pages: number
  events: number
  recent: (CrawlPage & { events: number })[]
}
export type CrawlReport = {
  google: CrawlGroup
  bing: CrawlGroup | null
  host: string | null
  agents: AccessGroup[]
}
