import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let path = req.url.split("?")[0] || "/";
      if (path === "/") path = "/index.html";
      try {
        const body = readFileSync(join(ROOT, path.replace(/^\//, "")));
        res.writeHead(200, { "Content-Type": MIME[extname(path)] || "application/octet-stream" });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function startSearchProxy() {
  const LION = 8587;
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    };
    if (path === "/search/movie") {
      const q = String(url.searchParams.get("query") || "").toLowerCase();
      const results = [];
      if (q.includes("koe") || q.includes("ko") || q.includes("könig") || q.includes("koenig")) {
        results.push({
          id: LION,
          title: "Der König der Löwen",
          release_date: "1994-01-01",
          popularity: 80,
          vote_count: 15000,
        });
      }
      if (q.length >= 2) {
        for (let i = 0; i < 18; i += 1) {
          results.push({
            id: 88000 + q.length * 10 + i,
            title: `Online Noise ${q} ${i}`,
            release_date: "2001-01-01",
            popularity: 2,
            vote_count: 40,
          });
        }
      }
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results }));
      return;
    }
    if (path.startsWith("/movie/")) {
      const id = Number(path.split("/")[2]);
      res.writeHead(200, headers);
      res.end(JSON.stringify({
        id,
        title: id === LION ? "Der König der Löwen" : `Film ${id}`,
        runtime: 88,
        credits: { cast: [{ name: "Test Actor", order: 0 }] },
      }));
      return;
    }
    res.writeHead(404, headers);
    res.end("{}");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, proxyBase: `http://127.0.0.1:${port}`, lion: LION });
    });
  });
}

async function loginTester(page, baseUrl, proxyBase) {
  await page.goto(`${baseUrl}/?cinex_test=1`, { waitUntil: "load" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => { window.SEARCH_PROXY = proxy; }, proxyBase);
  await page.fill("[data-act=login-name]", "Test");
  await page.fill("[data-act=login-pass]", "1234");
  await page.click("[data-act=auth-submit]");
  await page.waitForSelector('[data-act=pick-profile]');
  await page.click('[data-act=pick-profile][data-id="tester"]');
  await page.waitForSelector(".list-toolbar");
}

async function typeLike(page, text, delayMs = 120) {
  await page.fill("[data-act=watch-search]", "");
  for (const ch of text) {
    await page.type("[data-act=watch-search]", ch, { delay: delayMs });
  }
}

test("session stash keeps Koenig lion through digraph spelling", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startSearchProxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, mock.proxyBase);
  await page.click('[data-act="watch-search-open"]');
  await typeLike(page, "Der Ko", 80);
  await page.waitForTimeout(900);
  const lionId = `t${mock.lion}`;
  await page.waitForSelector(`.film-row[data-id="${lionId}"]`, { timeout: 10000 });

  const prefixes = ["Der Koe", "Der Koenig", "Der Koenig der", "Der Koenig der Loewen"];
  for (const prefix of prefixes) {
    await page.fill("[data-act=watch-search]", prefix);
    await page.waitForTimeout(700);
    const visible = await page.evaluate(({ id, prefix }) => {
      const api = window.__CINEX_TEST__;
      return {
        row: !!document.querySelector(`.film-row[data-id="${id}"]`),
        stash: api.getSearchSessionStashSize(),
        stashMatch: !!api.scoreSearchFilmStash({ id, title: "Der König der Löwen", tmdb: 8587 }, prefix),
      };
    }, { id: lionId, prefix });
    assert.ok(visible.stashMatch, `stash matcher should accept "${prefix}"`);
    const inHits = await page.evaluate((id) => window.__CINEX_TEST__.getSearchHitIds().includes(id), lionId);
    assert.ok(inHits, `lion should stay in search hits at "${prefix}"`);
    assert.ok(visible.row || inHits, `lion should stay visible at "${prefix}"`);
  }
});

test("remote merge keeps local ordering ahead of online noise", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startSearchProxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, mock.proxyBase);
  await page.waitForTimeout(2000);

  const snap = await page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    const query = "He";
    const local = api.titleSearchLocal(query).ranked;
    const localLead = local.slice(0, 3).map((f) => api.findFilm(f.tmdb || f.id)?.title || f.title);
    const remote = Array.from({ length: 25 }, (_, i) => ({
      id: `t900${i}`,
      tmdb: 9000 + i,
      title: `Online Noise He ${i}`,
      minutes: 100,
      popularity: 4,
      vote_count: 200,
      genre: "Film",
    }));
    const thin = api.titleSearchLocal(query).thin;
    const merged = api.mergeRemoteTitleSearchHits(remote, query, local);
    const mergedTitles = merged.slice(0, 5).map((f) => f.title);
    const firstLocalIdx = merged.findIndex((f) => localLead[0] && f.title === localLead[0]);
    const firstNoiseIdx = merged.findIndex((f) => String(f.title || "").startsWith("Online Noise"));
    return { localLead, mergedTitles, firstLocalIdx, firstNoiseIdx, localLen: local.length, thin };
  });

  assert.ok(snap.localLen >= 1, "expected local hits for He");
  assert.equal(snap.thin, false, "He should use append-only merge (non-thin)");
  assert.ok(snap.firstNoiseIdx >= 0, "expected remote filler");
  assert.ok(snap.firstLocalIdx >= 0 && snap.firstLocalIdx < snap.firstNoiseIdx,
    `local lead ${snap.localLead[0]} should precede online noise, got order ${snap.mergedTitles.join(" | ")}`);
});

test("detail enrich starts about 600ms after last keystroke while online fetch runs", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startSearchProxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, mock.proxyBase);
  await page.click('[data-act="watch-search-open"]');
  const lionId = `t${mock.lion}`;
  const t0 = Date.now();
  await page.fill("[data-act=watch-search]", "Der Ko");
  await page.waitForSelector(`.film-row[data-id="${lionId}"]`, { timeout: 10000 });
  await page.waitForSelector(`.film-row[data-id="${lionId}"] .duration-pill`, { timeout: 5000 });
  const msToPill = Date.now() - t0;

  assert.ok(msToPill >= 520 && msToPill <= 1300,
    `runtime pill should land ~600ms after last keystroke (not extra-page delay), got ${msToPill}ms`);
});