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

test("lists mode switches via avatar menu; title-row switch removed", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  t.after(async () => {
    await browser.close();
  });

  await loginTester(page, baseUrl);

  assert.equal(await page.locator(".title-row-switch").count(), 0);
  assert.equal(await page.locator('[data-act="toggle-lists-mode"]').count(), 0);
  assert.equal(await page.locator(".film-list.video-mode").count(), 0);

  await page.click('[data-act="account-menu"]');
  await page.waitForSelector(".acct-menu:not([hidden])");

  const filmeRow = page.locator('.acct-menu-mode[data-id="filme"]');
  const serienRow = page.locator('.acct-menu-mode[data-id="serien"]');
  const videosRow = page.locator('.acct-menu-mode[data-id="videos"]');
  await filmeRow.waitFor();
  assert.equal(await filmeRow.getAttribute("aria-checked"), "true");
  assert.equal(await serienRow.getAttribute("aria-checked"), "false");
  assert.equal(await videosRow.getAttribute("aria-checked"), "false");
  assert.equal(await page.locator(".acct-menu-mode").count(), 3);
  assert.equal(await page.locator(".acct-menu-mode-check").count(), 1);

  await serienRow.click();
  await page.waitForSelector(".film-list.series-mode");
  await page.click('[data-act="account-menu"]');
  await page.waitForSelector(".acct-menu:not([hidden])");
  assert.equal(await serienRow.getAttribute("aria-checked"), "true");
  await page.locator('.acct-menu-mode[data-id="filme"]').click();
  await page.waitForFunction(() => !document.querySelector(".film-list.series-mode"));

  await page.click('[data-act="account-menu"]');
  await page.waitForSelector(".acct-menu:not([hidden])");
  await videosRow.click();
  await page.waitForSelector(".film-list.video-mode");
  assert.equal(await page.locator(".acct-menu[hidden]").count(), 1);

  await page.click('[data-act="account-menu"]');
  await page.waitForSelector(".acct-menu:not([hidden])");
  assert.equal(await page.locator('.acct-menu-mode[data-id="videos"]').getAttribute("aria-checked"), "true");

  await page.locator('.acct-menu-mode[data-id="filme"]').click();
  await page.waitForFunction(() => !document.querySelector(".film-list.video-mode"));
  assert.equal(await page.locator(".film-list.video-mode").count(), 0);
});

test("avatar menu on discover has no lists mode group", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  t.after(async () => {
    await browser.close();
  });

  await loginTester(page, baseUrl);
  await page.click('[data-nav="entdecken"]');
  await page.waitForSelector('[data-nav="entdecken"][aria-current="page"], .discover-screen', { timeout: 8000 }).catch(() => {});

  await page.click('[data-act="account-menu"]');
  await page.waitForSelector(".acct-menu:not([hidden])");
  assert.equal(await page.locator(".acct-menu-modes").count(), 0);
});