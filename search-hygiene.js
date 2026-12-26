// Remote search hygiene helpers (cache keys, min length, transient errors). Classic script + CJS.
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.CinexSearchHygiene = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var SEARCH_ONLINE_DEBOUNCE_MS = 250;
  var SEARCH_ENRICH_SETTLE_MS = 600;
  var SEARCH_MIN_QUERY_LEN = 2;
  var SEARCH_TRANSIENT_HINT = "Suche kurz überlastet – Ergebnisse werden gleich aktualisiert";
  var SEARCH_CACHE_MAX = 48;

  function foldSearch(value) {
    return String(value || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ß/g, "ss")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  }

  // Only case and whitespace are folded: umlauts and punctuation reach TMDB
  // verbatim, so "König" and "Konig" may return different results.
  function remoteSearchCacheKey(path, query, lang, region) {
    var q = String(query || "").trim().replace(/\s+/g, " ").toLowerCase();
    var p = String(path || "").replace(/\/+$/, "") || "/";
    return p + "|" + String(lang || "de-DE") + "|" + String(region || "DE") + "|" + q;
  }

  function remoteSearchAllowed(query, minLen) {
    var n = minLen != null ? minLen : SEARCH_MIN_QUERY_LEN;
    return foldSearch(query).replace(/\s+/g, "").length >= n;
  }

  function isWorkerRateBlocked(workerRateLimitUntil, now) {
    var t = now != null ? now : Date.now();
    return Number(workerRateLimitUntil) > t;
  }

  function isTransientSearchError(err, workerRateLimitUntil, now) {
    if (!err) return false;
    if (err.name === "AbortError") return true;
    if (err.workerBudget) return true;
    var status = err.status;
    if (status === 429) return true;
    if (status >= 500 && status < 600) return true;
    if (isWorkerRateBlocked(workerRateLimitUntil, now)) return true;
    var msg = String(err.message || "");
    if (msg === "rate-limited" || msg === "worker-budget") return true;
    return false;
  }

  function shouldRetryTransientSearch(alreadyRetried) {
    return !alreadyRetried;
  }

  function getSearchCacheEntry(cache, key) {
    if (!cache || typeof cache.get !== "function") return null;
    var hit = cache.get(key);
    if (!hit) return null;
    if (hit.expires && hit.expires < Date.now()) {
      cache.delete(key);
      return null;
    }
    return hit.data;
  }

  function putSearchCacheEntry(cache, key, data, maxSize, ttlMs) {
    if (!cache || typeof cache.set !== "function") return;
    var max = maxSize != null ? maxSize : SEARCH_CACHE_MAX;
    var ttl = ttlMs != null ? ttlMs : 5 * 60 * 1000;
    while (cache.size >= max) {
      var first = cache.keys().next().value;
      if (first === undefined) break;
      cache.delete(first);
    }
    cache.set(key, { data: data, expires: Date.now() + ttl });
  }

  return {
    SEARCH_ONLINE_DEBOUNCE_MS: SEARCH_ONLINE_DEBOUNCE_MS,
    SEARCH_ENRICH_SETTLE_MS: SEARCH_ENRICH_SETTLE_MS,
    SEARCH_MIN_QUERY_LEN: SEARCH_MIN_QUERY_LEN,
    SEARCH_TRANSIENT_HINT: SEARCH_TRANSIENT_HINT,
    SEARCH_CACHE_MAX: SEARCH_CACHE_MAX,
    foldSearch: foldSearch,
    remoteSearchCacheKey: remoteSearchCacheKey,
    remoteSearchAllowed: remoteSearchAllowed,
    isTransientSearchError: isTransientSearchError,
    isWorkerRateBlocked: isWorkerRateBlocked,
    shouldRetryTransientSearch: shouldRetryTransientSearch,
    getSearchCacheEntry: getSearchCacheEntry,
    putSearchCacheEntry: putSearchCacheEntry,
  };
});