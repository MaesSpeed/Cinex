import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(import.meta.dirname, "..");
const historieSrc = readFileSync(join(ROOT, "historie.js"), "utf8");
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

function parseViewsList(row) {
  if (!row || typeof row !== "object") return [];
  const raw = Array.isArray(row.views) ? row.views : (row.at ? [row.at] : []);
  return raw.map((v) => {
    if (typeof v === "number") return { at: v, f: 1 };
    if (v && typeof v === "object") {
      const at = Number(v.at);
      const f = v.f != null ? Number(v.f) : 1;
      return Number.isFinite(at) ? { at, f } : null;
    }
    return null;
  }).filter(Boolean);
}

function loadHistorieModule(deps) {
  const wrapped = historieSrc.replace("let deps = {};", "let deps = __deps;");
  const fn = new Function("__deps", "window", `${wrapped}\nreturn window.CinexHistorie;`);
  const CinexHistorie = fn(deps, {});
  CinexHistorie.init(deps);
  return CinexHistorie;
}

const weekMon = new Date(2026, 11, 7, 12, 0, 0).getTime();
const mon = weekMon;
const sat = weekMon + 5 * 86400000;

/** Data: current week 1 film vs Ø 2/week; 1 episode vs Ø 4/week → ▼1 kompl. · ▼3 Folgen */
function depsTwoPartDownTrend() {
  const history = [];
  for (let w = 1; w <= 6; w += 1) {
    const base = weekMon - w * 7 * 86400000;
    history.push({ id: `t${w}a`, title: "Film", at: base, views: [base] });
    history.push({ id: `t${w}b`, title: "Film", at: base + 1000, views: [base + 1000] });
  }
  history.push({ id: "tcur", title: "Cur", at: mon, views: [mon] });

  const seriesHistory = [];
  for (let w = 1; w <= 6; w += 1) {
    const base = weekMon - w * 7 * 86400000;
    for (let e = 0; e < 4; e += 1) {
      seriesHistory.push({
        id: `tv1-s${w}e${e}`,
        seriesId: "tv1",
        min: 45,
        views: [base + e * 1000],
      });
    }
  }
  seriesHistory.push({ id: "tv1-s0e0", seriesId: "tv1", min: 45, views: [sat] });

  return {
    history: () => history,
    videoHistory: () => [],
    seriesHistory: () => seriesHistory,
    findFilm: () => ({ minutes: 120 }),
    parseViewsList,
    escapeHtml: (s) => String(s),
  };
}

function historieFilmeCardHtml() {
  const Cinex = loadHistorieModule(depsTwoPartDownTrend());
  const full = Cinex.renderScreen({ historieInterval: "woche", historieAnchor: sat });
  const m = full.match(/<article class="hist-card hist-kpi hist-kpi-filme">[\s\S]*?<\/article>/);
  if (!m) throw new Error("Filme-Karte nicht gefunden");
  return m[0];
}

function historiePageHtml(baseUrl, filmeCardInner) {
  return `<!DOCTYPE html>
<html lang="de"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="${baseUrl}/styles.css?v=20261215a">
</head>
<body class="on-historie">
<section class="historie-screen" data-role="historie-screen">
<div class="historie-body"><div class="hist-kpi-row">${filmeCardInner}</div></div>
</section>
</body></html>`;
}

async function measureFilmeTrend(page) {
  return page.evaluate(() => {
    const row = document.querySelector(".hist-kpi-filme .hist-trend-split");
    const spans = row ? [...row.querySelectorAll(":scope > span")] : [];
    const rowLh = row ? parseFloat(getComputedStyle(row).lineHeight) || 16 : 0;
    const parts = spans.map((s, i) => {
      const lh = parseFloat(getComputedStyle(s).lineHeight) || 16;
      return {
        i,
        text: s.textContent.trim(),
        wrappedInside: s.scrollHeight > lh * 1.45,
        shrunk: s.offsetWidth + 1 < s.scrollWidth,
        lineHeight: lh,
      };
    });
    return {
      partCount: parts.length,
      parts,
      rowScrollHeight: row ? row.scrollHeight : 0,
      rowLineHeight: rowLh,
      rowWidth: row ? row.clientWidth : 0,
    };
  });
}

test("index.html uses one cache-bust version for all v= assets", () => {
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  const versions = [...html.matchAll(/\?v=([0-9a-z]+)/gi)].map((m) => m[1]);
  assert.ok(versions.length >= 4, "expected versioned assets in index.html");
  const uniq = new Set(versions);
  assert.equal(uniq.size, 1, `mixed versions: ${[...uniq].join(", ")}`);
  assert.equal(versions[0], "20261215a");
});

test("Historie Filme card: two trend parts one line at 375px (real markup/CSS)", async (t) => {
  const card = historieFilmeCardHtml();
  const trend = card.match(/<p class="hist-trend hist-trend-split">[\s\S]*?<\/p>/)?.[0] || "";
  assert.match(trend, /▼1 kompl\./);
  assert.match(trend, /▼3 Folgen/);
  assert.doesNotMatch(trend, /·/);

  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  t.after(async () => browser.close());

  const viewports = [
    { width: 375, height: 667, singleLine: true },
    { width: 412, height: 915, singleLine: true },
    { width: 320, height: 568, singleLine: false },
  ];

  for (const vp of viewports) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: true,
    });
    const page = await context.newPage();
    await page.setContent(historiePageHtml(baseUrl, card), { waitUntil: "load" });
    await page.waitForSelector(".hist-kpi-filme .hist-trend-split");
    const m = await measureFilmeTrend(page);
    await context.close();

    assert.equal(m.partCount, 2, `${vp.width}px`);
    for (const p of m.parts) {
      assert.equal(p.wrappedInside, false, `${vp.width}px part ${p.i} (${p.text})`);
      assert.equal(p.shrunk, false, `${vp.width}px part ${p.i} shrunk`);
    }
    if (vp.singleLine) {
      assert.ok(
        m.rowScrollHeight <= m.rowLineHeight * 1.55,
        `${vp.width}px: expected one trend line (h=${m.rowScrollHeight}, w=${m.rowWidth})`,
      );
    }
  }
});

test("Historie Filme trend: three parts never wrap inside a segment", async (t) => {
  const Cinex = loadHistorieModule({
    ...depsTwoPartDownTrend(),
    history: () => {
      const h = depsTwoPartDownTrend().history();
      h.push({ id: "tp", title: "P", at: mon + 2000, views: [{ at: mon + 2000, f: 0.5 }] });
      return h;
    },
  });
  const full = Cinex.renderScreen({ historieInterval: "woche", historieAnchor: sat });
  const m = full.match(/<article class="hist-card hist-kpi hist-kpi-filme">[\s\S]*?<\/article>/);
  const card = m[0];

  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());
  const browser = await chromium.launch({ headless: true });
  t.after(async () => browser.close());
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, isMobile: true });
  const page = await context.newPage();
  await page.setContent(historiePageHtml(baseUrl, card), { waitUntil: "load" });
  const metrics = await measureFilmeTrend(page);
  await context.close();
  await browser.close();
  server.close();

  assert.ok(metrics.partCount >= 3);
  for (const p of metrics.parts) {
    assert.equal(p.wrappedInside, false, `part ${p.i}`);
  }
});