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

function startFilmSearchBudgetProxy() {
  const counts = { searchMovie: 0, movieDetail: 0, tvDetail: 0 };
  const windowMs = 10000;
  let windowStart = 0;
  let burstMovie = 0;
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
      const results = Array.from({ length: 20 }, (_, i) => ({
        id: 1000 + i,
        title: `Star ${i}`,
        poster_path: "/p.jpg",
        release_date: "1977-05-25",
        genre_ids: [12],
      }));
      res.writeHead(200, headers);
      res.end(JSON.stringify({ results }));
      return;
    }
    if (path.startsWith("/movie/") && !path.includes("credits")) {
      counts.movieDetail += 1;
      const now = Date.now();
      if (!windowStart || now - windowStart > windowMs) {
        windowStart = now;
        burstMovie = 0;
      }
      burstMovie += 1;
      if (burstMovie > 22) {
        res.writeHead(429, { ...headers, "Retry-After": "2" });
        res.end("{}");
        return;
      }
      const id = Number(path.split("/")[2]);
      res.writeHead(200, headers);
      res.end(JSON.stringify({
        id,
        title: `Star ${id}`,
        runtime: 120,
        credits: { cast: [{ name: "Actor A", order: 0 }, { name: "Actor B", order: 1 }] },
      }));
      return;
    }
    if (path.startsWith("/tv/")) counts.tvDetail += 1;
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

test("film search: movie detail requests respect shared worker budget", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  const mock = await startFilmSearchBudgetProxy();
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
  const query = "BudgetXyzzyEnrich";
  await page.fill("[data-act=watch-search]", query);
  await page.waitForSelector(".film-row[data-id]", { timeout: 10000 });

  const start = Date.now();
  while (Date.now() - start < 2500) {
    await page.waitForTimeout(100);
  }

  const snap = await page.evaluate(() => ({
    movieDetailStarts: (window.__CINEX_TEST__.getWorkerRequestLog() || []).length,
    enriched: document.querySelectorAll(".film-row .film-row-cast").length,
  }));

  assert.ok(mock.counts.searchMovie >= 1, `expected remote movie search, got ${mock.counts.searchMovie}`);
  assert.equal(mock.counts.tvDetail, 0);
  assert.ok(mock.counts.movieDetail <= 22, `movieDetail burst ${mock.counts.movieDetail}`);
  assert.ok(snap.movieDetailStarts <= 22, `logged detail starts ${snap.movieDetailStarts}`);

  await page.waitForTimeout(3500);
  const movieAfter = mock.counts.movieDetail;
  assert.ok(movieAfter <= 28, `total movie details ${movieAfter}`);

  await page.fill("[data-act=watch-search]", query);
  await page.waitForTimeout(600);
  const afterRepeat = mock.counts.movieDetail;
  assert.ok(afterRepeat <= movieAfter + 2, "cached films should not refetch all details");
});