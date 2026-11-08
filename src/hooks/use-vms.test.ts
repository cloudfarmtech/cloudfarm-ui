/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import type { SkylineServerListItem } from "./use-vms";
import { toVmRow } from "./use-vms";

/**
 * Pure data-transform tests for the skyline Server → VmRow mapper.
 * Tests the field mapping logic: image_name passthrough, flavor fallback chain,
 * IP address lists, task_state, locked, createdAt.
 * VmRow has no region (the endpoint is region-scoped; there is no per-row field).
 */

const DASH = "—";
const ISO_TS = "2025-11-01T10:00:00Z";

function server(
  overrides: Partial<SkylineServerListItem> = {},
): SkylineServerListItem {
  return {
    id: "srv-1",
    name: "web-01",
    status: "ACTIVE",
    image: "img-uuid-123",
    image_name: "Ubuntu 24.04",
    image_os_distro: "ubuntu",
    flavor: "m1.large",
    flavor_info: { original_name: "m1.large" },
    fixed_addresses: ["10.0.1.5"],
    floating_addresses: ["203.0.113.5"],
    locked: false,
    task_state: null,
    created_at: ISO_TS,
    ...overrides,
  };
}

describe("toVmRow — happy path", () => {
  it("projects all fields onto the VmRow view model", () => {
    const row = toVmRow(server());
    expect(row).toEqual({
      id: "srv-1",
      name: "web-01",
      image_name: "Ubuntu 24.04",
      image_id: "img-uuid-123",
      az: null,
      flavor: "m1.large",
      status: "running",
      rawStatus: "ACTIVE",
      taskState: null,
      fixedIps: ["10.0.1.5"],
      floatingIps: ["203.0.113.5"],
      locked: false,
      createdAt: ISO_TS,
      keypair: null,
    });
  });
});

describe("toVmRow — az (from origin_data['OS-EXT-AZ:availability_zone'])", () => {
  it("reads the availability zone from origin_data", () => {
    expect(
      toVmRow(server({ origin_data: { "OS-EXT-AZ:availability_zone": "fra1-a" } }))
        .az,
    ).toBe("fra1-a");
  });
  it("is null when origin_data is absent", () => {
    expect(toVmRow(server()).az).toBeNull();
  });
  it("is null when the AZ is blank / whitespace", () => {
    expect(
      toVmRow(server({ origin_data: { "OS-EXT-AZ:availability_zone": "   " } })).az,
    ).toBeNull();
  });
  it("is null when origin_data has no AZ key", () => {
    expect(toVmRow(server({ origin_data: { other: 1 } })).az).toBeNull();
  });
});

describe("toVmRow — keypair (from origin_data['key_name'])", () => {
  it("reads the key pair name from origin_data", () => {
    expect(
      toVmRow(server({ origin_data: { key_name: "ops-keypair" } })).keypair,
    ).toBe("ops-keypair");
  });
  it("is null when origin_data is absent", () => {
    expect(toVmRow(server()).keypair).toBeNull();
  });
  it("is null when the key name is blank / whitespace", () => {
    expect(
      toVmRow(server({ origin_data: { key_name: "   " } })).keypair,
    ).toBeNull();
  });
});

describe("toVmRow — ownerProjectId (from origin_data['tenant_id'])", () => {
  it("reads the owning project id from origin_data", () => {
    expect(
      toVmRow(server({ origin_data: { tenant_id: "proj-a" } })).ownerProjectId,
    ).toBe("proj-a");
  });
  it("is undefined when origin_data is absent", () => {
    expect(toVmRow(server()).ownerProjectId).toBeUndefined();
  });
  it("is undefined when the owner id is blank / whitespace", () => {
    expect(
      toVmRow(server({ origin_data: { tenant_id: "   " } })).ownerProjectId,
    ).toBeUndefined();
  });
  it("is undefined when origin_data has no owner key", () => {
    expect(
      toVmRow(server({ origin_data: { other: 1 } })).ownerProjectId,
    ).toBeUndefined();
  });
  it("ignores the stale/wrong OS-EXT-SRV-ATTR:tenant_id key (not a real Nova field)", () => {
    expect(
      toVmRow(
        server({ origin_data: { "OS-EXT-SRV-ATTR:tenant_id": "proj-b" } }),
      ).ownerProjectId,
    ).toBeUndefined();
  });
});

describe("toVmRow — image_name (Glance-resolved; null for volume-backed)", () => {
  it("passes through image_name when present", () => {
    expect(toVmRow(server()).image_name).toBe("Ubuntu 24.04");
  });

  it("is null when image_name is missing (volume-backed server)", () => {
    expect(toVmRow(server({ image_name: null })).image_name).toBeNull();
  });

  it("is null when image_name is undefined", () => {
    expect(toVmRow(server({ image_name: undefined })).image_name).toBeNull();
  });
});

describe("toVmRow — flavor fallback chain (flavor -> flavor_info.original_name -> dash)", () => {
  it("uses the top-level flavor string when present", () => {
    expect(toVmRow(server()).flavor).toBe("m1.large");
  });

  it("falls back to flavor_info.original_name when flavor string is absent", () => {
    const row = toVmRow(
      server({ flavor: null, flavor_info: { original_name: "m1.medium" } }),
    );
    expect(row.flavor).toBe("m1.medium");
  });

  it("falls back to a dash when flavor and flavor_info are both missing", () => {
    expect(toVmRow(server({ flavor: null, flavor_info: null })).flavor).toBe(DASH);
  });

  it("falls back to a dash when flavor_info has no original_name", () => {
    expect(toVmRow(server({ flavor: null, flavor_info: {} })).flavor).toBe(DASH);
  });
});

describe("toVmRow — name handling", () => {
  it("trims surrounding whitespace from the name", () => {
    expect(toVmRow(server({ name: "  web-01  " })).name).toBe("web-01");
  });

  it("falls back to the id when name is empty / whitespace-only", () => {
    expect(toVmRow(server({ id: "srv-x", name: "   " })).name).toBe("srv-x");
    expect(toVmRow(server({ id: "srv-y", name: "" })).name).toBe("srv-y");
    expect(toVmRow(server({ id: "srv-z", name: null })).name).toBe("srv-z");
  });
});

describe("toVmRow — status & rawStatus", () => {
  it("maps ACTIVE → running", () => {
    const row = toVmRow(server({ status: "ACTIVE" }));
    expect(row.status).toBe("running");
    expect(row.rawStatus).toBe("ACTIVE");
  });

  it("maps HARD_REBOOT → transitioning", () => {
    const row = toVmRow(server({ status: "HARD_REBOOT" }));
    expect(row.status).toBe("transitioning");
    expect(row.rawStatus).toBe("HARD_REBOOT");
  });

  it("maps ERROR → error", () => {
    const row = toVmRow(server({ status: "ERROR" }));
    expect(row.status).toBe("error");
    expect(row.rawStatus).toBe("ERROR");
  });

  it("maps PAUSED → paused", () => {
    const row = toVmRow(server({ status: "PAUSED" }));
    expect(row.status).toBe("paused");
  });

  it("maps SUSPENDED → suspended", () => {
    const row = toVmRow(server({ status: "SUSPENDED" }));
    expect(row.status).toBe("suspended");
  });

  it("maps SHELVED → shelved", () => {
    const row = toVmRow(server({ status: "SHELVED" }));
    expect(row.status).toBe("shelved");
  });

  it("maps null status to the unknown bucket with no rawStatus", () => {
    const row = toVmRow(server({ status: null }));
    expect(row.status).toBe("unknown");
    expect(row.rawStatus).toBeUndefined();
  });
});

describe("toVmRow — taskState", () => {
  it("is null when task_state is not set", () => {
    expect(toVmRow(server({ task_state: null })).taskState).toBeNull();
  });

  it("passes through a non-null task_state", () => {
    expect(toVmRow(server({ task_state: "spawning" })).taskState).toBe("spawning");
  });
});

describe("toVmRow — IP addresses", () => {
  it("maps fixed_addresses to fixedIps", () => {
    const row = toVmRow(server({ fixed_addresses: ["10.0.0.1", "10.0.0.2"] }));
    expect(row.fixedIps).toEqual(["10.0.0.1", "10.0.0.2"]);
  });

  it("maps floating_addresses to floatingIps", () => {
    const row = toVmRow(server({ floating_addresses: ["203.0.113.10"] }));
    expect(row.floatingIps).toEqual(["203.0.113.10"]);
  });

  it("defaults to empty arrays when address lists are absent", () => {
    const row = toVmRow(server({ fixed_addresses: null, floating_addresses: null }));
    expect(row.fixedIps).toEqual([]);
    expect(row.floatingIps).toEqual([]);
  });
});

describe("toVmRow — locked", () => {
  it("maps locked=true", () => {
    expect(toVmRow(server({ locked: true })).locked).toBe(true);
  });

  it("defaults to false when field is absent", () => {
    expect(toVmRow(server({ locked: null })).locked).toBe(false);
  });
});

describe("toVmRow — createdAt", () => {
  it("passes through the created_at timestamp", () => {
    expect(toVmRow(server({ created_at: ISO_TS })).createdAt).toBe(ISO_TS);
  });

  it("defaults to epoch when created_at is absent", () => {
    const row = toVmRow(server({ created_at: null }));
    expect(row.createdAt).toBe(new Date(0).toISOString());
  });
});

describe("toVmRow — minimal payload does not throw", () => {
  it("maps a server carrying only an id", () => {
    const row = toVmRow({ id: "bare" });
    expect(row.id).toBe("bare");
    expect(row.name).toBe("bare");
    expect(row.image_name).toBeNull();
    expect(row.flavor).toBe(DASH);
    expect(row.status).toBe("unknown");
    expect(row.rawStatus).toBeUndefined();
    expect(row.taskState).toBeNull();
    expect(row.fixedIps).toEqual([]);
    expect(row.floatingIps).toEqual([]);
    expect(row.locked).toBe(false);
  });
});

describe("toVmRow — image id (the Image column's link target)", () => {
  it("carries Nova's image uuid through", () => {
    expect(toVmRow(server()).image_id).toBe("img-uuid-123");
  });

  it("is null for a volume-backed instance — Nova records no image ref for one", () => {
    expect(toVmRow(server({ image: null })).image_id).toBeNull();
    expect(toVmRow(server({ image: undefined })).image_id).toBeNull();
    // …and never an href built out of whitespace.
    expect(toVmRow(server({ image: "   " })).image_id).toBeNull();
  });
});
