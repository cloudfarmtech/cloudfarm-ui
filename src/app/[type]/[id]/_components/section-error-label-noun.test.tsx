/**
 * section-error-label-noun.test.tsx — a SectionState `label` is always the
 * bare plural display noun ("Couldn't load <label>"), never a definite
 * article ("the …") or an implementation metaphor ("the tree").
 *
 * The load-balancers Listeners section reads label="listeners" ("tree" appears nowhere else in the
 * UI) and the routers External Gateway section reads label="external gateway". Every other
 * sub-section renders the same bare-noun form (SubResourceTable card, prop API: "Plural display
 * noun for the error heading").
 *
 * A source-content check (not a full render): a full render harness for
 * LoadBalancersDetailClient is out of proportion to a copy rule, and
 * RoutersDetailClient.remove-iface.test.tsx exercises an unrelated flow, so
 * this file targets the label text directly, for both screens, uniformly.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

const lbSource = readFileSync(resolve(__dirname, "./LoadBalancersDetailClient.tsx"), "utf8");
const routersSource = readFileSync(resolve(__dirname, "./RoutersDetailClient.tsx"), "utf8");

describe("SectionState error-heading labels — bare plural noun, no article or metaphor", () => {
  it("load-balancers' Listeners section reads label=\"listeners\", never \"the tree\"", () => {
    expect(lbSource).not.toMatch(/label="the tree"/);
    expect(lbSource).toMatch(/label="listeners"/);
  });

  it("routers' External Gateway section reads label=\"external gateway\", never \"the external gateway\"", () => {
    expect(routersSource).not.toMatch(/label="the external gateway"/);
    expect(routersSource).toMatch(/label="external gateway"/);
  });

  it("no SectionState label anywhere in the detail clients carries a leading definite article", () => {
    for (const [name, src] of [
      ["LoadBalancersDetailClient", lbSource],
      ["RoutersDetailClient", routersSource],
    ] as const) {
      const matches = src.match(/label="the [^"]*"/g);
      expect(matches, `${name} still has an article-carrying label: ${matches}`).toBeNull();
    }
  });
});
