import assert from "node:assert/strict";
import test from "node:test";
import hygiene from "../search-hygiene.js";

const {
  SEARCH_MIN_QUERY_LEN,
  SEARCH_SHORT_SINGLE_WORD_MAX,
  SEARCH_TRANSIENT_HINT,
  remoteSearchCacheKey,
  remoteSearchPageCacheKey,
  remoteSearchAllowed,
  isShortSingleWordMovieQuery,
  movieSearchExtraPages,
  isTransientSearchError,
  isWorkerRateBlocked,
  shouldRetryTransientSearch,
  getSearchCacheEntry,
  putSearchCacheEntry,
  foldSearch,
  foldSearchMatch,
} = hygiene;

test("remoteSearchAllowed enforces minimum query length", () => {
  assert.equal(remoteSearchAllowed("z"), false);
  assert.equal(remoteSearchAllowed("  a "), false);
  assert.equal(remoteSearchAllowed("ab"), true);
  assert.equal(remoteSearchAllowed("Ziemlich"), true);
  assert.equal(SEARCH_MIN_QUERY_LEN, 2);
});

test("remoteSearchCacheKey folds case and whitespace but keeps umlauts", () => {
  const a = remoteSearchCacheKey("/search/movie", "Ziemlich Beste");
  const b = remoteSearchCacheKey("/search/movie", "  ziemlich   beste ");
  assert.equal(a, b);
  assert.match(a, /^\/search\/movie\|de-DE\|DE\|/);
  assert.notEqual(
    remoteSearchCacheKey("/search/movie", "Der König"),
    remoteSearchCacheKey("/search/movie", "Der Konig"),
  );
});

test("isTransientSearchError covers 429, budget and active backoff", () => {
  assert.equal(isTransientSearchError({ status: 429 }, 0, 1000), true);
  assert.equal(isTransientSearchError({ workerBudget: true, status: 429 }, 0, 1000), true);
  assert.equal(isTransientSearchError({ name: "AbortError" }, 0, 1000), true);
  assert.equal(isTransientSearchError({ status: 404 }, 0, 1000), false);
  assert.equal(isWorkerRateBlocked(5000, 1000), true);
  assert.equal(isTransientSearchError({ status: 503 }, 0, 1000), true);
});

test("shouldRetryTransientSearch allows one automatic retry", () => {
  assert.equal(shouldRetryTransientSearch(false), true);
  assert.equal(shouldRetryTransientSearch(true), false);
});

test("search result cache stores and returns entries", () => {
  const cache = new Map();
  const key = remoteSearchCacheKey("/search/tv", "dark");
  assert.equal(getSearchCacheEntry(cache, key), null);
  putSearchCacheEntry(cache, key, { results: [{ id: 1 }] }, 4, 60000);
  const hit = getSearchCacheEntry(cache, key);
  assert.deepEqual(hit.results, [{ id: 1 }]);
});

test("transient hint text is stable german copy", () => {
  assert.match(SEARCH_TRANSIENT_HINT, /überlastet/);
  assert.match(SEARCH_TRANSIENT_HINT, /aktualisiert/);
});

test("foldSearchMatch treats German digraphs like umlauts", () => {
  assert.equal(foldSearchMatch("Koenig"), foldSearchMatch("König"));
  assert.equal(foldSearchMatch("Loewen"), foldSearchMatch("Löwen"));
  assert.notEqual(foldSearchMatch("Koenig"), foldSearch("Konig"));
});

test("short single-word queries plan extra TMDB pages", () => {
  assert.equal(SEARCH_SHORT_SINGLE_WORD_MAX, 5);
  assert.equal(isShortSingleWordMovieQuery("Up"), true);
  assert.equal(isShortSingleWordMovieQuery("Das Boot"), false);
  assert.deepEqual(movieSearchExtraPages("Her", 20), [2, 3]);
  assert.deepEqual(movieSearchExtraPages("Inception", 20), []);
  assert.deepEqual(movieSearchExtraPages("Herr der Ringe", 15), [2]);
  assert.notEqual(
    remoteSearchPageCacheKey("/search/movie", "Up", 2),
    remoteSearchPageCacheKey("/search/movie", "Up", 1),
  );
});