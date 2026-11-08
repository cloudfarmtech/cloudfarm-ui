/**
 * use-certificate-actions.test.ts — deleting a PENDING SIGNING REQUEST must reach
 * the containers collection and take both member secrets with it.
 *
 * A pending row's id is a CONTAINER uuid. Handing it to `deleteSecret`, i.e.
 * `DELETE /v1/secrets/{containerUuid}`, 404s because containers and secrets are
 * separate namespaces — and because the Certificates list deliberately hides
 * the request's two member secrets, there would be no other way to remove
 * them. A stored PRIVATE KEY would be undeletable from the console.
 *
 * Barbican is MOCKED (no network). `trackBulkOperation` is left REAL so the
 * outcome classification and the verbatim fault are genuinely exercised —
 * the same stance `use-k8s-list-actions.test.ts` takes.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * Mocked at the TRANSPORT boundary, not at `barbican.ts`'s exports.
 *
 * "The delete calls the wrong collection" is a claim about the URL that goes
 * out, so the assertions have to be able to read it. Stubbing `deleteSecret`
 * and `deleteContainer` would prove only that some function was called — and,
 * worse, `retireSigningRequest` calls barbican.ts's own bindings, which a
 * module-level stub never replaces, so such a test would be measuring
 * nothing. `barbican.ts` is entirely REAL here; only `apiFetch` and the
 * service catalog are stubbed, so every request the delete makes is recorded
 * with its method and its full path.
 */
const requests: Array<{ path: string; method: string }> = [];

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async (path: string, init?: RequestInit) => {
      requests.push({ path, method: init?.method ?? "GET" });
      return respond(path, init?.method ?? "GET");
    }),
  };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/staging/barbican/v1",
}));

import { ApiError as ApiErrorClass } from "@/lib/api";
import { useOperationsStore } from "@/lib/notifications";
import { useCertificateActions } from "./use-certificate-actions";

/** What the stubbed transport answers with, per request. Overridable per test. */
let failSecretDelete = false;

function respond(path: string, method: string): unknown {
  if (method === "GET" && path.endsWith("/containers/req-1")) return PENDING_RECORD;
  if (method === "DELETE" && path.includes("/secrets/") && failSecretDelete) {
    throw new ApiErrorClass(
      "Secret is in use.",
      409,
      "unknown",
      JSON.stringify({ code: 409, title: "Conflict", description: "Secret is in use." }),
    );
  }
  return undefined;
}

const BASE = "/api/openstack/staging/barbican/v1";
const deletes = () => requests.filter((r) => r.method === "DELETE").map((r) => r.path);

const KEY_REF = "https://barbican.internal/v1/secrets/key-1";
const CSR_REF = "https://barbican.internal/v1/secrets/csr-1";

const PENDING_RECORD = {
  container_ref: "https://barbican.internal/v1/containers/req-1",
  name: "shop-renewal",
  status: "ACTIVE",
  type: "generic",
  created: "2026-08-29T00:00:00",
  updated: "2026-08-29T00:00:00",
  creator_id: null,
  secret_refs: [
    { name: "private_key", secret_ref: KEY_REF },
    { name: "certificate_request", secret_ref: CSR_REF },
  ],
  consumers: [],
};

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

/** Same shape as `wrapper`, but hands back the client's own
 *  `invalidateQueries` spy so a test can assert on which roots a delete
 *  actually invalidates. */
function wrapperWithSpy() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { Wrapper, invalidateSpy };
}

/** Read the single live operation off the (real) notifications store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

beforeEach(() => {
  requests.length = 0;
  failSecretDelete = false;
  useOperationsStore.setState({ operations: [] });
});

describe("useCertificateActions — deleting a pending signing request", () => {
  it("issues the CONTAINER call, never the secrets one, for the record's id", async () => {
    const { result } = renderHook(() => useCertificateActions(), { wrapper });

    await act(async () => {
      await result.current.removeCertificates([
        { id: "req-1", label: "shop-renewal", kind: "pending" },
      ]);
    });

    expect(deletes()).toContain(`${BASE}/containers/req-1`);
    // A container uuid handed to the secrets collection is a 404, not a delete.
    expect(deletes()).not.toContain(`${BASE}/secrets/req-1`);
  });

  it("deletes BOTH member secrets, so no private key is stranded", async () => {
    const { result } = renderHook(() => useCertificateActions(), { wrapper });

    await act(async () => {
      await result.current.removeCertificates([
        { id: "req-1", label: "shop-renewal", kind: "pending" },
      ]);
    });

    expect(deletes()).toContain(`${BASE}/secrets/key-1`);
    expect(deletes()).toContain(`${BASE}/secrets/csr-1`);
  });

  it("deletes the members BEFORE the container", async () => {
    // The order is load-bearing (`retireSigningRequest`'s own note): Barbican
    // drops a deleted secret from its container's `secret_refs`, so
    // members-first means a failed container DELETE still leaves a record
    // that no longer matches `isCsrContainer` — it stops being a pending row
    // rather than lingering with its key already gone. Container-first would
    // instead orphan both secrets, because deleting a container does not
    // delete them (see `barbican.ts`).
    const { result } = renderHook(() => useCertificateActions(), { wrapper });
    await act(async () => {
      await result.current.removeCertificates([
        { id: "req-1", label: "shop-renewal", kind: "pending" },
      ]);
    });

    expect(deletes()).toEqual([
      `${BASE}/secrets/key-1`,
      `${BASE}/secrets/csr-1`,
      `${BASE}/containers/req-1`,
    ]);
  });

  it("fails the delete, with the verbatim fault, when a member secret survives", async () => {
    // Removal IS the operator's intent here, unlike the CSR completion path
    // where cleanup is best-effort. A member left behind means the private
    // key is still stored, so this must not report success.
    failSecretDelete = true;

    const { result } = renderHook(() => useCertificateActions(), { wrapper });
    await act(async () => {
      await result.current.removeCertificates([
        { id: "req-1", label: "shop-renewal", kind: "pending" },
      ]);
    });

    await waitFor(() => expect(liveOp()?.status).toBe("error"));
    expect(liveOp()?.error).toContain("Secret is in use.");
    // And the container is NOT retired behind a failed member delete.
    expect(deletes()).not.toContain(`${BASE}/containers/req-1`);
  });

  it("still deletes an ordinary certificate through the secrets collection", async () => {
    const { result } = renderHook(() => useCertificateActions(), { wrapper });

    await act(async () => {
      await result.current.removeCertificates([{ id: "cert-1", label: "shop.example.com" }]);
    });

    expect(deletes()).toEqual([`${BASE}/secrets/cert-1`]);
    expect(requests.every((r) => !r.path.includes("/containers/"))).toBe(true);
  });

  it("invalidates the container-reading roots too, not just the key-manager list", async () => {
    // `deleteOne` for a pending row goes through `retireSigningRequest`,
    // which deletes a Barbican CONTAINER — so `/secret-containers` and the
    // detail page's "Used in containers" section need invalidating as well,
    // or a just-retired signing request's container can sit stale under the
    // global 30s `staleTime`.
    const { Wrapper, invalidateSpy } = wrapperWithSpy();
    const { result } = renderHook(() => useCertificateActions(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.removeCertificates([
        { id: "req-1", label: "shop-renewal", kind: "pending" },
      ]);
    });

    expect(invalidateSpy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["key-manager"] }));
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["secret-containers"] }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["key-manager-detail"] }),
    );
  });
});

