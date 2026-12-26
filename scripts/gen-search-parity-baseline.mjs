// Regenerates scripts/search-parity/main-baseline.json from the unmodified main
// build (git worktree at MAIN_COMMIT), replaying the recorded remote fixture.
//   node scripts/gen-search-parity-baseline.mjs            # baseline only
//   RECORD=1 node scripts/gen-search-parity-baseline.mjs   # first record missing
//                                                           # responses from the real proxy
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  MAIN_BASELINE,
  MAIN_COMMIT,
  PARITY_CASES,
  SETTLE_MS,
  loadRemoteFixture,
  saveRemoteFixture,
  startReplayProxy,
  startStaticServer,
  sweepTitle,
} from "./search-parity/harness.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const record = process.env.RECORD === "1";
const worktree = mkdtempSync(join(tmpdir(), "cinex-main-"));
execFileSync("git", ["worktree", "add", "--detach", worktree, MAIN_COMMIT], { cwd: ROOT, stdio: "inherit" });

const fixture = loadRemoteFixture();
const browser = await chromium.launch({ headless: true });
const baseline = { commit: MAIN_COMMIT, settleMs: SETTLE_MS, cases: {} };

async function sweepAll(root, { recordMissing, parallel }) {
  const { server, baseUrl } = await startStaticServer(root);
  const proxy = await startReplayProxy(fixture, { record: recordMissing });
  const one = async ({ title }) => ({ title, steps: await sweepTitle(browser, baseUrl, proxy.proxyBase, title) });
  const runs = [];
  if (parallel) runs.push(...await Promise.all(PARITY_CASES.map(one)));
  else for (const c of PARITY_CASES) runs.push(await one(c));
  server.close();
  proxy.server.close();
  return { runs, missing: proxy.counts.missing };
}

try {
  if (record) {
    // Sequential so the real worker is not rate limited; both builds, so every
    // request either of them makes is in the fixture.
    for (const parallel of [false, true]) {
      for (const root of [worktree, ROOT]) {
        await sweepAll(root, { recordMissing: true, parallel });
        saveRemoteFixture(fixture);
      }
    }
  }
  // Same parallel sweep as the test, so main and the PR run under equal timing.
  const { runs, missing } = await sweepAll(worktree, { recordMissing: false, parallel: true });
  for (const { title, steps } of runs) {
    baseline.cases[title] = steps;
    console.log(`main ${title}: ${steps.length} prefixes`);
  }
  if (missing.length) console.warn(`replay misses (served 404): ${missing.length}`);
} finally {
  await browser.close();
  execFileSync("git", ["worktree", "remove", "--force", worktree], { cwd: ROOT, stdio: "inherit" });
  rmSync(worktree, { recursive: true, force: true });
}
writeFileSync(MAIN_BASELINE, `${JSON.stringify(baseline, null, 1)}\n`);
console.log("wrote", MAIN_BASELINE);
