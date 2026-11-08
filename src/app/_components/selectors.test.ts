/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import type { SkylineServer, SkylineVolume } from "@/hooks/use-overview";

import { panelStateFor, selectAttentionItems, selectQuotaRows } from "./selectors";

/* ------------------------------- fixtures --------------------------------- */

function server(id: string, status: string, name?: string): SkylineServer {
  return { id, status, name: name ?? null };
}

function volume(
  id: string,
  opts: { status?: string; attachments?: number; name?: string } = {},
): SkylineVolume {
  return {
    id,
    name: opts.name ?? null,
    status: opts.status ?? "available",
    attachments: Array.from({ length: opts.attachments ?? 0 }, () => ({})),
  };
}

const PENDING = { isPending: true, isError: false };
const ERRORED = { isPending: false, isError: true };
const SETTLED = { isPending: false, isError: false };

/* ------------------------------ panelStateFor ----------------------------- */

describe("panelStateFor", () => {
  it("returns error when any query errors (error wins over loading)", () => {
    expect(panelStateFor([PENDING, ERRORED], false)).toBe("error");
    expect(panelStateFor([ERRORED], true)).toBe("error");
  });

  it("returns loading when a query is pending and none errored", () => {
    expect(panelStateFor([SETTLED, PENDING], false)).toBe("loading");
  });

  it("returns empty when settled and the payload is empty", () => {
    expect(panelStateFor([SETTLED], true)).toBe("empty");
  });

  it("returns ready when settled and the payload is non-empty", () => {
    expect(panelStateFor([SETTLED], false)).toBe("ready");
  });

  it("returns ready for no queries with non-empty data", () => {
    expect(panelStateFor([], false)).toBe("ready");
  });
});

/* --------------------------- selectAttentionItems ------------------------- */

describe("selectAttentionItems", () => {
  it("maps an instance in ERROR to a danger item with the details href", () => {
    const [item] = selectAttentionItems(
      [server("vm1", "ERROR", "web-01")],
      [],
    );
    expect(item).toMatchObject({
      id: "vm-vm1",
      name: "web-01",
      severity: "danger",
      href: "/servers/vm1",
    });
  });

  it("maps an instance in BUILD to a warning item", () => {
    const [item] = selectAttentionItems([server("vm2", "BUILD")], []);
    expect(item).toMatchObject({ severity: "warning", href: "/servers/vm2" });
  });

  it("maps an unattached volume to a neutral item with the volume href", () => {
    const [item] = selectAttentionItems(
      [],
      [volume("v1", { name: "scratch" })],
    );
    expect(item).toMatchObject({
      id: "vol-v1",
      name: "scratch",
      severity: "neutral",
      href: "/volumes/v1",
    });
  });

  it("treats lowercase status and in-use / attachment volumes correctly", () => {
    const items = selectAttentionItems(
      [server("vm3", "active")],
      [
        volume("attached", { status: "in-use" }),
        volume("byAttachment", { status: "available", attachments: 1 }),
      ],
    );
    expect(items).toEqual([]);
  });

  it("collects items in panel order: instances, then volumes", () => {
    const items = selectAttentionItems(
      [server("e", "ERROR"), server("b", "BUILD"), server("ok", "ACTIVE")],
      [volume("free")],
    );
    expect(items.map((i) => i.id)).toEqual(["vm-e", "vm-b", "vol-free"]);
  });

  it("never reports a certificate — reading one means reading its private key", () => {
    // Expiry is knowable only from the stored payload, and a `pkcs12` payload is
    // the bundle INCLUDING ITS PRIVATE KEY. The signature accepts no
    // certificates at all, so this asserts the shape that keeps them out.
    const items = selectAttentionItems([server("e", "ERROR")], [volume("free")]);
    expect(items.every((i) => !i.id.startsWith("cert-"))).toBe(true);
  });

  it("falls back to the short ID when a resource has no name", () => {
    const [item] = selectAttentionItems(
      [server("a3f9c21e-0000-4000-8000-000000000001", "ERROR")],
      [],
    );
    expect(item.name).toBe("a3f9c21e");
  });

  it("treats a blank or whitespace-only name as unnamed", () => {
    const [item] = selectAttentionItems(
      [server("a3f9c21e-0000-4000-8000-000000000001", "ERROR", "   ")],
      [],
    );
    expect(item.name).toBe("a3f9c21e");
  });

  it("falls back to the short ID for an unnamed volume too", () => {
    const [item] = selectAttentionItems(
      [],
      [volume("bc12de34-0000-4000-8000-000000000002")],
    );
    expect(item.name).toBe("bc12de34");
  });

  it("returns an empty list for empty/undefined input", () => {
    expect(selectAttentionItems([], [])).toEqual([]);
    expect(selectAttentionItems(undefined, undefined)).toEqual([]);
  });

});

/* ------------------------------ selectQuotaRows --------------------------- */

const compute = {
  instances: { in_use: 7, limit: 20, reserved: 0 },
  cores: { in_use: 68, limit: 80, reserved: 0 },
  ram: { in_use: 98_304, limit: 262_144, reserved: 0 },
  key_pairs: { in_use: 4, limit: 10, reserved: 0 },
  server_groups: { in_use: 2, limit: 10, reserved: 0 },
};

const volumes = {
  volumes: { in_use: 4, limit: 20, reserved: 0 },
  snapshots: { in_use: 5, limit: 20, reserved: 0 },
  gigabytes: { in_use: 320, limit: 2048, reserved: 0 },
  backups: { in_use: 9, limit: 25, reserved: 0 },
  backup_gigabytes: { in_use: 180, limit: 1024, reserved: 0 },
};

const network = {
  network: { used: 4, limit: 15, reserved: 0 },
  subnet: { used: 6, limit: 15, reserved: 0 },
  port: { used: 18, limit: 50, reserved: 0 },
  router: { used: 2, limit: 10, reserved: 0 },
  floatingip: { used: 5, limit: 5, reserved: 0 },
  security_group: { used: 5, limit: 15, reserved: 0 },
  security_group_rule: { used: 42, limit: 100, reserved: 0 },
};

describe("selectQuotaRows", () => {
  it("builds every readable rail across the three quota sets", () => {
    const rows = selectQuotaRows(compute, volumes, network);
    expect(rows).toHaveLength(17);
    expect(rows.map((r) => r.id)).toContain("security-group-rules");
  });

  it("never emits a Load Balancers or Instance Snapshots rail — neither is readable", () => {
    const ids = selectQuotaRows(compute, volumes, network).map((r) => r.id);
    expect(ids).not.toContain("load-balancers");
    expect(ids).not.toContain("instance-snapshots");
  });

  it("sorts by pressure, highest first", () => {
    const rows = selectQuotaRows(compute, volumes, network);
    // Floating IPs is the only row at its ceiling (5/5).
    expect(rows[0]).toMatchObject({ id: "floating-ips", used: 5, limit: 5 });
    const pressures = rows.map((r) => r.used / r.limit);
    expect([...pressures].sort((a, b) => b - a)).toEqual(pressures);
  });

  it("breaks ties on label so the order is stable between renders", () => {
    const flat = {
      network: { used: 1, limit: 10, reserved: 0 },
      subnet: { used: 1, limit: 10, reserved: 0 },
      port: { used: 1, limit: 10, reserved: 0 },
      router: { used: 1, limit: 10, reserved: 0 },
      floatingip: { used: 1, limit: 10, reserved: 0 },
      security_group: { used: 1, limit: 10, reserved: 0 },
      security_group_rule: { used: 1, limit: 10, reserved: 0 },
    };
    const labels = selectQuotaRows(undefined, undefined, flat).map((r) => r.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  });

  it("reads Neutron's `used` key, not Nova's `in_use`", () => {
    const rows = selectQuotaRows(undefined, undefined, network);
    expect(rows.find((r) => r.id === "ports")).toMatchObject({ used: 18, limit: 50 });
  });

  it("prints RAM in GB while the rail keeps the raw MB pair (same ratio)", () => {
    const ram = selectQuotaRows(compute, undefined, undefined).find(
      (r) => r.id === "ram",
    )!;
    expect(ram.meta).toBe("96 / 256 GB");
    expect(ram.used / ram.limit).toBeCloseTo(96 / 256, 10);
  });

  it("prints storage rails with their unit", () => {
    const rows = selectQuotaRows(undefined, volumes, undefined);
    expect(rows.find((r) => r.id === "storage")!.meta).toBe("320 / 2048 GB");
    expect(rows.find((r) => r.id === "backup-storage")!.meta).toBe("180 / 1024 GB");
  });

  it("leaves countable rails without a meta — the rail prints used / limit itself", () => {
    const rows = selectQuotaRows(compute, undefined, undefined);
    expect(rows.find((r) => r.id === "instances")!.meta).toBeUndefined();
  });

  it("drops an unlimited quota (-1) rather than drawing a rail against infinity", () => {
    const rows = selectQuotaRows(
      { ...compute, instances: { in_use: 7, limit: -1, reserved: 0 } },
      undefined,
      undefined,
    );
    expect(rows.map((r) => r.id)).not.toContain("instances");
  });

  it("drops a zero-ceiling quota — that is a permission fact, not a usage one", () => {
    const rows = selectQuotaRows(
      { ...compute, key_pairs: { in_use: 0, limit: 0, reserved: 0 } },
      undefined,
      undefined,
    );
    expect(rows.map((r) => r.id)).not.toContain("key-pairs");
  });

  it("contributes no rows for a service that could not be read", () => {
    expect(selectQuotaRows(undefined, undefined, undefined)).toEqual([]);
    expect(selectQuotaRows(compute, undefined, undefined)).toHaveLength(5);
    expect(selectQuotaRows(undefined, volumes, undefined)).toHaveLength(5);
    expect(selectQuotaRows(undefined, undefined, network)).toHaveLength(7);
  });
});
