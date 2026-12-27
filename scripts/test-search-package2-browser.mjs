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

const SHORT_FILMS = {
  up: { id: 14160, title: "Oben", original_title: "Up", release_date: "2009-05-29", popularity: 90, vote_count: 15000 },
  her: { id: 152601, title: "Her", release_date: "2013-12-18", popularity: 55, vote_count: 9000 },
  it: { id: 346364, title: "Es", original_title: "It", release_date: "2017-09-07", popularity: 80, vote_count: 12000 },
  es: { id: 49046, title: "Es", original_title: "It", release_date: "1990-11-18", popularity: 40, vote_count: 4000 },
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let path = req.url.split("?")[0] || "/";
      if (path === "/") path = "/index.html";
      const file = join(ROOT, path.replace(/^\//, ""));
      try {
        const body = readFileSync(file);
        const ext = extname(file);
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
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

function startPackage2Proxy() {
  const counts = { searchMovie: 0, searchMoviePages: [] };
  const windowMs = 10000;
  let windowStart = 0;
  let burst = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    if (path === "/search/movie") {
      const now = Date.now();
      if (!windowStart || now - windowStart > windowMs) {
        windowStart = now;
        burst = 0;
      }
      burst += 1;
      if (burst > 30) {
        res.writeHead(429, { ...headers, "Retry-After": "2" });
        res.end("{}");
        return;
      }
      counts.searchMovie += 1;
      const q = String(url.searchParams.get("query") || "");
      const page = Number(url.searchParams.get("page") || "1") || 1;
      counts.searchMoviePages.push({ query: q, page });
      const lower = q.trim().toLowerCase();
      const results = [];
      if (lower === "up" || lower === "u") {
        if (page === 1 || page >= 3) results.push({ ...SHORT_FILMS.up });
      }
      if ((lower === "her" || lower === "he") && page === 1) results.push({ ...SHORT_FILMS.her });
      if (lower === "it" && page >= 2) results.push({ ...SHORT_FILMS.it });
      if (lower === "es" && page === 1) {
        results.push({ ...SHORT_FILMS.es });
        results.push({ ...SHORT_FILMS.it });
      }
      if (lower.includes("das boot") && page === 1) {
        results.push({
          id: 387,
          title: "Das Boot",
          release_date: "1981-09-17",
          popularity: 35,
          vote_count: 2500,
        });
      }
      if (lower.startsWith("inc") && page === 1) {
        results.push({
          id: 27205,
          title: "Inception",
          release_date: "2010-07-16",
          popularity: 95,
          vote_count: 30000,
        });
      }
      const filler = Array.from({ length: results.length ? 2 : (page === 1 ? 6 : 4) }, (_, i) => ({
        id: 50000 + page * 100 + i,
        title: `Fill ${page}-${i}`,
        release_date: "2000-01-01",
        popularity: 1,
        vote_count: 10,
      }));
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results: results.length ? results.concat(filler.slice(0, 3)) : filler }));
      return;
    }
    res.writeHead(404, headers);
    res.end("{}");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, proxyBase: `http://127.0.0.1:${port}`, counts });
    });
  });
}

async function loginTester(page, baseUrl, proxyBase) {
  await page.goto(`${baseUrl}/?cinex_test=1`, { waitUntil: "load" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => {
    window.SEARCH_PROXY = proxy;
  }, proxyBase);
  await page.fill("[data-act=login-name]", "Test");
  await page.fill("[data-act=login-pass]", "1234");
  await page.click("[data-act=auth-submit]");
  await page.waitForSelector('[data-act=pick-profile]');
  await page.click('[data-act=pick-profile][data-id="tester"]');
  await page.waitForSelector(".list-toolbar");
}

async function typeLikeHuman(page, selector, text, delayMs) {
  await page.fill(selector, "");
  for (const ch of text) {
    await page.type(selector, ch, { delay: delayMs });
  }
}

async function waitForSearchHitThenRow(page, tmdbId, { settleMs = 2800, timeout = 20000 } = {}) {
  const filmId = `t${tmdbId}`;
  if (settleMs) await page.waitForTimeout(settleMs);
  await page.waitForFunction(
    (id) => (window.__CINEX_TEST__?.getSearchHitIds?.() || []).includes(id),
    filmId,
    { timeout },
  );
  const rowSel = `[data-role=watch-sheet-list] .film-row[data-id="${filmId}"]`;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await page.locator(rowSel).count()) > 0) return;
    const more = page.locator("#watch-sheet [data-act=watch-more]");
    if ((await more.count()) === 0) break;
    await more.click();
    await page.waitForTimeout(120);
  }
  assert.ok((await page.locator(rowSel).count()) > 0, `${filmId} should render in watch sheet list`);
}

test("two-char and short-title queries search online and find known films", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startPackage2Proxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
  });
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, mock.proxyBase);
  await page.click('[data-act="watch-search-open"]');

  const cases = [
    { query: "Up", id: 14160, minPages: 3 },
    { query: "Her", id: 152601, minPages: 1 },
    { query: "It", id: 346364, minPages: 2 },
    { query: "Es", ids: [346364, 49046], minPages: 1 },
    { query: "Das Boot", id: 387, minPages: 1 },
  ];

  for (const row of cases) {
    mock.counts.searchMoviePages = [];
    await page.fill("[data-act=watch-search]", row.query);
    const tmdbIds = row.ids || [row.id];
    for (const num of tmdbIds) {
      await waitForSearchHitThenRow(page, num, {
        settleMs: row.query === "Up" || row.query === "It" ? 2800 : 600,
      });
    }
    const pages = mock.counts.searchMoviePages.filter((hit) => hit.query === row.query).map((hit) => hit.page);
    assert.ok(mock.counts.searchMoviePages.some((hit) => hit.query === row.query), `${row.query} should hit proxy`);
    if (row.query === "Up") {
      assert.ok(pages.includes(3), `Up should fetch page 3, got pages ${pages.join(",")}`);
    }
    const remoteWanted = await page.evaluate((q) => window.__CINEX_TEST__.wantMovieRemoteSearch(q), row.query);
    assert.equal(remoteWanted, true, `${row.query} should always want remote`);
  }
});

test("exact-title lift surfaces short remote titles first", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startPackage2Proxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, mock.proxyBase);
  await page.click('[data-act="watch-search-open"]');
  const cases = [
    { q: "Up", lead: 14160 },
    { q: "It", lead: 346364 },
    { q: "Es", lead: 346364 },
    { q: "Her", lead: 152601 },
  ];
  for (const { q, lead } of cases) {
    await page.fill("[data-act=watch-search]", q);
    await waitForSearchHitThenRow(page, lead, { settleMs: 2800 });
    const ids = await page.evaluate(() => window.__CINEX_TEST__.getSearchHitIds());
    assert.equal(ids[0], `t${lead}`, `${q} should lift t${lead} to #1`);
  }
});

test("typing letter by letter keeps session hits and avoids 429", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startPackage2Proxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    isMobile: true,
  });
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, mock.proxyBase);
  await page.click('[data-act="watch-search-open"]');

  const before = mock.counts.searchMovie;
  await typeLikeHuman(page, "[data-act=watch-search]", "Inception", 400);
  await page.waitForSelector('.film-row[data-id="t27205"]', { timeout: 15000 });
  await page.waitForTimeout(900);

  const layout = await page.evaluate(() => ({
    docWidth: document.documentElement.clientWidth,
    listWidth: document.querySelector("[data-role=watch-sheet-list]")?.getBoundingClientRect().width || 0,
    errors: window.__CINEX_PAGE_ERRORS__ || [],
  }));
  assert.ok(layout.listWidth <= layout.docWidth + 1, "list should not overflow viewport");
  assert.equal(layout.errors.length, 0);

  const stashProbe = await page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    const found = api.titleSearchLocal("Inceptio");
    const ids = api.getSearchHitIds();
    return {
      stash: api.getSearchSessionStashSize(),
      hasInception: ids.includes("t27205"),
      visibleCount: found.visible.length,
    };
  });
  assert.ok(stashProbe.hasInception, "Inception should stay visible when deleting letters");
  assert.ok(stashProbe.stash >= 1);

  await typeLikeHuman(page, "[data-act=watch-search]", "Up", 400);
  await waitForSearchHitThenRow(page, 14160);
  await page.waitForTimeout(800);
  assert.ok(mock.counts.searchMovie > before, "typing should issue debounced searches, not zero");
  const hit429 = await page.evaluate(() => {
    const hint = document.querySelector("[data-role=search-transient-hint]");
    return !!(hint && /überlastet/.test(hint.textContent || ""));
  });
  assert.equal(hit429, false, "typing must not surface sustained 429 hint");
});