import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { useOperationsStore } from "./operations-store";
import { useTrackedMutation } from "./use-tracked-mutation";

const store = useOperationsStore;

afterEach(() => {
  store.getState().clear();
});

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

/** A promise whose resolution is controlled by the test. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const onlyOp = () => store.getState().operations[0];

describe("useTrackedMutation", () => {
  it("success path: resolves the op to success and invalidates the given keys", async () => {
    const { qc, wrapper } = makeWrapper();
    const invalidate = vi.spyOn(qc, "invalidateQueries");

    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async (_vars: { name: string }) => ({ id: "v1" }),
          messages: { pending: "Creating volume", success: "Volume created" },
          invalidateKeys: [["volumes", "list"]],
        }),
      { wrapper },
    );

    act(() => {
      result.current.mutate({ name: "web-01" });
    });

    await waitFor(() => expect(onlyOp()?.status).toBe("success"));
    expect(onlyOp().title).toBe("Volume created");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["volumes", "list"] });
  });

  it("operationId: live-reads the most recently started operation's id (best-effort, single-op)", async () => {
    const { wrapper } = makeWrapper();

    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async (_vars: { name: string }) => ({ id: "v1" }),
          messages: { pending: "Creating volume", success: "Volume created" },
        }),
      { wrapper },
    );

    expect(result.current.operationId).toBeUndefined();

    act(() => {
      result.current.mutate({ name: "web-01" });
    });

    await waitFor(() => expect(onlyOp()?.status).toBe("success"));
    // Read after the fact (event-handler-style access), not during render:
    // operationId must reflect the id of the operation actually started.
    const firstId = onlyOp().id;
    expect(result.current.operationId).toBe(firstId);

    // A second call updates the same live getter to the new operation's id,
    // proving this is a live read of the latest started operation rather
    // than a value frozen at an earlier render.
    act(() => {
      result.current.mutate({ name: "web-02" });
    });

    await waitFor(() => expect(store.getState().operations.length).toBe(2));
    const latest = store.getState().operations.at(-1)!;
    expect(latest.id).not.toBe(firstId);
    expect(result.current.operationId).toBe(latest.id);
  });

  it("error path: fails the op with the ApiError message", async () => {
    const { wrapper } = makeWrapper();

    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async () => {
            throw new ApiError("Request failed (409).", 409);
          },
          messages: { pending: "Deleting volume" },
        }),
      { wrapper },
    );

    act(() => {
      result.current.mutate(undefined as never);
    });

    await waitFor(() => expect(onlyOp()?.status).toBe("error"));
    expect(onlyOp().error).toBe("Request failed (409).");
  });

  it("error path: surfaces the parsed OpenStack service message + code from an ApiError body", async () => {
    const { wrapper } = makeWrapper();
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async () => {
            throw new ApiError("Request failed (409).", 409, "unknown", body);
          },
          messages: { pending: "Importing key pair" },
        }),
      { wrapper },
    );
    act(() => result.current.mutate(undefined as never));
    await waitFor(() => expect(onlyOp()?.status).toBe("error"));
    expect(onlyOp().error).toBe("Key pair 'web' already exists.");
    expect(onlyOp().errorCode).toBe(409);
  });

  it("error path (override): a caller-supplied `messages.error` drops the parsed errorCode even when the body is parseable", async () => {
    const { wrapper } = makeWrapper();
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async () => {
            throw new ApiError("Request failed (409).", 409, "unknown", body);
          },
          messages: {
            pending: "Importing key pair",
            error: () => "friendly override",
          },
        }),
      { wrapper },
    );
    act(() => result.current.mutate(undefined as never));
    await waitFor(() => expect(onlyOp()?.status).toBe("error"));
    expect(onlyOp().error).toBe("friendly override");
    expect(onlyOp().errorCode).toBeUndefined();
  });

  it("poll path: enters processing while polling, then success", async () => {
    const { wrapper } = makeWrapper();
    const gate = deferred<void>();

    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async () => ({ id: "v1" }),
          messages: { pending: "Creating volume", success: "Volume created" },
          pollUntilReady: () => gate.promise,
        }),
      { wrapper },
    );

    act(() => {
      result.current.mutate(undefined as never);
    });

    await waitFor(() => expect(onlyOp()?.status).toBe("processing"));

    act(() => gate.resolve());

    await waitFor(() => expect(onlyOp()?.status).toBe("success"));
  });

  it("poll failure: a rejected poll fails the op", async () => {
    const { wrapper } = makeWrapper();

    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async () => ({ id: "v1" }),
          messages: {
            pending: "Creating volume",
            error: () => "Volume entered an error state.",
          },
          pollUntilReady: async () => {
            throw new Error("error state");
          },
        }),
      { wrapper },
    );

    act(() => {
      result.current.mutate(undefined as never);
    });

    await waitFor(() => expect(onlyOp()?.status).toBe("error"));
    expect(onlyOp().error).toBe("Volume entered an error state.");
  });

  it("retry: attaches a Retry action on the error toast", async () => {
    const { wrapper } = makeWrapper();

    const { result } = renderHook(
      () =>
        useTrackedMutation({
          mutationFn: async () => {
            throw new Error("nope");
          },
          messages: { pending: "Deleting volume" },
          retry: true,
        }),
      { wrapper },
    );

    act(() => {
      result.current.mutate(undefined as never);
    });

    await waitFor(() => expect(onlyOp()?.status).toBe("error"));
    expect(onlyOp().action?.label).toBe("Retry");
    expect(typeof onlyOp().action?.onClick).toBe("function");
  });
});
