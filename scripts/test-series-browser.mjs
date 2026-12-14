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
  await page.fill("[data-act=watch-search]", "x");
  await page.waitForFunction(() => /nicht erreichbar/i.test(document.body.innerText), { timeout: 8000 });
});

test("mergeProfileBags keeps seriesWatchlist and unknown keys", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  t.after(async () => browser.close());
  await page.goto(`${baseUrl}/?cinex_test=1`, { waitUntil: "load" });
  const result = await page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    const merged = api.mergeProfileBags(
      {
        watchlist: [{ id: "t1", at: 1 }],
        seriesWatchlist: [{ id: "tv1", at: 5, title: "A" }],
        futureBag: [{ id: "f1", at: 2, updatedAt: "2026-05-01T00:00:00.000Z" }],
      },
      {
        watchlist: [{ id: "t1", at: 1 }],
        seriesWatchlist: [{ id: "tv2", at: 9, title: "B" }],
        futureBag: [{ id: "f2", at: 3, updatedAt: "2026-06-01T00:00:00.000Z" }],
      },
    );
    return {
      seriesIds: merged.seriesWatchlist.map((r) => r.id),
      futureIds: merged.futureBag.map((r) => r.id),
      watchLen: merged.watchlist.length,
    };
  });
  assert.deepEqual(result.seriesIds, ["tv2", "tv1"]);
  assert.deepEqual(result.futureIds.sort(), ["f1", "f2"]);
  assert.equal(result.watchLen, 1);
});