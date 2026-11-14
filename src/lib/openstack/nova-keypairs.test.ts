/**
 * @vitest-environment node
 */
/**
 * nova-keypairs.test.ts — Gate 2 unit tests for the Key Pairs Nova client +
 * verbatim fault extraction. No render, no network (the live fan-out/toast is
 * Gate 3). Covers:
 *
 *  - createKeypair  POST /os-keypairs with body { keypair: { name, type } } and
 *      NO `public_key` (the server-side-generation trigger); MV header pinned 2.79.
 *  - importKeypair  POST /os-keypairs with body { keypair: { name, public_key,
 *      type } } — `public_key` IS present; MV 2.79.
 *  - deleteKeypair  DELETE /os-keypairs/{encodeURIComponent(name)}; MV 2.79.
 *  - serviceErrorMessage / formatServiceError  VERBATIM Nova fault extraction across
 *      every envelope shape (badRequest | conflictingRequest | itemNotFound |
 *      forbidden | error), exact message + HTTP code, with graceful fallbacks.
 *
 * PARTIAL mock of @/lib/api (importOriginal): only `apiFetch` is replaced with a
 * spy — the REAL `ApiError` is kept so `serviceErrorMessage`'s `instanceof ApiError`
 * branch works. `serviceBase` is stubbed to a fixed base for URL assertions.
 */

import { vi, describe, test, expect, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/nova/v2.1",
}));

import { apiFetch, ApiError } from "@/lib/api";
import {
  createKeypair,
  importKeypair,
  deleteKeypair,
} from "./nova";
import { formatServiceError, serviceErrorMessage } from "@/lib/openstack/errors";

const mockApiFetch = vi.mocked(apiFetch);

/** Read the JSON body the client passed to the (single) apiFetch call. */
const bodyOf = () =>
  JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string) as {
    keypair: { name: string; type: string; public_key?: string };
  };

const MV = expect.objectContaining({
  "X-OpenStack-Nova-API-Version": "2.79",
});

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
});

/* ============================ createKeypair ============================== */

describe("createKeypair — server-side generation (NO public_key)", () => {
  test("POSTs /os-keypairs with body { keypair: { name, type } } and MV 2.79", async () => {
    await createKeypair({ name: "prod-deploy", type: "ssh" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-keypairs",
      expect.objectContaining({ method: "POST", headers: MV }),
    );
  });

  test("body OMITS public_key (the generation trigger)", async () => {
    await createKeypair({ name: "prod-deploy", type: "ssh" });
    const body = bodyOf();
    expect(body).toEqual({ keypair: { name: "prod-deploy", type: "ssh" } });
    // The absence of this key is load-bearing: sending it suppresses generation.
    expect("public_key" in body.keypair).toBe(false);
  });

  test("carries the chosen type verbatim (x509)", async () => {
    await createKeypair({ name: "cert-key", type: "x509" });
    expect(bodyOf().keypair).toEqual({ name: "cert-key", type: "x509" });
  });

  test("returns the one-time CreatedKeypair (incl. private_key) from Nova", async () => {
    mockApiFetch.mockResolvedValueOnce({
      keypair: {
        name: "prod-deploy",
        type: "ssh",
        fingerprint: "aa:bb",
        public_key: "ssh-ed25519 AAAA",
        private_key: "-----BEGIN PRIVATE KEY-----\n...",
      },
    });
    const { keypair } = await createKeypair({ name: "prod-deploy", type: "ssh" });
    expect(keypair.private_key).toContain("BEGIN PRIVATE KEY");
  });
});

/* ============================ importKeypair ============================== */

describe("importKeypair — register an existing public key", () => {
  test("POSTs /os-keypairs with body { keypair: { name, public_key, type } } and MV 2.79", async () => {
    await importKeypair({
      name: "laptop-2025",
      public_key: "ssh-ed25519 AAAAC3Nz",
      type: "ssh",
    });
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-keypairs",
      expect.objectContaining({ method: "POST", headers: MV }),
    );
    const body = bodyOf();
    expect(body).toEqual({
      keypair: {
        name: "laptop-2025",
        public_key: "ssh-ed25519 AAAAC3Nz",
        type: "ssh",
      },
    });
  });

  test("INCLUDES public_key (suppresses generation — the create/import contrast)", async () => {
    await importKeypair({ name: "k", public_key: "ssh-rsa AAAA", type: "ssh" });
    expect("public_key" in bodyOf().keypair).toBe(true);
  });

  test("carries the chosen type verbatim (x509)", async () => {
    await importKeypair({
      name: "cert",
      public_key: "-----BEGIN CERTIFICATE-----",
      type: "x509",
    });
    expect(bodyOf().keypair.type).toBe("x509");
  });
});

/* ============================ deleteKeypair ============================== */

describe("deleteKeypair — DELETE by URL-encoded name + MV 2.79", () => {
  test("DELETEs /os-keypairs/{name} for a plain name", async () => {
    await deleteKeypair("prod-deploy");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-keypairs/prod-deploy",
      expect.objectContaining({ method: "DELETE", headers: MV }),
    );
  });

  test("URL-encodes a name with a space and special chars", async () => {
    await deleteKeypair("my key @home");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-keypairs/my%20key%20%40home",
      expect.objectContaining({ method: "DELETE", headers: MV }),
    );
  });
});

/* ===================== serviceErrorMessage (verbatim) ====================== */

const apiErr = (status: number, body?: string, message = "Request failed") =>
  new ApiError(message, status, "unknown", body);

describe("serviceErrorMessage — verbatim fault extraction per envelope shape", () => {
  test("conflictingRequest 409 — 'already exists' verbatim + code", () => {
    const body = JSON.stringify({
      conflictingRequest: { message: "Key pair 'prod-deploy' already exists.", code: 409 },
    });
    expect(serviceErrorMessage(apiErr(409, body))).toEqual({
      message: "Key pair 'prod-deploy' already exists.",
      code: 409,
    });
  });

  test("badRequest 400 — 'failed to parse public key' verbatim + code", () => {
    const body = JSON.stringify({
      badRequest: { message: "Keypair data is invalid: failed to parse public key.", code: 400 },
    });
    expect(serviceErrorMessage(apiErr(400, body))).toEqual({
      message: "Keypair data is invalid: failed to parse public key.",
      code: 400,
    });
  });

  test("itemNotFound 404 — 'Keypair not found' verbatim + code", () => {
    const body = JSON.stringify({ itemNotFound: { message: "Keypair not found", code: 404 } });
    expect(serviceErrorMessage(apiErr(404, body))).toEqual({
      message: "Keypair not found",
      code: 404,
    });
  });

  test("forbidden 403 — policy message verbatim + code", () => {
    const body = JSON.stringify({
      forbidden: { message: "Policy doesn't allow os_compute_api:os-keypairs:create.", code: 403 },
    });
    expect(serviceErrorMessage(apiErr(403, body))).toEqual({
      message: "Policy doesn't allow os_compute_api:os-keypairs:create.",
      code: 403,
    });
  });

  test("generic error envelope — message verbatim + code", () => {
    const body = JSON.stringify({ error: { message: "Unexpected API Error.", code: 500 } });
    expect(serviceErrorMessage(apiErr(500, body))).toEqual({
      message: "Unexpected API Error.",
      code: 500,
    });
  });

  test("trims surrounding whitespace from the extracted message", () => {
    const body = JSON.stringify({ badRequest: { message: "  bad key  ", code: 400 } });
    expect(serviceErrorMessage(apiErr(400, body))).toEqual({ message: "bad key", code: 400 });
  });

  test("falls back to the HTTP status when the fault carries no code", () => {
    const body = JSON.stringify({ badRequest: { message: "no code here" } });
    expect(serviceErrorMessage(apiErr(400, body))).toEqual({ message: "no code here", code: 400 });
  });

  test("prefers badRequest over a generic error when both are present", () => {
    const body = JSON.stringify({
      badRequest: { message: "specific wins", code: 400 },
      error: { message: "generic loses", code: 500 },
    });
    expect(serviceErrorMessage(apiErr(400, body)).message).toBe("specific wins");
  });

  test("falls back to the raw body when it is not JSON", () => {
    expect(serviceErrorMessage(apiErr(502, "  upstream connect error  "))).toEqual({
      message: "upstream connect error",
      code: 502,
    });
  });

  test("falls back to ApiError.message when the parsed body has no usable message", () => {
    const body = JSON.stringify({ badRequest: { message: "   " } });
    expect(serviceErrorMessage(apiErr(400, body, "Request failed (400)."))).toEqual({
      message: "Request failed (400).",
      code: 400,
    });
  });

  test("falls back to ApiError.message when there is no body", () => {
    expect(serviceErrorMessage(apiErr(500, undefined, "Internal error"))).toEqual({
      message: "Internal error",
      code: 500,
    });
  });

  test("handles a plain Error (no code) and a non-error value", () => {
    expect(serviceErrorMessage(new Error("socket hang up"))).toEqual({ message: "socket hang up" });
    expect(serviceErrorMessage("just a string")).toEqual({
      message: "We couldn't complete that request. Please try again.",
    });
  });
});

/* ======================== formatServiceError ============================== */

describe("formatServiceError — '<message> (HTTP <code>)' rendering", () => {
  test("appends the HTTP code for a 409 conflict (verbatim message)", () => {
    const body = JSON.stringify({
      conflictingRequest: { message: "Key pair 'prod-deploy' already exists.", code: 409 },
    });
    expect(formatServiceError(apiErr(409, body))).toBe(
      "Key pair 'prod-deploy' already exists. (HTTP 409)",
    );
  });

  test("appends the HTTP code for a 400 parse failure", () => {
    const body = JSON.stringify({
      badRequest: { message: "Keypair data is invalid: failed to parse public key.", code: 400 },
    });
    expect(formatServiceError(apiErr(400, body))).toBe(
      "Keypair data is invalid: failed to parse public key. (HTTP 400)",
    );
  });

  test("appends the HTTP code for a 404 not-found", () => {
    const body = JSON.stringify({ itemNotFound: { message: "Keypair not found", code: 404 } });
    expect(formatServiceError(apiErr(404, body))).toBe("Keypair not found (HTTP 404)");
  });

  test("omits the suffix for a non-ApiError (no code available)", () => {
    expect(formatServiceError(new Error("network down"))).toBe("network down");
  });
});
