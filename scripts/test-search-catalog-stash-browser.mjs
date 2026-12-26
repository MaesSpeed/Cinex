import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const LION_KING_TMDB = 8587;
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

function startLionKingSearchProxy() {
  const counts = { searchMovie: 0 };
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
      counts.searchMovie += 1;
      const q = String(url.searchParams.get("query") || "");
      const lower = q.toLowerCase();
      const results = lower.includes("lö") || lower.includes("loew")
        ? [{
          id: LION_KING_TMDB,
          title: "Der König der Löwen",
          original_title: "The Lion King",
          release_date: "1994-01-01",
          poster_path: "/lk.jpg",
          popularity: 42.5,
          vote_count: 12000,
          genre_ids: [16],
        }]
        : [];
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results }));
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

function seedDenseLocalKonigMatches(page) {
  return page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    for (let i = 0; i < 8; i += 1) {
      api.rememberFilm({
        id: `t990${i}`,
        tmdb: 9900 + i,
        title: `Der König der Fest ${i}`,
        genre: "Film",
        minutes: 90,
        poster: "",
        year: 2000,
        popularity: 12,
        vote_count: 200,
      });
    }
    const short = api.titleSearchLocal("Der König der");
    const long = api.titleSearchLocal("Der König der Lö");
    return {
      shortThin: short.thin,
      shortVisible: short.visible.length,
      longThin: long.thin,
      longVisible: long.visible.length,
    };
  });
}

test("online movie search session-stashes hits for later non-thin local prefix", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startLionKingSearchProxy();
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
  const seed = await seedDenseLocalKonigMatches(page);
  assert.equal(seed.shortThin, false, "Der König der must not be thin");
  assert.equal(seed.longThin, true, "Der König der Lö must stay thin to force online search");
  assert.ok(seed.shortVisible >= 8);

  await page.click('[data-act="watch-search-open"]');
  const longQuery = "Der König der Lö";
  await page.fill("[data-act=watch-search]", longQuery);
  await page.waitForSelector(`.film-row[data-id="t${LION_KING_TMDB}"]`, { timeout: 10000 });
  assert.ok(mock.counts.searchMovie >= 1, "expected one online movie search");

  const searchesBefore = mock.counts.searchMovie;
  const shortQuery = "Der König der ";
  await page.fill("[data-act=watch-search]", shortQuery);
  await page.waitForTimeout(400);
  assert.equal(mock.counts.searchMovie, searchesBefore, "non-thin prefix should skip new online search");

  await page.waitForSelector(`.film-row[data-id="t${LION_KING_TMDB}"]`, { timeout: 5000 });
  const stored = await page.evaluate((id) => {
    const api = window.__CINEX_TEST__;
    const film = api.findFilm(`t${id}`);
    return film && film.title;
  }, LION_KING_TMDB);
  assert.equal(stored, "Der König der Löwen");
});

test("transient overload hint sits above the result list under the search field", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startLionKingSearchProxy();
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
  await seedDenseLocalKonigMatches(page);
  await page.click('[data-act="watch-search-open"]');
  await page.fill("[data-act=watch-search]", "Der König der Lö");
  await page.waitForSelector(".film-row[data-id]");
  await page.evaluate(() => window.__CINEX_TEST__.setSearchTransientHintForTest(true));

  const layout = await page.evaluate(() => {
    const hintEl = document.querySelector("[data-role=search-transient-hint]");
    const list = document.querySelector("[data-role=watch-sheet-list]");
    const input = document.querySelector("[data-act=watch-search]");
    const hintRect = hintEl.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    return {
      hintTop: hintRect.top,
      listTop: listRect.top,
      inputBottom: inputRect.bottom,
      docWidth: document.documentElement.clientWidth,
      hintWidth: hintRect.width,
      hintInList: !!list?.querySelector("[data-role=search-transient-hint]"),
    };
  });

  assert.equal(layout.hintInList, false, "hint must not be inside scrollable list");
  assert.ok(layout.hintTop >= layout.inputBottom - 2, "hint should sit below search input");
  assert.ok(layout.hintTop < layout.listTop, "hint should be above result list");
  assert.ok(layout.hintWidth <= layout.docWidth + 1, "no horizontal overflow");
  const errors = await page.evaluate(() => window.__CINEX_PAGE_ERRORS__ || []);
  assert.equal(errors.length, 0);
});

function startGroesseThinProxy() {
  const counts = { searchMovie: 0 };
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
      counts.searchMovie += 1;
      const q = String(url.searchParams.get("query") || "");
      const lower = q.toLowerCase();
      if (lower.includes("groß") || lower.includes("gross")) {
        res.writeHead(200, headers);
        res.end(JSON.stringify({
          results: [{
            id: 880609,
            title: "Große Freiheit",
            release_date: "2021-03-11",
            popularity: 8.2,
            vote_count: 120,
            genre_ids: [18],
          }],
        }));
        return;
      }
      const batch = counts.searchMovie;
      const results = Array.from({ length: 15 }, (_, i) => ({
        id: 70000 + batch * 20 + i,
        title: `Stash Sweep ${batch}-${i}`,
        release_date: "2005-01-01",
        popularity: 3,
        vote_count: 40,
        genre_ids: [18],
      }));
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results }));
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

function startRankingParityProxy() {
  const counts = { searchMovie: 0 };
  const LION = {
    id: LION_KING_TMDB,
    title: "Der König der Löwen",
    original_title: "The Lion King",
    release_date: "1994-06-15",
    poster_path: "/lk.jpg",
    popularity: 120.5,
    vote_count: 18000,
    vote_average: 8.3,
    genre_ids: [16],
  };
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
      counts.searchMovie += 1;
      const q = String(url.searchParams.get("query") || "");
      const lower = q.toLowerCase();
      if (lower.includes("könig") && (lower.includes("lö") || lower.includes("loew"))) {
        res.writeHead(200, headers);
        res.end(JSON.stringify({
          results: [
            LION,
            {
              id: 99101,
              title: "Der König der Nacht",
              release_date: "2010-01-01",
              popularity: 4,
              vote_count: 80,
              genre_ids: [18],
            },
            {
              id: 99102,
              title: "Der König der Ringe",
              release_date: "2001-01-01",
              popularity: 3,
              vote_count: 40,
              genre_ids: [12],
            },
          ],
        }));
        return;
      }
      const batch = counts.searchMovie;
      const results = Array.from({ length: 12 }, (_, i) => ({
        id: 60000 + batch * 20 + i,
        title: `Stash Sweep ${batch}-${i}`,
        release_date: "2005-01-01",
        popularity: 2,
        vote_count: 20,
        genre_ids: [18],
      }));
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results }));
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

test("online merge keeps main-style rank for stashed König der Löwen after sweep", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startRankingParityProxy();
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
  const thinProbe = await page.evaluate(() => window.__CINEX_TEST__.titleSearchLocal("Der König der Lö").thin);
  assert.equal(thinProbe, true, "Der König der Lö must be thin enough to run online merge in test catalog");
  await page.fill("[data-act=watch-search]", "Der König der Lö");
  await page.waitForSelector(`.film-row[data-id="t${LION_KING_TMDB}"]`, { timeout: 15000 });
  await page.waitForTimeout(400);
  assert.ok(mock.counts.searchMovie >= 1, "expected online movie search for könig lö");

  const snap = await page.evaluate((lionId) => {
    const api = window.__CINEX_TEST__;
    const movie = window.CinexTmdb.movie;
    const query = "Der König der Lö";
    const remote = [
      movie({
        id: lionId,
        title: "Der König der Löwen",
        original_title: "The Lion King",
        release_date: "1994-06-15",
        popularity: 120.5,
        vote_count: 18000,
        vote_average: 8.3,
        genre_ids: [16],
      }),
      movie({
        id: 99101,
        title: "Der König der Nacht",
        release_date: "2010-01-01",
        popularity: 4,
        vote_count: 80,
        genre_ids: [18],
      }),
    ].filter(Boolean);
    const hitIds = api.getSearchHitIds();
    const list = document.querySelector("[data-role=watch-sheet-list]");
    const rows = list
      ? [...list.querySelectorAll(".film-row[data-id]")].map((row) => row.dataset.id)
      : [];
    const lionKey = `t${lionId}`;
    return {
      hitRank: hitIds.indexOf(lionKey),
      rowRank: rows.indexOf(lionKey),
      firstHit: hitIds[0],
      firstRow: rows[0],
      stash: api.getSearchSessionStashSize(),
    };
  }, LION_KING_TMDB);

  assert.equal(snap.hitRank, 0, `searchHits should rank König der Löwen first, got ${snap.firstHit}`);
  assert.equal(snap.rowRank, 0, `UI list should match searchHits, got rows ${snap.firstRow}`);
  assert.ok(snap.stash >= 1, "lion king should be session-stashed after online merge");
});

test("session stash stays out of catalog so Große still runs online search", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startGroesseThinProxy();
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
  await page.fill("[data-act=watch-search]", "aa");
  await page.waitForTimeout(500);
  assert.ok(mock.counts.searchMovie >= 1, "initial sweep should stash online hits");

  const probe = await page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    const found = api.titleSearchLocal("Große");
    const stashNoiseInCatalog = [...Array(15).keys()].filter((i) => api.catalogHasFilm(`t${70020 + i}`)).length;
    return {
      stash: api.getSearchSessionStashSize(),
      thin: found.thin,
      stashNoiseInCatalog,
    };
  });
  assert.ok(probe.stash >= 10, `expected session stash, got ${probe.stash}`);
  assert.equal(probe.thin, true, "Große must stay thin after session stash");
  assert.equal(probe.stashNoiseInCatalog, 0, "session stash must not land in catalog");

  const before = mock.counts.searchMovie;
  await page.fill("[data-act=watch-search]", "Große");
  await page.waitForTimeout(500);
  assert.ok(mock.counts.searchMovie > before, "Große should trigger online search");
  await page.waitForSelector('.film-row[data-id="t880609"]', { timeout: 8000 });
});