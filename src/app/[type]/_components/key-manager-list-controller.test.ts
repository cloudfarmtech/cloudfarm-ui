/**
 * @vitest-environment node
 */
/**
 * key-manager-list-controller.test.ts — `secretLabel`, the one piece of pure
 * logic in the controller, and a load-bearing one.
 *
 * The single-target delete confirm asks the operator to TYPE this string back
 * before the confirm unlocks (`confirmGate` derives the expected value from
 * `targets[0].name`). Barbican allows a nameless secret, so an empty label
 * would render "Type  to confirm" — an untypeable gate that silently blocks the
 * delete with no error to explain it.
 *
 * It must also agree with what the Name cell shows, or the operator is asked to
 * type something that is not on screen.
 */

import { describe, it, expect } from "vitest";

import { secretLabel } from "./key-manager-list-controller";
import { shortId } from "@/lib/format";
import type { SecretRow } from "@/hooks/use-secrets";

const row = (over: Partial<SecretRow> = {}): SecretRow => ({
  id: "00000000-aaaa-4bbb-8ccc-000000000001",
  ref: "https://openstack.example.com:9311/v1/secrets/00000000-aaaa-4bbb-8ccc-000000000001",
  name: "lb-prod-tls",
  status: "ACTIVE",
  statusBucket: "active",
  secretType: "opaque",
  algorithm: "",
  bitLength: null,
  mode: "",
  expiration: "",
  created: "2025-01-15T09:30:00",
  updated: "2025-01-15T09:30:00",
  creatorId: "u-1",
  ...over,
});

describe("secretLabel", () => {
  it("uses the name when the secret has one", () => {
    expect(secretLabel(row())).toBe("lb-prod-tls");
  });

  it("falls back to the SHORT id for a nameless secret", () => {
    // The same string `SecretNameCell` renders — the operator types what they
    // can see. A full UUID would be technically typeable but hostile.
    expect(secretLabel(row({ name: "" }))).toBe(shortId("00000000-aaaa-4bbb-8ccc-000000000001"));
  });

  it("never returns an empty string, which would produce an untypeable gate", () => {
    expect(secretLabel(row({ name: "" }))).not.toBe("");
  });
});
