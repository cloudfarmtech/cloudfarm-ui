/**
 * use-create-secret.test.ts — unit tests for the tracked create-secret
 * launcher behind `/key-manager`'s `CreateSecretDialog`.
 *
 * Barbican's `createSecret` is MOCKED (no real network); `trackOperation`
 * and the operations STORE stay REAL, so the failure lifecycle (pending → error)
 * is exercised end to end and `fail` can be read straight off the store — the
 * same real-store idiom `use-backup-actions.test.ts` uses for its delete
 * fan-out, rather than merely asserting `create` rejects. `hasService` is
 * mocked to drive the catalog-miss branch deterministically.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import { useOperationsStore } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { KEY_MANAGER_CATALOG_MISSING_MESSAGE } from "@/app/[type]/_components/key-manager-config";

vi.mock("@/lib/openstack/barbican", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/barbican")>();
  return {
    ...actual,
    createSecret: vi.fn(),
  };
});

let barbicanDeployed = true;
vi.mock("@/lib/openstack/catalog", () => ({
  hasService: () => barbicanDeployed,
}));

import * as barbican from "@/lib/openstack/barbican";
import { useCreateSecret } from "./use-create-secret";

const mockCreateSecret = vi.mocked(barbican.createSecret);

/** Barbican's flat `{code, title, description}` envelope, as `errors.ts` parses it. */
function barbicanFault(status: number, description: string): ApiError {
  return new ApiError(
    "request failed",
    status,
    "unknown",
    JSON.stringify({ code: status, title: "fault", description }),
  );
}

/** Barbican's own 500 — no field attribution, passed through verbatim. */
const deployment500 = () =>
  barbicanFault(500, "Secret creation failure seen - please contact site administrator.");

/** The realistic race: an expiration valid when picked, expired by the time it lands. */
const expiration400 = () =>
  barbicanFault(
    400,
    "Provided object does not match schema 'Secret': 'expiration' is before current time. Invalid property: 'expiration'",
  );

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { Wrapper, invalidateSpy };
}

/** Read the latest operation off the (real) store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

const body = () => ({
  secret_type: "opaque",
  payload: "hunter2",
  payload_content_type: "text/plain",
});

beforeEach(() => {
  vi.clearAllMocks();
  barbicanDeployed = true;
  useOperationsStore.getState().clear();
});

describe("useCreateSecret — success", () => {
  it("invalidates qk.keyManager.all (never secretContainers), names the toast, and closes via onSuccess", async () => {
    mockCreateSecret.mockResolvedValue({ id: "sec-1", secretRef: "https://x/secrets/sec-1" });
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });
    const onSuccess = vi.fn();

    act(() => {
      result.current.launch({ ...body(), name: "prod-tls" }, { onSuccess });
    });

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(onSuccess).toHaveBeenCalledWith({ id: "sec-1", label: "prod-tls" });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.keyManager.all });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: qk.secretContainers.all });

    expect(liveOp().status).toBe("success");
    expect(liveOp().title).toBe("Created Secret prod-tls");
  });

  it("a nameless secret's PENDING title omits the name and trails an ellipsis, never a filler word", async () => {
    let resolveCreate!: (v: { id: string; secretRef: string }) => void;
    mockCreateSecret.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });

    act(() => {
      result.current.launch(body());
    });

    await waitFor(() => expect(liveOp()).toBeDefined());
    expect(liveOp().title).toBe("Creating Secret…");

    resolveCreate({ id: "sec-2", secretRef: "https://x/secrets/sec-2" });
    await waitFor(() => expect(liveOp().status).toBe("success"));
  });

  it("falls back to the short id for a nameless secret, on both title and label", async () => {
    mockCreateSecret.mockResolvedValue({
      id: "11111111-2222-3333-4444-555555555555",
      secretRef: "https://x/secrets/1111",
    });
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });
    const onSuccess = vi.fn();

    act(() => {
      result.current.launch(body(), { onSuccess });
    });

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    const label = onSuccess.mock.calls[0][0].label;
    expect(label).not.toBe("");
    expect(liveOp().title).toBe(`Created Secret ${label}`);
  });
});

describe("useCreateSecret — failure with NO field attribution (Barbican's 500)", () => {
  it("drives the tracked op to a REAL error, framed with the create-error voice, and never calls onFieldFault", async () => {
    mockCreateSecret.mockRejectedValue(deployment500());
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });
    const onSuccess = vi.fn();
    const onFieldFault = vi.fn();

    act(() => {
      result.current.launch(body(), { onSuccess, onFieldFault });
    });

    await waitFor(() => expect(liveOp()?.status).toBe("error"));

    expect(liveOp().error).toBe(
      "We couldn’t create the secret. Secret creation failure seen - please contact site administrator.",
    );
    // dropCodeOnOverride: true — the toaster must not double-append the HTTP code.
    expect(liveOp().errorCode).toBeUndefined();
    // Nameless: the pending/error title omits the name slot entirely
    // rather than filling it with a synthesized word.
    expect(liveOp().title).toBe("Failed to create Secret");
    expect(onFieldFault).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("a NAMED secret's error title reads 'Failed to create Secret <name>', never 'Key Manager' or a third clause", async () => {
    mockCreateSecret.mockRejectedValue(deployment500());
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });

    act(() => {
      result.current.launch({ ...body(), name: "lb-new-tls" });
    });

    await waitFor(() => expect(liveOp()?.status).toBe("error"));

    expect(liveOp().title).toBe("Failed to create Secret lb-new-tls");
  });

  it("never lets the rejected op escape as an unhandled promise rejection", async () => {
    mockCreateSecret.mockRejectedValue(deployment500());
    const onUnhandled = vi.fn();
    process.on("unhandledRejection", onUnhandled);
    try {
      const { Wrapper } = wrapper();
      const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });

      act(() => {
        result.current.launch(body());
      });

      await waitFor(() => expect(liveOp()?.status).toBe("error"));
      // Give any stray unhandled-rejection microtask a turn to surface.
      await new Promise((r) => setTimeout(r, 0));
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("useCreateSecret — failure WITH field attribution", () => {
  it("still settles the op into an error toast AND calls onFieldFault with the coded, formatted fault", async () => {
    mockCreateSecret.mockRejectedValue(expiration400());
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });
    const onFieldFault = vi.fn();

    act(() => {
      result.current.launch(body(), { onFieldFault });
    });

    await waitFor(() => expect(liveOp()?.status).toBe("error"));

    // The toast carries the FRAMED, code-less body (matches the no-field case).
    expect(liveOp().error).toContain("We couldn’t create the secret.");
    expect(liveOp().error).toContain("is before current time");

    // The dialog's inline seam fires exactly once, naming the field, with the
    // legacy coded format (`formatFault`) preserved for the field-level display.
    expect(onFieldFault).toHaveBeenCalledTimes(1);
    expect(onFieldFault).toHaveBeenCalledWith({
      message: expect.stringContaining("(HTTP 400)"),
      field: "expiration",
    });
  });
});

describe("useCreateSecret — non-ApiError failure (catalog miss / no active project)", () => {
  it("shows 'Please try again.' when Barbican IS in the catalog (session/project miss)", async () => {
    barbicanDeployed = true;
    mockCreateSecret.mockRejectedValue(new Error("No barbican endpoint in catalog — …"));
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });

    act(() => {
      result.current.launch(body());
    });

    await waitFor(() => expect(liveOp()?.status).toBe("error"));
    expect(liveOp().error).toBe("We couldn’t create the secret. Please try again.");
  });

  it("shows the catalog-miss message VERBATIM when Barbican is absent from the region", async () => {
    barbicanDeployed = false;
    mockCreateSecret.mockRejectedValue(new Error("No barbican endpoint in catalog — …"));
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCreateSecret(), { wrapper: Wrapper });

    act(() => {
      result.current.launch(body());
    });

    await waitFor(() => expect(liveOp()?.status).toBe("error"));
    expect(liveOp().error).toBe(`We couldn’t create the secret. ${KEY_MANAGER_CATALOG_MISSING_MESSAGE}`);
    // Never the raw service codename or endpoint path from the thrown Error.
    expect(liveOp().error).not.toContain("barbican");
    expect(liveOp().error).not.toContain("catalog");
  });
});
