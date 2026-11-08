/**
 * @vitest-environment node
 */
/**
 * key-manager-detail-view.test.ts — the pure assembler behind
 * `/key-manager/[id]`.
 *
 * The load-bearing case is the container cross-reference: Barbican has no
 * `?secret_ref=` filter, so `assembleSecretDetailView` scans every
 * container's `secret_refs` and matches on the PARSED id, not the raw ref
 * string — this pins the matching logic with a fixture.
 */

import { test, expect, describe } from "vitest";

import type { BarbicanContainer, BarbicanSecret, BarbicanSecretConsumer } from "@/lib/openstack/barbican";
import {
  assembleSecretDetailView,
  emptySecretDetailView,
  payloadFormatLabel,
  secretExpiryTier,
} from "./key-manager-detail-view";

const REF_HOST = "https://kms-internal.example.net:9311";
const secretRef = (id: string) => `${REF_HOST}/v1/secrets/${id}`;
const containerRef = (id: string) => `${REF_HOST}/v1/containers/${id}`;

const SECRET_ID = "00000000-1111-4222-8333-444444444441"; // gitleaks:allow — fixture UUID against the reserved example domain above, no live Barbican host or secret
const OTHER_ID = "1c9f2a44-6b31-4a2e-9d77-2f0c5b8e1a90";

function secret(over: Partial<BarbicanSecret> = {}): BarbicanSecret {
  return {
    secret_ref: secretRef(SECRET_ID),
    name: "lb-prod-tls",
    status: "ACTIVE",
    secret_type: "certificate",
    algorithm: null,
    bit_length: null,
    mode: null,
    expiration: null,
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:30:00",
    creator_id: "00000000-1111-4222-8333-444444444444",
    ...over,
  };
}

function container(over: Partial<BarbicanContainer> = {}): BarbicanContainer {
  return {
    container_ref: containerRef("cont-1"),
    name: "edge-tls",
    status: "ACTIVE",
    type: "certificate",
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:30:00",
    creator_id: null,
    secret_refs: [],
    consumers: [],
    ...over,
  };
}

function consumer(over: Partial<BarbicanSecretConsumer> = {}): BarbicanSecretConsumer {
  return {
    service: "cinder",
    resource_type: "volume",
    resource_id: "vol-1",
    status: "ACTIVE",
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:30:00",
    ...over,
  };
}

describe("assembleSecretDetailView — container cross-reference", () => {
  test("matches a container whose secret_refs points at this secret's id", () => {
    const c = container({
      secret_refs: [{ name: "certificate", secret_ref: secretRef(SECRET_ID) }],
    });
    const view = assembleSecretDetailView(SECRET_ID, secret(), [c], null);
    expect(view.containers).toEqual([
      { id: "cont-1", name: "edge-tls", type: "certificate", role: "certificate" },
    ]);
  });

  test("matches on the PARSED id, not the raw ref string — a different host/port still matches", () => {
    const c = container({
      secret_refs: [
        { name: "certificate", secret_ref: `https://a-completely-different-host:1234/v1/secrets/${SECRET_ID}` },
      ],
    });
    const view = assembleSecretDetailView(SECRET_ID, secret(), [c], null);
    expect(view.containers).toHaveLength(1);
  });

  test("does not match a container referencing a DIFFERENT secret", () => {
    const c = container({
      secret_refs: [{ name: "certificate", secret_ref: secretRef(OTHER_ID) }],
    });
    const view = assembleSecretDetailView(SECRET_ID, secret(), [c], null);
    expect(view.containers).toEqual([]);
  });

  test("collects every container that references this secret, not just the first", () => {
    const a = container({ container_ref: containerRef("a"), name: "cont-a", secret_refs: [{ name: "certificate", secret_ref: secretRef(SECRET_ID) }] });
    const b = container({ container_ref: containerRef("b"), name: "cont-b", secret_refs: [{ name: "private_key", secret_ref: secretRef(SECRET_ID) }] });
    const view = assembleSecretDetailView(SECRET_ID, secret(), [a, b], null);
    expect(view.containers.map((r) => r.name)).toEqual(["cont-a", "cont-b"]);
  });

  test("containers === null (sub-read unsettled or failed) yields an empty array, not an error", () => {
    const view = assembleSecretDetailView(SECRET_ID, secret(), null, null);
    expect(view.containers).toEqual([]);
  });

  test("a nameless container role falls back to the empty string, never crashes", () => {
    const c = container({ secret_refs: [{ name: null, secret_ref: secretRef(SECRET_ID) }] });
    const view = assembleSecretDetailView(SECRET_ID, secret(), [c], null);
    expect(view.containers[0].role).toBe("");
  });
});

describe("assembleSecretDetailView — payload format", () => {
  test("content_types present → the friendly label", () => {
    const view = assembleSecretDetailView(
      SECRET_ID,
      secret({ content_types: { default: "text/plain" } }),
      null,
      null,
    );
    expect(view.payloadFormat).toBe("Plain text");
  });

  test("content_types absent → no format label", () => {
    const view = assembleSecretDetailView(SECRET_ID, secret({ content_types: undefined }), null, null);
    expect(view.payloadFormat).toBe("");
  });

  test("an unrecognised content type renders verbatim rather than being guessed at", () => {
    expect(payloadFormatLabel({ default: "application/x-something-exotic" })).toBe(
      "application/x-something-exotic",
    );
  });

  // The payload read sends `content_types.default` as `Accept` VERBATIM —
  // Barbican answers 406 on a mismatch — so the raw value must survive
  // assembly beside the label, which is lossy for a mapped type.
  test("the RAW content type is carried beside the label", () => {
    const view = assembleSecretDetailView(
      SECRET_ID,
      secret({ content_types: { default: "text/plain" } }),
      null,
      null,
    );
    expect(view.payloadContentType).toBe("text/plain");
  });

  test("a mapped binary type keeps its raw value, not the friendly label", () => {
    const view = assembleSecretDetailView(
      SECRET_ID,
      secret({ content_types: { default: "application/octet-stream" } }),
      null,
      null,
    );
    expect(view.payloadFormat).toBe("Binary (base64)");
    expect(view.payloadContentType).toBe("application/octet-stream");
  });

  test("no stored payload → no raw content type either", () => {
    const view = assembleSecretDetailView(SECRET_ID, secret({ content_types: undefined }), null, null);
    expect(view.payloadContentType).toBe("");
  });
});

describe("assembleSecretDetailView — consumers", () => {
  test("maps every field, verbatim", () => {
    const view = assembleSecretDetailView(SECRET_ID, secret(), null, [consumer()]);
    expect(view.consumers).toEqual([
      {
        service: "cinder",
        resourceType: "volume",
        resourceId: "vol-1",
        status: "ACTIVE",
        created: "2025-01-15T09:30:00",
        updated: "2025-01-15T09:30:00",
      },
    ]);
  });

  test("consumers === null (sub-read unsettled or failed) yields an empty array, not an error", () => {
    const view = assembleSecretDetailView(SECRET_ID, secret(), null, null);
    expect(view.consumers).toEqual([]);
  });
});

describe("emptySecretDetailView", () => {
  test("carries the id and blanks everything else", () => {
    const view = emptySecretDetailView("some-id");
    expect(view.id).toBe("some-id");
    expect(view.name).toBe("");
    expect(view.containers).toEqual([]);
    expect(view.consumers).toEqual([]);
    expect(view.payloadFormat).toBe("");
    expect(view.statusBucket).toBe("unknown");
  });
});

describe("secretExpiryTier", () => {
  const NOW = new Date("2026-08-27T12:00:00Z").getTime();
  const iso = (offsetDays: number) =>
    new Date(NOW + offsetDays * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "");

  test("never expires (\"\") → null", () => {
    expect(secretExpiryTier("", 7, NOW)).toBeNull();
  });

  test("well past the lead time → null", () => {
    expect(secretExpiryTier(iso(30), 7, NOW)).toBeNull();
  });

  test("inside the lead time but still future → \"soon\"", () => {
    expect(secretExpiryTier(iso(3), 7, NOW)).toBe("soon");
  });

  test("exactly at the lead-time boundary counts as \"soon\"", () => {
    expect(secretExpiryTier(iso(7), 7, NOW)).toBe("soon");
  });

  test("past → \"expired\", even though a fresh read could never carry a past date", () => {
    // A stale-open-tab case: the value was fetched while still valid, and this
    // page does not poll — see the doc comment on `secretExpiryTier`.
    expect(secretExpiryTier(iso(-1), 7, NOW)).toBe("expired");
  });

  test("exactly now counts as expired, not soon", () => {
    expect(secretExpiryTier(iso(0), 7, NOW)).toBe("expired");
  });

  test("an unparseable value → null, never a crash", () => {
    expect(secretExpiryTier("not-a-date", 7, NOW)).toBeNull();
  });
});
