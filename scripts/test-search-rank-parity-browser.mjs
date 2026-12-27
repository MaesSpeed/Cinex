import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import {
  MAIN_BASELINE,
  MAIN_COMMIT,
  PARITY_CASES,
  loadRemoteFixture,
  startReplayProxy,
  startStaticServer,
  sweepTitle,
} from "./search-parity/harness.mjs";

const ROOT = join(import.meta.dirname, "..");
const baseline = JSON.parse(readFileSync(MAIN_BASELINE, "utf8"));

function rankOf(rows, id) {
  const idx = rows.indexOf(id);
  return idx < 0 ? Infinity : idx + 1;
}

test("main baseline fixture was recorded from the real main build", () => {
  assert.equal(baseline.commit, MAIN_COMMIT);
  for (const { title } of PARITY_CASES) {
    const steps = baseline.cases[title];
    if (!steps) continue;
    assert.equal(steps.length, title.length, `baseline covers every prefix of ${title}`);
  }
});

test("headline regressions: main has the target at #1 for these queries", () => {
  const at = (title, prefix) => baseline.cases[title].find((s) => s.prefix === prefix).rows;
  for (const prefix of ["Der König der", "Der König der ", "Der König der Lö"]) {
    assert.equal(at("Der König der Löwen", prefix)[0], "t8587", `main #1 at "${prefix}"`);
  }
  assert.equal(at("Godfather", "Godfather")[0], "t238");
});

test("letter-by-letter target rank is equal to or better than real main", { timeout: 900000 }, async (t) => {
  const { server, baseUrl } = await startStaticServer(ROOT);
  const proxy = await startReplayProxy(loadRemoteFixture());
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
    server.close();
    proxy.server.close();
  });

  const results = [];
  for (const { title, target } of PARITY_CASES) {
    results.push({
      title,
      target,
      steps: await sweepTitle(browser, baseUrl, proxy.proxyBase, title),
    });
  }

  const failures = [];
  for (const { title, target, steps } of results) {
    const mainSteps = baseline.cases[title];
    if (!mainSteps) {
      failures.push(`missing main baseline for "${title}" — run record-main-baseline on main`);
      continue;
    }
    steps.forEach((step, i) => {
      const main = mainSteps[i];
      assert.equal(step.prefix, main.prefix);
      const mainRank = rankOf(main.rows, target);
      const prRank = rankOf(step.rows, target);
      if (Number.isFinite(mainRank) && !Number.isFinite(prRank)) {
        failures.push(`lost ${title} @ "${step.prefix}" (main #${mainRank})`);
        return;
      }
      if (Number.isFinite(mainRank) && prRank > mainRank) {
        failures.push(`${title} @ "${step.prefix}": main #${mainRank}, PR #${prRank}`);
      }
    });
  }
  assert.deepEqual(failures, []);

  const ranks = Object.fromEntries(results.map(({ title, target, steps }) => [
    title,
    Object.fromEntries(steps.map((s) => [s.prefix, rankOf(s.rows, target)])),
  ]));
  for (const prefix of ["Der König der", "Der König der ", "Der König der Lö"]) {
    assert.equal(ranks["Der König der Löwen"][prefix], 1, `König #1 at "${prefix}"`);
  }
  assert.equal(ranks.Godfather.Godfather, 1, "Der Pate #1 at Godfather");
  for (const prefix of Object.keys(ranks["Ziemlich beste Freunde"])) {
    if (prefix.length >= "Ziemlich ".length) {
      assert.equal(ranks["Ziemlich beste Freunde"][prefix], 1, `Ziemlich #1 at "${prefix}"`);
    }
  }
});

