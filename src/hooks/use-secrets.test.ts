/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { secretStatusBucket, toSecretRow } from "./use-secrets";
import type { BarbicanSecret } from "@/lib/openstack/barbican";

/**
 * Row mapping for the Barbican secrets list. API mapping → unit test.
 *
 * The fixture mirrors a collection item key-for-key. Note what it does NOT
 * carry: there is no `id` field of any kind, which is the whole reason
 * `toSecretRow` has to parse `secret_ref`.
 */

const sample: BarbicanSecret = {
  created: "2026-01-15T10:00:00",
  updated: "2026-01-15T10:00:00",
  status: "ACTIVE",
  name: "pending-probe",
  secret_type: "opaque",
  expiration: null,
  algorithm: null,
  bit_length: null,
  mode: null,
  creator_id: "00000000-1111-4222-8333-444444444444",
  secret_ref: "https://openstack.example.com:9311/v1/secrets/00000000-1111-4222-8333-000000000503",
};

describe("toSecretRow", () => {
  it("maps a collection item, deriving `id` from `secret_ref`", () => {
    expect(toSecretRow(sample)).toEqual({
      id: "00000000-1111-4222-8333-000000000503",
      // The VERBATIM ref, kept because it is the only value a write may use to
      // point at this secret — Barbican checks it against its own base URL.
      ref: "https://openstack.example.com:9311/v1/secrets/00000000-1111-4222-8333-000000000503",
      name: "pending-probe",
      status: "ACTIVE",
      statusBucket: "active",
      secretType: "opaque",
      algorithm: "",
      bitLength: null,
      mode: "",
      expiration: "",
      created: "2026-01-15T10:00:00",
      updated: "2026-01-15T10:00:00",
      creatorId: "00000000-1111-4222-8333-444444444444",
    });
  });

  it("maps a nameless secret to an empty name, never to a fabricated one", () => {
    // Barbican requires no name. The Name cell renders the short id instead —
    // that substitution is a PRESENTATION decision and must not leak into the
    // row, or filtering by name would match on an id the user never typed.
    expect(toSecretRow({ ...sample, name: null }).name).toBe("");
  });

  it("keeps a null secret_type empty rather than defaulting it to `opaque`", () => {
    // `opaque` is Barbican's default at CREATE time. Inventing it on READ would
    // report a type the stored record does not hold.
    expect(toSecretRow({ ...sample, secret_type: null }).secretType).toBe("");
  });

  it("preserves a real bit_length of 0 distinctly from absent", () => {
    // `?? null` and not `|| null`: a falsy-coalescing map would turn a real 0
    // into "unknown" and sort it with the absent ones.
    expect(toSecretRow({ ...sample, bit_length: 0 }).bitLength).toBe(0);
    expect(toSecretRow({ ...sample, bit_length: null }).bitLength).toBeNull();
  });

  it("carries the timestamps through UNPARSED", () => {
    // Barbican emits NAIVE datetimes. Parsing here with `new Date` would bake
    // in the browser's timezone; consumers use `toUtcDate`.
    const row = toSecretRow({ ...sample, expiration: "2030-01-01T00:00:00" });
    expect(row.expiration).toBe("2030-01-01T00:00:00");
    expect(row.created).toBe("2026-01-15T10:00:00");
  });

  it("yields an empty id for an unparseable secret_ref", () => {
    // `useSecretList` drops these rows — an id-less row cannot be selected or
    // deleted, and two of them would collide as React keys.
    expect(toSecretRow({ ...sample, secret_ref: "" }).id).toBe("");
  });
});

describe("secretStatusBucket", () => {
  it("maps Barbican's three real states", () => {
    expect(secretStatusBucket("ACTIVE")).toBe("active");
    expect(secretStatusBucket("PENDING")).toBe("pending");
    expect(secretStatusBucket("ERROR")).toBe("error");
  });

  it("is case-insensitive", () => {
    expect(secretStatusBucket("active")).toBe("active");
  });

  it("falls through to `unknown` rather than guessing", () => {
    // `unknown` renders the raw string on a neutral dot. Coercing an unmapped
    // value into `active` would paint a green dot on a state nothing understood.
    expect(secretStatusBucket("DEACTIVATED")).toBe("unknown");
    expect(secretStatusBucket(null)).toBe("unknown");
    expect(secretStatusBucket(undefined)).toBe("unknown");
    expect(secretStatusBucket("")).toBe("unknown");
  });
});
