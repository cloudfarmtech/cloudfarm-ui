/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { toSecretContainerRow } from "./use-secret-containers";
import type { BarbicanContainer } from "@/lib/openstack/barbican";

/**
 * Row mapping for the Barbican containers list. API mapping → unit test.
 *
 * The fixture mirrors a collection item key-for-key — including the absence of
 * any `id` field and the presence of `consumers`, which this collection returns
 * with no microversion header.
 */

const sample: BarbicanContainer = {
  created: "2026-01-15T10:00:00",
  updated: "2026-01-15T10:00:00",
  status: "ACTIVE",
  name: "web-tls",
  type: "certificate",
  creator_id: "00000000-1111-4222-8333-444444444444",
  secret_refs: [
    {
      name: "private_key",
      secret_ref: "https://openstack.example.com:9311/v1/secrets/00000000-1111-4222-8333-000000000501",
    },
    {
      name: "certificate",
      secret_ref: "https://openstack.example.com:9311/v1/secrets/00000000-1111-4222-8333-000000000502",
    },
  ],
  consumers: [],
  container_ref: "https://openstack.example.com:9311/v1/containers/00000000-1111-4222-8333-000000000c01",
};

describe("toSecretContainerRow", () => {
  it("maps a collection item, deriving `id` from `container_ref`", () => {
    expect(toSecretContainerRow(sample)).toEqual({
      id: "00000000-1111-4222-8333-000000000c01",
      name: "web-tls",
      status: "ACTIVE",
      statusBucket: "active",
      type: "certificate",
      secretCount: 2,
      created: "2026-01-15T10:00:00",
      updated: "2026-01-15T10:00:00",
      creatorId: "00000000-1111-4222-8333-444444444444",
    });
  });

  it("counts a container GUTTED by a deleted secret honestly", () => {
    // Deleting a secret silently drops its ref and leaves the container
    // ACTIVE. A certificate container can hold one secret. The count
    // must report what is there, because `status` will not.
    const gutted: BarbicanContainer = { ...sample, secret_refs: [sample.secret_refs[0]] };
    const row = toSecretContainerRow(gutted);
    expect(row.secretCount).toBe(1);
    expect(row.status).toBe("ACTIVE");
  });

  it("maps an empty container to 0, not to a missing value", () => {
    expect(toSecretContainerRow({ ...sample, secret_refs: [] }).secretCount).toBe(0);
  });

  it("survives a response with no secret_refs array at all", () => {
    const missing = { ...sample } as Partial<BarbicanContainer>;
    delete missing.secret_refs;
    expect(toSecretContainerRow(missing as BarbicanContainer).secretCount).toBe(0);
  });

  it("maps a nameless container to an empty name, never a fabricated one", () => {
    // Barbican allows a container with no name.
    expect(toSecretContainerRow({ ...sample, name: null }).name).toBe("");
  });

  it("keeps a null type empty rather than defaulting it to `generic`", () => {
    expect(toSecretContainerRow({ ...sample, type: null }).type).toBe("");
  });

  it("carries the timestamps through UNPARSED", () => {
    // Naive datetimes — consumers use `toUtcDate`, never `new Date`.
    expect(toSecretContainerRow(sample).created).toBe("2026-01-15T10:00:00");
  });
});
