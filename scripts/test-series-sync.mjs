import assert from "node:assert/strict";
import test from "node:test";
import { mergeProfileBags, mergeSeriesHistoryList } from "./sync-known-merge.mjs";

test("seriesHistory: merge keeps both episodes from two devices", () => {
  const local = [{
    id: "tv1396-s1e1",
    seriesId: "tv1396",
    s: 1,
    e: 1,
    seriesTitle: "Breaking Bad",
    at: 1000,
    views: [1000],
    updatedAt: new Date(1000).toISOString(),
  }];
  const remote = [{
    id: "tv1396-s1e2",
    seriesId: "tv1396",
    s: 1,
    e: 2,
    seriesTitle: "Breaking Bad",
    at: 2000,
    views: [2000],
    updatedAt: new Date(2000).toISOString(),
  }];
  const merged = mergeSeriesHistoryList(local, remote);
  assert.equal(merged.length, 2);
  assert.deepEqual(new Set(merged.map((r) => r.id)), new Set(["tv1396-s1e1", "tv1396-s1e2"]));
});

test("seriesHistory: merge unions views for same episode", () => {
  const local = [{
    id: "tv1396-s1e1",
    at: 3000,
    views: [3000],
    updatedAt: new Date(3000).toISOString(),
  }];
  const remote = [{
    id: "tv1396-s1e1",
    at: 1000,
    views: [1000, 2000],
    updatedAt: new Date(2000).toISOString(),
  }];
  const merged = mergeSeriesHistoryList(local, remote);
  assert.equal(merged.length, 1);
  const views = merged[0].views;
  assert.equal(views.length, 3);
  assert.equal(views[0], 3000);
});

test("seriesHistory: tombstone stays deleted after mergeProfileBags", () => {
  const now = Date.now();
  const tomb = {
    id: "tv1-s1e1",
    kind: "seriesHistory",
    deleted: true,
    updatedAt: new Date(now).toISOString(),
  };
  const local = {
    seriesHistory: [],
    _tombstones: [tomb],
  };
  const remote = {
    seriesHistory: [{
      id: "tv1-s1e1",
      at: now - 86400000,
      views: [now - 86400000],
      updatedAt: new Date(now - 86400000).toISOString(),
    }],
    _tombstones: [],
  };
  const merged = mergeProfileBags(local, remote);
  assert.equal(merged.seriesHistory.length, 0);
});

test("seriesHistory: unknown profile keys still pass through", () => {
  const merged = mergeProfileBags(
    { futureBagKey: [{ id: "x", at: 1 }], seriesHistory: [] },
    { futureBagKey: [{ id: "y", at: 2 }], seriesHistory: [] },
  );
  assert.equal(merged.futureBagKey.length, 2);
});

test("seriesHistory: listed in mergeProfileBags list keys", () => {
  const merged = mergeProfileBags(
    { seriesHistory: [{ id: "tv1-s1e1", at: 1, views: [1], updatedAt: new Date(1).toISOString() }] },
    { seriesHistory: [{ id: "tv1-s1e2", at: 2, views: [2], updatedAt: new Date(2).toISOString() }] },
  );
  assert.equal(merged.seriesHistory.length, 2);
});

function viewAt(v) {
  return typeof v === "number" ? v : v.at;
}

test("seriesHistory: date edit + merge drops stale cloud views", () => {
  const oldAt = 1_700_000_000_000;
  const newAt = oldAt - 86400000;
  const tEdit = oldAt + 60_000;
  const local = [{
    id: "tv1-s1e3",
    at: newAt,
    views: [newAt],
    removedViews: [{ at: oldAt, t: tEdit }],
    updatedAt: new Date(tEdit).toISOString(),
  }];
  const remote = [{
    id: "tv1-s1e3",
    at: oldAt,
    views: [oldAt],
    updatedAt: new Date(oldAt).toISOString(),
  }];
  const merged = mergeSeriesHistoryList(local, remote);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].views.length, 1);
  assert.equal(viewAt(merged[0].views[0]), newAt);
});

test("seriesHistory: repeated date edits keep single sighting after merge", () => {
  const a = 1_700_000_000_000;
  const b = a - 86400000;
  const c = b - 86400000;
  const t2 = a + 120_000;
  const local = [{
    id: "tv1-s1e1",
    at: c,
    views: [c],
    removedViews: [{ at: a, t: a + 30_000 }, { at: b, t: t2 }],
    updatedAt: new Date(t2).toISOString(),
  }];
  const remote = [{
    id: "tv1-s1e1",
    at: a,
    views: [a, b],
    updatedAt: new Date(a).toISOString(),
  }];
  const merged = mergeSeriesHistoryList(local, remote);
  assert.equal(merged[0].views.length, 1);
  assert.equal(viewAt(merged[0].views[0]), c);
});

test("seriesHistory: undo remove + merge keeps removal", () => {
  const t1 = 1_000;
  const t2 = 2_000;
  const tRemove = 3_000;
  const local = [{
    id: "tv1-s1e1",
    at: t2,
    views: [t2],
    removedViews: [{ at: t1, t: tRemove }],
    updatedAt: new Date(tRemove).toISOString(),
  }];
  const remote = [{
    id: "tv1-s1e1",
    at: t1,
    views: [t1, t2],
    updatedAt: new Date(t2).toISOString(),
  }];
  const merged = mergeSeriesHistoryList(local, remote);
  assert.equal(merged[0].views.length, 1);
  assert.equal(viewAt(merged[0].views[0]), t2);
});

test("seriesHistory: two real views on two devices stay after merge", () => {
  const t1 = 10_000;
  const t2 = 20_000;
  const merged = mergeSeriesHistoryList(
    [{ id: "tv1-s1e1", at: t1, views: [t1], updatedAt: new Date(t1).toISOString() }],
    [{ id: "tv1-s1e1", at: t2, views: [t2], updatedAt: new Date(t2).toISOString() }],
  );
  assert.equal(merged[0].views.length, 2);
  assert.deepEqual(merged[0].views.map(viewAt).sort((x, y) => y - x), [t2, t1]);
});

test("seriesHistory: merge is symmetric and idempotent", () => {
  const local = [{
    id: "tv1-s1e9",
    at: 5000,
    views: [5000],
    removedViews: [{ at: 9000, t: 10_000 }],
    updatedAt: new Date(10_000).toISOString(),
  }];
  const remote = [{
    id: "tv1-s1e9",
    at: 9000,
    views: [9000, 8000],
    updatedAt: new Date(9000).toISOString(),
  }];
  const ab = mergeSeriesHistoryList(local, remote);
  const ba = mergeSeriesHistoryList(remote, local);
  assert.deepEqual(ab, ba);
  const abAgain = mergeSeriesHistoryList(ab, remote);
  assert.deepEqual(ab, abAgain);
});

test("seriesHistory: mergeProfileBags applies removedViews filter", () => {
  const oldAt = 1_111;
  const newAt = 2_222;
  const tEdit = 9_999;
  const merged = mergeProfileBags(
    {
      seriesHistory: [{
        id: "tv9-s1e1",
        at: newAt,
        views: [newAt],
        removedViews: [{ at: oldAt, t: tEdit }],
        updatedAt: new Date(tEdit).toISOString(),
      }],
      _tombstones: [],
    },
    {
      seriesHistory: [{
        id: "tv9-s1e1",
        at: oldAt,
        views: [oldAt],
        updatedAt: new Date(oldAt).toISOString(),
      }],
      _tombstones: [],
    },
  );
  assert.equal(merged.seriesHistory.length, 1);
  assert.equal(merged.seriesHistory[0].views.length, 1);
  assert.equal(viewAt(merged.seriesHistory[0].views[0]), newAt);
});