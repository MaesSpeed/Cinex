import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");

const REM_PX = 16;

function remToPx(rem) {
  return rem * REM_PX;
}

function parseFontSizePx(value) {
  const v = String(value).trim().toLowerCase();
  const rem = v.match(/^([\d.]+)rem$/);
  if (rem) return remToPx(Number(rem[1]));
  const px = v.match(/^([\d.]+)px$/);
  if (px) return Number(px[1]);
  return null;
}

/** Collect font-size declarations on input/textarea/select rules (coarse scan). */
function inputFontSizesUnder16(styles) {
  const hits = [];
  const blocks = styles.split(/\{/);
  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i];
    const selectorPart = blocks[i - 1];
    const selector = selectorPart.split("}").pop() || "";
    if (!/\b(input|textarea|select)\b/.test(selector)) continue;
    if (/\.login-field\b/.test(selector) || /\.seen-date-field\b/.test(selector)) continue;
    const fsMatch = block.match(/font-size:\s*([^;}\n]+)/);
    if (!fsMatch) continue;
    const px = parseFontSizePx(fsMatch[1]);
    if (px != null && px < 16) {
      hits.push({ selector: selector.trim().replace(/\s+/g, " ").slice(-120), px });
    }
  }
  return hits;
}

test("film cards and swipe-track allow pinch-zoom", () => {
  assert.match(css, /\.swipe-track\s*\{[^}]*touch-action:\s*pan-y pinch-zoom/s);
  assert.match(css, /\.film-row\s*\{[^}]*touch-action:\s*pan-y pinch-zoom/s);
});

test("mobile/coarse inputs use at least 16px font-size", () => {
  assert.match(css, /@media\s*\(max-width:\s*820px\)/);
  const mobileBlock = css.match(
    /@media\s*\(max-width:\s*820px\)[^}]*,\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?)\n\}/,
  );
  assert.ok(mobileBlock, "expected combined mobile/coarse media block");
  const body = mobileBlock[1];
  assert.match(body, /font-size:\s*16px/);
  assert.match(body, /\.seen-frac-custom-input/);
  assert.match(body, /\.video-field input/);
  assert.match(body, /\.video-search-bar input/);
});

test("known small mobile input rules are overridden in mobile block", () => {
  const under = inputFontSizesUnder16(css);
  const mobileStart = css.indexOf("@media (max-width: 820px)");
  const mobileCss = mobileStart >= 0 ? css.slice(mobileStart) : "";
  for (const { selector, px } of under) {
    const key = selector.includes("seen-frac-custom-input")
      ? ".seen-frac-custom-input"
      : selector.includes("video-search-bar")
        ? ".video-search-bar input"
        : selector.includes("video-field")
          ? ".video-field"
          : null;
    if (key) {
      assert.match(mobileCss, new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    assert.ok(
      px < 16,
      `baseline rule ${selector} is ${px}px and should be lifted on mobile (global 16px rule)`,
    );
  }
});