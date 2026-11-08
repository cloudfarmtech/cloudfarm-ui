// Unreferenced-asset check for public/. A file under public/ that no tracked
// text file names is scaffold residue: it ships in the tree and in the image
// without anything using it.
//
// An asset counts as referenced when its path below public/ (`login-bg.webp`,
// `images/hero.png`) or its basename occurs in any other tracked text file.
// That is deliberately loose: a plain substring covers `src="/x.png"`, a CSS
// `url(...)`, an import specifier and a config entry alike. Files under
// public/ never count as sources, and neither does this script or its test,
// whose fixtures name assets on purpose.
//
// The check runs over whatever tree it is in: the assets are the tracked files
// under public/, the sources every other tracked text file.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const PUBLIC_PREFIX = "public/";

/**
 * @param {{ assets: string[]; sources: Map<string, string> }} input
 * @returns {string[]} the assets no source names, sorted
 */
export function findUnreferencedAssets({ assets, sources }) {
  const texts = [...sources.values()];
  return assets
    .filter((asset) => {
      const below = asset.startsWith(PUBLIC_PREFIX) ? asset.slice(PUBLIC_PREFIX.length) : asset;
      const needles = [below, path.posix.basename(asset)];
      return !texts.some((text) => needles.some((needle) => text.includes(needle)));
    })
    .sort();
}

const SELF = new Set(["scripts/lint-public-assets.mjs", "scripts/lint-public-assets.test.mjs"]);

function trackedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean)
    .filter((file) => existsSync(path.join(root, file)));
}

function main() {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const files = trackedFiles(root);
  const assets = files.filter((file) => file.startsWith(PUBLIC_PREFIX));
  const sources = new Map();
  for (const file of files) {
    if (file.startsWith(PUBLIC_PREFIX) || SELF.has(file)) continue;
    const buffer = readFileSync(path.join(root, file));
    if (buffer.includes(0)) continue;
    sources.set(file, buffer.toString("utf8"));
  }
  const unreferenced = findUnreferencedAssets({ assets, sources });
  if (unreferenced.length) {
    console.error(`lint:public-assets — ${unreferenced.length} file(s) under public/ are referenced nowhere:`);
    for (const asset of unreferenced) console.error(`  ${asset}`);
    process.exit(1);
  }
  console.log(`lint:public-assets — ${assets.length} asset(s), all referenced.`);
}

// Importing the module for its exports must not run the gate.
if (process.argv[1] && process.argv[1].endsWith("lint-public-assets.mjs")) {
  main();
}
