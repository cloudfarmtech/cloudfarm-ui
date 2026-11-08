/**
 * @vitest-environment node
 */
/**
 * use-keypairs.test.ts — unit tests for the Key Pairs list's pure
 * transforms. No render, no network (the live query is not exercised here).
 *
 *  - fmtKeypairDate  ISO → "04 Jun 2026, 12:00" (en-GB); undefined / null /
 *      empty / unparseable → muted em-dash "—" (a date is NEVER fabricated).
 *  - toKeypairRow    Nova Keypair → KeypairRow: id = `name::fingerprint`,
 *      type round-trips (ssh / x509; unknown → ssh), fp / pub / user passthrough,
 *      created pre-formatted, createdAt raw ISO (the View dialog formats it
 *      itself), missing user_id → "".
 *
 * Expectations are transcribed from the documented contracts in use-keypairs.ts.
 */

import { describe, it, expect } from "vitest";

import type { Keypair } from "@/lib/openstack/nova";
import { fmtKeypairDate, toKeypairRow } from "./use-keypairs";

const DASH = "—";

function kp(over: Partial<Keypair> = {}): Keypair {
  return {
    name: "prod-deploy",
    public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
    fingerprint: "aa:bb:cc:dd:ee:ff",
    type: "ssh",
    ...over,
  };
}

/* ------------------------------- fmtKeypairDate --------------------------- */

describe("fmtKeypairDate", () => {
  // Date AND time, like every other timestamp shown as data. Noon UTC keeps
  // the calendar day stable across test-runner timezones; the clock is that
  // zone's, so it is matched by shape.
  it("formats an ISO timestamp as an en-GB date and time", () => {
    expect(fmtKeypairDate("2026-06-04T12:00:00Z")).toMatch(
      /^04 Jun 2026, \d{2}:\d{2}$/,
    );
  });

  it("returns an em-dash for undefined / null / empty (never fabricates a date)", () => {
    expect(fmtKeypairDate(undefined)).toBe(DASH);
    expect(fmtKeypairDate(null)).toBe(DASH);
    expect(fmtKeypairDate("")).toBe(DASH);
  });

  it("returns an em-dash for an unparseable timestamp (no crash)", () => {
    expect(fmtKeypairDate("not-a-date")).toBe(DASH);
  });
});

/* -------------------------------- toKeypairRow ---------------------------- */

describe("toKeypairRow — Nova keypair → list row projection", () => {
  it("composes the row id from name::fingerprint and passes fields through", () => {
    const row = toKeypairRow(
      kp({
        name: "prod-deploy",
        fingerprint: "aa:bb:cc",
        public_key: "ssh-ed25519 AAAA",
        type: "ssh",
        created_at: "2026-06-04T12:00:00Z",
        user_id: "user-7",
      }),
    );
    expect(row).toEqual({
      id: "prod-deploy::aa:bb:cc",
      name: "prod-deploy",
      type: "ssh",
      fp: "aa:bb:cc",
      created: fmtKeypairDate("2026-06-04T12:00:00Z"),
      createdAt: "2026-06-04T12:00:00Z",
      user: "user-7",
      pub: "ssh-ed25519 AAAA",
    });
  });

  it("round-trips the ssh type", () => {
    expect(toKeypairRow(kp({ type: "ssh" })).type).toBe("ssh");
  });

  it("round-trips the x509 type", () => {
    expect(toKeypairRow(kp({ type: "x509" })).type).toBe("x509");
  });

  it("normalizes an unexpected type value to ssh", () => {
    // Defensive: anything that isn't exactly "x509" maps to "ssh".
    expect(toKeypairRow(kp({ type: "rsa" as Keypair["type"] })).type).toBe("ssh");
  });

  it("maps a missing created_at to the em-dash (no fabricated date)", () => {
    expect(toKeypairRow(kp({ created_at: undefined })).created).toBe(DASH);
  });

  it("maps a missing user_id to an empty string", () => {
    expect(toKeypairRow(kp({ user_id: undefined })).user).toBe("");
  });

  it("keeps name and fingerprint distinct in the composite id even when alike", () => {
    const row = toKeypairRow(kp({ name: "x", fingerprint: "x" }));
    expect(row.id).toBe("x::x");
  });
});
