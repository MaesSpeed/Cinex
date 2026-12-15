/**
 * Known-map merge helpers (mirrored in app.js). Node tests use this module.
 */

export const KNOWN_SYNC_META_KEYS = new Set(["updatedAt", "deleted", "id", "at"]);
export const SYNC_TOMBSTONE_MAX_MS = 90 * 24 * 3600 * 1000;

export function normalizeKnownMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    if (KNOWN_SYNC_META_KEYS.has(key)) continue;
    if (!val || typeof val !== "object" || Array.isArray(val)) continue;
    const id = val.id != null ? String(val.id) : key;
    if (!id) continue;
    out[id] = Object.assign({}, val, { id });
  }
  return out;
}

function knownEntryTs(film) {
  if (!film || typeof film !== "object") return 0;
  const t = film.updatedAt || film.syncedAt;
  if (!t) return 0;
  const n = Date.parse(t);
  return Number.isFinite(n) ? n : 0;
}

function castLen(film) {
  if (!film || typeof film !== "object") return 0;
  if (Array.isArray(film.cast)) return film.cast.length;
  if (typeof film.cast === "string" && film.cast.trim()) return 1;
  return 0;
}

export function knownEntryRichness(film) {
  if (!film || typeof film !== "object") return 0;
  let s = 0;
  const title = String(film.title || "").trim();
  if (title && title !== "Lädt…") s += 10;
  if (film.poster) s += 8;
  if (Number(film.minutes || film.runtime) > 0) s += 4;
  s += Math.min(castLen(film), 4) * 2;
  if (String(film.overview || "").trim()) s += 2;
  if (Array.isArray(film.genres) && film.genres.length) s += 1;
  return s;
}

export function pickRicherKnownEntry(a, b) {
  if (!a) return b;
  if (!b) return a;
  const ta = knownEntryTs(a);
  const tb = knownEntryTs(b);
  if (ta && tb && ta !== tb) return ta > tb ? a : b;
  if (ta && !tb) return a;
  if (tb && !ta) return b;
  const ra = knownEntryRichness(a);
  const rb = knownEntryRichness(b);
  if (rb !== ra) return rb > ra ? b : a;
  return b;
}

export function mergeKnownMaps(localRaw, remoteRaw) {
  const local = normalizeKnownMap(localRaw);
  const remote = normalizeKnownMap(remoteRaw);
  const out = { ...local };
  for (const [id, remoteFilm] of Object.entries(remote)) {
    if (!out[id]) out[id] = remoteFilm;
    else out[id] = pickRicherKnownEntry(out[id], remoteFilm);
  }
  const localCount = Object.keys(local).length;
  if (Object.keys(out).length < localCount) {
    for (const [id, film] of Object.entries(local)) {
      if (!out[id]) out[id] = film;
      else out[id] = pickRicherKnownEntry(film, out[id]);
    }
  }
  return out;
}

export function tsOf(iso) {
  if (!iso) return 0;
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : 0;
}

export function newerWins(a, b) {
  const ta = tsOf(a && a.updatedAt) || tsOf(a && a.at) || 0;
  const tb = tsOf(b && b.updatedAt) || tsOf(b && b.at) || 0;
  if (ta === tb) return b;
  return ta > tb ? a : b;
}

export function mergeArrayById(localArr, remoteArr, kind) {
  const map = new Map();
  const itemKey = (row) => {
    if (!row || typeof row !== "object") return null;
    if (kind === "tags" || kind === "profiles") return row.id != null ? String(row.id) : null;
    if (row.id != null) return String(row.id);
    return null;
  };
  (Array.isArray(localArr) ? localArr : []).forEach((row) => {
    const k = itemKey(row);
    if (k != null) map.set(k, row);
  });
  (Array.isArray(remoteArr) ? remoteArr : []).forEach((row) => {
    const k = itemKey(row);
    if (k == null) return;
    if (!map.has(k)) map.set(k, row);
    else map.set(k, newerWins(map.get(k), row));
  });
  return [...map.values()].filter((row) => row && !row.deleted);
}

export function mergeTombstoneRows(localArr, remoteArr) {
  const map = new Map();
  const tombKey = (row) => {
    if (!row || row.id == null || !row.kind || !row.deleted) return null;
    return `${row.kind}:${String(row.id)}`;
  };
  (Array.isArray(localArr) ? localArr : []).concat(Array.isArray(remoteArr) ? remoteArr : []).forEach((row) => {
    const k = tombKey(row);
    if (!k) return;
    if (!map.has(k)) map.set(k, row);
    else map.set(k, newerWins(map.get(k), row));
  });
  const cutoff = Date.now() - SYNC_TOMBSTONE_MAX_MS;
  return [...map.values()].filter((row) => tsOf(row.updatedAt) >= cutoff);
}

export function tombstoneLookup(rows) {
  const map = new Map();
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    if (!row || !row.deleted || row.id == null || !row.kind) return;
    const k = `${row.kind}:${String(row.id)}`;
    const prev = map.get(k);
    if (!prev || tsOf(row.updatedAt) > tsOf(prev.updatedAt)) map.set(k, row);
  });
  return map;
}

function rowListTs(row) {
  return tsOf(row && row.updatedAt) || tsOf(row && row.at) || 0;
}

const LIST_ORDER_BY_AT_KEYS = new Set(["watchlist", "queue", "videoWatchlist", "videoQueue", "seriesWatchlist"]);

export function sortListRowsByAt(rows) {
  const arr = Array.isArray(rows) ? rows : [];
  const withAt = [];
  const withoutAt = [];
  arr.forEach((row) => {
    if (!row) return;
    const at = Number(row.at);
    if (Number.isFinite(at) && at > 0) withAt.push({ row, at });
    else withoutAt.push(row);
  });
  withAt.sort((a, b) => {
    if (b.at !== a.at) return b.at - a.at;
    const ida = a.row.id != null ? String(a.row.id) : "";
    const idb = b.row.id != null ? String(b.row.id) : "";
    return ida.localeCompare(idb);
  });
  withoutAt.sort((a, b) => {
    const ida = a && a.id != null ? String(a.id) : "";
    const idb = b && b.id != null ? String(b.id) : "";
    return ida.localeCompare(idb);
  });
  return withAt.map((x) => x.row).concat(withoutAt);
}

export function applyListTombstones(list, kind, lookup) {
  return (Array.isArray(list) ? list : []).filter((row) => {
    if (!row || row.deleted) return false;
    const id = row.id != null ? String(row.id) : "";
    if (!id) return true;
    const tomb = lookup.get(`${kind}:${id}`);
    if (!tomb) return true;
    return rowListTs(row) > tsOf(tomb.updatedAt);
  });
}

const SYNC_LIST_TOMBSTONE_KIND = {
  watchlist: "watchlist",
  queue: "queue",
  history: "history",
  tags: "tags",
  videoWatchlist: "videoWatchlist",
  videoQueue: "videoQueue",
  videoHistory: "videoHistory",
  seriesWatchlist: "seriesWatchlist",
  seriesHistory: "seriesHistory",
};

function parseViewsList(row) {
  if (!row || typeof row !== "object") return [];
  let raw = [];
  if (Array.isArray(row.views) && row.views.length) raw = row.views.slice();
  else {
    const at = Number(row.at);
    if (Number.isFinite(at) && at > 0) raw = [at];
    else return [];
  }
  return raw
    .map((v) => {
      if (typeof v === "number" && Number.isFinite(v)) return { at: v, f: 1 };
      if (v && typeof v === "object") {
        const at = Number(v.at != null ? v.at : v);
        const fRaw = v.f != null ? Number(v.f) : 1;
        const f = Number.isFinite(fRaw) ? (fRaw > 1 ? fRaw / 100 : fRaw) : 1;
        return { at, f: Math.min(1, Math.max(0.01, f)) };
      }
      return null;
    })
    .filter((v) => v && Number.isFinite(v.at) && v.at > 0)
    .sort((a, b) => b.at - a.at);
}

function compactViewsList(detailed) {
  return detailed
    .map(({ at, f }) => {
      if (!Number.isFinite(at) || at <= 0) return null;
      if (f >= 0.9999) return at;
      const pct = Math.round(f * 100);
      if (pct >= 100) return at;
      return { at, f: pct / 100 };
    })
    .filter(Boolean);
}

function viewAtOf(v) {
  if (typeof v === "number") return v;
  if (v && typeof v === "object") return Number(v.at);
  return NaN;
}

function stampItem(item, fallbackTs) {
  if (!item || typeof item !== "object") return item;
  if (item.updatedAt) return item;
  const base = Number(item.at) || fallbackTs || Date.now();
  return Object.assign({}, item, { updatedAt: new Date(base).toISOString() });
}

const SERIES_REMOVED_VIEWS_MAX = 20;

function normalizeSeriesRemovedViews(row) {
  if (!row || !Array.isArray(row.removedViews)) return [];
  return row.removedViews
    .map((entry) => {
      const at = Number(entry && entry.at);
      const t = Number(entry && entry.t);
      if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(t) || t <= 0) return null;
      return { at, t };
    })
    .filter(Boolean);
}

function trimSeriesRemovedViews(list) {
  return list
    .slice()
    .sort((a, b) => b.t - a.t)
    .slice(0, SERIES_REMOVED_VIEWS_MAX);
}

function mergeSeriesRemovedViews(localRow, remoteRow) {
  const map = new Map();
  normalizeSeriesRemovedViews(localRow).concat(normalizeSeriesRemovedViews(remoteRow)).forEach((entry) => {
    const prev = map.get(entry.at);
    if (!prev || entry.t > prev.t) map.set(entry.at, entry);
  });
  return trimSeriesRemovedViews([...map.values()]);
}

function seriesRowStillHasViewAt(row, at) {
  if (!row) return false;
  return parseViewsList(row).some((v) => v.at === at);
}

function seriesRemovedViewStillActive(at, removalT, localRow, remoteRow) {
  const revived = (row) => {
    if (!seriesRowStillHasViewAt(row, at)) return false;
    const rowT = tsOf(row.updatedAt) || tsOf(row.at) || 0;
    if (rowT <= removalT) return false;
    const rem = normalizeSeriesRemovedViews(row).find((entry) => entry.at === at);
    if (!rem) return true;
    return rem.t < removalT;
  };
  return revived(localRow) || revived(remoteRow);
}

function applySeriesRemovedViewsFilter(views, removedViews, localRow, remoteRow) {
  const remMap = new Map(removedViews.map((entry) => [entry.at, entry.t]));
  const kept = parseViewsList({ views }).filter((v) => {
    const removalT = remMap.get(v.at);
    if (removalT == null) return true;
    return seriesRemovedViewStillActive(v.at, removalT, localRow, remoteRow);
  });
  return compactViewsList(kept.sort((a, b) => b.at - a.at));
}

function mergeSeriesHistoryViews(localViews, remoteViews) {
  const detailed = parseViewsList({ views: localViews }).concat(parseViewsList({ views: remoteViews }));
  const byAt = new Map();
  detailed.forEach((v) => {
    if (!Number.isFinite(v.at) || v.at <= 0) return;
    const prev = byAt.get(v.at);
    if (!prev || v.f > prev.f) byAt.set(v.at, v);
  });
  return compactViewsList([...byAt.values()].sort((a, b) => b.at - a.at));
}

function mergeSeriesHistoryEntry(localRow, remoteRow) {
  if (!localRow) return remoteRow;
  if (!remoteRow) return localRow;
  const pick = newerWins(stampItem(localRow), stampItem(remoteRow));
  const other = pick === localRow ? remoteRow : localRow;
  const removedViews = mergeSeriesRemovedViews(localRow, remoteRow);
  const rawViews = mergeSeriesHistoryViews(pick.views, other.views);
  const views = applySeriesRemovedViewsFilter(rawViews, removedViews, localRow, remoteRow);
  const latestAt = views.length ? viewAtOf(views[0]) : Number(pick.at) || 0;
  const out = Object.assign({}, pick, {
    views,
    at: latestAt || pick.at,
    seriesTitle: pick.seriesTitle || other.seriesTitle,
    poster: pick.poster || other.poster,
    epTitle: pick.epTitle || other.epTitle,
    min: Number(pick.min) > 0 ? pick.min : other.min,
    seriesId: pick.seriesId || other.seriesId,
    s: pick.s != null ? pick.s : other.s,
    e: pick.e != null ? pick.e : other.e,
  });
  if (removedViews.length) out.removedViews = removedViews;
  else delete out.removedViews;
  return out;
}

export function mergeSeriesHistoryList(localArr, remoteArr) {
  const map = new Map();
  (Array.isArray(localArr) ? localArr : []).forEach((row) => {
    if (!row || row.id == null) return;
    map.set(String(row.id), row);
  });
  (Array.isArray(remoteArr) ? remoteArr : []).forEach((row) => {
    if (!row || row.id == null) return;
    const k = String(row.id);
    if (!map.has(k)) map.set(k, row);
    else map.set(k, mergeSeriesHistoryEntry(map.get(k), row));
  });
  return [...map.values()].filter((row) => row && !row.deleted);
}

export function mergeProfileBags(localBag, remoteBag) {
  const a = localBag || {};
  const b = remoteBag || {};
  const out = {};
  const listKeys = ["watchlist", "queue", "history", "tags", "videoWatchlist", "videoQueue", "videoHistory", "seriesWatchlist", "seriesHistory"];
  listKeys.forEach((k) => {
    if (k === "seriesHistory") out[k] = mergeSeriesHistoryList(a[k], b[k]);
    else out[k] = mergeArrayById(a[k], b[k], k === "tags" ? "tags" : "list");
  });
  out._tombstones = mergeTombstoneRows(a._tombstones, b._tombstones);
  const tombLookup = tombstoneLookup(out._tombstones);
  listKeys.forEach((k) => {
    const kind = SYNC_LIST_TOMBSTONE_KIND[k] || k;
    out[k] = applyListTombstones(out[k], kind, tombLookup);
    if (LIST_ORDER_BY_AT_KEYS.has(k)) out[k] = sortListRowsByAt(out[k]);
  });
  out.known = mergeKnownMaps(a.known, b.known);
  out.ratings = a.ratings || b.ratings || {};
  out.tagCovers = mergeArrayById(
    Array.isArray(a.tagCovers) ? a.tagCovers : [],
    Array.isArray(b.tagCovers) ? b.tagCovers : [],
    "tags",
  );
  const reserved = new Set(listKeys.concat(["_tombstones", "known", "ratings", "filmTags", "profileMeta", "tagCovers", "favorite", "watchSwipeHint", "zufallFilters"]));
  const extraKeys = new Set([...Object.keys(a), ...Object.keys(b)]);
  extraKeys.forEach((k) => {
    if (reserved.has(k)) return;
    out[k] = mergeArrayById(a[k], b[k], "list");
    const kind = SYNC_LIST_TOMBSTONE_KIND[k] || k;
    out[k] = applyListTombstones(out[k], kind, tombLookup);
    if (LIST_ORDER_BY_AT_KEYS.has(k)) out[k] = sortListRowsByAt(out[k]);
  });
  return out;
}

/** List row resolution: never drop missing metadata (placeholder until hydration). */
export function resolveListFilmId(id, findFilm) {
  const hit = findFilm(id);
  if (hit) return hit;
  const sid = String(id);
  const num = Number(sid.replace(/^t/i, ""));
  return {
    id: sid,
    tmdb: Number.isFinite(num) && num > 0 ? num : 0,
    title: "Lädt…",
    genre: "Film",
    minutes: 0,
    poster: "",
    color: "#1d4f91",
  };
}

export function filmsFromIdRows(rows, findFilm) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => row && row.id != null ? resolveListFilmId(row.id, findFilm) : null)
    .filter(Boolean);
}
