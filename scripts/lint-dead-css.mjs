#!/usr/bin/env node
// Dead-class ratchet for CSS modules. Scope: this reads src/**/*.module.css
// and src/**/*.{ts,tsx} only — a class referenced from a non-module CSS file
// or from outside src is invisible to it, same boundary as lint-tokens-css.mjs.
//
// A naive "grep the class name across the repo" check for unreachable
// CSS-module classes is wrong in three specific ways, which this script avoids:
//
// 1. Alias-scoped, not tree-wide. A class is only "live" if it is referenced
//    as `<alias>.<class>` or `<alias>["<class>"]` inside a file that actually
//    imports that exact module (`import <alias> from ".../M.module.css"`).
//    Some class names double as unrelated local JS variables elsewhere, and
//    some class names are reused verbatim across unrelated modules — a bare
//    grep treats either as "live" for the wrong reason.
// 2. Comments are stripped before scanning .ts/.tsx source, so a comment
//    that happens to mention a class name never counts as a use.
// 3. `composes:` cascades are resolved to a fixed point: a class is also
//    live if some *live* class composes it (locally, or `from` another
//    module — `from global` is untracked and skipped). This can chain
//    (A composes B composes C), so liveness is propagated until a full pass
//    marks nothing new, not just one hop.
//
// Class extraction is a lightweight brace-depth walk, not a real CSS parser:
// it recurses into @-rule bodies (so classes under @media still count) and,
// for each rule's selector, splits on top-level commas and takes the class
// at the head of each part (`.foo:hover` -> foo, `.foo .bar` -> foo only,
// `.foo, .bar:focus` -> both foo and bar). Compound/descendant classes past
// the first token, and non-class-led selectors, are invisible to it — an
// accepted gap, same spirit as lint-tokens-css.mjs's comment-stripping.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

function stripCssComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Strip // and /* *\/ comments from JS/TS source, without touching
 * "//"-looking content inside string/template literals. Comments are
 * replaced with a single space (not removed outright) so tokens either side
 * of a stripped block never accidentally fuse. */
export function stripJsComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === "/" && c2 === "/") {
      while (i < n && src[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (c === "/" && c2 === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += c;
      i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += src[i];
        i++;
      }
      if (i < n) {
        out += src[i];
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Walk brace depth to split CSS into { selector, body } rules, recursing
 * into @-rule bodies (@media, @supports, ...) so their nested rules are
 * still found. A bare @-rule with no block (e.g. `@import ...;`) has no `{`
 * and is simply never matched. */
export function extractRules(css) {
  const rules = [];
  let i = 0;
  const n = css.length;
  while (i < n) {
    const openIdx = css.indexOf("{", i);
    if (openIdx === -1) break;
    const prelude = css.slice(i, openIdx).trim();
    let depth = 1;
    let j = openIdx + 1;
    while (j < n && depth > 0) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    const body = css.slice(openIdx + 1, j - 1);
    if (prelude.startsWith("@")) {
      rules.push(...extractRules(body));
    } else if (prelude) {
      rules.push({ selector: prelude, body });
    }
    i = j;
  }
  return rules;
}

const CLASS_HEAD = /^\.([a-zA-Z_-][\w-]*)/;

/**
 * Parse one CSS module's source into its declared classes and its
 * `composes:` edges. An edge's `from` is null (same file), "global"
 * (untracked, skipped by callers), or the raw path text after `from`.
 */
export function parseCssModule(src) {
  const rules = extractRules(stripCssComments(src));
  const classes = new Set();
  const composes = [];
  for (const rule of rules) {
    const ruleClasses = [];
    for (const part of rule.selector.split(",")) {
      const m = CLASS_HEAD.exec(part.trim());
      if (m) {
        classes.add(m[1]);
        ruleClasses.push(m[1]);
      }
    }
    if (ruleClasses.length === 0) continue;
    for (const cm of rule.body.matchAll(/composes:\s*([^;]+);/g)) {
      const value = cm[1].trim();
      const [namesPart, ...rest] = value.split(/\bfrom\b/);
      const names = namesPart.trim().split(/[\s,]+/).filter(Boolean);
      let from = null;
      if (rest.length) {
        const target = rest.join("from").trim();
        from = target === "global" ? "global" : target.replace(/^["']|["']$/g, "");
      }
      for (const cls of ruleClasses) {
        for (const name of names) composes.push({ cls, name, from });
      }
    }
  }
  return { classes, composes };
}

const CSS_IMPORT_RE = /import\s+(?:\*\s+as\s+)?(\w+)\s+from\s+["']([^"']+\.module\.css)["']/g;

/** Find `import <alias> from ".../M.module.css"` statements in
 * comment-stripped source. */
export function findCssImports(strippedSrc) {
  return [...strippedSrc.matchAll(CSS_IMPORT_RE)].map((m) => ({ alias: m[1], specifier: m[2] }));
}

/** Find `<alias>.<class>` / `<alias>?.<class>` / `<alias>["<class>"]` uses
 * of one import alias in comment-stripped source. */
export function findAliasClassUsages(strippedSrc, alias) {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const used = new Set();
  for (const m of strippedSrc.matchAll(new RegExp(`\\b${escaped}\\??\\.([A-Za-z_$][\\w$]*)`, "g"))) used.add(m[1]);
  for (const m of strippedSrc.matchAll(new RegExp(`\\b${escaped}\\s*\\[\\s*["'\`]([^"'\`]+)["'\`]\\s*\\]`, "g")))
    used.add(m[1]);
  return used;
}

/** Resolve an import/composes-from specifier written in `fromFile` to a
 * repo-root-relative posix path. The `@/` alias maps to the `src/` directory;
 * `./x`/`../x` resolve against fromFile's directory. Anything else (a bare
 * specifier) is unresolvable and returns null. */
export function resolveCssImportPath(specifier, fromFile) {
  if (specifier.startsWith("@/")) return path.posix.normalize(`src/${specifier.slice(2)}`);
  if (specifier.startsWith(".")) {
    const dir = path.posix.dirname(fromFile);
    return path.posix.normalize(path.posix.join(dir, specifier));
  }
  return null;
}

/**
 * Compute dead (unreachable) classes across a set of CSS modules given the
 * .ts/.tsx sources that may import them. Pure over in-memory maps so it can
 * be unit-tested without touching the filesystem.
 *
 * @param {Map<string,string>} cssSources file path -> CSS source
 * @param {Map<string,string>} jsSources file path -> TS/TSX source
 */
export function computeDeadClasses({ cssSources, jsSources }) {
  const classesByFile = new Map();
  const composesByFile = new Map();
  for (const [file, src] of cssSources) {
    const { classes, composes } = parseCssModule(src);
    classesByFile.set(file, classes);
    composesByFile.set(file, composes);
  }

  const key = (file, cls) => `${file} ${cls}`;
  const live = new Set();

  for (const [jsFile, src] of jsSources) {
    const stripped = stripJsComments(src);
    for (const { alias, specifier } of findCssImports(stripped)) {
      const resolved = resolveCssImportPath(specifier, jsFile);
      const classes = resolved && classesByFile.get(resolved);
      if (!classes) continue;
      for (const cls of findAliasClassUsages(stripped, alias)) {
        if (classes.has(cls)) live.add(key(resolved, cls));
      }
    }
  }

  // Fixed point over composes edges: a live class makes whatever it
  // composes live too, and that can chain through several classes.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [file, edges] of composesByFile) {
      for (const { cls, name, from } of edges) {
        if (from === "global") continue;
        if (!live.has(key(file, cls))) continue;
        const targetFile = from ? resolveCssImportPath(from, file) : file;
        const targetClasses = targetFile && classesByFile.get(targetFile);
        if (!targetClasses || !targetClasses.has(name)) continue;
        const targetKey = key(targetFile, name);
        if (!live.has(targetKey)) {
          live.add(targetKey);
          changed = true;
        }
      }
    }
  }

  const deadByFile = new Map();
  for (const [file, classes] of classesByFile) {
    const dead = [...classes].filter((c) => !live.has(key(file, c))).sort();
    if (dead.length) deadByFile.set(file, dead);
  }
  return { deadByFile, classesByFile, live };
}

/**
 * Decide whether --write-baseline may proceed. Only a file already frozen in
 * `baseline` can regress it; a file new to `counts` (never frozen before) or
 * one that dropped out of `counts` entirely is never a regression here.
 * Mirrors lint-tokens-css.mjs's planWriteBaseline.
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

function listFiles(root, pattern) {
  return execSync(`git ls-files "${pattern}"`, { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

function currentDeadByFile(root) {
  // `git ls-files` reads the INDEX, not the working tree — a file deleted but
  // not yet staged (`git rm` followed by `git reset`, or a plain `rm`) still
  // lists here even though it no longer exists on disk. Filter those out
  // rather than crash: an unstaged deletion carries zero dead classes, same
  // as a file git has never heard of.
  const cssFiles = listFiles(root, "src/**/*.module.css").filter((f) => existsSync(`${root}/${f}`));
  const jsFiles = [...listFiles(root, "src/**/*.ts"), ...listFiles(root, "src/**/*.tsx")].filter((f) =>
    existsSync(`${root}/${f}`),
  );
  const cssSources = new Map(cssFiles.map((f) => [f, readFileSync(`${root}/${f}`, "utf8")]));
  const jsSources = new Map(jsFiles.map((f) => [f, readFileSync(`${root}/${f}`, "utf8")]));
  return computeDeadClasses({ cssSources, jsSources }).deadByFile;
}

// Importing the module for its exports must not run the gate.
if (process.argv[1] && process.argv[1].endsWith("lint-dead-css.mjs")) {
  const root = repoRoot();
  const BASELINE_PATH = `${root}/scripts/dead-css-baseline.json`;
  const deadByFile = currentDeadByFile(root);
  const counts = {};
  for (const [file, classes] of deadByFile) counts[file] = classes.length;
  const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, "utf8")) : {};

  if (process.argv.includes("--write-baseline")) {
    const force = process.argv.includes("--force");
    const plan = planWriteBaseline(counts, baseline, force);
    if (plan.refused) {
      console.error(`lint:dead-css --write-baseline refused — ${plan.increased.length} file(s) rose above the frozen baseline:`);
      for (const { file, count, base } of plan.increased) {
        console.error(`  ${file} :: ${count} dead classes (baseline ${base})`);
      }
      console.error("Pass --force to accept this as the new baseline.");
      process.exit(1);
    }
    const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(BASELINE_PATH, JSON.stringify(sorted, null, 2) + "\n");
    const total = Object.values(sorted).reduce((a, b) => a + b, 0);
    console.log(`baseline written: ${total} frozen dead classes across ${Object.keys(sorted).length} file(s)`);
    process.exit(0);
  }

  const regressions = [];
  for (const [f, c] of Object.entries(counts)) {
    const base = baseline[f] ?? 0;
    if (c > base) regressions.push({ file: f, count: c, base, classes: deadByFile.get(f) });
  }
  if (regressions.length) {
    console.error(`lint:dead-css — ${regressions.length} file(s) gained dead classes:`);
    for (const r of regressions) {
      console.error(`  ${r.file} :: ${r.count} dead (baseline ${r.base}) -> ${r.classes.join(", ")}`);
    }
    process.exit(1);
  }
  const dropped = Object.keys(baseline).filter((f) => (counts[f] ?? 0) < baseline[f]);
  if (dropped.length) {
    console.log(`note: ${dropped.length} file(s) dropped dead classes — re-freeze with: pnpm lint:dead-css --write-baseline`);
  }
  const total = Object.values(baseline).reduce((a, b) => a + b, 0);
  console.log(`lint:dead-css OK (${total} frozen dead classes in baseline)`);
}
