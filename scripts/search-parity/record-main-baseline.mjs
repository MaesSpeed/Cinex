/**
 * Records prefix sweeps from a checkout of main (local-only order) into main-baseline.json.
 * Usage: node scripts/search-parity/record-main-baseline.mjs [rootDir]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, isAbsolute, resolve } from "node:path";
import { chromium } from "playwright";
import {
  MAIN_BASELINE,
  MAIN_COMMIT,
  PARITY_CASES,
  SETTLE_MS,
  loadRemoteFixture,
  startReplayProxy,
  startStaticServer,
  sweepTitle,
} from "./harness.mjs";

const cliArgs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const ROOT = cliArgs[0]
  ? (isAbsolute(cliArgs[0]) ? cliArgs[0] : resolve(process.cwd(), cliArgs[0]))
  : join(import.meta.dirname, "../..");

const prior = JSON.parse(readFileSync(MAIN_BASELINE, "utf8"));
const cases = { ...prior.cases };

const { server, baseUrl } = await startStaticServer(ROOT);
const proxy = await startReplayProxy(loadRemoteFixture());
const browser = await chromium.launch({ headless: true });

try {
  const force = process.argv.includes("--force");
  for (const { title } of PARITY_CASES) {
    if (!force && cases[title] && cases[title].length === title.length) {
      console.log(`skip ${title} (${cases[title].length} steps)`);
      continue;
    }
    console.log(`record ${title}…`);
    cases[title] = await sweepTitle(browser, baseUrl, proxy.proxyBase, title, SETTLE_MS);
  }
} finally {
  await browser.close();
  server.close();
  proxy.server.close();
}

const out = {
  commit: prior.commit || MAIN_COMMIT,
  settleMs: prior.settleMs || SETTLE_MS,
  cases,
};
writeFileSync(MAIN_BASELINE, `${JSON.stringify(out, null, 1)}\n`);
console.log(`wrote ${MAIN_BASELINE}`);