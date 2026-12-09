import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const THROWAWAY_USER = "u-cinex-zufall-filters-ce33";
const THROWAWAY_PROFILE = "p-zufall-filters-ce33";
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

const LEGACY_FILTERS = {
  dauerOn: true,
  dauer: 90,
  genres: ["Horror"],
  tags: [],
  streaming: [],
  types: [],
  actors: [],
  similar: [],
  updatedAt: "2020-01-01T00:00:00.000Z",
};

test("Zufall filters are session-only: no restore from storage or sync merge", async (t) => {
  const { server, baseUrl } = await startStaticServer();
  t.after(() => server.close());

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  t.after(async () => {
    await browser.close();
  });

  const prefix = `wdq.p.${THROWAWAY_USER}.${THROWAWAY_PROFILE}.`;
  const known = {
    t1: { id: "t1", tmdb: 1, title: "Testfilm", poster: "p", minutes: 100, genres: ["Horror"] },
  };
  const watchlist = [{ id: "t1", at: Date.now() }];

  await page.goto(`${baseUrl}/?cinex_test=1`, { waitUntil: "load" });

  await page.evaluate(({ userId, profileId, prefix, known, watchlist, legacyFilters }) => {
    localStorage.clear();
    localStorage.setItem("wdq.users", JSON.stringify([{ id: userId, login: "ZufallThrowaway", password: "x" }]));
    localStorage.setItem(`wdq.profiles.${userId}`, JSON.stringify([
      { id: profileId, name: "Zufall", avatar: "av1", plate: "schwarz-lava" },
    ]));
    localStorage.setItem(`${prefix}known`, JSON.stringify(known));
    localStorage.setItem(`${prefix}watchlist`, JSON.stringify(watchlist));
    localStorage.setItem(`${prefix}queue`, JSON.stringify([]));
    localStorage.setItem(`${prefix}history`, JSON.stringify([]));
    localStorage.setItem(`${prefix}zufallFilters`, JSON.stringify(legacyFilters));
    localStorage.setItem("wdq.session", JSON.stringify({ userId, profileId }));
    location.reload();
  }, {
    userId: THROWAWAY_USER,
    profileId: THROWAWAY_PROFILE,
    prefix,
    known,
    watchlist,
    legacyFilters: LEGACY_FILTERS,
  });

  await page.waitForFunction(() => window.__CINEX_TEST__ && window.CinexTmdb, null, { timeout: 20000 });

  const result = await page.evaluate((prefix) => {
    const api = window.__CINEX_TEST__;
    const merged = api.mergeProfileBags(
      { zufallFilters: { dauerOn: true, genres: ["Horror"], updatedAt: "2020-01-01T00:00:00.000Z" } },
      { zufallFilters: { dauerOn: true, genres: ["Action"], updatedAt: "2021-01-01T00:00:00.000Z" } },
    );
    const storageGone = localStorage.getItem(`${prefix}zufallFilters`) == null;

    api.openZufallSheet();
    const afterOpen = api.zufallActiveFilterCount();

    api.setZufallFiltersForTest({
      dauerOn: true,
      dauer: 100,
      genres: ["Drama"],
      tags: [],
      streaming: [],
      types: [],
      actors: [],
      similar: [],
    });
    const withFilters = api.zufallActiveFilterCount();

    api.closeWatchSheet();
    api.openZufallSheet();
    const afterReopen = api.zufallActiveFilterCount();

    return {
      mergedHasZufall: Object.prototype.hasOwnProperty.call(merged, "zufallFilters"),
      storageGone,
      afterOpen,
      withFilters,
      afterReopen,
    };
  }, prefix);

  assert.equal(result.mergedHasZufall, false, "sync merge must not retain zufallFilters");
  assert.equal(result.storageGone, true, "legacy localStorage zufallFilters should be removed on session start");
  assert.equal(result.afterOpen, 0, "fresh open must start without filters");
  assert.ok(result.withFilters > 0, "test filter bag should be active");
  assert.equal(result.afterReopen, 0, "reopen must reset filters");

  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => window.__CINEX_TEST__, null, { timeout: 20000 });

  const afterReload = await page.evaluate(() => {
    const api = window.__CINEX_TEST__;
    api.openZufallSheet();
    return api.zufallActiveFilterCount();
  });
  assert.equal(afterReload, 0, "after full reload filters must still be empty");
});