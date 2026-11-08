import { describe, it, expect } from "vitest";

import {
  assembleContainerDetailView,
  containerLabel,
  emptyContainerDetailView,
  joinReferences,
  removeBlockedReason,
  type ContainerDetailView,
} from "./secret-container-detail-view";
import type * as barbican from "@/lib/openstack/barbican";
import type { SecretRow } from "@/hooks/use-secrets";

const HOST = "https://kms-internal.example.net:9311";
const sref = (id: string) => `${HOST}/v1/secrets/${id}`;

const ID_A = "11111111-0000-4000-8000-000000000001";
const ID_B = "22222222-0000-4000-8000-000000000002";
const ID_GONE = "33333333-0000-4000-8000-0000000000ff";

const secret = (over: Partial<SecretRow> & { id: string }): SecretRow => ({
  ref: sref(over.id),
  name: "",
  status: "ACTIVE",
  statusBucket: "active",
  secretType: "passphrase",
  algorithm: "",
  bitLength: null,
  mode: "",
  expiration: "",
  created: "2025-01-15T09:30:00",
  updated: "2025-01-15T09:30:00",
  creatorId: "u-1",
  ...over,
});

const container = (over: Partial<barbican.BarbicanContainer> = {}): barbican.BarbicanContainer => ({
  container_ref: `${HOST}/v1/containers/44444444-0000-4000-8000-00000000000a`,
  name: "app-prod-credentials",
  status: "ACTIVE",
  type: "generic",
  created: "2025-01-15T09:30:00",
  updated: "2025-01-16T10:45:00",
  creator_id: "u-1",
  secret_refs: [],
  consumers: [],
  ...over,
});

describe("joining references against the project's secrets", () => {
  it("resolves a reference to the secret's own name, type and expiration", () => {
    const rows = joinReferences(
      [{ name: "passphrase", secret_ref: sref(ID_A) }],
      [secret({ id: ID_A, name: "db-passphrase", secretType: "passphrase", expiration: "2027-03-01T09:00:00" })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      refName: "passphrase",
      secretId: ID_A,
      secretName: "db-passphrase",
      secretType: "passphrase",
      expiration: "2027-03-01T09:00:00",
      unresolved: false,
    });
  });

  it("matches by parsed id when the hosts disagree", () => {
    // The same guard the inverse join keeps one screen over: a deployment can
    // report a different base URL than the one a ref was stored with, and the
    // ids still agree.
    const rows = joinReferences(
      [{ name: "certificate", secret_ref: `https://a-different-host:1234/v1/secrets/${ID_A}` }],
      [secret({ id: ID_A, name: "shop.example.com" })],
    );
    expect(rows[0].unresolved).toBe(false);
    expect(rows[0].secretName).toBe("shop.example.com");
  });

  it("marks a reference whose secret is not visible, and keeps the row", () => {
    // An EXPIRED secret's reference STAYS in the container — expiry cascades
    // nothing, where deletion removes the reference outright. So this row is
    // reachable in normal operation, not a defensive branch.
    const rows = joinReferences(
      [
        { name: "passphrase", secret_ref: sref(ID_A) },
        { name: "signing-key", secret_ref: sref(ID_GONE) },
      ],
      [secret({ id: ID_A, name: "db-passphrase" })],
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      refName: "signing-key",
      secretId: ID_GONE,
      secretName: "",
      secretType: "",
      unresolved: true,
    });
  });

  it("keeps the verbatim ref on every row, resolved or not", () => {
    // It is what the remove call needs: the sub-route identifies a reference
    // by {name, secret_ref}, never by an id.
    const rows = joinReferences([{ name: "x", secret_ref: sref(ID_GONE) }], []);
    expect(rows[0].secretRef).toBe(sref(ID_GONE));
  });

  it("marks NOTHING unresolved while the secrets read has not landed", () => {
    // `null` means "not known yet", and a table of markers would read as a
    // dozen permanent facts where the section's own state is the honest one.
    const rows = joinReferences([{ name: "a", secret_ref: sref(ID_A) }], null);
    expect(rows[0].unresolved).toBe(false);
    expect(rows[0].secretName).toBe("");
  });

  it("accepts a reference with no name — Barbican allows one", () => {
    const rows = joinReferences([{ name: null, secret_ref: sref(ID_A) }], []);
    expect(rows[0].refName).toBe("");
  });

  it("gives two unnamed references distinct row keys", () => {
    const rows = joinReferences(
      [
        { name: null, secret_ref: sref(ID_A) },
        { name: null, secret_ref: sref(ID_B) },
      ],
      [],
    );
    expect(rows[0].key).not.toBe(rows[1].key);
  });

  it("handles a container with no references", () => {
    expect(joinReferences([], [])).toEqual([]);
    expect(joinReferences(null, [])).toEqual([]);
    expect(joinReferences(undefined, null)).toEqual([]);
  });
});

describe("the assembled view", () => {
  it("carries the container's own facts verbatim", () => {
    const view = assembleContainerDetailView("cid", container(), []);
    expect(view).toMatchObject({
      id: "cid",
      name: "app-prod-credentials",
      status: "ACTIVE",
      statusBucket: "active",
      type: "generic",
      created: "2025-01-15T09:30:00",
      updated: "2025-01-16T10:45:00",
    });
    expect(view.containerRef).toContain("/v1/containers/");
  });

  it("is editable only when the type is generic", () => {
    // ADD is refused outright on the other two, which is structural and
    // permanent — so the affordances are absent rather than disabled.
    for (const [type, editable] of [
      ["generic", true],
      ["certificate", false],
      ["rsa", false],
      ["", false],
    ] as const) {
      expect(assembleContainerDetailView("c", container({ type }), []).editable).toBe(editable);
    }
  });

  it("tolerates every nullable field Barbican allows", () => {
    const view = assembleContainerDetailView(
      "c",
      container({ name: null, type: null, creator_id: null, secret_refs: [] }),
      [],
    );
    expect(view.name).toBe("");
    expect(view.type).toBe("");
    expect(view.editable).toBe(false);
  });

  it("starts empty without inventing a status", () => {
    const view = emptyContainerDetailView("c");
    expect(view.status).toBe("");
    expect(view.statusBucket).toBe("unknown");
    expect(view.references).toEqual([]);
  });
});

describe("the one-reference floor", () => {
  const withRefs = (n: number): ContainerDetailView =>
    assembleContainerDetailView(
      "c",
      container({
        secret_refs: Array.from({ length: n }, (_, i) => ({
          name: `r${i}`,
          secret_ref: sref(`${i}`),
        })),
      }),
      [],
    );

  it("holds Remove on the last remaining reference", () => {
    // OURS, not the service's: Barbican applies no type check on removal and
    // will let the last reference go.
    expect(removeBlockedReason(withRefs(1))).toMatch(/at least one secret/);
  });

  it("frees Remove as soon as there are two", () => {
    expect(removeBlockedReason(withRefs(2))).toBeNull();
  });

  it("states the rule the operator can act on, not the typed-container trap", () => {
    // Remove is only ever rendered on a Generic container, where an empty
    // container IS repairable by adding one back — so the justification about
    // certificate containers would explain a case they are not in.
    const reason = removeBlockedReason(withRefs(1)) ?? "";
    expect(reason).toMatch(/add another before removing this one/);
    expect(reason).not.toMatch(/certificate|unrepairable|type/i);
  });
});

describe("what the confirms call it", () => {
  it("uses the name when there is one", () => {
    expect(containerLabel(assembleContainerDetailView("c", container(), []))).toBe(
      "app-prod-credentials",
    );
  });

  it("falls back to the short id when nameless, so the gate stays typeable", () => {
    const view = assembleContainerDetailView(
      "44444444-0000-4000-8000-00000000000a",
      container({ name: null }),
      [],
    );
    expect(containerLabel(view)).toBe("44444444");
  });
});
