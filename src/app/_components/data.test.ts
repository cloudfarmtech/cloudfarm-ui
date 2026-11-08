/**
 * @vitest-environment node
 */
/**
 * data.test.ts — pins Overview Quick Actions copy.
 *
 * The volume quick action uses the system-wide provision verb + canonical term
 * "Create Volume" (matching the Volumes CTA and its sibling quick actions),
 * not the variant "Add storage volume".
 */

import { describe, it, expect } from "vitest";

import { QUICK_ACTIONS } from "./data";

describe("Overview QUICK_ACTIONS", () => {
  it('the volume quick action label is "Create Volume", not "Add storage volume"', () => {
    // Every tile id shares the `create-` prefix. This test guards the LABEL and
    // the route.
    const createVolume = QUICK_ACTIONS.find((a) => a.id === "create-volume");
    expect(createVolume).toBeDefined();
    // Title Case (docs/UI-CONVENTIONS.md, "Copy, casing and terminology"); the
    // provision verb + canonical term "Volume", not "Add storage volume".
    expect(createVolume!.label).toBe("Create Volume");
    expect(createVolume!.href).toBe("/volumes/new");
  });

  it("every quick action is a Create action — none says Add", () => {
    for (const a of QUICK_ACTIONS) {
      expect(a.label).not.toMatch(/^Add\b/);
      expect(a.label).toMatch(/^Create /);
    }
  });

  it("offers the nine create paths, and no retired tile", () => {
    expect(QUICK_ACTIONS.map((a) => a.label)).toEqual([
      "Create Instance",
      "Create Volume",
      "Create Kubernetes Cluster",
      "Create Bucket",
      "Create Network",
      "Create Router",
      "Create Security Group",
      "Create Load Balancer",
      "Create Database",
    ]);
  });

  it("points every tile at a route this product actually has", () => {
    // There is no `/team/invite` tile and no `/images/new` tile; every href
    // below is either a `/[type]/new` create page or a list page whose create
    // dialog lives on it.
    for (const a of QUICK_ACTIONS) {
      expect(a.href).toMatch(/^\/[a-z0-9-]+(\/new)?$/);
      expect(a.href).not.toBe("/team/invite");
    }
  });
});
