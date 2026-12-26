// Quick request-count probe against a counting mock (not part of npm test).
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };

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
    server.listen(0, "127.0.0.1", () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

function startCountingProxy() {
  const log = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" };
    if (path === "/search/movie") {
      log.push({
        page: url.searchParams.get("page") || "1",
        query: url.searchParams.get("query") || "",
      });
      res.writeHead(200, headers);
      res.end(JSON.stringify({
        results: Array.from({ length: 20 }, (_, i) => ({
          id: 90000 + log.length * 30 + i,
          title: `Hit ${url.searchParams.get("query")} ${i}`,
          release_date: "2010-01-01",
          popularity: 5,
          vote_count: 100,
          genre_ids: [18],
        })),
      }));
      return;
    }
    res.writeHead(404, headers);
    res.end("{}");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, proxyBase: `http://127.0.0.1:${port}`, log });
    });
  });
}

async function typeHuman(page, text, delayMs = 400) {
  await page.fill("[data-act=watch-search]", "");
  for (const ch of text) await page.type("[data-act=watch-search]", ch, { delay: delayMs });
  await page.waitForTimeout(2800);
}

const { server, baseUrl } = await startStaticServer();
const mock = await startCountingProxy();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
await page.goto(`${baseUrl}/?cinex_test=1`);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.evaluate((p) => { window.SEARCH_PROXY = p; }, mock.proxyBase);
await page.fill("[data-act=login-name]", "Test");
await page.fill("[data-act=login-pass]", "1234");
await page.click("[data-act=auth-submit]");
await page.waitForSelector('[data-act=pick-profile]');
await page.click('[data-act=pick-profile][data-id="tester"]');
await page.waitForSelector(".list-toolbar");
await page.click('[data-act="watch-search-open"]');

for (const query of ["Inception", "Herr der Ringe", "Up"]) {
  mock.log.length = 0;
  await typeHuman(page, query);
  const pages = mock.log.map((row) => row.page);
  console.log(JSON.stringify({
    query,
  searchMovieRequests: mock.log.length,
    pagesByRequest: pages,
  }));
}

await browser.close();
mock.server.close();
server.close();