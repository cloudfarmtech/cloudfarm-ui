/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  MANAGED_BUCKET_NAMES,
  checkBucketName,
  isSystemBucket,
} from "./bucket-rules";

/* --------------------------- create-name validation ------------------------ */

describe("checkBucketName", () => {
  it("accepts an ordinary name", () => {
    const r = checkBucketName("project-assets");
    expect(r.valid).toBe(true);
    expect(r.problem).toBeNull();
    expect(r.error).toBeNull();
  });

  it("trims before validating and reports the trimmed value", () => {
    const r = checkBucketName("  photos  ");
    expect(r.trimmed).toBe("photos");
    expect(r.valid).toBe(true);
  });

  it("does not accept an empty field, but does not shout at it either", () => {
    const r = checkBucketName("   ");
    expect(r.valid).toBe(false);
    expect(r.error).toBeNull();
  });

  it("enforces the 3–63 character bounds", () => {
    expect(checkBucketName("ab").problem).toBe("too-short");
    expect(checkBucketName("a".repeat(63)).valid).toBe(true);
    expect(checkBucketName("a".repeat(64)).problem).toBe("too-long");
  });

  it("rejects uppercase and underscores — both illegal under S3 naming", () => {
    expect(checkBucketName("MyBucket").problem).toBe("charset");
    expect(checkBucketName("my_bucket").problem).toBe("charset");
  });

  // Tightened past S3 on purpose: a dotted name breaks TLS certificate
  // matching under virtual-hosted-style addressing.
  it("rejects dots even though S3 permits them", () => {
    expect(checkBucketName("my.bucket").problem).toBe("charset");
  });

  it("rejects a leading or trailing hyphen", () => {
    expect(checkBucketName("-photos").problem).toBe("edges");
    expect(checkBucketName("photos-").problem).toBe("edges");
  });

  it("rejects an IPv4-looking name", () => {
    expect(checkBucketName("192-168-1-1").valid).toBe(true);
    // Dots are already barred, so the IP shape is only reachable via the
    // charset gate — the check stays as a guard for any future loosening.
    expect(checkBucketName("192.168.1.1").problem).toBe("charset");
  });

  // Load-bearing, not cosmetic: Swift's PUT is idempotent and answers 202 for
  // an existing bucket, so the server will NOT reject a duplicate.
  it("rejects a name already in the loaded listing", () => {
    const r = checkBucketName("photos", ["logs", "photos"]);
    expect(r.problem).toBe("duplicate");
    expect(r.valid).toBe(false);
  });

  it("is case-sensitive about duplicates only in the way the charset allows", () => {
    // "Photos" never reaches the duplicate check — it fails charset first.
    expect(checkBucketName("Photos", ["photos"]).problem).toBe("charset");
  });

  it("carries a CTA reason for the empty field, where there is no inline error", () => {
    // Mark the field, state the rule under it, and disable the CTA with the
    // reason on screen. A pristine field has no error, so the reason is what the
    // button carries.
    const empty = checkBucketName("   ");
    expect(empty.error).toBeNull();
    expect(empty.blockedReason).toBe("Name is required");

    expect(checkBucketName("ABC").blockedReason).toMatch(/lowercase/i);
    expect(checkBucketName("project-assets").blockedReason).toBeNull();
  });

  it("states each rule as one clause with no trailing full stop", () => {
    for (const bad of ["ab", "a".repeat(64), "my_bucket", "-x-", "photos"]) {
      const message = checkBucketName(bad, ["photos"]).error;
      expect(message).toBeTruthy();
      expect(message!.endsWith(".")).toBe(false);
    }
  });

  it("gives every problem a message that states the rule", () => {
    expect(checkBucketName("ab").error).toMatch(/at least 3/i);
    expect(checkBucketName("my_bucket").error).toMatch(/lowercase/i);
    expect(checkBucketName("-x-").error).toMatch(/start and end/i);
  });
});

/* ------------------------------ managed buckets ---------------------------- */

describe("isSystemBucket", () => {
  it("matches every service-owned bucket", () => {
    expect(isSystemBucket("volumebackups")).toBe(true);
    expect(isSystemBucket("database_backups")).toBe(true);
    expect(isSystemBucket("database_logs")).toBe(true);
    expect(MANAGED_BUCKET_NAMES).toHaveLength(3);
  });

  it("does not match a user bucket", () => {
    expect(isSystemBucket("photos")).toBe(false);
    expect(isSystemBucket("project-assets")).toBe(false);
  });

  // The rule is exact-name, not substring — a user bucket that merely mentions
  // a service name is the user's to delete.
  it("does not match a name that only contains a managed name", () => {
    expect(isSystemBucket("my-volumebackups")).toBe(false);
    expect(isSystemBucket("volumebackups-old")).toBe(false);
  });
});
