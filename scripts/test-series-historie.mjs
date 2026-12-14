import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "historie.js"), "utf8");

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

function canonicalListFilmId(id) {
  const sid = String(id);
  const n = Number(sid.replace(/^t/i, ""));
  if (Number.isFinite(n) && n > 0) return `t${n}`;
  return sid;
}

function loadHistorieModule(deps) {
  const wrapped = src.replace("let deps = {};", "let deps = __deps;");
  const fn = new Function("__deps", "window", `${wrapped}\nreturn window.CinexHistorie;`);
  const CinexHistorie = fn(deps, {});
  CinexHistorie.init(deps);
  return CinexHistorie;
}

const weekMon = new Date(2026, 11, 7, 12, 0, 0).getTime();
const mon = weekMon;
const tue = weekMon + 86400000;
const sat = weekMon + 5 * 86400000;
const prevWeek = weekMon - 7 * 86400000;

const filmOnlyHistory = [
  { id: "t1", title: "Film A", at: mon, views: [mon], genres: ["Drama"], cast: ["Actor One"] },
];
const filmOnlyHistory2 = [
  ...filmOnlyHistory,
  { id: "t2", title: "Film B", at: tue, views: [{ at: tue, f: 0.5 }], genres: ["Action"], cast: ["Actor Two"] },
];

const seriesRowsGesamt = [
  {
    id: "tv100-s1e1",
    seriesId: "tv100",
    seriesTitle: "Serie A",
    min: 30,
    views: [sat],
  },
  {
    id: "tv100-s1e2",
    seriesId: "tv100",
    seriesTitle: "Serie A",
    min: 30,
    views: [sat + 3600000],
  },
  {
    id: "tv200-s1e1",
    seriesId: "tv200",
    seriesTitle: "Serie B",
    min: 0,
    views: [{ at: sat + 7200000, f: 0.2 }],
  },
];

const seriesRowsOtherWeek = [
  { id: "tv100-s1e1", seriesId: "tv100", min: 30, views: [prevWeek] },
  { id: "tv100-s1e2", seriesId: "tv100", min: 30, views: [prevWeek + 3600000] },
  { id: "tv200-s1e1", seriesId: "tv200", min: 0, views: [{ at: prevWeek + 7200000, f: 0.2 }] },
];

function depsFor(extra = {}) {
  return {
    history: () => filmOnlyHistory,
    videoHistory: () => [],
    seriesHistory: () => [],
    findFilm: (id) => {
      const m = {
        t1: { id: "t1", title: "Film A", minutes: 120, genres: ["Drama"], cast: ["Actor One"] },
        t2: { id: "t2", title: "Film B", minutes: 100, genres: ["Action"], cast: ["Actor Two"] },
      };
      return m[id] || null;
    },
    parseViewsList,
    canonicalListFilmId,
    escapeHtml: (s) => String(s),
    ...extra,
  };
}

test("viewtime includes films and series with partial fraction", () => {
  const Cinex = loadHistorieModule(depsFor({ seriesHistory: () => seriesRowsGesamt }));
  const model = Cinex.buildModel({ historieInterval: "gesamt", historieAnchor: sat });
  const st = model.stats;
  const expected = 120 + 30 + 30 + 0;
  assert.equal(st.viewHours, expected / 60);
});

test("film KPI and byFilm unchanged when series present", () => {
  const without = loadHistorieModule(depsFor({ history: () => filmOnlyHistory2 })).buildModel({
    historieInterval: "gesamt",
    historieAnchor: tue,
  }).stats;
  const withSeries = loadHistorieModule(depsFor({
    history: () => filmOnlyHistory2,
    seriesHistory: () => seriesRowsGesamt,
  })).buildModel({ historieInterval: "gesamt", historieAnchor: sat }).stats;

  assert.equal(without.films.complete, withSeries.films.complete);
  assert.equal(without.films.partial, withSeries.films.partial);
  assert.equal(without.films.avgFrac, withSeries.films.avgFrac);
  const topKeysWithout = [...without.byFilm.keys()].sort();
  const topKeysWith = [...withSeries.byFilm.keys()].sort();
  assert.deepEqual(topKeysWith, topKeysWithout);
});

test("series KPI line counts episodes and distinct series", () => {
  const Cinex = loadHistorieModule(depsFor({ seriesHistory: () => seriesRowsGesamt }));
  const html = Cinex.renderScreen({ historieInterval: "woche", historieAnchor: sat });
  assert.match(html, /\+ 3 Folgen · 2 Serien/);
});

test("series KPI line hidden without episodes in period", () => {
  const Cinex = loadHistorieModule(depsFor({ seriesHistory: () => seriesRowsOtherWeek }));
  const html = Cinex.renderScreen({ historieInterval: "woche", historieAnchor: mon });
  assert.doesNotMatch(html, /hist-series-kpi/);
});

test("viewstreak counts day with only series views", () => {
  const Cinex = loadHistorieModule(depsFor({
    history: () => [],
    seriesHistory: () => [{ id: "tv1-s1e1", seriesId: "tv1", min: 45, views: [Date.now()] }],
  }));
  const model = Cinex.buildModel({ historieInterval: "gesamt", historieAnchor: Date.now() });
  const html = Cinex.renderScreen({ historieInterval: "jahr", historieAnchor: Date.now() });
  assert.match(html, /Viewstreak/);
  assert.ok(model.stats.viewHours > 0);
});

test("activity heat uses viewtime not episode count", () => {
  const longFilmDay = mon;
  const manyEpDay = sat;
  const Cinex = loadHistorieModule(depsFor({
    history: () => [
      { id: "t1", title: "Long", at: longFilmDay, views: [longFilmDay] },
    ],
    seriesHistory: () => [
      { id: "e1", seriesId: "s1", min: 10, views: [manyEpDay] },
      { id: "e2", seriesId: "s1", min: 10, views: [manyEpDay + 1000] },
      { id: "e3", seriesId: "s1", min: 10, views: [manyEpDay + 2000] },
      { id: "e4", seriesId: "s1", min: 10, views: [manyEpDay + 3000] },
      { id: "e5", seriesId: "s1", min: 10, views: [manyEpDay + 4000] },
    ],
    findFilm: () => ({ id: "t1", title: "Long", minutes: 120 }),
  }));
  const html = Cinex.renderScreen({ historieInterval: "woche", historieAnchor: longFilmDay });
  assert.match(html, /Heat nach Viewtime/);
  assert.match(html, /Top: Montag · 2,0 h/);
  assert.doesNotMatch(html, /Top: Samstag/);
});

test("episode without runtime contributes zero viewtime", () => {
  const Cinex = loadHistorieModule(depsFor({
    history: () => [],
    seriesHistory: () => [{ id: "tv200-s1e1", seriesId: "tv200", min: 0, views: [mon] }],
  }));
  assert.equal(Cinex.buildModel({ historieInterval: "gesamt", historieAnchor: mon }).stats.viewHours, 0);
});

test("gesamt HTML has Top 5 Filme not Top 5 Serien", () => {
  const Cinex = loadHistorieModule(depsFor({ seriesHistory: () => seriesRowsGesamt }));
  const html = Cinex.renderScreen({ historieInterval: "gesamt", historieAnchor: sat });
  assert.match(html, /Top 5 Filme/);
  assert.doesNotMatch(html, /Top 5 Serien/);
  assert.match(html, /Gesamt · nur Filme/);
});