import { defineConfig, type PlaywrightTestConfig } from "@playwright/test"
import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"

const baseURL = "http://127.0.0.1:3410"
const next = "./node_modules/next/dist/bin/next start --hostname 127.0.0.1"
const webServer: PlaywrightTestConfig["webServer"] = [
  {
    command: `node ${next} --port 3410`,
    url: baseURL,
    reuseExistingServer: false,
    env: {
      APP_URL: "",
      DATABASE_URL: "",
      CRON_SECRET: "",
      BING_WEBMASTER_API_KEY: "",
      YANDEX_WEBMASTER_TOKEN: "",
      BRAVE_SEARCH_API_KEY: "",
      BRAVE_SEARCH_EXPIRES_AT: "",
      INDEXNOW_HOST: "",
      INDEXNOW_KEY: "",
      CRAWLER_HOST: "",
      CRAWLER_SECRET: "",
    },
  },
]

if (process.env.TEST_DATABASE_URL) {
  // Playwright vuelve a cargar esta configuración en cada worker.
  const schema = (process.env.INDEXA_E2E_SCHEMA ??= "e2e_" + randomBytes(16).toString("hex"))
  const db = new URL(process.env.TEST_DATABASE_URL)
  db.searchParams.set("options", "-csearch_path=" + schema)
  const origin = "http://127.0.0.1:3411"
  webServer.push({
    command: `node --import ./e2e/google-api.mjs ${next} --port 3411`,
    url: origin,
    reuseExistingServer: false,
    env: {
      APP_URL: origin,
      BING_WEBMASTER_API_KEY: "a".repeat(32),
      YANDEX_WEBMASTER_TOKEN: "test-yandex-server-token",
      BRAVE_SEARCH_API_KEY: "test-brave-server-token",
      BRAVE_SEARCH_EXPIRES_AT: "",
      INDEXNOW_HOST: "example.org",
      INDEXNOW_KEY: "test-indexnow-proof",
      CRAWLER_HOST: "example.org",
      CRAWLER_SECRET: "test-crawler-secret-".repeat(3),
      DATABASE_URL: db.href,
      ADMIN_EMAIL: "owner@example.org",
      GOOGLE_CLIENT_ID: "test-client",
      GOOGLE_CLIENT_SECRET: "test-secret",
      APP_SECRET: randomBytes(32).toString("hex"),
      CRON_SECRET: (process.env.INDEXA_E2E_CRON ??= randomBytes(32).toString("hex")),
    },
  })
}

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  use: {
    baseURL,
    launchOptions: {
      executablePath:
        process.env.CHROME_PATH ||
        (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined),
    },
  },
  webServer,
})
