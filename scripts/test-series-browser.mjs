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
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
};

const BB_SEARCH = {
  results: [{
    id: 1396,
    name: "Breaking Bad",
    poster_path: "/bb.jpg",
    first_air_date: "2008-01-20",
    popularity: 100,
  }],
};

const BB_DETAIL = {
  id: 1396,
  name: "Breaking Bad",
  poster_path: "/bb.jpg",
  first_air_date: "2008-01-20",
  number_of_seasons: 5,
  number_of_episodes: 62,
  episode_run_time: [58],
  seasons: [
    { season_number: 1, episode_count: 7 },
    { season_number: 2, episode_count: 13 },
    { season_number: 3, episode_count: 13 },
    { season_number: 4, episode_count: 13 },
    { season_number: 5, episode_count: 16 },
    { season_number: 0, episode_count: 5 },
  ],
};

const BB_S1 = {
  episodes: [
    { episode_number: 1, name: "Pilot", runtime: 58 },
    { episode_number: 2, name: "Cat's in the Bag…", runtime: 48 },
  ],
};

const BB_S2 = {
  episodes: [
    { episode_number: 1, name: "Seven Thirty-Seven", runtime: 47 },
  ],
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

function startMockSearchProxy() {
  const movieCalls = [];
  const tvCalls = [];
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
    if (path === "/search/tv") {
      tvCalls.push(url.searchParams.get("query"));
      res.writeHead(200, headers);
      res.end(JSON.stringify(BB_SEARCH));
      return;
    }
    if (path === "/search/movie") {
      movieCalls.push(url.searchParams.get("query"));
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results: [{ id: 1, title: "Fake Film" }] }));
      return;
    }
    if (path === "/tv/1396") {
      res.writeHead(200, headers);
      res.end(JSON.stringify(BB_DETAIL));
      return;
    }
    if (path === "/tv/1396/season/1") {
      res.writeHead(200, headers);
      res.end(JSON.stringify(BB_S1));
      return;
    }
    if (path === "/tv/1396/season/2") {
      res.writeHead(200, headers);
      res.end(JSON.stringify(BB_S2));
      return;
    }
    res.writeHead(404, headers);
    res.end(JSON.stringify({ error: "not_found" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        proxyBase: `http://127.0.0.1:${port}`,
        movieCalls,
        tvCalls,
      });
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

async function switchToSerien(page) {
  await page.click('[data-act="account-menu"]');
  await page.waitForSelector(".acct-menu:not([hidden])");
  await page.locator('.acct-menu-mode[data-id="serien"]').click();
  await page.waitForSelector(".film-list.series-mode");
}

function isDomDetachError(err) {
  const msg = String(err && (err.message || err));
  return /not attached|detached from the DOM|Target closed/i.test(msg);
}

/** Row may be replaced by patchSeriesSearchRowInDom while enriching; retry scroll on fresh locator. */
async function scrollSeriesRowStable(page, rowId, { timeout = 12000 } = {}) {
  const sel = `.series-row[data-id="${rowId}"]`;
  const deadline = Date.now() + timeout;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const row = page.locator(sel);
      await row.waitFor({ state: "attached", timeout: 800 });
      await row.scrollIntoViewIfNeeded({ timeout: 2000 });
      await row.waitFor({ state: "attached", timeout: 800 });
      return;
    } catch (err) {
      lastErr = err;
      if (!isDomDetachError(err)) throw err;
      await page.waitForTimeout(60);
    }
  }
  throw lastErr || new Error(`scrollSeriesRowStable timeout for ${rowId}`);
}

async function waitSeriesSearchRowDetail(page, rowId, timeout = 15000) {
  await page.waitForFunction((id) => {
    const row = document.querySelector(`.series-row[data-id="${id}"]`);
    const meta = row?.querySelector(".film-row-cast");
    return meta && /Staffel/.test(meta.textContent || "");
  }, rowId, { timeout });
}

async function waitSeriesPosterSrc(page, rowId, timeout = 10000) {
  await page.waitForFunction((id) => {
    const img = document.querySelector(`.series-row[data-id="${id}"] .poster img`);
    const src = img?.getAttribute("src") || "";
    return src.length > 0;
  }, rowId, { timeout });
}

test("serien: menu, search, watchlist, expand seasons and episodes", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startMockSearchProxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  t.after(async () => {
    await browser.close();
  });

  await loginTester(page, baseUrl, mock.proxyBase);
  await switchToSerien(page);

  await page.click('[data-act="account-menu"]');
  await page.waitForSelector(".acct-menu:not([hidden])");
  assert.equal(await page.locator(".acct-menu-mode").count(), 3);
  assert.equal(await page.locator('.acct-menu-mode[data-id="serien"]').getAttribute("aria-checked"), "true");

  await page.keyboard.press("Escape");
  await page.click('[data-act="watch-search-open"]');
  await page.waitForSelector("#watch-search-title");
  assert.match(await page.locator("#watch-search-title").innerText(), /Serie suchen/);
  await page.fill("[data-act=watch-search]", "breaking");
  await page.waitForSelector('.series-row[data-id="tv1396"]', { timeout: 8000 });
  await page.waitForFunction(() => {
    const row = document.querySelector('.series-row[data-id="tv1396"] .film-row-cast');
    return row && /5 Staffeln/.test(row.textContent || "");
  }, { timeout: 8000 });
  assert.deepEqual(mock.tvCalls.filter(Boolean).length >= 1, true);
  assert.equal(mock.movieCalls.length, 0);
  await page.locator('[data-act="series-watch-toggle"][data-id="tv1396"]').click();
  await page.locator('[data-act="watch-sheet-close"]').click();
  await page.waitForSelector(".film-list.series-mode .series-row[data-id='tv1396']");

  await page.locator(".series-row[data-id='tv1396'] .film-row-chevron").click();
  await page.waitForSelector(".sx-season-chip.is-active");
  await page.waitForSelector(".sx-ep-row", { timeout: 8000 });
  const epText = await page.locator(".sx-ep-title").first().innerText();
  assert.match(epText, /Pilot|Cat/);

  await page.locator('.sx-season-chip[data-season="2"]').click();
  await page.waitForFunction(() => {
    const row = document.querySelector(".sx-ep-title");
    return row && /Seven|Thirty/.test(row.textContent || "");
  }, { timeout: 8000 });

  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => {
    window.SEARCH_PROXY = proxy;
  }, mock.proxyBase);
  await switchToSerien(page);
  await page.waitForSelector(".film-list.series-mode .series-row[data-id='tv1396']");

  await page.click('[data-act="account-menu"]');
  await page.locator('.acct-menu-mode[data-id="filme"]').click();
  await page.waitForFunction(() => !document.querySelector(".film-list.series-mode"));
  await page.click('[data-act="watch-search-open"]');
  await page.fill("[data-act=watch-search]", "breaking");
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.series-row[data-id="tv1396"]').count(), 0);
});

test("serien: worker 404 shows calm unavailable hint", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const deadProxy = createServer((req, res) => {
    res.writeHead(404, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end("{}");
  });
  await new Promise((r) => deadProxy.listen(0, "127.0.0.1", r));
  const deadPort = deadProxy.address().port;
  t.after(() => {
    server.close();
    deadProxy.close();
  });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, `http://127.0.0.1:${deadPort}`);
  await switchToSerien(page);
  await page.click('[data-act="watch-search-open"]');
  await page.fill("[data-act=watch-search]", "xy");
  await page.waitForFunction(() => /nicht erreichbar/i.test(document.body.innerText), { timeout: 8000 });
});

function startCountingProxy({ tvFailStatus, manyResults } = {}) {
  const counts = { searchTv: 0, tvDetail: 0, movie: 0 };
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
    if (path === "/search/tv") {
      counts.searchTv += 1;
      const results = manyResults
        ? Array.from({ length: 20 }, (_, i) => ({
          id: 5000 + i,
          name: `Serie ${i}`,
          poster_path: "/p.jpg",
          first_air_date: "2020-01-01",
        }))
        : BB_SEARCH.results;
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results }));
      return;
    }
    if (path === "/search/movie") {
      counts.movie += 1;
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results: [] }));
      return;
    }
    if (path.startsWith("/tv/") && !path.includes("/season/")) {
      counts.tvDetail += 1;
      if (tvFailStatus) {
        res.writeHead(tvFailStatus, headers);
        res.end("{}");
        return;
      }
      const id = Number(path.split("/")[2]);
      res.writeHead(200, headers);
      res.end(JSON.stringify({
        id,
        name: `Serie ${id}`,
        number_of_seasons: 2,
        number_of_episodes: 10,
        seasons: [{ season_number: 1, episode_count: 5 }, { season_number: 2, episode_count: 5 }],
        poster_path: "/p.jpg",
        first_air_date: "2020-01-01",
      }));
      return;
    }
    if (path.includes("/season/")) {
      res.writeHead(200, headers);
      res.end(JSON.stringify({ episodes: [{ episode_number: 1, name: "E1", runtime: 40 }] }));
      return;
    }
    res.writeHead(404, headers);
    res.end("{}");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        proxyBase: `http://127.0.0.1:${port}`,
        counts,
      });
    });
  });
}

test("serien search H1: watchlist row in results does not freeze", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startCountingProxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  t.after(async () => browser.close());
  await loginTester(page, baseUrl, mock.proxyBase);
  await switchToSerien(page);
  await page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    api.saveSeriesWatchlist([{
      id: "tv1396",
      tmdb: 1396,
      title: "Breaking Bad",
      seasons: [{ n: 1, count: 7 }],
      episodes: 62,
      number_of_seasons: 5,
      at: Date.now(),
    }]);
  });
  const tvBefore = mock.counts.tvDetail;
  for (let i = 0; i < 2; i += 1) {
    await page.click('[data-act="watch-search-open"]');
    await page.fill("[data-act=watch-search]", "br");
    await page.waitForSelector('.series-row[data-id="tv1396"]', { timeout: 8000 });
    await page.fill("[data-act=watch-search]", "");
    await page.waitForTimeout(350);
    await page.locator('[data-act="watch-sheet-close"]').click();
    await page.waitForSelector(".film-list.series-mode");
  }
  const stillAlive = await page.evaluate(() => {
    const t0 = performance.now();
    let x = 0;
    while (performance.now() - t0 < 80) x += 1;
    return x > 0;
  });
  assert.equal(stillAlive, true);
  assert.ok(mock.counts.tvDetail - tvBefore <= 2, `tv detail calls: ${mock.counts.tvDetail - tvBefore}`);
  assert.equal(mock.counts.movie, 0);
});

function startSeriesPosterSearchProxy() {
  const counts = { searchTv: 0, tvDetail: 0, movie: 0 };
  let detailGateOpen = false;
  const heldDetails = [];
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
    if (path === "/__test/release-first-detail") {
      detailGateOpen = true;
      while (heldDetails.length) {
        const job = heldDetails.shift();
        job();
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }
    if (path === "/search/tv") {
      counts.searchTv += 1;
      const results = Array.from({ length: 20 }, (_, i) => ({
        id: 5000 + i,
        name: `Serie ${i}`,
        poster_path: "/p.jpg",
        first_air_date: "2020-01-01",
      }));
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results }));
      return;
    }
    if (path === "/search/movie") {
      counts.movie += 1;
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results: [] }));
      return;
    }
    if (path.startsWith("/tv/") && !path.includes("/season/")) {
      counts.tvDetail += 1;
      const id = Number(path.split("/")[2]);
      const body = JSON.stringify({
        id,
        name: `Serie ${id - 5000}`,
        number_of_seasons: 2,
        number_of_episodes: 10,
        seasons: [{ season_number: 1, episode_count: 5 }, { season_number: 2, episode_count: 5 }],
        poster_path: "/p.jpg",
        first_air_date: "2020-01-01",
      });
      const send = () => {
        res.writeHead(200, headers);
        res.end(body);
      };
      if (!detailGateOpen) {
        heldDetails.push(send);
        return;
      }
      send();
      return;
    }
    if (path.includes("/season/")) {
      res.writeHead(200, headers);
      res.end(JSON.stringify({ episodes: [{ episode_number: 1, name: "E1", runtime: 40 }] }));
      return;
    }
    res.writeHead(404, headers);
    res.end("{}");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        proxyBase: `http://127.0.0.1:${port}`,
        counts,
        releaseSeriesDetails() {
          return fetch(`http://127.0.0.1:${port}/__test/release-first-detail`, { method: "POST" });
        },
      });
    });
  });
}

test("serien search: poster keeps src after detail row patch", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startSeriesPosterSearchProxy();
  t.after(() => {
    server.close();
    mock.server.close();
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  t.after(async () => browser.close());
  await loginTester(page, baseUrl, mock.proxyBase);
  await switchToSerien(page);
  await page.click('[data-act="watch-search-open"]');
  await page.fill("[data-act=watch-search]", "serie");
  const list = page.locator("[data-role=watch-sheet-list]");
  await list.locator('.series-row[data-id="tv5000"]').waitFor({ timeout: 8000 });
  await list.locator('.series-row[data-id="tv5012"]').waitFor({ timeout: 8000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('.series-row[data-id="tv5012"] .poster img');
    return img && img.hasAttribute("data-poster-src") && !img.hasAttribute("src");
  });
  await mock.releaseSeriesDetails();
  await waitSeriesSearchRowDetail(page, "tv5000");
  const posterBeforePatch = await page.evaluate((id) => {
    const img = document.querySelector(`.series-row[data-id="${id}"] .poster img`);
    return {
      src: img?.getAttribute("src") || "",
      lazy: img?.getAttribute("data-poster-src") || "",
    };
  }, "tv5012");
  assert.ok(posterBeforePatch.lazy.length > 0);
  await waitSeriesPosterSrc(page, "tv5000");
  await scrollSeriesRowStable(page, "tv5012");
  await waitSeriesPosterSrc(page, "tv5012");
  await waitSeriesSearchRowDetail(page, "tv5012");
  const posterAfter = await page.evaluate((id) => {
    const img = document.querySelector(`.series-row[data-id="${id}"] .poster img`);
    return img?.getAttribute("src") || "";
  }, "tv5012");
  assert.ok(posterAfter.length > 0, "poster should load after scroll");
  await list.locator('.series-row[data-id="tv5012"]').waitFor({ state: "attached" });
  const posterAfterPatch = await page.evaluate((id) => {
    const img = document.querySelector(`.series-row[data-id="${id}"] .poster img`);
    return img?.getAttribute("src") || "";
  }, "tv5012");
  assert.equal(posterAfterPatch, posterAfter, "detail patch must keep poster src on row");
});

test("serien search H2: bounded requests under 429 tv detail flood", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startCountingProxy({ tvFailStatus: 429, manyResults: true });
  t.after(() => {
    server.close();
    mock.server.close();
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  t.after(async () => browser.close());
  await loginTester(page, baseUrl, mock.proxyBase);
  await switchToSerien(page);
  await page.click('[data-act="watch-search-open"]');
  await page.fill("[data-act=watch-search]", "serie");
  await page.waitForSelector(".series-row", { timeout: 8000 });
  const start = Date.now();
  while (Date.now() - start < 6000) {
    await page.waitForTimeout(250);
  }
  const total = mock.counts.searchTv + mock.counts.tvDetail + mock.counts.movie;
  assert.equal(mock.counts.searchTv, 1);
  assert.equal(mock.counts.movie, 0);
  assert.ok(mock.counts.tvDetail <= 12, `tvDetail=${mock.counts.tvDetail}`);
  assert.ok(total <= 14, `total requests ${total}`);
});