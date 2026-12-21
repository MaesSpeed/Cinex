import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const MOBILE_VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 320, height: 568 },
];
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

async function assertListTabsFullyVisible(page) {
  const layout = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll(".lists-screen .tab")];
    const doc = document.documentElement;
    const tabStats = tabs.map((tab) => ({
      id: tab.dataset.id || "",
      label: tab.textContent.replace(/\s+/g, " ").trim(),
      clipped: tab.scrollWidth > tab.clientWidth + 1,
      scrollWidth: tab.scrollWidth,
      clientWidth: tab.clientWidth,
    }));
    const seen = tabs.find((tab) => tab.dataset.id === "seen");
    const badge = seen?.querySelector(".tab-badge");
    let badgeOk = true;
    if (badge) {
      const badgeRect = badge.getBoundingClientRect();
      badgeOk = badgeRect.right <= window.innerWidth + 0.5
        && badgeRect.left >= 0
        && badgeRect.width > 0;
    }
    return {
      tabStats,
      pageOverflow: doc.scrollWidth > doc.clientWidth + 1,
      tabsOneLine: tabs.length === 5 && tabs.every((tab) => tab.offsetTop === tabs[0].offsetTop),
      badgeOk,
      hasBadge: !!badge,
    };
  });

  assert.equal(layout.tabsOneLine, true, "all list tabs stay on one row");
  assert.equal(layout.pageOverflow, false, "no horizontal page overflow");
  for (const row of layout.tabStats) {
    assert.equal(row.clipped, false, `tab ${row.id || row.label} must not clip content`);
  }
  const angesehen = layout.tabStats.find((row) => row.id === "seen");
  assert.ok(angesehen, "Angesehen tab present");
  assert.match(angesehen.label, /^Angesehen/, "Angesehen label not truncated");
  assert.equal(layout.hasBadge, true, "tester profile should show unrated badge on Angesehen");
  assert.equal(layout.badgeOk, true, "tab badge must stay inside viewport");
}

async function openZufallAndCloseWithTap(page) {
  await page.click('nav.site-footer [data-nav="lists"]');
  await page.waitForSelector(".list-toolbar");
  await page.click('nav.site-footer [data-nav="zufall"]');
  await page.waitForSelector(".zufall-panel");
  await page.waitForFunction(() => {
    const panel = document.querySelector(".zufall-panel");
    const btn = document.querySelector('#watch-sheet [data-act="watch-sheet-close"]');
    if (!panel || !btn || panel.classList.contains("is-enter")) return false;
    const rect = btn.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight + 1
      && rect.width > 0 && rect.height > 0;
  });
  const close = page.locator('#watch-sheet [data-act="watch-sheet-close"]');
  await close.waitFor({ state: "visible" });
  const hitTarget = await page.evaluate(() => {
    const btn = document.querySelector('#watch-sheet [data-act="watch-sheet-close"]');
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const top = document.elementFromPoint(x, y);
    return top === btn || btn.contains(top) ? "close" : top?.className || top?.tagName;
  });
  assert.equal(hitTarget, "close", "close button must receive pointer hits at its center");
  await close.click({ timeout: 8000 });
  await page.waitForFunction(() => !document.body.classList.contains("zufall-sheet-open"));
}

for (const viewport of MOBILE_VIEWPORTS) {
  test(`header B2: list tabs + zufall close tap at ${viewport.width}px`, async (t) => {
    const { server, baseUrl } = await startStaticServer();
    t.after(() => server.close());

    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport });
    t.after(async () => {
      await browser.close();
    });

    await loginTester(page, baseUrl);
    await assertListTabsFullyVisible(page);

    const sizes = await tabFontSizes(page);
    assert.equal(sizes.length, 5);
    assert.equal(new Set(sizes.map((s) => s.toFixed(2))).size, 1, "uniform tab font sizes");

    await openZufallAndCloseWithTap(page);
    assert.equal(
      await page.locator("[data-role=header-title]").textContent(),
      "Watchlist",
    );
  });
}

test("header B2: dynamic header across main screens (375px)", async (t) => {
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

  await page.click('.lists-screen .tab[data-id="seen"]');
  await page.waitForFunction(() =>
    document.querySelector("[data-role=header-title]")?.textContent === "Angesehen",
  );
  await assertListTabsFullyVisible(page);

  await page.click('nav.site-footer [data-nav="entdecken"]');
  await page.waitForSelector(".discover-hero");
  assert.equal(await headerTitle.textContent(), "Vorschläge");
  assert.equal(await headerPill.isHidden(), true);

  await page.click('nav.site-footer [data-nav="historie"]');
  await page.waitForSelector("[data-role=historie-screen]");
  assert.equal(await headerTitle.textContent(), "Historie");

  const plural = await page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    return {
      one: api.entityCountPill(1, "filme"),
      many: api.entityCountPill(12, "filme"),
      tag: api.tagCountPill(6),
    };
  });
  assert.equal(plural.one, "1 Film");
  assert.equal(plural.many, "12 Filme");
  assert.equal(plural.tag, "6 Tags");
});