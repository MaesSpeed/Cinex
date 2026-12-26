import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SEARCH_SETTLE_MS = 1050;
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
};

const TARGETS = [
  {
    key: "ziemlich",
    fullTitle: "Ziemlich beste Freunde",
    tmdb: 77221,
    matchKey: "ziemlich",
    title: "Ziemlich beste Freunde",
    original_title: "Intouchables",
    popularity: 110,
    vote_count: 20000,
    year: 2011,
  },
  {
    key: "lion",
    fullTitle: "Der König der Löwen",
    tmdb: 8587,
    matchKey: "lö",
    title: "Der König der Löwen",
    original_title: "The Lion King",
    popularity: 125,
    vote_count: 22000,
    year: 1994,
    genre_ids: [16],
  },
  {
    key: "godfather",
    fullTitle: "Godfather",
    tmdb: 238,
    matchKey: "godfather",
    title: "The Godfather",
    original_title: "The Godfather",
    popularity: 100,
    vote_count: 19000,
    year: 1972,
    genre_ids: [18, 80],
  },
];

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

function mockRemoteResults(query, targetSpecs, fillerSeqStart) {
  const q = String(query || "");
  const lower = q.toLowerCase();
  const results = [];
  let matched = null;
  for (const target of targetSpecs) {
    if (lower.includes(target.matchKey.toLowerCase()) && q.trim().length >= 2) {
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
  let fillerSeq = fillerSeqStart;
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
  return { results, nextFillerSeq: fillerSeq };
}

function startRankParityProxy(targetSpecs) {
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
    const { results, nextFillerSeq } = mockRemoteResults(q, targetSpecs, fillerSeq);
    fillerSeq = nextFillerSeq;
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

function buildRemotePayload(pageArgs) {
  const { query: q, allSpecs: specs, fillerSeq } = pageArgs;
  const lower = q.toLowerCase();
  let matched = null;
  for (const spec of specs) {
    if (lower.includes(spec.matchKey.toLowerCase()) && q.trim().length >= 2) {
      matched = spec;
      break;
    }
  }
  let filler = fillerSeq;
  const remoteRaw = [];
  if (matched) {
    remoteRaw.push({
      id: matched.tmdb,
      title: matched.title,
      original_title: matched.original_title || matched.title,
      release_date: matched.year ? `${matched.year}-01-01` : "2010-01-01",
      poster_path: "/p.jpg",
      popularity: matched.popularity ?? 90,
      vote_count: matched.vote_count ?? 15000,
      vote_average: 8.2,
      genre_ids: matched.genre_ids || [18],
    });
  }
  for (let i = 0; i < 8; i += 1) {
    filler += 1;
    remoteRaw.push({
      id: 91000 + filler,
      title: `Sweep Noise ${91000 + filler}`,
      release_date: "2008-06-01",
      popularity: 12,
      vote_count: 200,
      genre_ids: [18],
    });
  }
  return { remoteRaw, nextFillerSeq: filler };
}

async function ranksAtPrefix(page, args) {
  return page.evaluate((payload) => {
    const api = window.__CINEX_TEST__;
    const movie = window.CinexTmdb.movie;
    const { prefix: q, targetId, remoteRaw } = payload;
    const input = String(document.querySelector("[data-act=watch-search]")?.value || "");
    if (input !== q) return { error: "stale-input" };
    const remoteMovies = remoteRaw.map((row) => movie(row));
    const mainIds = api.simulateMainTitleSearchHits(q, remoteMovies);
    const prIds = api.getSearchHitIds();
    return {
      mainRank: mainIds.indexOf(targetId),
      prRank: prIds.indexOf(targetId),
      mainHead: mainIds.slice(0, 8),
      prHead: prIds.slice(0, 8),
      thin: api.titleSearchLocal(q).thin,
    };
  }, args);
}

async function runLetterSweepParity(page, target, allSpecs) {
  const prefixes = cumulativePrefixes(target.fullTitle);
  const targetId = `t${target.tmdb}`;
  await page.click('[data-act="watch-search-open"]');
  let fillerSeq = 0;
  for (const prefix of prefixes) {
    const { remoteRaw, nextFillerSeq } = buildRemotePayload({ query: prefix, allSpecs, fillerSeq });
    await page.fill("[data-act=watch-search]", prefix);
    await page.waitForTimeout(SEARCH_SETTLE_MS);
    await page.waitForFunction(
      (payload) => {
        const q = String(document.querySelector("[data-act=watch-search]")?.value || "");
        if (q !== payload.prefix) return false;
        const api = window.__CINEX_TEST__;
        const movie = window.CinexTmdb.movie;
        const remoteMovies = payload.remoteRaw.map((row) => movie(row));
        const mainIds = api.simulateMainTitleSearchHits(q, remoteMovies);
        const prIds = api.getSearchHitIds();
        const want = payload.targetId;
        const mainRank = mainIds.indexOf(want);
        const prRank = prIds.indexOf(want);
        if (mainRank < 0) return prRank < 0;
        return prRank === mainRank;
      },
      { prefix, targetId, remoteRaw },
      { timeout: 25000 },
    );
    fillerSeq = nextFillerSeq;
    const snap = await ranksAtPrefix(page, { prefix, targetId, remoteRaw });
    if (snap.error) assert.fail(snap.error);
    assert.equal(
      snap.prRank,
      snap.mainRank,
      `${target.key} rank mismatch at "${prefix}" (main #${snap.mainRank + 1}, pr #${snap.prRank + 1}); main=${snap.mainHead.join(",")} pr=${snap.prHead.join(",")}`,
    );
  }
}

for (const target of TARGETS) {
  test(`letter sweep parity vs main: ${target.fullTitle}`, async (t) => {
    const { server, baseUrl } = await startStaticServer();
    const mock = await startRankParityProxy(TARGETS);
    t.after(() => {
      server.close();
      mock.server.close();
    });
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
    t.after(async () => browser.close());
    await loginTester(page, baseUrl, mock.proxyBase);
    await runLetterSweepParity(page, target, TARGETS);
    assert.ok(mock.counts.searchMovie >= 2, `expected online searches during ${target.key} sweep`);
  });
}