import { describe, expect, it, vi } from "vitest";

import { submitDialog, type DialogSubmitActions } from "./dialog-submit";
import type { DialogConfig, DialogValues } from "../server-detail-dialog-types";
import { ANY_SUBNET } from "../../_lib/dialog-logic";

/**
 * The routing ServerDetailClient ships — called directly, so the guards it
 * carries are exercised on the real `cfg.fields`/`liveOptions` lookups rather
 * than on a harness's re-implementation of them.
 *
 * The subject under test throughout is `pick`: an ordinary select resolves an
 * untouched field to its FIRST live option, and a `noDefault` select — the
 * opt-in for the destructive/allocating actions — resolves it to nothing at
 * all, so the guard beneath it fires instead of a mutation dispatching against
 * an arbitrary option.
 */

function actions() {
  return {
    snapshot: vi.fn(),
    resize: vi.fn(),
    rescue: vi.fn(),
    attachInterface: vi.fn(),
    attachVolume: vi.fn(),
    attachFloatingIp: vi.fn(),
    manageSecurityGroups: vi.fn(),
    updateDescription: vi.fn(),
  } satisfies DialogSubmitActions;
}

function submit(cfg: DialogConfig, values: DialogValues) {
  const acts = actions();
  const onNoOpSecurityGroups = vi.fn();
  const result = submitDialog(cfg, values, {
    actions: acts,
    currentSgNames: [],
    onNoOpSecurityGroups,
  });
  return { acts, onNoOpSecurityGroups, result };
}

describe("submitDialog — an untouched noDefault field never resolves to an option", () => {
  it("rescue: returns the image FieldError instead of dispatching the first rescue image", () => {
    const cfg: DialogConfig = {
      kind: "rescue",
      initial: {},
      fields: [
        {
          key: "image",
          label: "Rescue image",
          type: "select",
          required: true,
          noDefault: true,
          liveOptions: [
            { value: "img-rescue-a", label: "rescue-a" },
            { value: "img-rescue-b", label: "rescue-b" },
          ],
        },
      ],
    };
    const { acts, result } = submit(cfg, {});
    expect(result).toEqual({ field: "image", message: "Select a rescue image." });
    expect(acts.rescue).not.toHaveBeenCalled();
  });

  it("rescue: dispatches the image the operator actually chose", () => {
    const cfg: DialogConfig = {
      kind: "rescue",
      initial: {},
      fields: [
        {
          key: "image",
          type: "select",
          required: true,
          noDefault: true,
          liveOptions: [
            { value: "img-rescue-a", label: "rescue-a" },
            { value: "img-rescue-b", label: "rescue-b" },
          ],
        },
      ],
    };
    const { acts, result } = submit(cfg, { image: "img-rescue-b" });
    expect(result).toBeUndefined();
    expect(acts.rescue).toHaveBeenCalledWith({ rescue_image_ref: "img-rescue-b" });
  });

  it("resize: returns the flavor FieldError instead of resizing into the first flavor", () => {
    const cfg: DialogConfig = {
      kind: "resize",
      initial: {},
      fields: [
        {
          key: "flavor",
          type: "flavor",
          required: true,
          noDefault: true,
          liveOptions: [{ value: "flv-1", label: "m1.small" }],
        },
      ],
    };
    const { acts, result } = submit(cfg, {});
    expect(result).toEqual({ field: "flavor", message: "Select a target flavor." });
    expect(acts.resize).not.toHaveBeenCalled();
  });

  it("attach-interface: returns the net FieldError instead of attaching to the first network", () => {
    const cfg: DialogConfig = {
      kind: "attach-interface",
      initial: { mode: "network", subnet: ANY_SUBNET },
      fields: [
        {
          key: "net",
          type: "select",
          required: true,
          noDefault: true,
          when: (v) => v.mode === "network",
          liveOptions: [{ value: "net-a", label: "internal" }],
        },
      ],
    };
    const { acts, result } = submit(cfg, { mode: "network", subnet: ANY_SUBNET });
    expect(result).toEqual({ field: "net", message: "Select a network to attach." });
    expect(acts.attachInterface).not.toHaveBeenCalled();
  });

  it("assign floating IP: returns the extNet FieldError instead of allocating from the first pool", () => {
    const cfg: DialogConfig = {
      kind: "attach-detach-floating-ip",
      initial: { fipMode: "allocate", extSubnet: ANY_SUBNET },
      fields: [
        {
          key: "extNet",
          type: "select",
          required: true,
          noDefault: true,
          when: (v) => v.fipMode === "allocate",
          liveOptions: [
            { value: "ext-a", label: "public-a" },
            { value: "ext-b", label: "public-b" },
          ],
        },
        {
          key: "port",
          type: "select",
          required: true,
          liveOptions: [{ value: "port-1", label: "10.0.0.5" }],
        },
      ],
    };
    const { acts, result } = submit(cfg, { fipMode: "allocate", extSubnet: ANY_SUBNET });
    expect(result).toEqual({ field: "extNet", message: "Select an external network." });
    expect(acts.attachFloatingIp).not.toHaveBeenCalled();
  });
});

describe("submitDialog — an ordinary select keeps its first-live-option default", () => {
  it("attach-detach-volume: an untouched volume field attaches the first live volume", () => {
    const cfg: DialogConfig = {
      kind: "attach-detach-volume",
      initial: {},
      fields: [
        {
          key: "vol",
          type: "select",
          required: true,
          liveOptions: [
            { value: "vol-1", label: "data-01 (100 GB)" },
            { value: "vol-2", label: "data-02 (250 GB)" },
          ],
        },
      ],
    };
    const { acts, result } = submit(cfg, {});
    expect(result).toBeUndefined();
    expect(acts.attachVolume).toHaveBeenCalledWith("vol-1");
  });

  it("assign floating IP: untouched fip + port fields resolve to the first of each", () => {
    const cfg: DialogConfig = {
      kind: "attach-detach-floating-ip",
      initial: { fipMode: "existing" },
      fields: [
        {
          key: "fip",
          type: "select",
          required: true,
          when: (v) => v.fipMode === "existing",
          liveOptions: [
            { value: "fip-1", label: "203.0.113.10" },
            { value: "fip-2", label: "203.0.113.11" },
          ],
        },
        {
          key: "port",
          type: "select",
          required: true,
          liveOptions: [
            { value: "port-1", label: "10.0.0.5" },
            { value: "port-2", label: "10.0.0.6" },
          ],
        },
      ],
    };
    const { acts, result } = submit(cfg, { fipMode: "existing" });
    expect(result).toBeUndefined();
    expect(acts.attachFloatingIp).toHaveBeenCalledWith({ fipId: "fip-1", portId: "port-1" });
  });

  it("attach-interface: an untouched subnet stays the Any-subnet sentinel, so no subnet_id is sent", () => {
    const cfg: DialogConfig = {
      kind: "attach-interface",
      initial: { mode: "network", subnet: ANY_SUBNET },
      fields: [
        {
          key: "net",
          type: "select",
          required: true,
          noDefault: true,
          when: (v) => v.mode === "network",
          liveOptions: [{ value: "net-a", label: "internal" }],
        },
        {
          key: "subnet",
          type: "select",
          when: (v) => v.mode === "network",
          liveOptions: [
            { value: ANY_SUBNET, label: "Any subnet" },
            { value: "sub-a", label: "subnet-a (10.0.4.0/24)", cidr: "10.0.4.0/24" },
          ],
        },
      ],
    };
    const { acts, result } = submit(cfg, {
      mode: "network",
      net: "net-a",
      subnet: ANY_SUBNET,
    });
    expect(result).toBeUndefined();
    expect(acts.attachInterface).toHaveBeenCalledWith({ net_id: "net-a" });
  });
});

describe("submitDialog — a field with no live options at all still guards", () => {
  it("attach-detach-volume: an empty picker returns the FieldError rather than attaching nothing", () => {
    const cfg: DialogConfig = {
      kind: "attach-detach-volume",
      initial: {},
      fields: [{ key: "vol", type: "select", required: true, liveOptions: [] }],
    };
    const { acts, result } = submit(cfg, {});
    expect(result).toEqual({ field: "vol", message: "Select a volume to attach." });
    expect(acts.attachVolume).not.toHaveBeenCalled();
  });
});
