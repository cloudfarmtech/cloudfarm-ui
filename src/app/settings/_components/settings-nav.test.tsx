/**
 * settings-nav.test.tsx — the canonical /settings section labels.
 *
 * The EC2 collection's casing is SLOT-DEPENDENT: the nav label and the section
 * heading are Title Case, matching the sibling "Application Credentials", while
 * running prose about the collection — the lead, the CTA, the empty and error
 * titles — stays sentence case.
 */

import { describe, it, expect } from "vitest";

import { SETTINGS_SECTIONS, SETTINGS_NAV_ITEMS } from "./settings-nav";

describe("settings-nav — section labels", () => {
  it("labels the EC2 section 'EC2 Credentials' (Title Case in the nav slot)", () => {
    const ec2 = SETTINGS_SECTIONS.find((s) => s.id === "ec2");
    expect(ec2?.label).toBe("EC2 Credentials");
  });

  it("carries that label into the nav items", () => {
    const ec2 = SETTINGS_NAV_ITEMS.find((i) => i.id === "ec2");
    expect(ec2?.label).toBe("EC2 Credentials");
  });
});
