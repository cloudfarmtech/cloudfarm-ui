import { describe, it, expect } from "vitest";
import {
  stripJsComments,
  parseCssModule,
  findCssImports,
  findAliasClassUsages,
  resolveCssImportPath,
  computeDeadClasses,
  planWriteBaseline,
} from "./lint-dead-css.mjs";

describe("stripJsComments", () => {
  it("blanks a line comment but keeps surrounding code", () => {
    expect(stripJsComments("const a = 1; // styles.ghost\nconst b = 2;")).not.toContain("ghost");
  });

  it("blanks a block comment without fusing the tokens either side of it", () => {
    expect(stripJsComments("foo/* mid */bar")).not.toMatch(/foobar/);
  });

  it("does not touch a string that merely looks like a comment", () => {
    expect(stripJsComments('const url = "http://example.com";')).toContain("http://example.com");
  });

  it("does not treat // inside a string as a comment starting there", () => {
    const src = 'const x = "a // b"; const y = styles.real;';
    expect(stripJsComments(src)).toContain("a // b");
  });
});

describe("parseCssModule", () => {
  it("extracts a simple class", () => {
    const { classes } = parseCssModule(".foo { color: red; }");
    expect(classes.has("foo")).toBe(true);
  });

  it("extracts both sides of a comma selector, ignoring the pseudo suffix", () => {
    const { classes } = parseCssModule(".copyBtnCopied,\n.copyBtnCopied:hover {\n  color: red;\n}\n.other:focus { color: blue; }");
    expect(classes.has("copyBtnCopied")).toBe(true);
    expect(classes.has("other")).toBe(true);
  });

  it("finds a class nested inside @media", () => {
    const { classes } = parseCssModule("@media (min-width: 600px) {\n  .responsive { display: flex; }\n}");
    expect(classes.has("responsive")).toBe(true);
  });

  it("ignores a class name mentioned only in a CSS comment", () => {
    const { classes } = parseCssModule("/* .ghost is used elsewhere */\n.real { color: red; }");
    expect(classes.has("ghost")).toBe(false);
    expect(classes.has("real")).toBe(true);
  });

  it("records a local composes edge", () => {
    const { composes } = parseCssModule(".leaf { color: green; }\n.mid { composes: leaf; }");
    expect(composes).toContainEqual({ cls: "mid", name: "leaf", from: null });
  });

  it("records a cross-file composes edge and strips the quotes", () => {
    const { composes } = parseCssModule('.skel { composes: skel from "../ui/skeleton.module.css"; }');
    expect(composes).toContainEqual({ cls: "skel", name: "skel", from: "../ui/skeleton.module.css" });
  });

  it("tags a `from global` composes edge as global", () => {
    const { composes } = parseCssModule(".x { composes: y from global; }");
    expect(composes).toContainEqual({ cls: "x", name: "y", from: "global" });
  });
});

describe("findCssImports / findAliasClassUsages", () => {
  it("finds a default-aliased module import", () => {
    expect(findCssImports('import styles from "./foo.module.css";')).toEqual([
      { alias: "styles", specifier: "./foo.module.css" },
    ]);
  });

  it("finds dot and bracket usage under the given alias only", () => {
    const src = 'styles.foo; styles["bar"]; other.foo;';
    const used = findAliasClassUsages(src, "styles");
    expect(used.has("foo")).toBe(true);
    expect(used.has("bar")).toBe(true);
    expect(used.size).toBe(2);
  });
});

describe("resolveCssImportPath", () => {
  it("resolves a relative specifier against the importing file's directory", () => {
    expect(resolveCssImportPath("./foo.module.css", "web/page.tsx")).toBe("web/foo.module.css");
  });

  it("resolves a parent-relative specifier", () => {
    expect(resolveCssImportPath("../shared.module.css", "web/sub/page.tsx")).toBe("web/shared.module.css");
  });

  it("resolves an @/ alias against src/", () => {
    // `srcDir` is the directory the `@/` alias maps to.
    const srcDir = "src";
    expect(resolveCssImportPath("@/components/ui/foo.module.css", "web/page.tsx")).toBe(
      `${srcDir}/components/ui/foo.module.css`,
    );
  });

  it("cannot resolve a bare specifier", () => {
    expect(resolveCssImportPath("some-package/foo.module.css", "web/page.tsx")).toBe(null);
  });
});

describe("computeDeadClasses — the three correctness rules", () => {
  it("rule 1: does not treat a same-named local JS variable in a NON-importing file as a use", () => {
    // "other.tsx" never imports a.module.css, but happens to have a local
    // variable called tagCap — a bare tree-wide grep for "tagCap" would call
    // this live. It must not.
    const cssSources = new Map([["app/a.module.css", ".tagCap { color: red; }"]]);
    const jsSources = new Map([
      ["app/other.tsx", "const tagCap = getStyle();\nexport const len = tagCap.length;"],
    ]);
    const { deadByFile } = computeDeadClasses({ cssSources, jsSources });
    expect(deadByFile.get("app/a.module.css")).toEqual(["tagCap"]);
  });

  it("rule 1: a class real in one module is not kept alive by an unrelated module reusing its name", () => {
    const cssSources = new Map([
      ["app/a.module.css", ".col3 { width: 3ch; }"],
      ["app/b.module.css", ".col3 { width: 5ch; }"],
    ]);
    const jsSources = new Map([
      // Only b's alias is used; a's identically-named class is never touched.
      ["app/consumer.tsx", 'import bStyles from "./b.module.css";\nexport const x = bStyles.col3;'],
    ]);
    const { deadByFile } = computeDeadClasses({ cssSources, jsSources });
    expect(deadByFile.get("app/a.module.css")).toEqual(["col3"]);
    expect(deadByFile.has("app/b.module.css")).toBe(false);
  });

  it("rule 2: a class mentioned only in a comment stays dead", () => {
    const cssSources = new Map([["app/b.module.css", ".ghost { color: blue; }\n.real { color: red; }"]]);
    const jsSources = new Map([
      [
        "app/consumer2.tsx",
        'import styles from "./b.module.css";\n// styles.ghost is used elsewhere\nexport const x = styles.real;',
      ],
    ]);
    const { deadByFile } = computeDeadClasses({ cssSources, jsSources });
    expect(deadByFile.get("app/b.module.css")).toEqual(["ghost"]);
  });

  it("rule 3: composes liveness propagates through a multi-hop chain to a fixed point", () => {
    const cssSources = new Map([
      ["app/c.module.css", ".leaf { color: green; }\n.mid { composes: leaf; }\n.top { composes: mid; }"],
    ]);
    const jsSources = new Map([
      ["app/consumer3.tsx", 'import styles from "./c.module.css";\nexport const y = styles.top;'],
    ]);
    const { deadByFile } = computeDeadClasses({ cssSources, jsSources });
    expect(deadByFile.has("app/c.module.css")).toBe(false);
  });

  it("rule 3: a composed-from-a-dead-composer class stays dead (no backward propagation)", () => {
    const cssSources = new Map([["app/d.module.css", ".dead1 { color: red; }\n.dead2 { composes: dead1; }"]]);
    const jsSources = new Map([["app/consumer4.tsx", 'import styles from "./d.module.css";\nexport const z = 1;']]);
    const { deadByFile } = computeDeadClasses({ cssSources, jsSources });
    expect(deadByFile.get("app/d.module.css")).toEqual(["dead1", "dead2"]);
  });

  it("rule 3: composes across files resolves the target module", () => {
    const cssSources = new Map([
      ["app/ui/skeleton.module.css", ".skel { animation: pulse 1s; }"],
      ["app/detail.module.css", '.skelRow { composes: skel from "./ui/skeleton.module.css"; }'],
    ]);
    const jsSources = new Map([
      ["app/consumer5.tsx", 'import styles from "./detail.module.css";\nexport const y = styles.skelRow;'],
    ]);
    const { deadByFile } = computeDeadClasses({ cssSources, jsSources });
    expect(deadByFile.has("app/ui/skeleton.module.css")).toBe(false);
    expect(deadByFile.has("app/detail.module.css")).toBe(false);
  });

  it("a `from global` composes edge does not propagate (the global class is untracked)", () => {
    const cssSources = new Map([["app/e.module.css", ".x { composes: y from global; }"]]);
    const jsSources = new Map([["app/consumer6.tsx", 'import styles from "./e.module.css";\nexport const y = styles.x;']]);
    const { deadByFile } = computeDeadClasses({ cssSources, jsSources });
    // "x" itself is used directly, so it's live; there is simply no local "y" to track.
    expect(deadByFile.has("app/e.module.css")).toBe(false);
  });
});

describe("planWriteBaseline", () => {
  it("refuses when a baselined file's dead count rises, and names it", () => {
    const plan = planWriteBaseline({ "a.module.css": 5 }, { "a.module.css": 3 }, false);
    expect(plan.refused).toBe(true);
    expect(plan.increased).toEqual([{ file: "a.module.css", count: 5, base: 3 }]);
  });

  it("accepts a rise when --force is set", () => {
    expect(planWriteBaseline({ "a.module.css": 5 }, { "a.module.css": 3 }, true).refused).toBe(false);
  });

  it("allows a lower count on an already-frozen file without --force", () => {
    expect(planWriteBaseline({ "a.module.css": 1 }, { "a.module.css": 3 }, false).refused).toBe(false);
  });

  it("allows a brand-new file at any count without --force", () => {
    expect(planWriteBaseline({ "new.module.css": 40 }, {}, false).refused).toBe(false);
  });
});
