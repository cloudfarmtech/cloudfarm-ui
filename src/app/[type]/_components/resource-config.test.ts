/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  type StatusBucket,
  STATUS_LABEL,
  statusBucket,
  statusLabelFor,
  TRANSITIONING_LABEL,
} from "./server-status";

/**
 * Exhaustive coverage of statusBucket() over the full Nova ServerStatus enum.
 * The mapper collapses every raw status into one of nine presentation buckets
 * (eight plus `unknown`); this locks in the behavior so any future regression
 * is caught.
 *
 * Bucket rationale:
 *   PAUSED ≠ SHELVED ≠ SHUTOFF — all operationally distinct states the user
 *   needs to understand individually, so they are not merged into one "off".
 *
 *   VERIFY_RESIZE and RESCUE are STABLE states awaiting an operator decision,
 *   not in-progress operations — mapping them to "transitioning" (an indefinite
 *   spinner) misrepresents them. They map to the distinct "attention" bucket.
 */

describe("statusBucket — running", () => {
  it("maps ACTIVE to running", () => {
    expect(statusBucket("ACTIVE")).toBe("running");
  });
});

describe("statusBucket — transitioning (in-progress Nova operations)", () => {
  const transitional = [
    "BUILD",
    "REBUILD",
    "RESIZE",
    "REVERT_RESIZE",
    "MIGRATING",
    "REBOOT",
    "HARD_REBOOT",
    "PASSWORD",
    "SOFT_DELETED",
  ];

  it.each(transitional)("maps %s to transitioning", (status) => {
    expect(statusBucket(status)).toBe("transitioning");
  });
});

describe("statusBucket — attention (stable, awaiting operator decision)", () => {
  // VERIFY_RESIZE waits on confirm/revert; RESCUE waits on unrescue. Neither is
  // an in-progress operation, so neither may render as an indefinite spinner.
  it.each(["VERIFY_RESIZE", "RESCUE"])("maps %s to attention", (status) => {
    expect(statusBucket(status)).toBe("attention");
  });
});

describe("statusBucket — off", () => {
  it.each(["SHUTOFF", "STOPPED"])("maps %s to off", (status) => {
    expect(statusBucket(status)).toBe("off");
  });
});

describe("statusBucket — paused (user-paused, memory preserved)", () => {
  it("maps PAUSED to paused", () => {
    expect(statusBucket("PAUSED")).toBe("paused");
  });
});

describe("statusBucket — suspended (admin-suspended / policy-limited)", () => {
  it("maps SUSPENDED to suspended", () => {
    expect(statusBucket("SUSPENDED")).toBe("suspended");
  });
});

describe("statusBucket — shelved (disk preserved, host released)", () => {
  it.each(["SHELVED", "SHELVED_OFFLOADED"])("maps %s to shelved", (status) => {
    expect(statusBucket(status)).toBe("shelved");
  });
});

describe("statusBucket — error", () => {
  it.each(["ERROR", "UNKNOWN"])("maps %s to error", (status) => {
    expect(statusBucket(status)).toBe("error");
  });
});

describe("statusBucket — input normalization & fallback", () => {
  it("is case-insensitive", () => {
    expect(statusBucket("active")).toBe("running");
    expect(statusBucket("shutoff")).toBe("off");
    expect(statusBucket("error")).toBe("error");
    expect(statusBucket("Active")).toBe("running");
    expect(statusBucket("paused")).toBe("paused");
    expect(statusBucket("shelved")).toBe("shelved");
  });

  it("falls back to unknown for null", () => {
    expect(statusBucket(null)).toBe("unknown");
  });

  it("falls back to unknown for undefined", () => {
    expect(statusBucket(undefined)).toBe("unknown");
  });

  it("falls back to unknown for the empty string", () => {
    expect(statusBucket("")).toBe("unknown");
  });

  it("falls back to unknown for garbage input", () => {
    expect(statusBucket("NOT_A_STATUS")).toBe("unknown");
    expect(statusBucket("12345")).toBe("unknown");
    expect(statusBucket("   ")).toBe("unknown");
  });

  it("only ever returns one of the nine documented buckets", () => {
    const buckets: StatusBucket[] = [
      "running", "transitioning", "attention", "off", "paused", "suspended", "shelved", "error", "unknown",
    ];
    const samples = [
      "ACTIVE", "BUILD", "SHUTOFF", "ERROR", "PAUSED", "SUSPENDED",
      "SHELVED", "SHELVED_OFFLOADED", "VERIFY_RESIZE", "RESCUE", "garbage", "", null, undefined,
    ];
    for (const s of samples) {
      expect(buckets).toContain(statusBucket(s));
    }
  });
});

describe("STATUS_LABEL", () => {
  it("provides a human label for every bucket", () => {
    expect(STATUS_LABEL).toEqual({
      running:       "Running",
      transitioning: "Working",
      attention:     "Confirm resize",
      off:           "Off",
      paused:        "Paused",
      suspended:     "Suspended",
      shelved:       "Shelved",
      error:         "Error",
      unknown:       "",
    });
  });
});

describe("statusLabelFor", () => {
  // A transitional row reports its own verb. "Working" names none of the nine
  // Nova statuses the bucket collapses.
  it("names the transition instead of the bucket, per the status lexicon", () => {
    expect(statusLabelFor("transitioning", "RESIZE")).toBe("Resizing");
    expect(statusLabelFor("transitioning", "REBOOT")).toBe("Rebooting");
    expect(statusLabelFor("transitioning", "MIGRATING")).toBe("Migrating");
    expect(statusLabelFor("transitioning", "BUILD")).toBe("Building");
  });

  it("is case-insensitive on the raw status", () => {
    expect(statusLabelFor("transitioning", "resize")).toBe("Resizing");
  });

  // Every word here is the status lexicon's.
  it.each([
    ["REBUILD", "Rebuilding"],
    ["REVERT_RESIZE", "Reverting resize"],
    ["HARD_REBOOT", "Rebooting"],
    ["PASSWORD", "Setting password"],
    ["SOFT_DELETED", "Pending deletion"],
  ])("names %s from the lexicon", (raw, label) => {
    expect(statusLabelFor("transitioning", raw)).toBe(label);
  });

  // The fallback matters: a status the lexicon has not reached must read vaguely
  // rather than confidently wrong.
  it("still falls back to the bucket word for a status the lexicon has not reached", () => {
    expect(TRANSITIONING_LABEL["SOME_FUTURE_STATE"]).toBeUndefined();
    expect(statusLabelFor("transitioning", "SOME_FUTURE_STATE")).toBe("Working");
  });

  it("falls back when the raw status is missing entirely", () => {
    expect(statusLabelFor("transitioning", null)).toBe("Working");
    expect(statusLabelFor("transitioning")).toBe("Working");
  });

  it("leaves the other buckets on their own labels", () => {
    expect(statusLabelFor("running", "ACTIVE")).toBe("Running");
    expect(statusLabelFor("attention", "VERIFY_RESIZE")).toBe("Confirm resize");
    expect(statusLabelFor("attention", "RESCUE")).toBe("Rescue");
  });

  it("shows the raw value verbatim for an unmapped status", () => {
    expect(statusLabelFor("unknown", "SOME_NEW_STATE")).toBe("SOME_NEW_STATE");
  });
});
