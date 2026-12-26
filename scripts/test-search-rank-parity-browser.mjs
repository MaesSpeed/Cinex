import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const ZIEMLICH_TMDB = 77221;
const LION_TMDB = 8587;
const SEARCH_SETTLE_MS = 1050;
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

function startRankParityProxy(targets) {
  const counts = { searchMovie: 0 };
  let fillerSeq = 0;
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
    if (path !== "/search/movie") {
      res.writeHead(404, headers);
      res.end("{}");
      return;
    }
    counts.searchMovie += 1;
    const q = String(url.searchParams.get("query") || "");
    const lower = q.toLowerCase();
    const results = [];
    let matched = null;
    for (const target of targets) {
      const key = target.matchKey.toLowerCase();
      if (lower.includes(key) && q.trim().length >= 2) {
        matched = target;
        break;
      }
    }
    if (matched) {
      results.push({
        id: matched.tmdb,
        title: matched.title,
        original_title: matched.original_title || matched.title,
        release_date: matched.year ? `${matched.year}-01-01` : "2010-01-01",
        poster_path: "/p.jpg",
        popularity: matched.popularity ?? 90,
        vote_count: matched.vote_count ?? 15000,
        vote_average: matched.vote_average ?? 8.2,
        genre_ids: matched.genre_ids || [18],
      });
    }
    const fillers = Array.from({ length: 8 }, (_, i) => {
      fillerSeq += 1;
      const id = 91000 + fillerSeq;
      return {
        id,
        title: `Sweep Noise ${id}`,
        release_date: "2008-06-01",
        popularity: 12 + (i % 3),
        vote_count: 200 + i,
        genre_ids: [18],
      };
    });
    results.push(...fillers);
    res.writeHead(200, headers);
    res.end(JSON.stringify({ results }));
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

function cumulativePrefixes(text) {
  const s = String(text || "");
  const out = [];
  for (let i = 1; i <= s.length; i += 1) out.push(s.slice(0, i));
  return out;
}

async function typePrefixesAndAssertTop(page, fullTitle, tmdbId, assertPrefixes) {
  const assertSet = new Set(assertPrefixes);
  await page.click('[data-act="watch-search-open"]');
  const prefixes = cumulativePrefixes(fullTitle);
  for (const prefix of prefixes) {
    await page.fill("[data-act=watch-search]", prefix);
    await page.waitForTimeout(SEARCH_SETTLE_MS);
    if (!assertSet.has(prefix)) continue;
    const probe = await page.evaluate((q) => {
      const api = window.__CINEX_TEST__;
      const found = api.titleSearchLocal(q);
      return { thin: found.thin, input: String(document.querySelector("[data-act=watch-search]")?.value || "") };
    }, prefix);
    assert.equal(probe.input, prefix, "search field should match prefix");
    assert.equal(probe.thin, true, `prefix "${prefix}" must be thin (online merge)`);
    await page.waitForFunction(
      ({ id, prefix: want }) => {
        const q = String(document.querySelector("[data-act=watch-search]")?.value || "");
        if (q !== want) return false;
        const api = window.__CINEX_TEST__;
        if (api.getSearchHitIds()[0] !== `t${id}`) return false;
        const list = document.querySelector("[data-role=watch-sheet-list]");
        const first = list && list.querySelector(".film-row[data-id]");
        return first && first.dataset.id === `t${id}`;
      },
      { id: tmdbId, prefix },
      { timeout: 20000 },
    );
    const snap = await page.evaluate((id) => {
      const api = window.__CINEX_TEST__;
      const list = document.querySelector("[data-role=watch-sheet-list]");
      const rows = list
        ? [...list.querySelectorAll(".film-row[data-id]")].map((row) => row.dataset.id)
        : [];
      return { hitIds: api.getSearchHitIds(), rows, firstHit: api.getSearchHitIds()[0], firstRow: rows[0] };
    }, tmdbId);
    assert.equal(snap.firstHit, `t${tmdbId}`, `searchHits top at prefix "${prefix}"`);
    assert.equal(snap.firstRow, `t${tmdbId}`, `sheet list top at prefix "${prefix}"`);
  }
}

function prefixesFrom(minPrefix, fullTitle) {
  const minLen = minPrefix.length;
  return cumulativePrefixes(fullTitle).filter((p) => p.length >= minLen);
}

test("letter sweep: Ziemlich beste Freunde stays #1 when main remote has it on top", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startRankParityProxy([{
    tmdb: ZIEMLICH_TMDB,
    title: "Ziemlich beste Freunde",
    original_title: "Intouchables",
    matchKey: "ziemlich",
    popularity: 110,
    vote_count: 20000,
    year: 2011,
  }]);
  t.after(() => {
    server.close();
    mock.server.close();
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  t.after(async () => browser.close());
  await loginTester(page, baseUrl, mock.proxyBase);
  const ziemlichAssert = prefixesFrom("Ziemlich ", "Ziemlich beste Freunde");
  await typePrefixesAndAssertTop(page, "Ziemlich beste Freunde", ZIEMLICH_TMDB, ziemlichAssert);
  assert.ok(mock.counts.searchMovie >= 3, "expected several online searches during sweep");
});

test("letter sweep: Der König der Löwen stays #1 on könig+lö prefixes", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startRankParityProxy([{
    tmdb: LION_TMDB,
    title: "Der König der Löwen",
    original_title: "The Lion King",
    matchKey: "lö",
    popularity: 125,
    vote_count: 22000,
    year: 1994,
    genre_ids: [16],
  }]);
  t.after(() => {
    server.close();
    mock.server.close();
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  t.after(async () => browser.close());
  await loginTester(page, baseUrl, mock.proxyBase);
  const lionAssert = [
    ...prefixesFrom("Der König der Lö", "Der König der Löwen"),
  ];
  await typePrefixesAndAssertTop(page, "Der König der Löwen", LION_TMDB, lionAssert);
});