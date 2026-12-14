import { defineConfig } from "@playwright/test";

// The runner in scripts/test-stocktake-ui.ts starts a disposable loopback app
// and passes its address here. A hosted target is refused: these tests create
// and change records.
const baseURL = process.env.STOCKTAKE_UI_URL;
if (!baseURL) throw new Error("Run pnpm test:stocktake-ui; it starts the disposable app");
const host = new URL(baseURL).hostname;
if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
  throw new Error("Stocktake browser tests refuse a hosted address");
}

export default defineConfig({
  testDir: "./spec/browser",
  outputDir: "data/stocktake-ui/test-results",
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  // One project: the spec sets 390x844 and 1440x900 itself so a single
  // data-changing flow covers both widths without repeating against the
  // same disposable database.
  use: { baseURL, trace: "off", viewport: { width: 390, height: 844 } },
});
