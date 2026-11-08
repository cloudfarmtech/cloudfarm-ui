/**
 * @vitest-environment node
 */
import { describe, it, expect, vi } from "vitest";

/**
 * use-create-server.test.ts — unit tests for the background-toast create flow.
 *
 * Tested units (pure, no React, no network — injected clients):
 *  1. submitSingleServer — image re-validation + payload + returns the new id.
 *  2. submitBatchServers — `return_reservation_id` + returns the reservation id.
 *  3. isServerActive — ACTIVE && task_state == null (readiness).
 *  4. serverCreateFault — ERROR/UNKNOWN/DELETED → fault.message (terminal set).
 *  5. hasNoKeyPair — the no-key-pair guard predicate.
 *
 * The pending→processing→success|error lifecycle + chaining is covered by the
 * `trackOperation` primitive tests; the poll engine by `poll.test.ts`.
 */

import {
  submitSingleServer,
  submitBatchServers,
  isServerActive,
  serverCreateFault,
  hasNoKeyPair,
  BATCH_CREATE_SUCCESS_BODY,
} from "./use-create-server";
import type { ServerCreateForm } from "@/app/[type]/new/_lib/server-payload";
import type { CreateServerResponse, BatchCreateServerResponse } from "@/lib/openstack/nova";

/** Minimal valid single-instance form (image boot, SSH key set). */
const singleForm: ServerCreateForm = {
  name: "test-vm",
  flavorRef: "flavor-1",
  bootSource: "image",
  imageRef: "img-1",
  networks: "auto",
  keyName: "my-key",
};

const singleResponse: CreateServerResponse = {
  server: { id: "srv-1", name: "test-vm", status: "BUILD" },
};

// ---------------------------------------------------------------------------
// 1. submitSingleServer
// ---------------------------------------------------------------------------

describe("submitSingleServer — payload + image re-validation", () => {
  function deps(over: Partial<Parameters<typeof submitSingleServer>[1]> = {}) {
    return {
      createServerFn: vi.fn().mockResolvedValue(singleResponse),
      getImageFn: vi.fn().mockResolvedValue({ status: "active" }),
      ...over,
    };
  }

  it("passes name, flavorRef, imageRef and networks to createServerFn", async () => {
    const d = deps();
    await submitSingleServer(singleForm, d);
    const [body] = (d.createServerFn as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(body.server.name).toBe("test-vm");
    expect(body.server.flavorRef).toBe("flavor-1");
    expect(body.server.imageRef).toBe("img-1");
    expect(body.server.networks).toBe("auto");
  });

  it("does NOT set return_reservation_id and defaults counts to 1", async () => {
    const d = deps();
    await submitSingleServer(singleForm, d);
    const [body] = (d.createServerFn as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(body.server.return_reservation_id).toBeUndefined();
    expect(body.server.min_count).toBe(1);
    expect(body.server.max_count).toBe(1);
  });

  it("returns the new server id", async () => {
    const d = deps();
    await expect(submitSingleServer(singleForm, d)).resolves.toBe("srv-1");
  });

  it("re-validates the image and throws (without POST) when it is not active", async () => {
    const d = deps({ getImageFn: vi.fn().mockResolvedValue({ status: "queued" }) });
    await expect(submitSingleServer(singleForm, d)).rejects.toThrow(/not active/i);
    expect(d.createServerFn).not.toHaveBeenCalled();
  });

  it("includes the actual status in the not-active error", async () => {
    const d = deps({ getImageFn: vi.fn().mockResolvedValue({ status: "deactivated" }) });
    await expect(submitSingleServer(singleForm, d)).rejects.toThrow("deactivated");
  });

  it("skips image re-validation when booting from a volume", async () => {
    const volForm: ServerCreateForm = {
      ...singleForm,
      bootSource: "volume",
      bootVolumeId: "vol-1",
      imageRef: undefined,
    };
    const d = deps();
    await submitSingleServer(volForm, d);
    expect(d.getImageFn).not.toHaveBeenCalled();
  });

  it("throws if Nova unexpectedly returns a reservation id for a single create", async () => {
    const d = deps({
      createServerFn: vi.fn().mockResolvedValue({ reservation_id: "r-x" }),
    });
    await expect(submitSingleServer(singleForm, d)).rejects.toThrow(/unexpected batch/i);
  });
});

// ---------------------------------------------------------------------------
// 2. submitBatchServers
// ---------------------------------------------------------------------------

describe("submitBatchServers — reservation_id", () => {
  const batchForm: ServerCreateForm = { ...singleForm, count: 3 };
  const batchResponse: BatchCreateServerResponse = { reservation_id: "r-abc123" };

  it("sets return_reservation_id: true and reflects count in min_count/max_count", async () => {
    const createServerFn = vi.fn().mockResolvedValue(batchResponse);
    await submitBatchServers(batchForm, { createServerFn });
    const [body] = createServerFn.mock.calls[0];
    expect(body.server.return_reservation_id).toBe(true);
    expect(body.server.max_count).toBe(3);
    expect(body.server.min_count).toBe(3);
  });

  it("returns the reservation id", async () => {
    const createServerFn = vi.fn().mockResolvedValue(batchResponse);
    await expect(submitBatchServers(batchForm, { createServerFn })).resolves.toBe("r-abc123");
  });

  it("throws if Nova returns a single-server response for a batch create", async () => {
    const createServerFn = vi.fn().mockResolvedValue(singleResponse);
    await expect(submitBatchServers(batchForm, { createServerFn })).rejects.toThrow(
      /expected a reservation id/i,
    );
  });
});

// ---------------------------------------------------------------------------
// 3. isServerActive
// ---------------------------------------------------------------------------

describe("isServerActive — readiness predicate", () => {
  it("true only for ACTIVE with a null task_state", () => {
    expect(isServerActive({ status: "ACTIVE", "OS-EXT-STS:task_state": null })).toBe(true);
  });

  it("false while ACTIVE but a task is still running (e.g. networking)", () => {
    expect(isServerActive({ status: "ACTIVE", "OS-EXT-STS:task_state": "spawning" })).toBe(false);
  });

  it("false for BUILD", () => {
    expect(isServerActive({ status: "BUILD", "OS-EXT-STS:task_state": "spawning" })).toBe(false);
  });

  it("false for ERROR", () => {
    expect(isServerActive({ status: "ERROR", "OS-EXT-STS:task_state": null })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. serverCreateFault
// ---------------------------------------------------------------------------

describe("serverCreateFault — terminal-failure predicate", () => {
  it("surfaces fault.message on ERROR", () => {
    expect(
      serverCreateFault({ status: "ERROR", fault: { message: "No valid host was found" } }),
    ).toBe("No valid host was found");
  });

  it("treats UNKNOWN as a terminal failure", () => {
    expect(serverCreateFault({ status: "UNKNOWN", fault: { message: "host down" } })).toBe(
      "host down",
    );
  });

  it("treats DELETED (new instance) as a terminal failure", () => {
    expect(serverCreateFault({ status: "DELETED", fault: null })).toMatch(/creation failed/i);
  });

  it("falls back to a generic message when fault is null", () => {
    expect(serverCreateFault({ status: "ERROR", fault: null })).toMatch(/creation failed/i);
  });

  it("returns false (keep polling) for transient states", () => {
    expect(serverCreateFault({ status: "BUILD" })).toBe(false);
    expect(serverCreateFault({ status: "ACTIVE" })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 5. hasNoKeyPair — no-key-pair guard
// ---------------------------------------------------------------------------

describe("hasNoKeyPair — guard predicate", () => {
  it("true when no key pair is set", () => {
    expect(hasNoKeyPair({ ...singleForm, keyName: undefined })).toBe(true);
  });

  it("true when keyName is only whitespace", () => {
    expect(hasNoKeyPair({ ...singleForm, keyName: "   " })).toBe(true);
  });

  it("false when an SSH key is set", () => {
    expect(hasNoKeyPair({ ...singleForm, keyName: "my-key" })).toBe(false);
  });
});

describe("BATCH_CREATE_SUCCESS_BODY — full-sentence body ends with a period", () => {
  // An imperative full sentence is a full-sentence toast body and terminates
  // with a period (`docs/UI-CONVENTIONS.md`, "Notifications").
  it("ends with a period", () => {
    expect(BATCH_CREATE_SUCCESS_BODY).toBe("Track build status in the Instances list.");
    expect(BATCH_CREATE_SUCCESS_BODY.endsWith(".")).toBe(true);
  });
});
