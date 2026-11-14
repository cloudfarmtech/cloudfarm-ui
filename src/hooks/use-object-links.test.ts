/**
 * use-object-links.test.ts — the share-expiry list stays in step with the
 * gateway ceiling it is built from.
 */

import { describe, it, expect } from "vitest";

import { MAX_PRESIGN_EXPIRY_SECONDS } from "@/lib/openstack/s3/sigv4";
import { SHARE_EXPIRIES } from "./use-object-links";

describe("SHARE_EXPIRIES", () => {
  it("ends at the presign ceiling, labelled with its day count", () => {
    const last = SHARE_EXPIRIES[SHARE_EXPIRIES.length - 1];
    expect(last.value).toBe(String(MAX_PRESIGN_EXPIRY_SECONDS));
    expect(last.label).toBe(`${MAX_PRESIGN_EXPIRY_SECONDS / 86_400} days`);
  });

  it("offers nothing past the ceiling", () => {
    for (const option of SHARE_EXPIRIES) {
      expect(Number(option.value)).toBeLessThanOrEqual(MAX_PRESIGN_EXPIRY_SECONDS);
    }
  });
});
