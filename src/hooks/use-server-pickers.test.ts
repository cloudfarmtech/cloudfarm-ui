/**
 * @vitest-environment node
 */
/**
 * use-server-pickers.test.ts — unit tests for the PURE picker mappers
 * behind the `/servers/[id]` parameter dialogs. Each mapper is the exact
 * projection its hook applies to a live OpenStack list (the hooks call straight
 * into these), so testing them directly exercises the same `<Select>` options
 * with no React / QueryClient / network (mirrors toRegionOptions).
 *
 * Focus: the FILTERS (available-only volumes, unassociated FIPs, unbound ports,
 * external-only networks) and the label derivations.
 */

import { describe, it, expect } from "vitest";

import {
  toFlavorOptions,
  toResizeFlavorOptions,
  toImageOptions,
  toNetworkOptions,
  toExternalNetworkOptions,
  toSubnetOptions,
  toUnboundPortOptions,
  toServerPortOptions,
  toVolumeOptions,
  toAvailableFloatingIpOptions,
  toSecurityGroupRows,
} from "./use-server-pickers";

/* ─── flavors ─── */

describe("toFlavorOptions", () => {
  it("sorts by vCPU ascending and labels 'name · N vCPU / M GB' (RAM MB→GB rounded)", () => {
    expect(
      toFlavorOptions([
        { id: "l", name: "m1.large", vcpus: 4, ram: 8192 },
        { id: "s", name: "m1.small", vcpus: 1, ram: 2048 },
        { id: "m", name: "m1.medium", vcpus: 2, ram: 4096 },
      ]),
    ).toEqual([
      { value: "s", label: "m1.small · 1 vCPU / 2 GB" },
      { value: "m", label: "m1.medium · 2 vCPU / 4 GB" },
      { value: "l", label: "m1.large · 4 vCPU / 8 GB" },
    ]);
  });

  it("shows one decimal for a non-exact GB value (e.g. 1536 MB → 1.5 GB, not rounded to 2)", () => {
    expect(toFlavorOptions([{ id: "x", name: "tiny", vcpus: 1, ram: 1536 }])[0].label).toBe(
      "tiny · 1 vCPU / 1.5 GB",
    );
  });

  it("shows a fractional GB for a sub-1GB flavor (512 MB → 0.5 GB, not rounded up to 1)", () => {
    expect(toFlavorOptions([{ id: "x", name: "tiny.512", vcpus: 1, ram: 512 }])[0].label).toBe(
      "tiny.512 · 1 vCPU / 0.5 GB",
    );
  });

  it("still shows a whole number for an exact-GB flavor (1024 MB → 1 GB)", () => {
    expect(toFlavorOptions([{ id: "x", name: "m1.tiny", vcpus: 1, ram: 1024 }])[0].label).toBe(
      "m1.tiny · 1 vCPU / 1 GB",
    );
  });

  it("still shows a whole number for a large exact-GB flavor (32768 MB → 32 GB)", () => {
    expect(toFlavorOptions([{ id: "x", name: "m1.xxlarge", vcpus: 8, ram: 32768 }])[0].label).toBe(
      "m1.xxlarge · 8 vCPU / 32 GB",
    );
  });

  it("does not mutate the input array (sorts a copy)", () => {
    const input = [
      { id: "b", name: "b", vcpus: 2, ram: 2048 },
      { id: "a", name: "a", vcpus: 1, ram: 1024 },
    ];
    const copy = [...input];
    toFlavorOptions(input);
    expect(input).toEqual(copy);
  });

  it("maps an empty list to []", () => {
    expect(toFlavorOptions([])).toEqual([]);
  });
});

/* ─── resize flavors ─── */

describe("toResizeFlavorOptions", () => {
  const flavors = [
    { id: "s", name: "m1.small", vcpus: 1, ram: 2048, disk: 20 },
    { id: "m", name: "m1.medium", vcpus: 2, ram: 4096, disk: 40 },
    { id: "l", name: "m1.large", vcpus: 4, ram: 8192, disk: 80 },
    { id: "bfv", name: "m1.bfv", vcpus: 2, ram: 4096, disk: 0 },
  ];

  it("excludes the current flavor by id", () => {
    const opts = toResizeFlavorOptions(flavors, { id: "m", name: "m1.medium", disk: 40 });
    expect(opts.map((o) => o.value)).not.toContain("m");
  });

  it("excludes the current flavor by name when the id is absent", () => {
    const opts = toResizeFlavorOptions(flavors, { id: null, name: "m1.medium", disk: 40 });
    expect(opts.map((o) => o.value)).not.toContain("m");
  });

  it("disables a candidate with a smaller (but non-zero) root disk", () => {
    // Current = m1.large (disk 80). m1.small (20) and m1.medium (40) are smaller.
    const opts = toResizeFlavorOptions(flavors, { id: "l", name: "m1.large", disk: 80 });
    const small = opts.find((o) => o.value === "s");
    const medium = opts.find((o) => o.value === "m");
    expect(small?.disabled).toBe(true);
    expect(medium?.disabled).toBe(true);
    expect(small?.disabledReason).toBe(
      "Needs a root disk of at least 80 GB — this flavor has 20 GB",
    );
  });

  it("does NOT disable a boot-from-volume flavor (disk = 0)", () => {
    // BFV root lives on a volume — unconstrained, never 'undersized'.
    const opts = toResizeFlavorOptions(flavors, { id: "l", name: "m1.large", disk: 80 });
    const bfv = opts.find((o) => o.value === "bfv");
    expect(bfv).toBeDefined();
    expect(bfv?.disabled).toBe(false);
  });

  it("does not disable an equal-or-larger root disk", () => {
    const opts = toResizeFlavorOptions(flavors, { id: "s", name: "m1.small", disk: 20 });
    // From m1.small (20): medium (40) and large (80) are larger → enabled.
    expect(opts.find((o) => o.value === "m")?.disabled).toBe(false);
    expect(opts.find((o) => o.value === "l")?.disabled).toBe(false);
  });

  it("stays sorted by vCPU and keeps the same label shape", () => {
    const opts = toResizeFlavorOptions(flavors, { id: "l", name: "m1.large", disk: 80 });
    expect(opts.map((o) => o.value)).toEqual(["s", "m", "bfv"]);
    expect(opts[0].label).toBe("m1.small · 1 vCPU / 2 GB");
  });

  it("shows a fractional GB for a sub-1GB candidate (512 MB → 0.5 GB, not rounded up to 1)", () => {
    const withTiny = [...flavors, { id: "tiny", name: "m1.tiny512", vcpus: 1, ram: 512, disk: 5 }];
    const opts = toResizeFlavorOptions(withTiny, { id: "l", name: "m1.large", disk: 80 });
    expect(opts.find((o) => o.value === "tiny")?.label).toBe("m1.tiny512 · 1 vCPU / 0.5 GB");
  });
});

/* ─── images / networks (id fallback labels) ─── */

describe("toImageOptions", () => {
  it("uses the name, falling back to the id when name is empty/null", () => {
    expect(
      toImageOptions([
        { id: "i1", name: "Ubuntu 24.04" },
        { id: "i2", name: "" },
        { id: "i3", name: null },
      ]),
    ).toEqual([
      { value: "i1", label: "Ubuntu 24.04", minDisk: 0 },
      { value: "i2", label: "i2", minDisk: 0 },
      { value: "i3", label: "i3", minDisk: 0 },
    ]);
  });

  it("carries Glance min_disk (GB) for the Rebuild compatibility check, defaulting to 0", () => {
    // The Rebuild picker gates on min_disk vs the boot volume.
    expect(
      toImageOptions([
        { id: "i1", name: "Windows Server 2022", min_disk: 80 },
        { id: "i2", name: "Alpine 3.20", min_disk: 1 },
        { id: "i3", name: "no-min", min_disk: null },
      ]),
    ).toEqual([
      { value: "i1", label: "Windows Server 2022", minDisk: 80 },
      { value: "i2", label: "Alpine 3.20", minDisk: 1 },
      { value: "i3", label: "no-min", minDisk: 0 },
    ]);
  });
});

describe("toNetworkOptions", () => {
  it("maps id → {value,label} with id fallback", () => {
    expect(toNetworkOptions([{ id: "n1", name: "default-eu" }, { id: "n2" }])).toEqual([
      { value: "n1", label: "default-eu" },
      { value: "n2", label: "n2" },
    ]);
  });
});

describe("toExternalNetworkOptions", () => {
  it("keeps ONLY router:external networks (the allocate-new FIP source)", () => {
    expect(
      toExternalNetworkOptions([
        { id: "pub", name: "public", "router:external": true },
        { id: "priv", name: "private", "router:external": false },
        { id: "noflag", name: "internal" },
      ]),
    ).toEqual([{ value: "pub", label: "public" }]);
  });

  it("returns [] when no network is external", () => {
    expect(
      toExternalNetworkOptions([{ id: "a", name: "a", "router:external": false }]),
    ).toEqual([]);
  });
});

describe("toSubnetOptions", () => {
  it("labels 'name (cidr)' with value = id (attach / floating-IP subnet select)", () => {
    expect(
      toSubnetOptions([
        { id: "s1", name: "subnet-a", cidr: "10.0.4.0/24" },
        { id: "s2", name: "v6", cidr: "fd00::/64" },
      ]),
    ).toEqual([
      { value: "s1", label: "subnet-a (10.0.4.0/24)", cidr: "10.0.4.0/24" },
      { value: "s2", label: "v6 (fd00::/64)", cidr: "fd00::/64" },
    ]);
  });

  it("falls back to an id-slice when the subnet name is blank/null", () => {
    expect(
      toSubnetOptions([
        { id: "abcdef0123", name: "  ", cidr: "10.0.0.0/24" },
        { id: "fedcba9876", name: null, cidr: "10.20.0.0/24" },
      ]),
    ).toEqual([
      { value: "abcdef0123", label: "abcdef01 (10.0.0.0/24)", cidr: "10.0.0.0/24" },
      { value: "fedcba9876", label: "fedcba98 (10.20.0.0/24)", cidr: "10.20.0.0/24" },
    ]);
  });

  it("maps an empty list to []", () => {
    expect(toSubnetOptions([])).toEqual([]);
  });

  it("carries the CIDR on the option itself, not just the label (the Fixed IP guard reads this)", () => {
    const [opt] = toSubnetOptions([{ id: "s1", name: "subnet-a", cidr: "10.10.10.0/24" }]);
    expect(opt.cidr).toBe("10.10.10.0/24");
  });
});

/* ─── ports ─── */

describe("toUnboundPortOptions", () => {
  const ports = [
    { id: "free1", name: "p-free", device_id: "", fixed_ips: [{ ip_address: "10.0.0.5" }] },
    { id: "bound", name: "p-bound", device_id: "srv-9", fixed_ips: [{ ip_address: "10.0.0.6" }] },
    { id: "freenull", name: null, device_id: null, fixed_ips: [] },
  ];

  it("keeps only ports with a falsy device_id (unbound)", () => {
    expect(toUnboundPortOptions(ports).map((o) => o.value)).toEqual(["free1", "freenull"]);
  });

  it("labels 'name · ip, ip' and falls back to id-slice + 'no fixed IP'", () => {
    const opts = toUnboundPortOptions(ports);
    expect(opts[0].label).toBe("p-free · 10.0.0.5");
    // null name → first 8 chars of id; empty fixed_ips → "no fixed IP".
    expect(opts[1].label).toBe("freenull · no fixed IP");
  });

  it("joins multiple fixed IPs with a comma", () => {
    const opts = toUnboundPortOptions([
      { id: "p", name: "multi", device_id: "", fixed_ips: [{ ip_address: "10.0.0.1" }, { ip_address: "10.0.0.2" }] },
    ]);
    expect(opts[0].label).toBe("multi · 10.0.0.1, 10.0.0.2");
  });
});

describe("toServerPortOptions", () => {
  it("maps EVERY port (already device_id-filtered upstream) with the same label rule", () => {
    expect(
      toServerPortOptions([
        { id: "eth0aaaa", name: "  ", fixed_ips: [{ ip_address: "10.0.4.21" }] },
      ]),
    ).toEqual([
      { value: "eth0aaaa", label: "eth0aaaa · 10.0.4.21", fixedIps: ["10.0.4.21"] },
    ]);
  });

  it("carries every fixed IP as data (the already-taken-fixed-IP filter needs them, not the label)", () => {
    expect(
      toServerPortOptions([
        {
          id: "port-dual",
          name: "eth0",
          fixed_ips: [{ ip_address: "10.0.4.21" }, { ip_address: "10.0.4.22" }],
        },
        { id: "port-none", name: "eth1", fixed_ips: [] },
      ]),
    ).toEqual([
      {
        value: "port-dual",
        label: "eth0 · 10.0.4.21, 10.0.4.22",
        fixedIps: ["10.0.4.21", "10.0.4.22"],
      },
      { value: "port-none", label: "eth1 · no fixed IP", fixedIps: [] },
    ]);
  });
});

/* ─── volumes ─── */

describe("toVolumeOptions", () => {
  it("labels 'name (N GB)' with id-slice fallback for a blank name", () => {
    expect(
      toVolumeOptions([
        { id: "v1", name: "data-disk", size: 100 },
        { id: "abcd1234ef", name: "  ", size: 50 },
      ]),
    ).toEqual([
      { value: "v1", label: "data-disk (100 GB)" },
      { value: "abcd1234ef", label: "abcd1234 (50 GB)" },
    ]);
  });
});

/* ─── floating IPs ─── */

describe("toAvailableFloatingIpOptions", () => {
  it("keeps ONLY unassociated FIPs (port_id null/empty) — the associate candidates", () => {
    expect(
      toAvailableFloatingIpOptions(
        [
          { id: "f1", floating_ip_address: "203.0.113.10", port_id: null },
          { id: "f2", floating_ip_address: "203.0.113.11", port_id: "port-x" },
          { id: "f3", floating_ip_address: "203.0.113.12", port_id: "" },
        ],
        true,
      ),
    ).toEqual([
      { value: "f1", label: "203.0.113.10 (available)" },
      { value: "f3", label: "203.0.113.12 (available)" },
    ]);
  });

  it("returns [] when every FIP is already associated", () => {
    expect(
      toAvailableFloatingIpOptions([{ id: "f", floating_ip_address: "1.1.1.1", port_id: "p" }], true),
    ).toEqual([]);
  });

  const MIXED = [
    { id: "a", floating_ip_address: "1.1.1.1", port_id: null, port_forwardings: [{}] },
    { id: "b", floating_ip_address: "2.2.2.2", port_id: null, port_forwardings: [] },
  ];

  it("when forwardings are known, leaves a forwarding address out and labels the rest (available)", () => {
    expect(toAvailableFloatingIpOptions(MIXED, true)).toEqual([
      { value: "b", label: "2.2.2.2 (available)" },
    ]);
  });

  it("when forwardings are not known, offers both addresses without claiming either is available", () => {
    expect(toAvailableFloatingIpOptions(MIXED, false)).toEqual([
      { value: "a", label: "1.1.1.1" },
      { value: "b", label: "2.2.2.2" },
    ]);
  });

  it("excludes an address that holds a port in both modes", () => {
    const held = [
      { id: "h", floating_ip_address: "3.3.3.3", port_id: "port-1", port_forwardings: [] },
    ];
    expect(toAvailableFloatingIpOptions(held, true)).toEqual([]);
    expect(toAvailableFloatingIpOptions(held, false)).toEqual([]);
  });
});

/* ─── security groups ─── */

describe("toSecurityGroupRows", () => {
  it("yields [name, 'N rule(s)'] tuples keyed by NAME (Nova add/remove is by name)", () => {
    expect(
      toSecurityGroupRows([
        { name: "web-tier", security_group_rules: [{}, {}, {}] },
        { name: "ssh", security_group_rules: [{}] },
        { name: "empty", security_group_rules: [] },
        { name: "none" },
      ]),
    ).toEqual([
      ["web-tier", "3 rules"],
      ["ssh", "1 rule"],
      ["empty", "0 rules"],
      ["none", "0 rules"],
    ]);
  });

  it("singular 'rule' only for exactly one (pluralization)", () => {
    expect(toSecurityGroupRows([{ name: "g", security_group_rules: [{}] }])[0][1]).toBe(
      "1 rule",
    );
  });
});
