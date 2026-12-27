import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REMOTE_FIXTURE = join(HERE, "remote-fixture.json");
export const MAIN_BASELINE = join(HERE, "main-baseline.json");
export const MAIN_COMMIT = "c19ee0c42fa1a54a11c015ffa6325de3926116f6";
export const REAL_PROXY = "https://cinex-search.iammrspeed.workers.dev";
// Always-online search debounce (250ms) plus lazy extra pages (320ms) needs longer
// than the old thin-triggered single page fetch.
export const SETTLE_MS = 2800;

export const PARITY_CASES = [
  { title: "Der König der Löwen", target: "t8587" },
  { title: "Der Koenig der Loewen", target: "t8587" },
  { title: "Godfather", target: "t238" },
  { title: "Ziemlich beste Freunde", target: "t77338" },
  { title: "Gladiator", target: "t98" },
  { title: "Whiplash", target: "t244786" },
  { title: "Oceans Eleven", target: "t161" },
  { title: "Schindlers Liste", target: "t424" },
  { title: "Fast und Furious", target: "t13804" },
  { title: "Fast and Furious 7", target: "t168259" },
  { title: "Mission Impossible 2", target: "t955" },
  { title: "Herr der Ringe", target: "t120" },
  { title: "Große Freiheit", target: "t835975" },
  { title: "Titanic", target: "t597" },
  { title: "Das Boot", target: "t387" },
];

export const EXACT_TITLE_LIFT_CASES = [
  { query: "Up", targets: ["t14160"] },
  { query: "It", targets: ["t346364"] },
  { query: "Es", targets: ["t346364", "t49046"] },
  { query: "Her", targets: ["t152601"] },
];

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/json",
};

export function startStaticServer(root) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let path = req.url.split("?")[0] || "/";
      if (path === "/") path = "/index.html";
      try {
        const body = readFileSync(join(root, path.replace(/^\//, "")));
        res.writeHead(200, { "Content-Type": MIME[extname(path)] || "application/octet-stream" });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

export function remoteKey(url) {
  const u = new URL(url, "http://x");
  const params = [...u.searchParams.entries()].filter(([k]) => k !== "api_key").sort();
  return `${u.pathname.replace(/\/+$/, "")}?${new URLSearchParams(params)}`;
}

const MOVIE_FIELDS = [
  "id", "title", "original_title", "release_date", "poster_path",
  "popularity", "vote_count", "vote_average", "genre_ids",
];

function trimMovie(row) {
  const out = {};
  for (const key of MOVIE_FIELDS) if (row && row[key] !== undefined) out[key] = row[key];
  return out;
}

function trimBody(body) {
  if (!body || typeof body !== "object") return body;
  if (Array.isArray(body.results)) {
    return { ...body, results: body.results.map(trimMovie) };
  }
  if (body.id != null && "runtime" in body) {
    const out = trimMovie(body);
    out.runtime = body.runtime;
    out.genres = body.genres;
    const cast = (body.credits && body.credits.cast) || [];
    out.credits = {
      cast: cast.slice(0, 6).map((c) => ({ name: c.name, original_name: c.original_name, order: c.order })),
    };
    return out;
  }
  return body;
}

// Rate-limit and server errors are retried instead of recorded, so the fixture
// only holds real TMDB answers.
async function fetchRealOnce(key) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const r = await fetch(`${REAL_PROXY}${key}`, { headers: { Origin: "http://localhost:8080" } });
    const text = await r.text();
    if (r.status === 429 || r.status >= 500) {
      await new Promise((done) => setTimeout(done, 4000 * (attempt + 1)));
      continue;
    }
    let body = {};
    try { body = trimBody(JSON.parse(text)); } catch { /* keep empty body */ }
    return { status: r.status, body };
  }
  return null;
}

export function loadRemoteFixture() {
  return existsSync(REMOTE_FIXTURE) ? JSON.parse(readFileSync(REMOTE_FIXTURE, "utf8")) : {};
}

export function saveRemoteFixture(fixture) {
  const sorted = Object.fromEntries(Object.keys(fixture).sort().map((k) => [k, fixture[k]]));
  writeFileSync(REMOTE_FIXTURE, `${JSON.stringify(sorted)}\n`);
}

// Replays recorded TMDB proxy responses. With record=true, unknown requests are
// fetched once from the real proxy and stored, so main and the PR see the same data.
export function startReplayProxy(fixture, { record = false } = {}) {
  const counts = { searchMovie: 0, detail: 0, missing: [] };
  const server = createServer(async (req, res) => {
    const headers = { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" };
    if (req.method === "OPTIONS") {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    const key = remoteKey(req.url);
    if (key.startsWith("/search/movie")) counts.searchMovie += 1;
    if (/^\/movie\/\d+/.test(key)) counts.detail += 1;
    if (!(key in fixture) && record) {
      const recorded = await fetchRealOnce(key);
      if (recorded) fixture[key] = recorded;
    }
    let hit = fixture[key];
    if (!hit && key.startsWith("/search/movie")) {
      const u = new URL(`http://host${key}`);
      const page = u.searchParams.get("page");
      if (page && page !== "1") {
        res.writeHead(200, headers);
        res.end(JSON.stringify({ results: [] }));
        return;
      }
    }
    if (!hit) {
      counts.missing.push(key);
      res.writeHead(404, headers);
      res.end("{}");
      return;
    }
    res.writeHead(hit.status, headers);
    res.end(JSON.stringify(hit.body));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, proxyBase: `http://127.0.0.1:${server.address().port}`, counts });
    });
  });
}

async function loginTester(page, baseUrl, proxyBase) {
  await page.goto(`${baseUrl}/?cinex_test=1`, { waitUntil: "load" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });
  await page.evaluate((proxy) => { window.SEARCH_PROXY = proxy; }, proxyBase);
  await page.waitForSelector("[data-act=login-name]", { timeout: 60000 });
  await page.fill("[data-act=login-name]", "Test");
  await page.fill("[data-act=login-pass]", "1234");
  await page.click("[data-act=auth-submit]");
  await page.waitForSelector("[data-act=pick-profile]");
  await page.click('[data-act=pick-profile][data-id="tester"]');
  await page.waitForSelector(".list-toolbar");
  await page.waitForFunction(
    () => (window.__CINEX_TEST__?.titleSearchLocal("Die").ranked.length || 0) > 20,
    { timeout: 60000 },
  );
}

async function expandWatchSheetList(page) {
  await page.evaluate(async () => {
    const api = window.__CINEX_TEST__;
    const targetLen = () => (api?.getSearchHitIds?.() || []).length;
    for (let n = 0; n < 20; n += 1) {
      const hits = targetLen();
      const shown = document.querySelectorAll("[data-role=watch-sheet-list] .film-row[data-id]").length;
      if (hits && shown >= hits) return;
      const more = document.querySelector("#watch-sheet [data-act=watch-more]");
      if (!more) return;
      more.click();
      await new Promise((done) => setTimeout(done, 60));
    }
  });
}

// Types the title letter by letter in a fresh session and records search hit order
// after debounce and lazy extra pages have settled.
export async function sweepTitle(browser, baseUrl, proxyBase, title, settleMs = SETTLE_MS) {
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await loginTester(page, baseUrl, proxyBase);
    await page.waitForTimeout(1500);
    await page.click('[data-act="watch-search-open"]');
    const steps = [];
    for (let i = 1; i <= title.length; i += 1) {
      const prefix = title.slice(0, i);
      await page.fill("[data-act=watch-search]", prefix);
      await page.waitForTimeout(settleMs);
      await expandWatchSheetList(page);
      const rows = await page.evaluate(() => window.__CINEX_TEST__?.getSearchHitIds?.() || []);
      steps.push({ prefix, rows });
    }
    return steps;
  } finally {
    await context.close();
  }
}

export async function sweepExactTitleLift(browser, baseUrl, proxyBase, query, settleMs = SETTLE_MS) {
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await loginTester(page, baseUrl, proxyBase);
    await page.waitForTimeout(1500);
    await page.click('[data-act="watch-search-open"]');
    await page.fill("[data-act=watch-search]", query);
    await page.waitForTimeout(settleMs);
    await expandWatchSheetList(page);
    return await page.evaluate(() => window.__CINEX_TEST__?.getSearchHitIds?.() || []);
  } finally {
    await context.close();
  }
}
