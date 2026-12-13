import { defineConfig } from "@playwright/test"
import { existsSync } from "node:fs"

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3400",
    launchOptions: {
      executablePath:
        process.env.CHROME_PATH ||
        (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined),
    },
  },
  webServer: {
    command: "pnpm start",
    url: "http://127.0.0.1:3400",
    reuseExistingServer: !process.env.CI,
  },
})
