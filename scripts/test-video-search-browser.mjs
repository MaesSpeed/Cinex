import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const THROWAWAY_USER = "u-cinex-video-search-e538";
const THROWAWAY_PROFILE = "p-video-search-e538";
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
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

const VIDEO_FIXTURES = [
  {
    id: "v-alpha",
    title: "Trailer: Dune Part Three",
    desc: "Offizieller Teaser",
    plat: "yt",
    url: "https://www.youtube.com/watch?v=alpha",
    at: Date.now() - 50000,
  },
  {
    id: "v-beta",
    title: "Behind the Scenes: Interstellar",
    desc: "Docking-Szene erklärt",
    plat: "yt",
    url: "https://www.youtube.com/watch?v=beta",
    at: Date.now() - 40000,
  },
  {
    id: "v-gamma",
    title: "Reel: Filmabend Setup",
    desc: "Snacks und Beamer",
    plat: "ig",
    url: "https://www.instagram.com/reel/gamma",
    at: Date.now() - 30000,
  },
];

test("video search filters the list and keeps input focus", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    await browser.close();
  });

  const prefix = `wdq.p.${THROWAWAY_USER}.${THROWAWAY_PROFILE}.`;

  await page.goto(`${baseUrl}/?cinex_test=1`, { waitUntil: "load" });

  await page.evaluate(({ userId, profileId, prefix, videos }) => {
    localStorage.clear();
    localStorage.setItem("wdq.users", JSON.stringify([{ id: userId, login: "VideoSearch", password: "x" }]));
    localStorage.setItem(`wdq.profiles.${userId}`, JSON.stringify([
      { id: profileId, name: "Videos", avatar: "av1", plate: "schwarz-lava" },
    ]));
    localStorage.setItem(`${prefix}videoWatchlist`, JSON.stringify(videos));
    localStorage.setItem(`${prefix}videoQueue`, JSON.stringify([]));
    localStorage.setItem(`${prefix}videoHistory`, JSON.stringify([]));
    localStorage.setItem(`${prefix}known`, JSON.stringify({}));
    localStorage.setItem(`${prefix}watchlist`, JSON.stringify([]));
    localStorage.setItem(`${prefix}queue`, JSON.stringify([]));
    localStorage.setItem(`${prefix}history`, JSON.stringify([]));
    localStorage.setItem("wdq.session", JSON.stringify({ userId, profileId }));
    location.reload();
  }, {
    userId: THROWAWAY_USER,
    profileId: THROWAWAY_PROFILE,
    prefix,
    videos: VIDEO_FIXTURES,
  });

  await page.waitForFunction(() => window.__CINEX_TEST__ && document.querySelector("#site-footer:not([hidden])"), null, {
    timeout: 20000,
  });

  await page.locator('[data-nav="lists"]').tap();
  await page.waitForSelector(".lists-screen");
  await page.locator('[data-act="account-menu"]').tap();
  await page.waitForSelector(".acct-menu:not([hidden])");
  await page.locator('.acct-menu-mode[data-id="videos"]').tap();
  await page.waitForSelector(".film-list.video-mode");

  await page.locator('[data-act="video-search-toggle"]').tap();
  const input = page.locator('[data-act="video-search-input"]');
  await input.waitFor({ state: "visible" });
  await input.tap();
  await input.fill("Dune");

  const titles = page.locator(".film-list.video-mode .v-title");
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll(".film-list.video-mode .film-row");
    return rows.length === 1;
  });
  assert.equal(await titles.count(), 1);
  assert.match(await titles.first().innerText(), /Dune/i);

  const focused = await page.evaluate(() => {
    const el = document.querySelector('[data-act="video-search-input"]');
    return el === document.activeElement;
  });
  assert.equal(focused, true, "search input should keep focus while typing");

  await input.fill("ZZZKEINE");
  await page.waitForSelector('.film-list.video-mode .hint', { hasText: "Kein Treffer" });
  assert.match(await page.locator(".film-list.video-mode").innerText(), /Kein Treffer/);

  await page.locator('[data-act="list-tab"][data-id="queue"]').tap();
  await page.waitForSelector('.film-list.video-mode .hint', { hasText: "Kein Treffer" });
  assert.match(await page.locator(".film-list.video-mode").innerText(), /Kein Treffer/);

  await page.locator('[data-act="list-tab"][data-id="watch"]').tap();
  await page.waitForSelector('.film-list.video-mode .hint', { hasText: "Kein Treffer" });
  assert.match(await page.locator(".film-list.video-mode").innerText(), /Kein Treffer/);

  await page.locator('[data-act="video-search-toggle"]').tap();
  await page.waitForFunction(() => !document.querySelector('[data-act="video-search-input"]'));
  await page.locator('[data-act="video-search-toggle"]').tap();
  await input.waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-act="video-search-input"]');
    return el === document.activeElement;
  });

  await input.fill("Dune");
  await page.waitForFunction(() => document.querySelectorAll(".film-list.video-mode .film-row").length === 1);

  await page.locator('[data-act="video-search-clear"]').tap();
  await page.waitForFunction(() => document.querySelectorAll(".film-list.video-mode .film-row").length === 3);
  assert.equal(await page.locator(".film-list.video-mode .film-row").count(), 3);
  assert.equal(await input.inputValue(), "");
});