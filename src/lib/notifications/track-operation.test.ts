/**
 * @vitest-environment node
 */
/**
 * track-operation.test.ts — unit tests for the detached `trackOperation`
 * primitive: it drives ONE store-backed operation through pending → processing →
 * success | error against an injected store, fully decoupled from any React
 * lifecycle (the create page can unmount mid-flight and the op keeps running).
 *
 * The store is injected as a plain object of the four lifecycle actions, so the
 * lifecycle is asserted without zustand / sonner / React.
 */

import { describe, it, expect, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { trackOperation, type TrackStore } from "./track-operation";

/** A fake store recording the lifecycle calls in order. */
function makeStore() {
  const calls: string[] = [];
  let counter = 0;
  const store: TrackStore & {
    calls: string[];
    started: { title: string; description?: string; resource?: unknown }[];
    succeeded: { id: string; patch?: Record<string, unknown> }[];
    accepted: { id: string; patch?: Record<string, unknown> }[];
    failed: { id: string; message: string; patch?: Record<string, unknown> }[];
    processed: string[];
    progress: number[];
  } = {
    calls,
    started: [],
    succeeded: [],
    accepted: [],
    failed: [],
    processed: [],
    progress: [],
    start: vi.fn((input) => {
      calls.push("start");
      store.started.push(input);
      counter += 1;
      return `op-${counter}`;
    }),
    setProcessing: vi.fn((id) => {
      calls.push("setProcessing");
      store.processed.push(id);
    }),
    setProgress: vi.fn((_id: string, percent: number) => {
      store.progress.push(percent);
    }),
    succeed: vi.fn((id, patch) => {
      calls.push("succeed");
      store.succeeded.push({ id, patch });
    }),
    accept: vi.fn((id, patch) => {
      calls.push("accept");
      store.accepted.push({ id, patch });
    }),
    warn: vi.fn(() => {
      calls.push("warn");
    }),
    fail: vi.fn((id, message, patch) => {
      calls.push("fail");
      store.failed.push({ id, message, patch });
    }),
  };
  return store;
}

describe("trackOperation — start", () => {
  it("registers a pending op with the title/description/resource and returns its id", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "Creating volume data-01",
        description: "100 GiB",
        resource: { type: "volume", name: "data-01" },
        run: async () => "vol-1",
      },
      store,
    );

    expect(handle.id).toBe("op-1");
    expect(store.started[0]).toEqual({
      title: "Creating volume data-01",
      description: "100 GiB",
      resource: { type: "volume", name: "data-01" },
    });
    await handle.result;
  });
});

describe("trackOperation — happy path (no poll)", () => {
  it("calls succeed with the success title and resolves with the run data", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "Creating volume",
        successTitle: "Volume created",
        run: async () => "vol-1",
      },
      store,
    );

    await expect(handle.result).resolves.toBe("vol-1");
    expect(store.calls).toEqual(["start", "succeed"]);
    expect(store.succeeded[0].patch).toMatchObject({ title: "Volume created" });
  });

  it("does NOT call setProcessing when there is no poll", async () => {
    const store = makeStore();
    await trackOperation(
      { title: "x", run: async () => 1 },
      store,
    ).result;
    expect(store.setProcessing).not.toHaveBeenCalled();
  });

  it("resolves the success title from a function of the data", async () => {
    const store = makeStore();
    await trackOperation(
      {
        title: "Assigning floating IP",
        successTitle: (ip: string) => `Floating IP ${ip} assigned`,
        run: async () => "203.0.113.10",
      },
      store,
    ).result;
    expect(store.succeeded[0].patch).toMatchObject({
      title: "Floating IP 203.0.113.10 assigned",
    });
  });

  it("runs onSuccess with the data after succeed", async () => {
    const store = makeStore();
    const onSuccess = vi.fn();
    await trackOperation(
      { title: "x", run: async () => "d", onSuccess },
      store,
    ).result;
    expect(onSuccess).toHaveBeenCalledWith("d");
  });
});

describe("trackOperation — poll (processing phase)", () => {
  it("moves to processing then succeeds, awaiting the poll in between", async () => {
    const store = makeStore();
    const order: string[] = [];
    const handle = trackOperation(
      {
        title: "Creating instance",
        run: async () => {
          order.push("run");
          return "srv-1";
        },
        poll: async (id) => {
          order.push(`poll:${id}`);
        },
        successTitle: "Instance created",
      },
      store,
    );

    await handle.result;
    expect(order).toEqual(["run", "poll:srv-1"]);
    expect(store.calls).toEqual(["start", "setProcessing", "succeed"]);
  });

  it("fails (not succeeds) when the poll rejects, after entering processing", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "Creating instance",
        run: async () => "srv-1",
        poll: async () => {
          throw new Error("No valid host was found");
        },
      },
      store,
    );

    await expect(handle.result).rejects.toThrow("No valid host was found");
    expect(store.calls).toEqual(["start", "setProcessing", "fail"]);
    expect(store.failed[0].message).toBe("No valid host was found");
  });
});

describe("trackOperation — failure", () => {
  it("calls fail with the extracted error message and rejects the result", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "Creating volume",
        run: async () => {
          throw new Error("Quota exceeded");
        },
      },
      store,
    );

    await expect(handle.result).rejects.toThrow("Quota exceeded");
    expect(store.failed[0].message).toBe("Quota exceeded");
    expect(store.succeed).not.toHaveBeenCalled();
  });

  it("surfaces the OpenStack service message AND the HTTP code from an ApiError body", async () => {
    const store = makeStore();
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    const handle = trackOperation(
      {
        title: "Importing key pair",
        run: async () => {
          throw new ApiError("Request failed (409).", 409, "unknown", body);
        },
      },
      store,
    );
    await expect(handle.result).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("Key pair 'web' already exists.");
    expect(store.failed[0].patch?.errorCode).toBe(409);
  });

  it("attaches no errorCode for a generic bodyless failure", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "x",
        run: async () => {
          throw new ApiError("Request failed (500).", 500, "unavailable");
        },
      },
      store,
    );
    await expect(handle.result).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("Request failed (500).");
    expect(store.failed[0].patch?.errorCode).toBeUndefined();
  });

  it("uses a generic fallback message for a non-Error throw", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "x",
        run: async () => {
          throw "boom";
        },
      },
      store,
    );
    await expect(handle.result).rejects.toBeDefined();
    expect(store.failed[0].message).toMatch(/we couldn't complete that request/i);
  });

  it("honors an errorMessage override function", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "Assigning floating IP",
        run: async () => {
          throw new Error("multiple ports — choose one");
        },
        errorMessage: (err) =>
          `web-01 created, but floating IP assignment failed: ${(err as Error).message}`,
      },
      store,
    );
    await expect(handle.result).rejects.toThrow();
    expect(store.failed[0].message).toBe(
      "web-01 created, but floating IP assignment failed: multiple ports — choose one",
    );
  });

  it("keeps the parsed errorCode alongside an errorMessage override when the body is parseable", async () => {
    const store = makeStore();
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    const handle = trackOperation(
      {
        title: "Importing key pair",
        run: async () => {
          throw new ApiError("Request failed (409).", 409, "unknown", body);
        },
        errorMessage: "web-01 created, but key pair import failed.",
      },
      store,
    );
    await expect(handle.result).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("web-01 created, but key pair import failed.");
    expect(store.failed[0].patch?.errorCode).toBe(409);
  });

  it("attaches no errorCode for an errorMessage override when the underlying error is unparseable", async () => {
    const store = makeStore();
    const handle = trackOperation(
      {
        title: "x",
        run: async () => {
          throw new Error("boom");
        },
        errorMessage: "friendly override",
      },
      store,
    );
    await expect(handle.result).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("friendly override");
    expect(store.failed[0].patch?.errorCode).toBeUndefined();
  });

  it("attaches a Retry action to the failed op when `retry` is provided", async () => {
    const store = makeStore();
    const retry = vi.fn();
    const handle = trackOperation(
      {
        title: "x",
        run: async () => {
          throw new Error("nope");
        },
        retry,
      },
      store,
    );
    await expect(handle.result).rejects.toThrow();
    const action = store.failed[0].patch?.action as { label: string; onClick: () => void };
    expect(action.label).toBe("Retry");
    action.onClick();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("runs onError after fail", async () => {
    const store = makeStore();
    const onError = vi.fn();
    const handle = trackOperation(
      {
        title: "x",
        run: async () => {
          throw new Error("e");
        },
        onError,
      },
      store,
    );
    await expect(handle.result).rejects.toThrow();
    expect(onError).toHaveBeenCalled();
  });
});

/**
 * Determinate progress — the object-upload path. Everything else in the console
 * reports status transitions rather than fractions, so `report` is optional and
 * an op that never calls it shows the spinner alone, with no rail.
 */
describe("trackOperation — determinate progress", () => {
  it("hands the run a reporter that writes through to the store", async () => {
    const store = makeStore();
    await trackOperation(
      {
        title: "Uploading 3 files",
        run: async (report) => {
          report?.(12);
          report?.(64);
          report?.(100);
          return "done";
        },
      },
      store,
    ).result;

    expect(store.progress).toEqual([12, 64, 100]);
  });

  it("never touches progress for a run that does not report", async () => {
    const store = makeStore();
    await trackOperation({ title: "x", run: async () => 1 }, store).result;
    expect(store.setProgress).not.toHaveBeenCalled();
    expect(store.progress).toEqual([]);
  });
});
