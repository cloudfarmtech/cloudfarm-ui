/**
 * use-server-param-actions.test.tsx — Unit tests for the parameter-
 * collecting instance actions on `/servers/[id]`.
 *
 * Two layers:
 *  1. PURE exports (no React): the per-action terminal poll-target map
 *     (TRANSITION_TERMINALS) and the attach-floating-IP branch planner
 *     (planFloatingIp).
 *  2. ORCHESTRATION (renderHook + mocked OpenStack clients + mocked pollUntil):
 *     we assert the DECISIONS — which client call fires, which terminal the
 *     transition polls to, that DATA-class actions do NOT poll, the security-
 *     group remove-before-add ordering, and the friendly error mapping — never
 *     the network itself.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

// ── mock the OpenStack clients the hook orchestrates ──────────────────────────
// PARTIAL mocks (importOriginal): use-server-actions builds its SPECS map from
// the real nova exports at load, so we keep every real function and override
// only the ones this hook calls + asserts on.
vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return {
    ...actual,
    resizeServer: vi.fn(() => Promise.resolve({})),
    confirmResize: vi.fn(() => Promise.resolve({})),
    revertResize: vi.fn(() => Promise.resolve({})),
    rescueServer: vi.fn(() => Promise.resolve({})),
    unrescueServer: vi.fn(() => Promise.resolve({})),
    rebuildServer: vi.fn(() => Promise.resolve({})),
    createImage: vi.fn(() => Promise.resolve({})),
    attachInterface: vi.fn(() => Promise.resolve({})),
    attachVolume: vi.fn(() => Promise.resolve({})),
    addSecurityGroup: vi.fn(() => Promise.resolve({})),
    removeSecurityGroup: vi.fn(() => Promise.resolve({})),
    setServerTags: vi.fn(() => Promise.resolve({})),
    getConsoleOutput: vi.fn(() => Promise.resolve({ output: "console-tail" })),
    // inline edits
    updateServer: vi.fn(() => Promise.resolve({})),
    // detach (202-async) + the listings the poll-until-gone reads
    detachVolume: vi.fn(() => Promise.resolve(undefined)),
    detachInterface: vi.fn(() => Promise.resolve(undefined)),
    listVolumeAttachments: vi.fn(() => Promise.resolve({ volumeAttachments: [] })),
    listInterfaces: vi.fn(() => Promise.resolve({ interfaceAttachments: [] })),
  };
});
vi.mock("@/lib/openstack/neutron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/neutron")>();
  return {
    ...actual,
    createFloatingIp: vi.fn(() => Promise.resolve({})),
    associateFloatingIp: vi.fn(() => Promise.resolve({})),
    disassociateFloatingIp: vi.fn(() => Promise.resolve({})),
    createPort: vi.fn(() => Promise.resolve({ port: { id: "port-new" } })),
  };
});
vi.mock("@/lib/openstack/glance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/glance")>();
  return {
    ...actual,
    // deleteSnapshot runs the COMPOUND delete, which first reads the image to
    // discover backing volume snapshots from its block_device_mapping. Default:
    // an image-backed snapshot (no bdm) → zero backing → just the image delete.
    getImage: vi.fn(() =>
      Promise.resolve({ id: "img-5", block_device_mapping: undefined } as never),
    ),
    deleteImage: vi.fn(() => Promise.resolve(undefined)),
  };
});
// Cinder is used by the COMPOUND snapshot delete to remove backing volume
// snapshots before the image. Default deleteSnapshot resolves (202); getSnapshot
// 404s so the poll resolves "already gone" instantly.
vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    deleteSnapshot: vi.fn(() => Promise.resolve(undefined)),
    getSnapshot: vi.fn(() => Promise.reject(new ApiError("gone", 404))),
    listMessages: vi.fn(() => Promise.resolve({ messages: [] })),
  };
});
// Mock ONLY pollUntil so transitions settle instantly; keep the real Terminal type.
vi.mock("@/hooks/use-server-actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-server-actions")>();
  return { ...actual, pollUntil: vi.fn(() => Promise.resolve()) };
});

// The snapshot action's success toast carries an "Open snapshots" deep-link —
// useRouter() needs a mock outside a real Next.js router tree (renderHook has
// none).
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import * as nova from "@/lib/openstack/nova";
import * as neutron from "@/lib/openstack/neutron";
import * as glance from "@/lib/openstack/glance";
import * as cinder from "@/lib/openstack/cinder";
import { pollUntil } from "@/hooks/use-server-actions";
import {
  useServerParamActions,
  TRANSITION_TERMINALS,
  planFloatingIp,
  planAttachInterface,
  runAttachInterface,
  pollUntilGone,
} from "./use-server-param-actions";
import { useOperationsStore } from "@/lib/notifications";

const pollMock = vi.mocked(pollUntil);
const ID = "srv-1";

/** Title of the most-recent tracked operation in a terminal `status`, or null.
 *  The DATA-class success/error toast is owned by the global operation
 *  store. */
function trackedTitle(status: "success" | "accepted" | "error"): string | null {
  const ops = useOperationsStore.getState().operations.filter((o) => o.status === status);
  return ops.length ? ops[ops.length - 1].title : null;
}

/** The most-recent terminal op's success action (label + onClick), or null. */
function trackedAction(status: "success" | "accepted" | "error") {
  const ops = useOperationsStore.getState().operations.filter((o) => o.status === status);
  return ops.length ? (ops[ops.length - 1].action ?? null) : null;
}

/* ========================================================================== *
 * PURE — terminal poll-target map
 * ========================================================================== */

describe("TRANSITION_TERMINALS — per-action settle target", () => {
  const statesOf = (a: keyof typeof TRANSITION_TERMINALS) => {
    const t = TRANSITION_TERMINALS[a];
    return t.kind === "status" ? t.states : t.kind;
  };

  it("resize settles in VERIFY_RESIZE (the state awaiting the operator's confirm or revert)", () => {
    expect(statesOf("resize")).toEqual(["VERIFY_RESIZE"]);
  });

  it("confirm / revert resize settle back to a stable ACTIVE or SHUTOFF", () => {
    expect(statesOf("confirmResize")).toEqual(["ACTIVE", "SHUTOFF"]);
    expect(statesOf("revertResize")).toEqual(["ACTIVE", "SHUTOFF"]);
  });

  it("rescue settles in RESCUE; unrescue returns to ACTIVE or SHUTOFF", () => {
    expect(statesOf("rescue")).toEqual(["RESCUE"]);
    expect(statesOf("unrescue")).toEqual(["ACTIVE", "SHUTOFF"]);
  });

  it("rebuild returns to ACTIVE", () => {
    expect(statesOf("rebuild")).toEqual(["ACTIVE"]);
  });
});

/* ========================================================================== *
 * PURE — attach-floating-IP branch planner
 * ========================================================================== */

describe("planFloatingIp", () => {
  it("allocateNetworkId → allocate branch with the exact createFloatingIp fields", () => {
    expect(planFloatingIp({ allocateNetworkId: "ext-7", portId: "p1" })).toEqual({
      kind: "allocate",
      fields: { floating_network_id: "ext-7", port_id: "p1" },
    });
  });

  it("includes fixed_ip_address only when a fixed IP is supplied", () => {
    const plan = planFloatingIp({ allocateNetworkId: "ext-7", portId: "p1", fixedIp: "10.0.0.9" });
    expect(plan).toEqual({
      kind: "allocate",
      fields: { floating_network_id: "ext-7", port_id: "p1", fixed_ip_address: "10.0.0.9" },
    });
  });

  it("allocateNetworkId WINS over a simultaneously-present fipId", () => {
    expect(planFloatingIp({ allocateNetworkId: "ext-7", fipId: "f1", portId: "p1" }).kind).toBe(
      "allocate",
    );
  });

  it("fipId only → associate branch", () => {
    expect(planFloatingIp({ fipId: "f1", portId: "p1" })).toEqual({
      kind: "associate",
      fipId: "f1",
      portId: "p1",
    });
  });

  it("neither id → none (nothing to do)", () => {
    expect(planFloatingIp({ portId: "p1" })).toEqual({ kind: "none" });
  });

  /* --- allocateSubnetId threading into the allocate body --- */

  it("includes subnet_id in the allocate fields only when allocateSubnetId is present", () => {
    const plan = planFloatingIp({
      allocateNetworkId: "ext-7",
      allocateSubnetId: "sub-3",
      portId: "p1",
    });
    expect(plan).toEqual({
      kind: "allocate",
      fields: { floating_network_id: "ext-7", port_id: "p1", subnet_id: "sub-3" },
    });
  });

  it("OMITS subnet_id when allocateSubnetId is absent ('Any subnet')", () => {
    const plan = planFloatingIp({ allocateNetworkId: "ext-7", portId: "p1" });
    expect(plan.kind).toBe("allocate");
    if (plan.kind === "allocate") {
      expect(plan.fields).not.toHaveProperty("subnet_id");
    }
  });

  it("combines fixed_ip_address + subnet_id when BOTH are supplied", () => {
    expect(
      planFloatingIp({
        allocateNetworkId: "ext-7",
        allocateSubnetId: "sub-3",
        portId: "p1",
        fixedIp: "10.0.0.9",
      }),
    ).toEqual({
      kind: "allocate",
      fields: {
        floating_network_id: "ext-7",
        port_id: "p1",
        fixed_ip_address: "10.0.0.9",
        subnet_id: "sub-3",
      },
    });
  });

  it("ignores allocateSubnetId on the associate branch (no allocateNetworkId)", () => {
    // allocateSubnetId without allocateNetworkId must NOT promote to allocate.
    expect(
      planFloatingIp({ fipId: "f1", allocateSubnetId: "sub-3", portId: "p1" }),
    ).toEqual({ kind: "associate", fipId: "f1", portId: "p1" });
  });
});

/* ========================================================================== *
 * PURE — attach-interface branch planner
 * ========================================================================== */

describe("planAttachInterface — branch resolution", () => {
  it("explicit port_id → plain port attach (ONE call), wins over everything", () => {
    expect(planAttachInterface({ port_id: "port-9" })).toEqual({
      kind: "port",
      body: { port_id: "port-9" },
    });
    // port_id wins even when a net_id + subnet_id are also present.
    expect(
      planAttachInterface({ port_id: "port-9", net_id: "net-1", subnet_id: "sub-1" }).kind,
    ).toBe("port");
  });

  it("net_id with NO subnet ('Any subnet') → plain one-call network attach { net_id }", () => {
    expect(planAttachInterface({ net_id: "net-1" })).toEqual({
      kind: "network",
      body: { net_id: "net-1" },
    });
  });

  it("net_id + fixed_ips (no subnet) → network attach carrying fixed_ips", () => {
    expect(
      planAttachInterface({ net_id: "net-1", fixed_ips: [{ ip_address: "10.0.4.50" }] }),
    ).toEqual({
      kind: "network",
      body: { net_id: "net-1", fixed_ips: [{ ip_address: "10.0.4.50" }] },
    });
  });

  it("net_id + SPECIFIC subnet_id → create-port-then-attach plan (two-step)", () => {
    expect(planAttachInterface({ net_id: "net-1", subnet_id: "sub-1" })).toEqual({
      kind: "create-port-then-attach",
      networkId: "net-1",
      subnetId: "sub-1",
      fixedIp: undefined,
    });
  });

  it("net_id + subnet_id + fixed_ips → create-port-then-attach threading the first fixed IP", () => {
    expect(
      planAttachInterface({
        net_id: "net-1",
        subnet_id: "sub-1",
        fixed_ips: [{ ip_address: "10.0.4.50" }],
      }),
    ).toEqual({
      kind: "create-port-then-attach",
      networkId: "net-1",
      subnetId: "sub-1",
      fixedIp: "10.0.4.50",
    });
  });

  it("nothing chosen (no net_id, no port_id) → none", () => {
    expect(planAttachInterface({})).toEqual({ kind: "none" });
    expect(planAttachInterface({ subnet_id: "sub-1" })).toEqual({ kind: "none" });
  });
});

/* ========================================================================== *
 * runAttachInterface executor — 1-call vs 2-call + leaked-port guard
 * ========================================================================== */

describe("runAttachInterface — executes the planned sequence", () => {
  beforeEach(() => {
    vi.mocked(neutron.createPort).mockResolvedValue({
      port: { id: "port-new" },
    } as Awaited<ReturnType<typeof neutron.createPort>>);
    vi.mocked(nova.attachInterface).mockResolvedValue({} as Awaited<
      ReturnType<typeof nova.attachInterface>
    >);
  });

  it("port mode → ONE nova.attachInterface({port_id}); never touches Neutron", async () => {
    await runAttachInterface(ID, { port_id: "port-9" });
    expect(nova.attachInterface).toHaveBeenCalledWith(ID, { port_id: "port-9" });
    expect(neutron.createPort).not.toHaveBeenCalled();
  });

  it("network mode (no subnet) → ONE nova.attachInterface({net_id}); never touches Neutron", async () => {
    await runAttachInterface(ID, { net_id: "net-1" });
    expect(nova.attachInterface).toHaveBeenCalledWith(ID, { net_id: "net-1" });
    expect(neutron.createPort).not.toHaveBeenCalled();
  });

  it("subnet mode → createPort {network_id, fixed_ips:[{subnet_id}]} THEN attach by port_id", async () => {
    await runAttachInterface(ID, { net_id: "net-1", subnet_id: "sub-1" });
    expect(neutron.createPort).toHaveBeenCalledWith({
      network_id: "net-1",
      fixed_ips: [{ subnet_id: "sub-1" }],
    });
    expect(nova.attachInterface).toHaveBeenCalledWith(ID, { port_id: "port-new" });
  });

  it("subnet mode with a fixed IP → createPort fixed_ips carries ip_address too", async () => {
    await runAttachInterface(ID, {
      net_id: "net-1",
      subnet_id: "sub-1",
      fixed_ips: [{ ip_address: "10.0.4.50" }],
    });
    expect(neutron.createPort).toHaveBeenCalledWith({
      network_id: "net-1",
      fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.4.50" }],
    });
  });

  it("LEAKED-PORT guard — attach fails AFTER createPort → throws a message naming the created port id", async () => {
    vi.mocked(neutron.createPort).mockResolvedValueOnce({
      port: { id: "port-leaked-42" },
    } as Awaited<ReturnType<typeof neutron.createPort>>);
    vi.mocked(nova.attachInterface).mockRejectedValueOnce(new ApiError("boom", 500));

    await expect(
      runAttachInterface(ID, { net_id: "net-1", subnet_id: "sub-1" }),
    ).rejects.toThrow(/port-leaked-42/);
    // The created port id must be surfaced so the operator can remove the leak.
    expect(neutron.createPort).toHaveBeenCalled();
  });

  it("none → rejects with 'No network or port selected.'", async () => {
    await expect(runAttachInterface(ID, {})).rejects.toThrow("No network or port selected.");
    expect(nova.attachInterface).not.toHaveBeenCalled();
    expect(neutron.createPort).not.toHaveBeenCalled();
  });
});

/* ========================================================================== *
 * pollUntilGone — boolean-predicate poll; RESOLVES quietly on its cap
 * (this is the one deliberate divergence from pollUntil, which REJECTS on
 * timeout — see the matching test in use-server-actions.test.tsx).
 * ========================================================================== */

describe("pollUntilGone — polls a boolean predicate; resolves quietly on the cap", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves as soon as the predicate returns true", async () => {
    vi.useFakeTimers();
    const isGone = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const p = pollUntilGone(isGone);
    await vi.advanceTimersByTimeAsync(3_000);

    await expect(p).resolves.toBeUndefined();
    expect(isGone).toHaveBeenCalledTimes(2);
  });

  it("tolerates EVERY transient predicate rejection — never rejects the poll itself", async () => {
    vi.useFakeTimers();
    const isGone = vi
      .fn()
      .mockRejectedValueOnce(new Error("blip 1"))
      .mockRejectedValueOnce(new Error("blip 2"))
      .mockRejectedValueOnce(new Error("blip 3"))
      .mockResolvedValueOnce(true);

    const p = pollUntilGone(isGone);
    await vi.advanceTimersByTimeAsync(3 * 3_000);

    await expect(p).resolves.toBeUndefined();
    expect(isGone).toHaveBeenCalledTimes(4);
  });

  it("RESOLVES (never rejects) once the cap elapses without the predicate ever settling true", async () => {
    vi.useFakeTimers();
    const isGone = vi.fn().mockResolvedValue(false); // never gone

    const p = pollUntilGone(isGone);
    let outcome: "pending" | "resolved" | "rejected" = "pending";
    p.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    // Cap is 3 minutes; advance well past it.
    await vi.advanceTimersByTimeAsync(3 * 60 * 1_000 + 5_000);

    expect(outcome).toBe("resolved");
  });
});

/* ========================================================================== *
 * ORCHESTRATION — renderHook with mocked clients
 * ========================================================================== */

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

function setup() {
  return renderHook(() => useServerParamActions(ID), { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
  pollMock.mockImplementation(() => Promise.resolve());
  useOperationsStore.getState().clear();
});

describe("transition class — calls the action then polls to its terminal", () => {
  it("resize → nova.resizeServer(id, flavor) then pollUntil to VERIFY_RESIZE", async () => {
    const { result } = setup();
    act(() => result.current.resize("flavor-9"));
    await waitFor(() => expect(pollMock).toHaveBeenCalled());
    expect(nova.resizeServer).toHaveBeenCalledWith(ID, "flavor-9");
    expect(pollMock.mock.calls[0][0]).toBe(ID);
    expect(pollMock.mock.calls[0][1]).toEqual(TRANSITION_TERMINALS.resize);
  });

  it("confirmResize → nova.confirmResize then poll to ACTIVE/SHUTOFF", async () => {
    const { result } = setup();
    act(() => result.current.confirmResize());
    await waitFor(() => expect(pollMock).toHaveBeenCalled());
    expect(nova.confirmResize).toHaveBeenCalledWith(ID);
    expect(pollMock.mock.calls[0][1]).toEqual(TRANSITION_TERMINALS.confirmResize);
  });

  it("rescue → nova.rescueServer then poll to RESCUE", async () => {
    const { result } = setup();
    act(() => result.current.rescue({ rescue_image_ref: "img-r" }));
    await waitFor(() => expect(pollMock).toHaveBeenCalled());
    expect(nova.rescueServer).toHaveBeenCalledWith(ID, { rescue_image_ref: "img-r" });
    expect(pollMock.mock.calls[0][1]).toEqual(TRANSITION_TERMINALS.rescue);
  });

  // The generated rescue password exists in exactly one place — the 200 body —
  // and Nova will never send it again. These pin the whole contract: it is
  // captured whenever Nova generated one, and released when the operator
  // acknowledges the reveal.
  describe("the generated rescue password", () => {
    it("is captured off the 200 — the UI never sends a password of its own", async () => {
      vi.mocked(nova.rescueServer).mockResolvedValueOnce({ adminPass: "gen-pw" });
      const { result } = setup();
      act(() => result.current.rescue());
      await waitFor(() => expect(result.current.rescuePassword).toBe("gen-pw"));
    });

    // `[api] enable_instance_password` off → no body. Nothing to reveal, and
    // nothing that may be mistaken for an empty password.
    it("stays null when the cloud returns no password", async () => {
      vi.mocked(nova.rescueServer).mockResolvedValueOnce(undefined);
      const { result } = setup();
      act(() => result.current.rescue());
      await waitFor(() => expect(pollMock).toHaveBeenCalled());
      expect(result.current.rescuePassword).toBeNull();
    });

    it("is released once the operator acknowledges the reveal", async () => {
      vi.mocked(nova.rescueServer).mockResolvedValueOnce({ adminPass: "gen-pw" });
      const { result } = setup();
      act(() => result.current.rescue());
      await waitFor(() => expect(result.current.rescuePassword).toBe("gen-pw"));
      act(() => result.current.clearRescuePassword());
      expect(result.current.rescuePassword).toBeNull();
    });
  });

  it("rebuild → nova.rebuildServer(id, image, extra) then poll to ACTIVE", async () => {
    const { result } = setup();
    act(() => result.current.rebuild("img-1", { adminPass: "p" }));
    await waitFor(() => expect(pollMock).toHaveBeenCalled());
    expect(nova.rebuildServer).toHaveBeenCalledWith(ID, "img-1", { adminPass: "p" });
    expect(pollMock.mock.calls[0][1]).toEqual(TRANSITION_TERMINALS.rebuild);
  });

  // The success toast fires inside `settleOperation`, so the detail query
  // (which the badge reads) must be invalidated before it, not afterwards in
  // the mutation's `onSettled`. Assert the OBSERVABLE ORDER of the two effects
  // (a spied invalidation vs. the operation store flipping to "success"),
  // never a sleep/timer — a test that waits and hopes proves nothing.
  it("invalidates the server-detail query before the success toast lands, not after", async () => {
    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const events: string[] = [];
    vi.spyOn(qc, "invalidateQueries").mockImplementation(() => {
      events.push("invalidate-detail");
      return Promise.resolve();
    });
    const unsubscribe = useOperationsStore.subscribe((state) => {
      const op = state.operations[state.operations.length - 1];
      if (op?.status === "success" && !events.includes("success-toast")) {
        events.push("success-toast");
      }
    });

    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerParamActions(ID), { wrapper: localWrapper });

    act(() => result.current.resize("flavor-9"));
    await waitFor(() => expect(trackedTitle("success")).not.toBeNull());
    unsubscribe();

    expect(events).toContain("invalidate-detail");
    expect(events).toContain("success-toast");
    expect(events.indexOf("invalidate-detail")).toBeLessThan(events.indexOf("success-toast"));
  });

  // The invalidation happens at poll time and NOT again in `onSettled`:
  // invalidating twice would refetch the whole ["server-detail"] tree twice —
  // the shared detail queryFn takes no abort signal, so the discarded first
  // fetch still completes on the wire for nothing. Pin it at exactly once on
  // success, and confirm the failure path (which never reaches the poll-time
  // invalidation) still gets its own.
  it("invalidates the server-detail query exactly ONCE on a successful transition (no doubled network request)", async () => {
    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries").mockResolvedValue(undefined);
    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerParamActions(ID), { wrapper: localWrapper });

    act(() => result.current.resize("flavor-9"));
    await waitFor(() => expect(trackedTitle("success")).not.toBeNull());

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
  });

  it("still invalidates the server-detail query on a failed transition (the poll-time invalidation never runs on that path)", async () => {
    vi.mocked(nova.resizeServer).mockRejectedValueOnce(new ApiError("No valid host was found.", 500));
    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries").mockResolvedValue(undefined);
    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerParamActions(ID), { wrapper: localWrapper });

    act(() => result.current.resize("flavor-9"));
    await waitFor(() => expect(trackedTitle("error")).not.toBeNull());

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
  });
});

describe("data class — fires the call and does NOT poll-as-202", () => {
  it("snapshot → nova.createImage, no pollUntil", async () => {
    const { result } = setup();
    act(() => result.current.snapshot("snap-1"));
    await waitFor(() => expect(nova.createImage).toHaveBeenCalledWith(ID, "snap-1"));
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("snapshot ends ACCEPTED — Nova returns while the Glance image is still queued", async () => {
    const { result } = setup();
    act(() => result.current.snapshot("snap-1"));
    await waitFor(() => expect(trackedTitle("accepted")).not.toBeNull());

    expect(trackedTitle("accepted")).toBe("Instance Snapshot is being created of Instance srv-1");
    // Nothing may report a finished snapshot the image service hasn't finished.
    expect(trackedTitle("success")).toBeNull();
  });

  it("snapshot acceptance carries an 'Open snapshots' collection deep-link (list-only resource)", async () => {
    const { result } = setup();
    act(() => result.current.snapshot("snap-1"));
    await waitFor(() => expect(trackedTitle("accepted")).not.toBeNull());
    const action = trackedAction("accepted");
    expect(action).toEqual({ label: "Open snapshots", onClick: expect.any(Function) });
    action?.onClick();
    expect(pushMock).toHaveBeenCalledWith("/instance-snapshots");
  });

  it("attachInterface → nova.attachInterface(id, body), no pollUntil", async () => {
    const { result } = setup();
    act(() => result.current.attachInterface({ net_id: "net-1" }));
    await waitFor(() => expect(nova.attachInterface).toHaveBeenCalledWith(ID, { net_id: "net-1" }));
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("attachInterface forwards fixed_ips through to the Nova client", async () => {
    const { result } = setup();
    act(() =>
      result.current.attachInterface({
        net_id: "net-1",
        fixed_ips: [{ ip_address: "10.0.4.50" }],
      }),
    );
    await waitFor(() =>
      expect(nova.attachInterface).toHaveBeenCalledWith(ID, {
        net_id: "net-1",
        fixed_ips: [{ ip_address: "10.0.4.50" }],
      }),
    );
  });

  it("attachVolume forwards the optional device through to the Nova client", async () => {
    const { result } = setup();
    act(() => result.current.attachVolume("vol-1", "/dev/vdc"));
    await waitFor(() => expect(nova.attachVolume).toHaveBeenCalledWith(ID, "vol-1", "/dev/vdc"));
  });

  it("attachVolume passes device=undefined when none is supplied", async () => {
    const { result } = setup();
    act(() => result.current.attachVolume("vol-1"));
    await waitFor(() => expect(nova.attachVolume).toHaveBeenCalledWith(ID, "vol-1", undefined));
  });

  it("setTags → nova.setServerTags(id, tags), no pollUntil", async () => {
    const { result } = setup();
    act(() => result.current.setTags(["web", "prod"]));
    await waitFor(() => expect(nova.setServerTags).toHaveBeenCalledWith(ID, ["web", "prod"]));
    expect(pollMock).not.toHaveBeenCalled();
  });
});

describe("attachFloatingIp — branch resolution into the right Neutron call", () => {
  it("allocate branch → neutron.createFloatingIp with the planned fields", async () => {
    const { result } = setup();
    act(() => result.current.attachFloatingIp({ allocateNetworkId: "ext-7", portId: "p1" }));
    await waitFor(() => expect(neutron.createFloatingIp).toHaveBeenCalled());
    expect(neutron.createFloatingIp).toHaveBeenCalledWith({
      floating_network_id: "ext-7",
      port_id: "p1",
    });
    expect(neutron.associateFloatingIp).not.toHaveBeenCalled();
  });

  it("associate branch → neutron.associateFloatingIp(fipId, portId)", async () => {
    const { result } = setup();
    act(() => result.current.attachFloatingIp({ fipId: "f1", portId: "p1" }));
    await waitFor(() => expect(neutron.associateFloatingIp).toHaveBeenCalledWith("f1", "p1"));
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
  });

  it("a 409 for a floating IP that forwards ports surfaces Neutron's own message, not the fixed-IP override", async () => {
    const message =
      "Floating IP 5d1e0b1a-6b3f-4c2e-9a41-0f6c2f0e7a10 with ip_address 203.0.113.20 has port forwardings; cannot associate it with port 1b8d7b1c-3a55-4e0a-8f2d-7a0c3f1d9e22.";
    vi.mocked(neutron.associateFloatingIp).mockRejectedValueOnce(
      new ApiError(
        "Request failed (409).",
        409,
        "unknown",
        JSON.stringify({
          NeutronError: { type: "FipInUseByPortForwarding", message, detail: "" },
        }),
      ),
    );
    const { result } = setup();
    act(() => result.current.attachFloatingIp({ fipId: "f1", portId: "p1" }));
    await waitFor(() => expect(result.current.error).toBe(message));
  });

  it("a 409 for a fixed IP that already has a floating IP still surfaces the override copy", async () => {
    vi.mocked(neutron.associateFloatingIp).mockRejectedValueOnce(
      new ApiError(
        "Request failed (409).",
        409,
        "unknown",
        JSON.stringify({
          NeutronError: {
            type: "FloatingIPPortAlreadyAssociated",
            message:
              "Cannot associate floating IP 203.0.113.20 (5d1e0b1a) with port 1b8d7b1c using fixed IP 10.0.0.5, as that fixed IP already has a floating IP on external network 9c2d.",
            detail: "",
          },
        }),
      ),
    );
    const { result } = setup();
    act(() => result.current.attachFloatingIp({ fipId: "f1", portId: "p1" }));
    await waitFor(() =>
      expect(result.current.error).toBe(
        "That fixed IP already has a floating IP. Detach it first, or attach another interface.",
      ),
    );
  });

  it("neither id → surfaces 'No floating IP selected.' and calls no Neutron API", async () => {
    const { result } = setup();
    act(() => result.current.attachFloatingIp({ portId: "p1" }));
    await waitFor(() => expect(result.current.error).toBe("No floating IP selected."));
    expect(neutron.createFloatingIp).not.toHaveBeenCalled();
    expect(neutron.associateFloatingIp).not.toHaveBeenCalled();
  });
});

describe("manageSecurityGroups — removes BEFORE adds", () => {
  it("applies every remove then every add, in order", async () => {
    const order: string[] = [];
    vi.mocked(nova.removeSecurityGroup).mockImplementation((_id, name) => {
      order.push(`remove:${name}`);
      return Promise.resolve() as unknown as ReturnType<typeof nova.removeSecurityGroup>;
    });
    vi.mocked(nova.addSecurityGroup).mockImplementation((_id, name) => {
      order.push(`add:${name}`);
      return Promise.resolve() as unknown as ReturnType<typeof nova.addSecurityGroup>;
    });

    const { result } = setup();
    act(() => result.current.manageSecurityGroups(["web", "ssh"], ["old"]));
    await waitFor(() => expect(order).toContain("add:ssh"));

    expect(order).toEqual(["remove:old", "add:web", "add:ssh"]);
  });
});

describe("friendly error mapping (no raw body)", () => {
  it("a 409 on attachVolume surfaces the action's friendly409 message", async () => {
    vi.mocked(nova.attachVolume).mockRejectedValueOnce(new ApiError("conflict", 409));
    const { result } = setup();
    act(() => result.current.attachVolume("vol-1"));
    await waitFor(() =>
      expect(result.current.error).toBe("The volume cannot be attached in its current state."),
    );
  });

  it("clearError resets the surfaced error", async () => {
    vi.mocked(nova.attachVolume).mockRejectedValueOnce(new ApiError("conflict", 409));
    const { result } = setup();
    act(() => result.current.attachVolume("vol-1"));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });

  // A Nova fault with no per-status
  // friendly override (e.g. rebuild's generic 400) must surface Nova's OWN
  // envelope message verbatim — never the generic "Request failed (400)."
  it("a Nova envelope 400 on rebuild (no friendly override) surfaces the fault message verbatim", async () => {
    const body = JSON.stringify({
      badRequest: {
        message: "Cannot rebuild volume backed instance to a different image.",
        code: 400,
      },
    });
    vi.mocked(nova.rebuildServer).mockRejectedValueOnce(
      new ApiError("Request failed (400).", 400, "unknown", body),
    );
    const { result } = setup();
    act(() => result.current.rebuild("img-1"));
    await waitFor(() =>
      expect(result.current.error).toBe(
        "Cannot rebuild volume backed instance to a different image.",
      ),
    );
  });

  // Rescue's friendly409 override only matches a 409 status — a
  // BFV rescue rejection below compute 2.87 is a plain 400, so it falls
  // through to the same verbatim-fault fallback proven above for rebuild.
  it("a Nova envelope 400 on rescue (no friendly409 match) surfaces the fault message verbatim", async () => {
    const body = JSON.stringify({
      badRequest: {
        message: "Cannot rescue a volume-backed instance",
        code: 400,
      },
    });
    vi.mocked(nova.rescueServer).mockRejectedValueOnce(
      new ApiError("Request failed (400).", 400, "unknown", body),
    );
    const { result } = setup();
    act(() => result.current.rescue());
    await waitFor(() =>
      expect(result.current.error).toBe("Cannot rescue a volume-backed instance"),
    );
  });
});

describe("DATA-class success — tracked op succeeds ON RESOLVE only", () => {
  it("resolves → a success op carries the action's terminal title", async () => {
    const { result } = setup();
    act(() => result.current.attachVolume("vol-1"));
    await waitFor(() => expect(trackedTitle("success")).toBe("Attached Volume to Instance srv-1"));
    expect(result.current.error).toBeNull();
  });

  it("rejects → no success op (an error op is recorded instead)", async () => {
    vi.mocked(nova.attachVolume).mockRejectedValueOnce(new ApiError("conflict", 409));
    const { result } = setup();
    act(() => result.current.attachVolume("vol-1"));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(trackedTitle("success")).toBeNull();
    expect(trackedTitle("error")).toBeTruthy();
  });

  it("setTags resolves → tracked success title", async () => {
    const { result } = setup();
    act(() => result.current.setTags(["web"]));
    await waitFor(() => expect(trackedTitle("success")).toBe("Edited Tags on Instance srv-1"));
  });
});

/* ========================================================================== *
 * overview inline edits (DATA-class, synchronous)
 * ========================================================================== */

describe("updateDescription — PUT description (DATA-class)", () => {
  it("calls nova.updateServer(id, {description}) and does NOT status-poll", async () => {
    const { result } = setup();
    act(() => result.current.updateDescription("primary web node"));
    await waitFor(() =>
      expect(nova.updateServer).toHaveBeenCalledWith(ID, { description: "primary web node" }),
    );
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("forwards an empty string verbatim (the clear-description case)", async () => {
    const { result } = setup();
    act(() => result.current.updateDescription(""));
    await waitFor(() =>
      expect(nova.updateServer).toHaveBeenCalledWith(ID, { description: "" }),
    );
  });

  it("succeeds the tracked op ON RESOLVE only", async () => {
    const { result } = setup();
    act(() => result.current.updateDescription("x"));
    await waitFor(() => expect(trackedTitle("success")).toBe("Edited Description on Instance srv-1"));
    expect(result.current.error).toBeNull();
  });

  it("rejection sets error and records no success op", async () => {
    vi.mocked(nova.updateServer).mockRejectedValueOnce(new ApiError("forbidden", 403));
    const { result } = setup();
    act(() => result.current.updateDescription("x"));
    await waitFor(() =>
      expect(result.current.error).toBe("You do not have permission to perform this action."),
    );
    expect(trackedTitle("success")).toBeNull();
  });
});

/* ========================================================================== *
 * sub-resource detach (202-async → poll-until-gone, NOT status-poll)
 * ========================================================================== */

describe("detachVolume — 202 then poll os-volume_attachments until gone", () => {
  it("fires nova.detachVolume then polls the attachments listing (not the status poll)", async () => {
    const { result } = setup();
    act(() => result.current.detachVolume("vol-9"));
    await waitFor(() => expect(trackedTitle("success")).toBe("Detached Volume from Instance srv-1"));
    expect(nova.detachVolume).toHaveBeenCalledWith(ID, "vol-9");
    // poll-until-gone read the sub-resource listing …
    expect(nova.listVolumeAttachments).toHaveBeenCalledWith(ID);
    // … and NOT the getServer status poll (the instance stays ACTIVE).
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("does not settle success until the attachment has disappeared from the listing", async () => {
    // Present on the first poll, gone on the second → resolves only after gone.
    vi.mocked(nova.listVolumeAttachments)
      .mockResolvedValueOnce({
        volumeAttachments: [{ volumeId: "vol-9", id: "vol-9" }],
      } as Awaited<ReturnType<typeof nova.listVolumeAttachments>>)
      .mockResolvedValueOnce({ volumeAttachments: [] } as Awaited<
        ReturnType<typeof nova.listVolumeAttachments>
      >);
    const { result } = setup();
    act(() => result.current.detachVolume("vol-9"));
    await waitFor(() => expect(trackedTitle("success")).toBe("Detached Volume from Instance srv-1"), {
      timeout: 10_000,
    });
    expect(vi.mocked(nova.listVolumeAttachments).mock.calls.length).toBeGreaterThanOrEqual(2);
  }, 12_000);

  it("a 409 maps to the friendly detach-state message", async () => {
    vi.mocked(nova.detachVolume).mockRejectedValueOnce(new ApiError("conflict", 409));
    const { result } = setup();
    act(() => result.current.detachVolume("vol-9"));
    await waitFor(() =>
      expect(result.current.error).toBe("The volume can't be detached in its current state."),
    );
  });
});

describe("detachInterface — 202 then poll os-interface until gone", () => {
  it("fires nova.detachInterface then polls the interface listing (not the status poll)", async () => {
    const { result } = setup();
    act(() => result.current.detachInterface("port-9"));
    await waitFor(() => expect(trackedTitle("success")).toBe("Removed Interface from Instance srv-1"));
    expect(nova.detachInterface).toHaveBeenCalledWith(ID, "port-9");
    expect(nova.listInterfaces).toHaveBeenCalledWith(ID);
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("a 409 maps to the friendly detach-state message", async () => {
    vi.mocked(nova.detachInterface).mockRejectedValueOnce(new ApiError("conflict", 409));
    const { result } = setup();
    act(() => result.current.detachInterface("port-9"));
    await waitFor(() =>
      expect(result.current.error).toBe("The interface can't be detached in its current state."),
    );
  });

  it("a 501 maps to the hot-unplug-unsupported message", async () => {
    vi.mocked(nova.detachInterface).mockRejectedValueOnce(new ApiError("not implemented", 501));
    const { result } = setup();
    act(() => result.current.detachInterface("port-9"));
    await waitFor(() =>
      expect(result.current.error).toBe("This instance can't hot-unplug a network interface."),
    );
  });
});

/* ========================================================================== *
 * disassociate floating IP / delete snapshot (DATA-class, synchronous)
 * ========================================================================== */

describe("disassociateFloatingIp — sync PUT port_id:null (DATA-class)", () => {
  it("calls neutron.disassociateFloatingIp(fipId) and does NOT status-poll", async () => {
    const { result } = setup();
    act(() => result.current.disassociateFloatingIp("fip-7"));
    await waitFor(() => expect(neutron.disassociateFloatingIp).toHaveBeenCalledWith("fip-7"));
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("succeeds the tracked op on resolve", async () => {
    const { result } = setup();
    act(() => result.current.disassociateFloatingIp("fip-7"));
    await waitFor(() =>
      expect(trackedTitle("success")).toBe("Disassociated Floating IP from Instance srv-1"),
    );
  });

  it("a 409 maps to the friendly disassociate-state message", async () => {
    vi.mocked(neutron.disassociateFloatingIp).mockRejectedValueOnce(
      new ApiError("conflict", 409),
    );
    const { result } = setup();
    act(() => result.current.disassociateFloatingIp("fip-7"));
    await waitFor(() =>
      expect(result.current.error).toBe(
        "The floating IP can't be disassociated in its current state.",
      ),
    );
  });
});

describe("deleteSnapshot — compound delete (DATA-class)", () => {
  it("reads the image for backing, then deletes the Glance image (image-backed → no backing)", async () => {
    const { result } = setup();
    act(() => result.current.deleteSnapshot("img-5"));
    await waitFor(() => expect(glance.deleteImage).toHaveBeenCalledWith("img-5"));
    // compound discovery reads the image first to find backing snapshots
    expect(glance.getImage).toHaveBeenCalledWith("img-5");
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("succeeds the tracked op on resolve", async () => {
    const { result } = setup();
    act(() => result.current.deleteSnapshot("img-5"));
    await waitFor(() => expect(trackedTitle("success")).toBe("Deleted Instance Snapshot"));
  });

  it("a 403 maps to the protected-snapshot message (friendly-403 wins over the generic)", async () => {
    vi.mocked(glance.deleteImage).mockRejectedValueOnce(new ApiError("forbidden", 403));
    const { result } = setup();
    act(() => result.current.deleteSnapshot("img-5"));
    await waitFor(() =>
      expect(result.current.error).toBe("This snapshot is protected and can't be deleted."),
    );
  });

  it("a boot-from-volume snapshot deletes the backing Cinder snapshot BEFORE the image (no orphan)", async () => {
    vi.mocked(glance.getImage).mockResolvedValueOnce({
      id: "img-bfv",
      block_device_mapping: JSON.stringify([
        { boot_index: 0, source_type: "snapshot", snapshot_id: "snap-boot" },
      ]),
    } as never);
    const { result } = setup();
    act(() => result.current.deleteSnapshot("img-bfv"));
    await waitFor(() => expect(glance.deleteImage).toHaveBeenCalledWith("img-bfv"));
    expect(cinder.deleteSnapshot).toHaveBeenCalledWith("snap-boot");
    const snapOrder = vi.mocked(cinder.deleteSnapshot).mock.invocationCallOrder[0];
    const imgOrder = vi.mocked(glance.deleteImage).mock.invocationCallOrder[0];
    expect(snapOrder).toBeLessThan(imgOrder);
  });
});

describe("fetchConsole — read returns the console output string", () => {
  it("resolves to the os-getConsoleOutput body's `output`", async () => {
    const { result } = setup();
    await expect(result.current.fetchConsole(50)).resolves.toBe("console-tail");
    expect(nova.getConsoleOutput).toHaveBeenCalledWith(ID, 50);
  });

  it("defaults the tail length to 50 lines", async () => {
    const { result } = setup();
    await result.current.fetchConsole();
    expect(nova.getConsoleOutput).toHaveBeenCalledWith(ID, 50);
  });
});
