#!/usr/bin/env node
// Raw-px ratchet for CSS modules. Scope: this reads src/**/*.module.css only
// — an inline style={{ fontSize: ... }} in a .tsx file is invisible to it,
// and so is non-module CSS: src/components/ui/sonner-theme.css alone carries
// 17 raw px that nothing here guards.
// CONTRIBUTING.md, "Icons and tokens" bans new colour, size and spacing
// literals. eslint cannot lint CSS, so this ratchet is what enforces the rule
// for raw px.
//
// Per-file counts, not line numbers, so moving a rule around a file causes no
// churn. Hairlines 0/1/2px stay legit — those are geometry, not a scale step
// — except inside calc(), where a 1px/2px operand of * or / is a real
// magnitude, not a hairline, and is counted. CSS comments never count: they
// do not nest, so a plain non-greedy strip is correct.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const PX = /\b(\d*\.?\d+)px\b/g;
const LEGIT = new Set(["0", "1", "2"]);

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Balanced-paren bodies of every calc(...) in src. calc() can nest parens
 * for grouping, so this walks depth rather than regexing it. */
function calcBlocks(src) {
  const blocks = [];
  const re = /calc\(/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
      i++;
    }
    blocks.push(src.slice(start, i - 1));
  }
  return blocks;
}

/** Within a calc() body, a 0/1/2px operand of * or / is a real magnitude
 * (e.g. `calc(1px * 16)`), not a hairline — count it. */
function calcMultiplicativeHairlines(block) {
  let n = 0;
  for (const m of block.matchAll(PX)) {
    if (!LEGIT.has(m[1])) continue;
    const before = block.slice(0, m.index).trimEnd();
    const after = block.slice(m.index + m[0].length).trimStart();
    if (before.endsWith("*") || before.endsWith("/") || after.startsWith("*") || after.startsWith("/")) n++;
  }
  return n;
}

/** Count non-hairline raw px in one CSS source. */
export function countPx(src) {
  const clean = stripComments(src);
  let n = 0;
  for (const m of clean.matchAll(PX)) if (!LEGIT.has(m[1])) n++;
  for (const block of calcBlocks(clean)) n += calcMultiplicativeHairlines(block);
  return n;
}

/**
 * Decide whether --write-baseline may proceed. Only a file already frozen in
 * `baseline` can regress it; a file new to `counts` (never frozen before) or
 * one that dropped out of `counts` entirely is never a regression here — a
 * lower re-freeze must not need --force to land.
 */
export function planWriteBaseline(counts, baseline, force) {
  const increased = [];
  for (const [f, base] of Object.entries(baseline)) {
    const c = counts[f] ?? 0;
    if (c > base) increased.push({ file: f, count: c, base });
  }
  if (increased.length && !force) return { refused: true, increased };
  return { refused: false };
}

function repoRoot() {
  return execSync("git rev-parse --show-toplevel", { encoding: "utf8" }).trim();
}

function currentCounts(root) {
  const files = execSync('git ls-files "src/**/*.module.css"', { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const counts = {};
  for (const f of files) {
    const c = countPx(readFileSync(`${root}/${f}`, "utf8"));
    if (c > 0) counts[f] = c;
  }
  return counts;
}

// Importing the module for its exports must not run the gate.
if (process.argv[1] && process.argv[1].endsWith("lint-tokens-css.mjs")) {
  const root = repoRoot();
  const BASELINE_PATH = `${root}/scripts/tokens-css-baseline.json`;
  const counts = currentCounts(root);
  const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, "utf8")) : {};

  if (process.argv.includes("--write-baseline")) {
    const force = process.argv.includes("--force");
    const plan = planWriteBaseline(counts, baseline, force);
    if (plan.refused) {
      console.error(`lint:tokens-css --write-baseline refused — ${plan.increased.length} file(s) rose above the frozen baseline:`);
      for (const { file, count, base } of plan.increased) {
        console.error(`  ${file} :: ${count} raw px (baseline ${base})`);
      }
      console.error("Pass --force to accept this as the new baseline.");
      process.exit(1);
    }
    const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(BASELINE_PATH, JSON.stringify(sorted, null, 2) + "\n");
    const total = Object.values(sorted).reduce((a, b) => a + b, 0);
    console.log(`baseline written: ${total} frozen px across ${Object.keys(sorted).length} file(s)`);
    process.exit(0);
  }

  const regressions = [];
  for (const [f, c] of Object.entries(counts)) {
    const base = baseline[f] ?? 0;
    if (c > base) regressions.push(`${f} :: ${c} raw px (baseline ${base}) — use --space-* / --fs-* tokens`);
  }
  if (regressions.length) {
    console.error(`lint:tokens-css — ${regressions.length} file(s) gained raw px:`);
    for (const r of regressions) console.error("  " + r);
    process.exit(1);
  }
  const dropped = Object.keys(baseline).filter((f) => (counts[f] ?? 0) < baseline[f]);
  if (dropped.length) {
    console.log(`note: ${dropped.length} file(s) dropped px — re-freeze with: pnpm lint:tokens-css --write-baseline`);
  }
  const total = Object.values(baseline).reduce((a, b) => a + b, 0);
  console.log(`lint:tokens-css OK (${total} frozen in baseline)`);
}
