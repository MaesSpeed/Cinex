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