import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "app.js"), "utf8");

function extractFn(name) {
  const re = new RegExp(`function ${name}\\([^)]*\\)\\s*\\{`, "m");
  const m = src.match(re);
  if (!m) throw new Error(`missing ${name}`);
  const start = m.index;
  let depth = 0;
  let started = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") {
      depth += 1;
      started = true;
    } else if (ch === "}") {
      depth -= 1;
      if (started && depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed ${name}`);
}

const { dateInputValueFromTs, tsFromDateInput } = new Function(`
  ${extractFn("dateInputValueFromTs")}
  ${extractFn("tsFromDateInput")}
  return { dateInputValueFromTs, tsFromDateInput };
`)();

function localNoonTs(y, m, d) {
  return new Date(y, m, d, 12, 0, 0, 0).getTime();
}

test("today before local noon uses now instead of 12:00", () => {
  const fixedNow = localNoonTs(2026, 5, 26) - 3 * 60 * 60 * 1000;
  const realNow = Date.now;
  Date.now = () => fixedNow;
  try {
    const todayVal = dateInputValueFromTs(fixedNow);
    const ts = tsFromDateInput(todayVal, NaN);
    assert.ok(Number.isFinite(ts));
    assert.ok(ts <= fixedNow);
    assert.equal(dateInputValueFromTs(ts), todayVal);
    assert.notEqual(ts, localNoonTs(2026, 5, 26));
  } finally {
    Date.now = realNow;
  }
});

test("yesterday uses 12:00 local on that day", () => {
  const now = Date.now();
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yVal = dateInputValueFromTs(y.getTime());
  const ts = tsFromDateInput(yVal, NaN);
  const noon = localNoonTs(y.getFullYear(), y.getMonth(), y.getDate());
  assert.equal(ts, noon);
});

test("same-day fallback keeps original time from fallbackTs", () => {
  const fixedNow = localNoonTs(2026, 5, 26) - 3 * 60 * 60 * 1000;
  const morning = localNoonTs(2026, 5, 26) - 5 * 60 * 60 * 1000;
  const realNow = Date.now;
  Date.now = () => fixedNow;
  try {
    const todayVal = dateInputValueFromTs(fixedNow);
    const ts = tsFromDateInput(todayVal, morning);
    assert.equal(ts, morning);
  } finally {
    Date.now = realNow;
  }
});