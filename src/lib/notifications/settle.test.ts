/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import type { TrackStore } from "./track-operation";
import {
  buildErrorPatch,
  buildSuccessPatch,
  extractOperationFault,
  settleOperation,
} from "./settle";

function makeStore() {
  const calls: string[] = [];
  let n = 0;
  const store: TrackStore & {
    calls: string[];
    succeeded: { id: string; patch?: Record<string, unknown> }[];
    accepted: { id: string; patch?: Record<string, unknown> }[];
    warned: { id: string; patch?: Record<string, unknown> }[];
    failed: { id: string; message: string; patch?: Record<string, unknown> }[];
  } = {
    calls,
    succeeded: [],
    accepted: [],
    warned: [],
    failed: [],
    start: vi.fn(() => `op-${++n}`),
    setProcessing: vi.fn(() => void calls.push("setProcessing")),
    setProgress: () => {},
    succeed: vi.fn((id, patch) => void (calls.push("succeed"), store.succeeded.push({ id, patch }))),
    accept: vi.fn((id, patch) => void (calls.push("accept"), store.accepted.push({ id, patch }))),
    warn: vi.fn((id, patch) => void (calls.push("warn"), store.warned.push({ id, patch }))),
    fail: vi.fn((id, message, patch) => void (calls.push("fail"), store.failed.push({ id, message, patch }))),
  };
  return store;
}

describe("extractOperationFault", () => {
  it("parses the OpenStack service message + HTTP code from an ApiError body", () => {
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    expect(extractOperationFault(new ApiError("Request failed (409).", 409, "unknown", body))).toEqual({
      message: "Key pair 'web' already exists.",
      code: 409,
    });
  });
  it("falls back to the bare ApiError message with NO code for a bodyless failure", () => {
    expect(extractOperationFault(new ApiError("Request failed (500).", 500, "unavailable"))).toEqual({
      message: "Request failed (500).",
    });
  });
  it("honours a string override (verbatim, no parse) when the error has no parseable code", () => {
    expect(extractOperationFault(new Error("x"), "friendly")).toEqual({ message: "friendly" });
  });
  it("honours a function override when the error has no parseable code", () => {
    expect(extractOperationFault(new Error("boom"), (e) => `wrap: ${(e as Error).message}`)).toEqual({
      message: "wrap: boom",
    });
  });
  it("keeps the parsed fault code alongside a string override (override replaces the message only)", () => {
    const body = JSON.stringify({ badRequest: { message: "Volume is in-use.", code: 400 } });
    expect(
      extractOperationFault(new ApiError("Request failed (400).", 400, "unknown", body), "friendly override"),
    ).toEqual({ message: "friendly override", code: 400 });
  });
  it("keeps the parsed fault code alongside a function override", () => {
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    expect(
      extractOperationFault(
        new ApiError("Request failed (409).", 409, "unknown", body),
        (err) => `overridden: ${(err as ApiError).message}`,
      ),
    ).toEqual({ message: "overridden: Request failed (409).", code: 409 });
  });
  it("uses the generic fallback for a non-Error throw", () => {
    expect(extractOperationFault("nope").message).toMatch(/we couldn't complete that request/i);
  });
});

describe("buildErrorPatch", () => {
  it("returns undefined when nothing is set", () => {
    expect(buildErrorPatch({})).toBeUndefined();
  });
  it("assembles title + errorCode + Retry action", () => {
    const retry = vi.fn();
    const patch = buildErrorPatch({ title: "Failed to create Volume v1", code: 409, retry })!;
    expect(patch.title).toBe("Failed to create Volume v1");
    expect(patch.errorCode).toBe(409);
    expect(patch.action?.label).toBe("Retry");
    patch.action!.onClick();
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("buildSuccessPatch", () => {
  it("returns undefined when empty, else assembles title/description/action", () => {
    expect(buildSuccessPatch({})).toBeUndefined();
    expect(buildSuccessPatch({ title: "Created Volume v1", description: "100 GiB" })).toEqual({
      title: "Created Volume v1",
      description: "100 GiB",
    });
  });
});

describe("settleOperation", () => {
  it("no poll: run → succeed, in order, resolving with the data", async () => {
    const store = makeStore();
    await expect(
      settleOperation(store, "op-1", { run: async () => "vol-1", successTitle: "Volume created" }),
    ).resolves.toBe("vol-1");
    expect(store.calls).toEqual(["succeed"]);
    expect(store.succeeded[0].patch).toMatchObject({ title: "Volume created" });
  });
  it("poll: setProcessing → poll → succeed", async () => {
    const store = makeStore();
    const order: string[] = [];
    await settleOperation(store, "op-1", {
      run: async () => (order.push("run"), "srv-1"),
      poll: async (d) => void order.push(`poll:${d}`),
    });
    expect(order).toEqual(["run", "poll:srv-1"]);
    expect(store.calls).toEqual(["setProcessing", "succeed"]);
  });
  it("onAccepted fires with the run data BEFORE the poll — a list can refresh while provisioning", async () => {
    const store = makeStore();
    const order: string[] = [];
    await settleOperation(store, "op-1", {
      run: async () => (order.push("run"), "vol-1"),
      onAccepted: (d) => void order.push(`accepted:${d}`),
      poll: async () => void order.push("poll"),
      onSuccess: () => void order.push("success"),
    });
    expect(order).toEqual(["run", "accepted:vol-1", "poll", "success"]);
  });

  it("onAccepted still fires for a poll-less op (landing beside onSuccess)", async () => {
    const store = makeStore();
    const order: string[] = [];
    await settleOperation(store, "op-1", {
      run: async () => "net-1",
      onAccepted: () => void order.push("accepted"),
      onSuccess: () => void order.push("success"),
    });
    expect(order).toEqual(["accepted", "success"]);
  });

  it("a throwing onAccepted never turns an accepted create into a failure", async () => {
    // The run already succeeded — a broken list refresh must not be reported as
    // a create failure, and the poll must still run.
    const store = makeStore();
    const order: string[] = [];
    await expect(
      settleOperation(store, "op-1", {
        run: async () => "srv-1",
        onAccepted: () => {
          throw new Error("query client exploded");
        },
        poll: async () => void order.push("poll"),
      }),
    ).resolves.toBe("srv-1");
    expect(order).toEqual(["poll"]);
    expect(store.calls).toEqual(["setProcessing", "succeed"]);
    expect(store.failed).toEqual([]);
  });

  it("onAccepted does NOT fire when run itself rejects", async () => {
    const store = makeStore();
    const onAccepted = vi.fn();
    await expect(
      settleOperation(store, "op-1", {
        run: async () => {
          throw new Error("quota exceeded");
        },
        onAccepted,
      }),
    ).rejects.toThrow("quota exceeded");
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("failure: parses the fault, fails with the code, and rejects", async () => {
    const store = makeStore();
    const body = JSON.stringify({ badRequest: { message: "Volume is in-use.", code: 400 } });
    await expect(
      settleOperation(store, "op-1", {
        run: async () => {
          throw new ApiError("Request failed (400).", 400, "unknown", body);
        },
      }),
    ).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("Volume is in-use.");
    expect(store.failed[0].patch?.errorCode).toBe(400);
    expect(store.succeed).not.toHaveBeenCalled();
  });

  it("failure + errorMessage override + parseable body (no dropCodeOnOverride): override message, parsed errorCode kept (trackOperation's default)", async () => {
    const store = makeStore();
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    await expect(
      settleOperation(store, "op-1", {
        run: async () => {
          throw new ApiError("Request failed (409).", 409, "unknown", body);
        },
        errorMessage: "web-01 created, but key pair import failed.",
      }),
    ).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("web-01 created, but key pair import failed.");
    expect(store.failed[0].patch?.errorCode).toBe(409);
  });

  it("failure + errorMessage override + unparseable error (no dropCodeOnOverride): override message, no errorCode", async () => {
    const store = makeStore();
    await expect(
      settleOperation(store, "op-1", {
        run: async () => {
          throw new Error("boom");
        },
        errorMessage: "friendly override",
      }),
    ).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("friendly override");
    expect(store.failed[0].patch?.errorCode).toBeUndefined();
  });

  it("failure + errorMessage override + dropCodeOnOverride: override message, NO errorCode (useTrackedMutation's behavior)", async () => {
    const store = makeStore();
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    await expect(
      settleOperation(store, "op-1", {
        run: async () => {
          throw new ApiError("Request failed (409).", 409, "unknown", body);
        },
        errorMessage: "friendly override",
        dropCodeOnOverride: true,
      }),
    ).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("friendly override");
    expect(store.failed[0].patch?.errorCode).toBeUndefined();
  });

  it("dropCodeOnOverride with NO override still keeps the parsed errorCode", async () => {
    const store = makeStore();
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'web' already exists.", code: 409 } });
    await expect(
      settleOperation(store, "op-1", {
        run: async () => {
          throw new ApiError("Request failed (409).", 409, "unknown", body);
        },
        dropCodeOnOverride: true,
      }),
    ).rejects.toBeDefined();
    expect(store.failed[0].message).toBe("Key pair 'web' already exists.");
    expect(store.failed[0].patch?.errorCode).toBe(409);
  });
});

describe("settleOperation — terminal outcome", () => {
  it("defaults to succeed(): a confirmed change reports past-tense success", async () => {
    const store = makeStore();
    await settleOperation(store, "op-1", {
      run: async () => "ok",
      successTitle: "Created Network web",
    });

    expect(store.calls).toEqual(["succeed"]);
    expect(store.accepted).toEqual([]);
  });

  it("terminal: 'accepted' ends the op without claiming completion", async () => {
    const store = makeStore();
    await settleOperation(store, "op-1", {
      run: async () => "ok",
      terminal: "accepted",
      successTitle: "Volume “data-01” is being created",
      successDescription: "Provisioning from the snapshot.",
    });

    expect(store.calls).toEqual(["accept"]);
    expect(store.succeed).not.toHaveBeenCalled();
    expect(store.accepted[0].patch).toMatchObject({
      title: "Volume “data-01” is being created",
      description: "Provisioning from the snapshot.",
    });
  });

  it("runs onSuccess for an accepted terminal too, so the list still refreshes", async () => {
    const store = makeStore();
    const onSuccess = vi.fn();
    await settleOperation(store, "op-1", {
      run: async () => "vol-1",
      terminal: "accepted",
      onSuccess,
    });

    expect(onSuccess).toHaveBeenCalledWith("vol-1");
  });

  it("a rejected run still fails, whatever the good-outcome terminal would be", async () => {
    const store = makeStore();
    await expect(
      settleOperation(store, "op-1", {
        run: async () => {
          throw new Error("Volume quota exceeded.");
        },
        terminal: "accepted",
      }),
    ).rejects.toThrow();

    expect(store.calls).toEqual(["fail"]);
    expect(store.failed[0].message).toBe("Volume quota exceeded.");
  });

  it("a throwing onSuccess rejects the call but never re-reports the settled op as failed", async () => {
    const store = makeStore();
    const onError = vi.fn();
    await expect(
      settleOperation(store, "op-1", {
        run: async () => "vol-1",
        successTitle: "Created Volume data-01",
        onSuccess: () => {
          throw new Error("router unavailable");
        },
        onError,
      }),
    ).rejects.toThrow("router unavailable");

    expect(store.calls).toEqual(["succeed"]);
    expect(store.fail).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("settleOperation — terminal resolution", () => {
  it("resolves a function terminal against the run data", async () => {
    const store = makeStore();

    await settleOperation(store, "op-1", {
      run: async () => ({ failed: 1 }),
      terminal: (data: { failed: number }) => (data.failed > 0 ? "warning" : "success"),
    });

    expect(store.warned).toEqual([{ id: "op-1", patch: undefined }]);
    expect(store.succeeded).toEqual([]);
  });

  it("still accepts a static terminal string", async () => {
    const store = makeStore();

    await settleOperation(store, "op-2", { run: async () => ({}), terminal: "accepted" });

    expect(store.accepted).toEqual([{ id: "op-2", patch: undefined }]);
  });

  it("defaults to success when no terminal is given", async () => {
    const store = makeStore();

    await settleOperation(store, "op-3", { run: async () => ({}) });

    expect(store.calls).toContain("succeed");
  });
});
