import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let path = req.url.split("?")[0] || "/";
      const file = join(ROOT, path.replace(/^\//, ""));
      try {
        const body = readFileSync(file);
        res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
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

const TREND_3 = `
<span class="is-up">▲ 2 kompl.<span class="hist-trend-sep" aria-hidden="true"> ·</span></span>
<span class="is-up">▲ 1 teilw.<span class="hist-trend-sep" aria-hidden="true"> ·</span></span>
<span class="is-up">▲ 4 Folgen</span>`;

const TREND_2 = `
<span class="is-up">▲ 1 kompl.<span class="hist-trend-sep" aria-hidden="true"> ·</span></span>
<span class="is-up">▲ 3 Folgen</span>`;

function trendFixtureHtml(baseUrl, trendInner, cardWidthPx) {
  return `<!DOCTYPE html>
<html lang="de"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${baseUrl}/styles.css?v=20261214b">
<style>
  body { margin: 12px; background: #fff; }
  .hist-kpi-filme { width: ${cardWidthPx}px; box-sizing: border-box; }
</style>
</head><body>
<article class="hist-card hist-kpi hist-kpi-filme">
  <p class="hist-kpi-label">Filme</p>
  <p class="hist-trend hist-trend-split">${trendInner}</p>
</article>
</body></html>`;
}

async function measureTrendParts(page) {
  return page.evaluate(() => {
    const row = document.querySelector(".hist-trend-split");
    const spans = row ? [...row.querySelectorAll(":scope > span")] : [];
    const rowLh = row ? parseFloat(getComputedStyle(row).lineHeight) || 16 : 0;
    const parts = spans.map((s, i) => {
      const lh = parseFloat(getComputedStyle(s).lineHeight) || 16;
      const shrunk = s.offsetWidth + 1 < s.scrollWidth;
      const wrappedInside = s.scrollHeight > lh * 1.45;
      return { i, shrunk, wrappedInside, scrollHeight: s.scrollHeight, lineHeight: lh };
    });
  const lineStartsWithDot = row
      ? [...row.childNodes].some((n, idx) => {
        if (idx === 0) return false;
        const t = (n.textContent || "").trim();
        return t === "·" || t.startsWith("·");
      })
      : false;
    return {
      partCount: parts.length,
      parts,
      rowLines: row ? Math.round(row.scrollHeight / rowLh) : 0,
      rowScrollHeight: row ? row.scrollHeight : 0,
      lineStartsWithDot,
    };
  });
}

async function runLayoutCase(browser, baseUrl, viewport, trendInner, cardWidth, label) {
  const context = await browser.newContext({
    viewport,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await page.setContent(trendFixtureHtml(baseUrl, trendInner, cardWidth), { waitUntil: "load" });
  await page.waitForSelector(".hist-trend-split");
  const m = await measureTrendParts(page);
  await context.close();

  for (const p of m.parts) {
    assert.equal(p.wrappedInside, false, `${label} ${viewport.width}px: part ${p.i} wrapped inside`);
    assert.equal(p.shrunk, false, `${label} ${viewport.width}px: part ${p.i} flex-shrunk`);
  }
  assert.equal(m.lineStartsWithDot, false, `${label} ${viewport.width}px: line starts with dot`);
  return m;
}

test("Historie Filme trend: parts stay nowrap at 320/375/412 (2 and 3 segments)", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  t.after(async () => browser.close());

  const widths = [
    { width: 320, height: 568, card: 118 },
    { width: 375, height: 667, card: 125 },
    { width: 412, height: 915, card: 132 },
  ];

  for (const vp of widths) {
    const three = await runLayoutCase(browser, baseUrl, vp, TREND_3, vp.card, "3-part");
    assert.equal(three.partCount, 3);
    const two = await runLayoutCase(browser, baseUrl, vp, TREND_2, vp.card, "2-part");
    assert.equal(two.partCount, 2);
  }

});