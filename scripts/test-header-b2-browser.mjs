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

async function loginTester(page, baseUrl) {
  await page.goto(`${baseUrl}/?cinex_test=1`, { waitUntil: "load" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });
  await page.fill("[data-act=login-name]", "Test");
  await page.fill("[data-act=login-pass]", "1234");
  await page.click("[data-act=auth-submit]");
  await page.waitForSelector('[data-act=pick-profile]');
  await page.click('[data-act=pick-profile][data-id="tester"]');
  await page.waitForSelector(".list-toolbar");
}

async function tabFontSizes(page) {
  return page.$$eval(".lists-screen .tab", (nodes) =>
    nodes.map((n) => parseFloat(getComputedStyle(n).fontSize)),
  );
}

test("header B2: dynamic title, pills, tabs, zufall", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 720 } });
  t.after(async () => {
    await browser.close();
  });

  await loginTester(page, baseUrl);

  const headerTitle = page.locator("[data-role=header-title]");
  const headerPill = page.locator("[data-role=header-pill]");
  assert.equal(await headerTitle.textContent(), "Watchlist");
  assert.match(await headerPill.textContent(), /Filme$/);
  assert.equal(await page.locator(".brand-sub").count(), 0);

  const sizesWatch = await tabFontSizes(page);
  assert.ok(sizesWatch.length === 5);
  const uniqueSizes = new Set(sizesWatch.map((s) => s.toFixed(2)));
  assert.equal(uniqueSizes.size, 1, "all list tabs share one font size");

  await page.click('.lists-screen .tab[data-id="seen"]');
  await page.waitForFunction(() =>
    document.querySelector("[data-role=header-title]")?.textContent === "Angesehen",
  );
  assert.equal(await headerTitle.textContent(), "Angesehen");

  const activeBorder = await page.$eval(
    '.lists-screen .tab[aria-selected="true"]',
    (el) => getComputedStyle(el).borderBottomColor,
  );
  assert.match(activeBorder, /rgb\(0, 102, 179\)|#0066b3/i);

  await page.click('nav.site-footer [data-nav="entdecken"]');
  await page.waitForSelector(".discover-hero");
  assert.equal(await headerTitle.textContent(), "Vorschläge");
  assert.equal(await headerPill.isHidden(), true);
  assert.equal(await page.locator('.discover-screen .screen-title:has-text("Vorschläge")').count(), 0);

  await page.click('nav.site-footer [data-nav="historie"]');
  await page.waitForSelector("[data-role=historie-screen]");
  assert.equal(await headerTitle.textContent(), "Historie");
  assert.match(await headerPill.textContent(), /Filme$/);
  assert.equal(await page.locator(".historie-title").count(), 0);

  await page.click('nav.site-footer [data-nav="lists"]');
  await page.waitForSelector(".list-toolbar");
  await page.click('nav.site-footer [data-nav="zufall"]');
  await page.waitForSelector(".zufall-panel");
  assert.equal(await headerTitle.textContent(), "Zufall");
  assert.match(await headerPill.textContent(), /Filme$/);
  assert.equal(await page.locator(".zufall-head .sheet-title:visible").count(), 0);

  await page.evaluate(() => window.__CINEX_TEST__.closeWatchSheet());
  await page.waitForFunction(() => !document.body.classList.contains("zufall-sheet-open"));
  assert.equal(await headerTitle.textContent(), "Watchlist");

  const plural = await page.evaluate(() => {
    const t = window.__CINEX_TEST__;
    return {
      one: t.entityCountPill(1, "filme"),
      many: t.entityCountPill(12, "filme"),
      tag: t.tagCountPill(6),
    };
  });
  assert.equal(plural.one, "1 Film");
  assert.equal(plural.many, "12 Filme");
  assert.equal(plural.tag, "6 Tags");
});

test("header B2: compact layout at 320px", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  t.after(async () => {
    await browser.close();
  });

  await loginTester(page, baseUrl);
  await page.click('.lists-screen .tab[data-id="seen"]');
  await page.waitForFunction(() =>
    document.querySelector("[data-role=header-title]")?.textContent === "Angesehen",
  );

  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth <= doc.clientWidth + 1;
  });
  assert.equal(overflow, true);

  const tabsOneLine = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll(".lists-screen .tab")];
  return tabs.length === 5 && tabs.every((tab) => tab.offsetTop === tabs[0].offsetTop);
  });
  assert.equal(tabsOneLine, true);
});