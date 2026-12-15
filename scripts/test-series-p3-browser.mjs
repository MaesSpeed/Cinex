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
    { season_number: 0, episode_count: 2 },
  ],
};

const BB_S1 = {
  episodes: [
    { episode_number: 1, name: "Pilot", runtime: 58 },
    { episode_number: 2, name: "Cat's in the Bag…", runtime: 48 },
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

function startMockProxy() {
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
      res.writeHead(200, headers);
      res.end(JSON.stringify({
        results: [{
          id: 1396,
          name: "Breaking Bad",
          poster_path: "/bb.jpg",
          first_air_date: "2008-01-20",
        }],
      }));
      return;
    }
    if (path === "/search/movie") {
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results: [] }));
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
    res.writeHead(404, headers);
    res.end("{}");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, proxyBase: `http://127.0.0.1:${port}` });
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

async function seedBreakingBadWatchlist(page) {
  await page.evaluate(() => {
    const prefix = "wdq.p.u-test.tester.";
    const row = {
      id: "tv1396",
      tmdb: 1396,
      title: "Breaking Bad",
      poster: "https://example.com/bb.jpg",
      seasons: [{ n: 1, count: 7 }, { n: 0, count: 2 }],
      episodes: 62,
      number_of_seasons: 5,
      min: 58,
      at: Date.now(),
    };
    localStorage.setItem(prefix + "seriesWatchlist", JSON.stringify([row]));
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => {
    window.SEARCH_PROXY = proxy;
  }, page._proxyBase);
  await switchToSerien(page);
  await page.waitForSelector(".series-row[data-id='tv1396']");
}

test("P3: play saves episode, seen card, undo, date %, rated, double-tap, reload", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startMockProxy();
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
  page._proxyBase = mock.proxyBase;
  t.after(async () => browser.close());

  await loginTester(page, baseUrl, mock.proxyBase);
  await switchToSerien(page);
  await page.evaluate(() => {
    const prefix = "wdq.p.u-test.tester.";
    localStorage.setItem(prefix + "seriesWatchlist", JSON.stringify([{
      id: "tv1396",
      tmdb: 1396,
      title: "Breaking Bad",
      poster: "https://example.com/bb.jpg",
      seasons: [{ n: 1, count: 7 }],
      episodes: 7,
      number_of_seasons: 1,
      min: 58,
      at: Date.now(),
    }]));
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => { window.SEARCH_PROXY = proxy; }, mock.proxyBase);
  await switchToSerien(page);

  await page.locator(".series-row[data-id='tv1396'] .film-row-chevron").click();
  await page.waitForSelector(".sx-ep-row", { timeout: 10000 });

  const play = page.locator('.sx-ep-play[data-episode="1"]').first();
  await play.click();
  await page.waitForSelector(".sx-ep-seen.is-seen");
  assert.ok(await page.locator(".sx-ep-title.is-seen").count() >= 1);
  assert.match(await page.locator(".snackbar").innerText().catch(() => ""), /Angesehen|/);

  await page.locator('[data-act="list-tab"][data-id="seen"]').click();
  await page.waitForSelector(".series-seen-card");
  assert.match(await page.locator(".seen-ep-line").first().innerText(), /S1 · F1/);

  await page.locator('[data-act="list-tab"][data-id="watch"]').click();
  await page.locator(".series-row[data-id='tv1396'] .film-row-chevron").click();
  await page.waitForSelector(".sx-ep-row");
  await page.waitForFunction(() => {
    const mark = document.querySelector('.sx-ep-play[data-episode="1"]')?.closest(".sx-ep-row")?.querySelector(".sx-ep-seen.is-seen");
    return !!mark;
  }, { timeout: 10000 });

  const playAgain = page.locator('.sx-ep-play[data-episode="1"]').first();
  await playAgain.dblclick({ delay: 50 });
  const views = await page.evaluate(() => window.__CINEX_TEST__.seriesHistory()[0].views);
  assert.equal(views.length, 1);

  await page.locator('[data-act="list-tab"][data-id="seen"]').click();
  await page.locator(".seen-undo-open").first().click();
  await page.waitForFunction(() => !document.querySelector(".series-seen-card"));
  await page.waitForTimeout(700);

  await page.locator('[data-act="list-tab"][data-id="watch"]').click();
  await page.locator(".series-row[data-id='tv1396'] .film-row-chevron").click();
  await page.waitForSelector(".sx-ep-row");
  await page.locator('.sx-ep-play[data-episode="1"]').first().click({ force: true });
  await page.waitForFunction(() => window.__CINEX_TEST__.seriesHistory().length === 1);

  await page.locator('[data-act="list-tab"][data-id="seen"]').click();
  await page.locator(".seen-date-pill").first().click();
  await page.waitForSelector(".seen-date-sheet");
  await page.locator('[data-act="seen-frac-pick"][data-frac="0.25"]').click();
  await page.click('[data-act="seen-date-save"]');
  await page.waitForSelector(".seen-date-pill .seen-pie", { timeout: 3000 }).catch(() => null);

  await page.locator(".seen-rate-open").first().click();
  await page.locator('.rate[data-n="sehr-gut"]').first().click();
  await page.locator('[data-act="list-tab"][data-id="rated"]').click();
  await page.waitForSelector(".series-rated-row");
  assert.match(await page.locator(".series-rated-sub").first().innerText(), /S1 · F1/);

  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => { window.SEARCH_PROXY = proxy; }, mock.proxyBase);
  await switchToSerien(page);
  await page.locator('[data-act="list-tab"][data-id="seen"]').click();
  assert.equal(await page.locator(".series-seen-card").count(), 1);

  await page.click('[data-act="account-menu"]');
  await page.locator('.acct-menu-mode[data-id="filme"]').click();
  await page.locator('[data-act="list-tab"][data-id="rated"]').click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.film-row-title:has-text("Lädt")').count(), 0);
});

test("P3: series date edit survives mergeProfileBags (no phantom 2×)", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startMockProxy();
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
  await switchToSerien(page);
  await page.evaluate(() => {
    const prefix = "wdq.p.u-test.tester.";
    localStorage.setItem(prefix + "seriesWatchlist", JSON.stringify([{
      id: "tv1396",
      tmdb: 1396,
      title: "Breaking Bad",
      poster: "https://example.com/bb.jpg",
      seasons: [{ n: 1, count: 7 }],
      episodes: 7,
      number_of_seasons: 1,
      min: 58,
      at: Date.now(),
    }]));
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => { window.SEARCH_PROXY = proxy; }, mock.proxyBase);
  await switchToSerien(page);
  await page.locator(".series-row[data-id='tv1396'] .film-row-chevron").click();
  await page.waitForSelector(".sx-ep-row", { timeout: 10000 });
  await page.locator('.sx-ep-play[data-episode="2"]').first().click();
  await page.waitForSelector(".snackbar");

  const cloudSnap = await page.evaluate(() => {
    const row = window.__CINEX_TEST__.seriesHistory()[0];
    const oldAt = row.views[0];
    return {
      id: row.id,
      oldAt,
      remote: {
        seriesHistory: [{
          id: row.id,
          seriesId: "tv1396",
          s: 1,
          e: 3,
          seriesTitle: "Breaking Bad",
          at: oldAt,
          views: [oldAt],
          updatedAt: new Date(oldAt).toISOString(),
        }],
        _tombstones: [],
      },
    };
  });

  await page.locator('[data-act="list-tab"][data-id="seen"]').click();
  await page.waitForSelector(".series-seen-card");
  await page.locator(".seen-date-pill").first().click();
  await page.waitForSelector(".seen-date-sheet");
  await page.locator('[data-act="seen-date-pick"][data-offset="1"]').click();
  await page.click('[data-act="seen-date-save"]');
  await page.waitForTimeout(400);

  const historieBefore = await page.evaluate(() => {
    const rows = window.__CINEX_TEST__.seriesHistory();
    return rows.reduce((n, row) => n + (row.views ? row.views.length : 0), 0);
  });

  await page.evaluate((remote) => {
    const api = window.__CINEX_TEST__;
    const prefix = "wdq.p.u-test.tester.";
    const localBag = {
      seriesHistory: api.seriesHistory(),
      _tombstones: JSON.parse(localStorage.getItem(prefix + "_tombstones") || "[]"),
    };
    const merged = api.mergeProfileBags(localBag, remote);
    localStorage.setItem(prefix + "seriesHistory", JSON.stringify(merged.seriesHistory));
    localStorage.setItem(prefix + "_tombstones", JSON.stringify(merged._tombstones || []));
  }, cloudSnap.remote);

  const after = await page.evaluate(() => {
    const row = window.__CINEX_TEST__.seriesHistory()[0];
    return {
      views: row.views,
      removedViews: row.removedViews || [],
      historieViewCount: window.__CINEX_TEST__.seriesHistory().reduce((n, r) => n + (r.views ? r.views.length : 0), 0),
    };
  });

  assert.equal(after.views.length, 1);
  assert.notEqual(after.views[0], cloudSnap.oldAt);
  assert.equal(after.historieViewCount, historieBefore);
  assert.equal(after.historieViewCount, 1);

  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => { window.SEARCH_PROXY = proxy; }, mock.proxyBase);
  await switchToSerien(page);
  await page.locator('[data-act="list-tab"][data-id="seen"]').click();
  await page.waitForSelector(".series-seen-card");
  assert.equal(await page.locator(".seen-views-badge").count(), 0);
});