/**
 * @vitest-environment node
 */
/**
 * use-server-detail.test.ts — Unit tests for the PURE view-model logic
 * behind the Instance detail screen (`/servers/[id]`).
 *
 * Scope: the pure mappers / predicates extracted from `use-server-detail.ts`.
 * No React rendering, no network — every function is fed plain inputs. The
 * TanStack-Query wiring (queryKeys, enabled, polling) is not covered here.
 *
 * Covers:
 *  - detailStatus: the 8-bucket Nova status + task_state derivation.
 *  - resolvePrimaryReads: not-found vs error discrimination.
 *  - buildOverview / addressEntries: image fallback, flavor specs, IP split.
 *  - mapVolumeRow: boot detection + on-delete from delete_on_termination.
 *  - mapSnapshotRows: snapshot filter.
 *  - buildSecurityGroups / mapRule: SG name-matching + rule mapping.
 *  - humanizeAction + date/size formatters.
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import type * as nova from "@/lib/openstack/nova";
import type { SecurityGroup as NeutronSG } from "@/lib/openstack/neutron";
import type { GlanceImage } from "@/lib/openstack/glance";
import type { Volume } from "@/lib/openstack/cinder";
import type { Port, FloatingIp, Network } from "@/lib/openstack/neutron";
import {
  detailStatus,
  actionRequiredKind,
  resolvePrimaryReads,
  buildOverview,
  addressEntries,
  floatingIpFromNeutron,
  resolveOverviewFloatingIp,
  mapVolumeRow,
  mapSnapshotRows,
  deriveSnapshotRows,
  snapshotsPollInterval,
  mapNetworkRows,
  indexSubnets,
  buildSecurityGroups,
  mapRule,
  humanizeAction,
  formatDateTime,
  formatActionLogTime,
  bytesToGb,
} from "./use-server-detail";
import type { Subnet } from "@/lib/openstack/neutron";
import { backingDiskLabels } from "@/lib/openstack/instance-snapshot";

const DASH = "—";

/* ======================================================================== *
 * Invariant 1 — status bucket mapping (8 buckets)
 * ======================================================================== */

describe("detailStatus — 8-bucket mapping", () => {
  it("maps stable Nova statuses with no task_state", () => {
    expect(detailStatus("ACTIVE", null)).toBe("running");
    expect(detailStatus("SHUTOFF", null)).toBe("off");
    expect(detailStatus("STOPPED", null)).toBe("off");
    expect(detailStatus("PAUSED", null)).toBe("paused");
    expect(detailStatus("SUSPENDED", null)).toBe("suspended");
    expect(detailStatus("SHELVED", null)).toBe("shelved");
    expect(detailStatus("SHELVED_OFFLOADED", null)).toBe("shelved");
    expect(detailStatus("ERROR", null)).toBe("error");
    expect(detailStatus("UNKNOWN", null)).toBe("error");
  });

  it("is case-insensitive on the status string", () => {
    expect(detailStatus("active", null)).toBe("running");
    expect(detailStatus("shutoff", null)).toBe("off");
  });

  it("VERIFY_RESIZE / RESCUE with task_state null ⇒ action-required (NOT swept by the task rule)", () => {
    expect(detailStatus("VERIFY_RESIZE", null)).toBe("action-required");
    expect(detailStatus("RESCUE", null)).toBe("action-required");
  });

  it("ANY non-null task_state ⇒ transitioning, regardless of status", () => {
    // task_state wins even over otherwise-stable statuses.
    expect(detailStatus("ACTIVE", "rebooting")).toBe("transitioning");
    expect(detailStatus("ACTIVE", "powering-off")).toBe("transitioning");
    expect(detailStatus("SHUTOFF", "powering-on")).toBe("transitioning");
    expect(detailStatus("VERIFY_RESIZE", "resize_finish")).toBe("transitioning");
    expect(detailStatus("RESCUE", "unrescuing")).toBe("transitioning");
    expect(detailStatus("ERROR", "deleting")).toBe("transitioning");
  });

  it("BUILD / RESIZE / REBOOT-family statuses (transitional) ⇒ transitioning", () => {
    for (const s of [
      "BUILD",
      "REBUILD",
      "RESIZE",
      "REVERT_RESIZE",
      "MIGRATING",
      "REBOOT",
      "HARD_REBOOT",
      "PASSWORD",
    ]) {
      expect(detailStatus(s, null)).toBe("transitioning");
    }
  });

  it("unknown / empty status falls back to transitioning (never throws)", () => {
    expect(detailStatus("WHATEVER", null)).toBe("transitioning");
    expect(detailStatus("", null)).toBe("transitioning");
    expect(detailStatus(null, null)).toBe("transitioning");
    expect(detailStatus(undefined, undefined)).toBe("transitioning");
  });
});

/* ======================================================================== *
 * Invariant 1b — action-required disambiguation (resize bar suppressed while rescued)
 * ======================================================================== */

describe("actionRequiredKind — resize vs rescue disambiguation", () => {
  it("VERIFY_RESIZE under the action-required bucket ⇒ resize", () => {
    const status = detailStatus("VERIFY_RESIZE", null);
    expect(status).toBe("action-required");
    expect(actionRequiredKind(status, "VERIFY_RESIZE")).toBe("resize");
  });

  it("RESCUE under the action-required bucket ⇒ rescue (resize bar must be suppressed)", () => {
    const status = detailStatus("RESCUE", null);
    expect(status).toBe("action-required");
    expect(actionRequiredKind(status, "RESCUE")).toBe("rescue");
  });

  it("is case-insensitive on the raw status", () => {
    expect(actionRequiredKind("action-required", "verify_resize")).toBe("resize");
    expect(actionRequiredKind("action-required", "rescue")).toBe("rescue");
  });

  it("undefined for every non-action-required status, even if raw says resize/rescue", () => {
    expect(actionRequiredKind("running", "VERIFY_RESIZE")).toBeUndefined();
    expect(actionRequiredKind("transitioning", "RESCUE")).toBeUndefined();
    expect(actionRequiredKind("error", "RESCUE")).toBeUndefined();
  });

  it("undefined for an action-required bucket with an unrecognised raw status", () => {
    expect(actionRequiredKind("action-required", "WHATEVER")).toBeUndefined();
    expect(actionRequiredKind("action-required", "")).toBeUndefined();
    expect(actionRequiredKind("action-required", null)).toBeUndefined();
    expect(actionRequiredKind("action-required", undefined)).toBeUndefined();
  });
});

/* ======================================================================== *
 * Invariant 4 — not-found vs error discrimination
 * ======================================================================== */

function settled<T>(value: T): PromiseFulfilledResult<T> {
  return { status: "fulfilled", value };
}
function rejected(reason: unknown): PromiseRejectedResult {
  return { status: "rejected", reason };
}

const novaServer = (over: Partial<nova.Server> = {}): nova.Server =>
  ({
    id: "srv-1",
    name: "web-1",
    status: "ACTIVE",
    "OS-EXT-STS:task_state": null,
    "OS-EXT-STS:vm_state": "active",
    ...over,
  }) as nova.Server;

// Neutron fixtures — shared by `buildOverview`'s floating-IP tests
// and `mapNetworkRows` below, so both exercise the exact
// same port/FIP shape the two Overview/Networks panels must agree on.
const port = (over: Partial<Port> = {}): Port =>
  ({
    id: "port-1",
    name: "",
    status: "ACTIVE",
    network_id: "net-1",
    mac_address: "fa:16:3e:1a:2b",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.4.21" }],
    device_id: "srv-1",
    device_owner: "compute:nova",
    security_groups: [],
    admin_state_up: true,
    ...over,
  }) as Port;

const fip = (over: Partial<FloatingIp> = {}): FloatingIp =>
  ({
    id: "fip-1",
    floating_ip_address: "203.0.113.21",
    floating_network_id: "ext-1",
    port_id: "port-1",
    fixed_ip_address: "10.0.4.21",
    status: "ACTIVE",
    ...over,
  }) as FloatingIp;

const net = (over: Partial<Network> = {}): Network =>
  ({
    id: "net-1",
    name: "default-eu",
    status: "ACTIVE",
    admin_state_up: true,
    shared: false,
    "router:external": false,
    subnets: [],
    ...over,
  }) as Network;

describe("resolvePrimaryReads — not-found vs error", () => {
  it("returns mapped data when both sources resolve", () => {
    const out = resolvePrimaryReads(
      settled({ servers: [{ id: "srv-1", image_name: "Ubuntu" }] }),
      settled({ server: novaServer() }),
      "srv-1",
    );
    expect(out.sky?.image_name).toBe("Ubuntu");
    expect(out.nova?.id).toBe("srv-1");
  });

  it("renders from Nova alone when skyline is missing", () => {
    const out = resolvePrimaryReads(
      settled({ servers: [] }),
      settled({ server: novaServer() }),
      "srv-1",
    );
    expect(out.sky).toBeUndefined();
    expect(out.nova?.id).toBe("srv-1");
  });

  it("renders from skyline alone when Nova rejected but skyline has the row", () => {
    const out = resolvePrimaryReads(
      settled({ servers: [{ id: "srv-1", image_name: "Ubuntu" }] }),
      rejected(new ApiError("boom", 500)),
      "srv-1",
    );
    expect(out.nova).toBeUndefined();
    expect(out.sky?.id).toBe("srv-1");
  });

  it("Nova 404 + no skyline row ⇒ not-found (empty reads, no throw)", () => {
    const out = resolvePrimaryReads(
      settled({ servers: [] }),
      rejected(new ApiError("not found", 404)),
      "srv-1",
    );
    expect(out).toEqual({ sky: undefined, nova: undefined });
  });

  it("Nova non-404 failure + no skyline row ⇒ rethrows (real error)", () => {
    const err = new ApiError("upstream down", 503);
    expect(() =>
      resolvePrimaryReads(settled({ servers: [] }), rejected(err), "srv-1"),
    ).toThrow(err);
  });

  it("both sources empty/absent (skyline rejected, Nova 404) ⇒ not-found", () => {
    const out = resolvePrimaryReads(
      rejected(new ApiError("sky down", 500)),
      rejected(new ApiError("gone", 404)),
      "srv-1",
    );
    expect(out).toEqual({ sky: undefined, nova: undefined });
  });

  /* --- identity guard (skyline ignores the ?uuid= filter) --- */

  it("skyline returns a mismatched-id row + Nova 404 ⇒ not-found (no wrong server)", () => {
    // The skyline `?uuid=` filter is ignored and returns the project's first
    // server (a different id); Nova correctly 404s on the bogus id. The
    // mismatched skyline row must be discarded → not-found, never rendered.
    const out = resolvePrimaryReads(
      settled({ servers: [{ id: "other-server", image_name: "Ubuntu" }] }),
      rejected(new ApiError("not found", 404)),
      "requested-id",
    );
    expect(out).toEqual({ sky: undefined, nova: undefined });
  });

  it("matching ids on both sources ⇒ ready", () => {
    const out = resolvePrimaryReads(
      settled({ servers: [{ id: "requested-id", image_name: "Ubuntu" }] }),
      settled({ server: novaServer({ id: "requested-id" }) }),
      "requested-id",
    );
    expect(out.sky?.id).toBe("requested-id");
    expect(out.nova?.id).toBe("requested-id");
  });

  it("Nova returns the matching server but skyline a mismatched row ⇒ renders Nova, drops skyline", () => {
    const out = resolvePrimaryReads(
      settled({ servers: [{ id: "other-server", image_name: "Ubuntu" }] }),
      settled({ server: novaServer({ id: "requested-id" }) }),
      "requested-id",
    );
    expect(out.sky).toBeUndefined();
    expect(out.nova?.id).toBe("requested-id");
  });

  it("a 500 / network error (no usable row) ⇒ throws, NOT not-found", () => {
    // Guards against every failure collapsing to not-found:
    // a genuine error must still surface the error banner.
    const err = new ApiError("internal error", 500);
    expect(() =>
      resolvePrimaryReads(settled({ servers: [] }), rejected(err), "requested-id"),
    ).toThrow(err);
  });
});

/* ======================================================================== *
 * Invariant 4 — overview view-model (image fallback, specs, IP split)
 * ======================================================================== */

describe("addressEntries", () => {
  const srv = novaServer({
    addresses: {
      "net-a": [
        { addr: "10.0.0.5", version: 4, "OS-EXT-IPS:type": "fixed" },
        { addr: "203.0.113.9", version: 4, "OS-EXT-IPS:type": "floating" },
      ],
      "net-b": [{ addr: "10.0.1.7", version: 4, "OS-EXT-IPS:type": "fixed" }],
    },
  });

  it("splits fixed addresses out of every network", () => {
    expect(addressEntries(srv, "fixed")).toEqual(["10.0.0.5", "10.0.1.7"]);
  });

  it("splits floating addresses", () => {
    expect(addressEntries(srv, "floating")).toEqual(["203.0.113.9"]);
  });

  it("tolerates an undefined server", () => {
    expect(addressEntries(undefined, "fixed")).toEqual([]);
  });
});

describe("buildOverview", () => {
  it("derives flavor specs string from embedded flavor (vCPU · RAM · disk)", () => {
    const ov = buildOverview(
      novaServer({ flavor: { original_name: "m1.large", vcpus: 4, ram: 8192, disk: 80 } }),
      undefined,
    );
    expect(ov.flavor.name).toBe("m1.large");
    expect(ov.flavor.specs).toBe("4 vCPU · 8 GiB · 80 GiB");
  });

  it("OMITS the disk segment when flavor.disk === 0 (boot-from-volume)", () => {
    const ov = buildOverview(
      novaServer({ flavor: { original_name: "bfv.large", vcpus: 4, ram: 8192, disk: 0 } }),
      undefined,
    );
    // disk = 0 must NOT render "0 GiB" — only vCPU + RAM segments survive.
    expect(ov.flavor.specs).toBe("4 vCPU · 8 GiB");
    expect(ov.flavor.specs).not.toContain("0 GiB");
  });

  it("INCLUDES the disk segment when flavor.disk > 0", () => {
    const ov = buildOverview(
      novaServer({ flavor: { original_name: "m1.large", vcpus: 4, ram: 8192, disk: 80 } }),
      undefined,
    );
    expect(ov.flavor.specs).toBe("4 vCPU · 8 GiB · 80 GiB");
  });

  it("OMITS the disk segment when flavor.disk is null/absent", () => {
    const nullDisk = buildOverview(
      novaServer({ flavor: { original_name: "x", vcpus: 2, ram: 4096, disk: null as unknown as number } }),
      undefined,
    );
    expect(nullDisk.flavor.specs).toBe("2 vCPU · 4 GiB");
    const noDisk = buildOverview(
      novaServer({ flavor: { original_name: "x", vcpus: 2, ram: 4096 } }),
      undefined,
    );
    expect(noDisk.flavor.specs).toBe("2 vCPU · 4 GiB");
  });

  it("falls back to the skyline flavor label when Nova has none", () => {
    const ov = buildOverview(novaServer({ flavor: {} }), { id: "x", flavor: "c1.tiny" });
    expect(ov.flavor.name).toBe("c1.tiny");
    // No sentinel: an empty spec set renders <MissDash /> in the cell.
    expect(ov.flavor.specs).toBe("");
  });

  it("image name comes from skyline image_name", () => {
    const ov = buildOverview(novaServer(), { id: "x", image_name: "Ubuntu 24.04 LTS" });
    expect(ov.image.name).toBe("Ubuntu 24.04 LTS");
  });

  it("image name falls back to 'Boot volume' when there is no image (volume-backed)", () => {
    expect(buildOverview(novaServer(), { id: "x", image_name: null }).image.name).toBe(
      "Boot volume",
    );
    expect(buildOverview(novaServer(), { id: "x", image_name: "   " }).image.name).toBe(
      "Boot volume",
    );
    expect(buildOverview(novaServer(), undefined).image.name).toBe("Boot volume");
  });

  it("image cross-link: href → /images/{id} from the Nova image ref (object or string)", () => {
    expect(
      buildOverview(
        novaServer({ image: { id: "img-42" } }),
        { id: "x", image_name: "Ubuntu 24.04 LTS" },
      ).image.href,
    ).toBe("/images/img-42");
    // The string-id form is honored too.
    expect(
      buildOverview(
        novaServer({ image: "img-str" as unknown as { id: string } }),
        undefined,
      ).image.href,
    ).toBe("/images/img-str");
  });

  it("image cross-link: no href for a volume-backed instance (no image ref → plain 'Boot volume')", () => {
    expect(buildOverview(novaServer(), { id: "x", image_name: null }).image.href).toBeUndefined();
    expect(
      buildOverview(novaServer({ image: "" as unknown as { id: string } }), undefined).image.href,
    ).toBeUndefined();
  });

  it("prefers Nova addresses, falls back to skyline addresses for fixed IPs", () => {
    const fromNova = buildOverview(
      novaServer({
        addresses: { n: [{ addr: "10.0.0.5", version: 4, "OS-EXT-IPS:type": "fixed" }] },
      }),
      { id: "x", fixed_addresses: ["1.1.1.1"] },
    );
    expect(fromNova.fixedIps).toEqual([{ ip: "10.0.0.5" }]);

    const fromSky = buildOverview(novaServer({ addresses: {} }), {
      id: "x",
      fixed_addresses: ["1.1.1.1", "2.2.2.2"],
    });
    expect(fromSky.fixedIps).toEqual([{ ip: "1.1.1.1" }, { ip: "2.2.2.2" }]);
  });

  // Floating IP is deliberately NOT built here: Nova's
  // `addresses` and `sky.floating_addresses` are never consulted for it, not
  // even as a placeholder worth asserting — `buildOverview` always returns
  // the "loading" placeholder and `ServerDetailClient` unconditionally
  // overwrites both fields from `resolveOverviewFloatingIp`. See the
  // `floatingIpFromNeutron` and `resolveOverviewFloatingIp` describes below
  // for that behavior's coverage.
  it("floatingIp is always the loading placeholder — never derived from Nova/sky here", () => {
    const ov = buildOverview(
      novaServer({
        addresses: {
          internal: [{ addr: "203.0.113.181", version: 4, "OS-EXT-IPS:type": "floating" }],
        },
      }),
      { id: "srv-1", floating_addresses: ["203.0.113.181"] },
    );
    expect(ov.floatingIp).toBeNull();
    expect(ov.floatingIpReadState).toBe("loading");
  });

  it("maps key pair, tags, metadata and trims a blank description to empty (MissDash renders it)", () => {
    const ov = buildOverview(
      novaServer({
        key_name: "ops",
        tags: ["web", "prod"],
        metadata: { env: "production", count: "3" as unknown as string },
        description: "   ",
      }),
      undefined,
    );
    expect(ov.keyPair).toEqual({ name: "ops" });
    expect(ov.tags).toEqual(["web", "prod"]);
    expect(ov.metadata).toEqual([
      { key: "env", value: "production" },
      { key: "count", value: "3" },
    ]);
    expect(ov.description).toBe("");
  });

  it("null key_name ⇒ no key pair", () => {
    expect(buildOverview(novaServer({ key_name: null }), undefined).keyPair).toBeNull();
  });
});

/* ======================================================================== *
 * Overview's floating IP, sourced from Neutron and
 * distinguishing "unknown" from "none".
 * ======================================================================== */

describe("floatingIpFromNeutron — the value, once the Neutron read has succeeded", () => {
  it("returns the address bound to the instance's port (disassociate-stale-Nova shape)", () => {
    // Nova's addresses cache would still list this as floating; this function
    // never looks at Nova at all, so that staleness is structurally moot.
    const addr = floatingIpFromNeutron(
      [port({ fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.10.10.76" }] })],
      [fip({ port_id: "port-1", floating_ip_address: "203.0.113.181" })],
    );
    expect(addr).toBe("203.0.113.181");
  });

  it("returns null when the port has no bound floating IP", () => {
    expect(floatingIpFromNeutron([port()], [])).toBeNull();
  });

  it("returns null when the FIP is unassociated (port_id null)", () => {
    expect(floatingIpFromNeutron([port()], [fip({ port_id: null })])).toBeNull();
  });

  it("walks ports in order — the first BOUND port's address wins, matching the Networks table's row order", () => {
    const addr = floatingIpFromNeutron(
      [port({ id: "port-a" }), port({ id: "port-b" })],
      [fip({ id: "fip-b", port_id: "port-b", floating_ip_address: "203.0.113.50" })],
    );
    expect(addr).toBe("203.0.113.50");
  });
});

describe("resolveOverviewFloatingIp — loading vs error vs ready", () => {
  // Collapsing "loading" and "errored" into one "unavailable" flag would fire
  // the same marker on every ordinary successful load, since
  // `useServerNetworks` routinely settles AFTER `view` first renders. These
  // two tests pin the SEPARATION — each is written so flattening
  // `loading`/`errored` into one branch makes exactly one of them fail.
  it("loading (not yet errored) ⇒ \"loading\", NOT the error state — an ordinary in-flight read must not look like a failure", () => {
    const out = resolveOverviewFloatingIp(
      [port({ fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.10.10.76" }] })],
      [fip({ port_id: "port-1", floating_ip_address: "203.0.113.181" })],
      /* loading */ true,
      /* errored */ false,
    );
    expect(out).toEqual({ floatingIp: null, floatingIpReadState: "loading" });
    expect(out.floatingIpReadState).not.toBe("error");
  });

  it("settled + errored (not loading) ⇒ \"error\" — the marker only fires once the read has genuinely failed", () => {
    // Whatever `ports`/`fips` the caller passes during an error state (e.g.
    // TanStack's last-good cache) must NOT be trusted into a confident value.
    const out = resolveOverviewFloatingIp(
      [port({ fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.10.10.76" }] })],
      [fip({ port_id: "port-1", floating_ip_address: "203.0.113.181" })],
      /* loading */ false,
      /* errored */ true,
    );
    expect(out).toEqual({ floatingIp: null, floatingIpReadState: "error" });
    expect(out.floatingIpReadState).not.toBe("loading");
  });

  it("settled + bound ⇒ the real address, \"ready\"", () => {
    const out = resolveOverviewFloatingIp(
      [port({ fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.10.10.76" }] })],
      [fip({ port_id: "port-1", floating_ip_address: "203.0.113.181" })],
      false,
      false,
    );
    expect(out).toEqual({ floatingIp: { ip: "203.0.113.181" }, floatingIpReadState: "ready" });
  });

  it("settled + nothing bound ⇒ null, \"ready\" — a DIFFERENT, honest, absence from loading/error", () => {
    const out = resolveOverviewFloatingIp([port()], [], false, false);
    expect(out).toEqual({ floatingIp: null, floatingIpReadState: "ready" });
  });
});

/* ======================================================================== *
 * Invariant 4 — Volumes (boot detection + on-delete)
 * ======================================================================== */

const attachment = (
  over: Partial<nova.ServerVolumeAttachment> = {},
): nova.ServerVolumeAttachment => ({
  id: "vol-1",
  volumeId: "vol-1",
  serverId: "srv-1",
  device: "/dev/vdb",
  ...over,
});

const cinderVol = (over: Partial<Volume> = {}): Volume =>
  ({ id: "vol-1", name: "data", size: 100, bootable: "false", volume_type: "ssd", ...over }) as Volume;

describe("mapVolumeRow — boot detection + on-delete", () => {
  it("flags the boot volume when cinder bootable === 'true'", () => {
    const row = mapVolumeRow(attachment({ device: "/dev/vdb" }), cinderVol({ bootable: "true" }));
    expect(row.role).toBe("boot");
  });

  it("flags the boot volume when the device ends with /vda", () => {
    const row = mapVolumeRow(attachment({ device: "/dev/vda" }), cinderVol({ bootable: "false" }));
    expect(row.role).toBe("boot");
  });

  it("treats a non-bootable, non-vda attachment as a data volume", () => {
    expect(mapVolumeRow(attachment(), cinderVol()).role).toBe("data");
  });

  it("on-delete reflects delete_on_termination", () => {
    expect(mapVolumeRow(attachment({ delete_on_termination: true }), cinderVol()).onDelete).toBe(
      "Delete",
    );
    expect(mapVolumeRow(attachment({ delete_on_termination: false }), cinderVol()).onDelete).toBe(
      "Keep",
    );
    // absent ⇒ Keep (preserve by default)
    expect(mapVolumeRow(attachment(), cinderVol()).onDelete).toBe("Keep");
  });

  it("carries delete_on_termination through un-collapsed as deleteOnTermination — the Delete confirm's tri-state source", () => {
    // Unlike `onDelete` (which defaults an absent flag to "Keep" for
    // display), `deleteOnTermination` must stay `undefined` when Nova never
    // reported it, so a caller can tell "reported Keep" apart from "unknown"
    // (the Delete confirm must not read the collapsed display field).
    expect(
      mapVolumeRow(attachment({ delete_on_termination: true }), cinderVol()).deleteOnTermination,
    ).toBe(true);
    expect(
      mapVolumeRow(attachment({ delete_on_termination: false }), cinderVol()).deleteOnTermination,
    ).toBe(false);
    expect(mapVolumeRow(attachment(), cinderVol()).deleteOnTermination).toBeUndefined();
  });

  it("falls back to the volume id and dashes when cinder detail is unavailable", () => {
    const row = mapVolumeRow(attachment({ volumeId: "vol-xyz", device: "" }), undefined);
    expect(row.name).toBe("vol-xyz");
    expect(row.size).toBe(DASH);
    expect(row.device).toBe(DASH);
    expect(row.volumeType).toBe(DASH);
  });

  it("renders the volume size in GB", () => {
    expect(mapVolumeRow(attachment(), cinderVol({ size: 250 })).size).toBe("250 GB");
  });

  it("name resolves to the cinder vol.name when present", () => {
    const row = mapVolumeRow(attachment({ volumeId: "vol-1" }), cinderVol({ name: "data-disk" }));
    expect(row.name).toBe("data-disk");
  });

  it("name falls back to the volume id when cinder name is empty/null/whitespace", () => {
    expect(
      mapVolumeRow(attachment({ volumeId: "vol-empty" }), cinderVol({ name: "" })).name,
    ).toBe("vol-empty");
    expect(
      mapVolumeRow(attachment({ volumeId: "vol-null" }), cinderVol({ name: null as unknown as string })).name,
    ).toBe("vol-null");
    expect(
      mapVolumeRow(attachment({ volumeId: "vol-ws" }), cinderVol({ name: "   " })).name,
    ).toBe("vol-ws");
  });

  it("always carries a volumeId (detach target) — boot rows are gated by role, not a missing id", () => {
    // The detach guard keys off `role === 'boot'`; the id is still present so the
    // row can be identified, but the boot row's detach control stays disabled.
    const boot = mapVolumeRow(
      attachment({ volumeId: "vol-boot", device: "/dev/vda" }),
      cinderVol({ bootable: "true" }),
    );
    expect(boot.role).toBe("boot");
    expect(boot.volumeId).toBe("vol-boot");

    const data = mapVolumeRow(
      attachment({ volumeId: "vol-data", device: "/dev/vdb" }),
      cinderVol({ bootable: "false" }),
    );
    expect(data.role).toBe("data");
    expect(data.volumeId).toBe("vol-data");
  });

  it("volume name cross-link: nameHref → /volumes/{id} (VolumesDetailClient route exists)", () => {
    expect(mapVolumeRow(attachment({ volumeId: "vol-1" }), cinderVol()).nameHref).toBe(
      "/volumes/vol-1",
    );
  });
});

/* ======================================================================== *
 * Invariant 4 — Snapshots (image_type === 'snapshot' filter)
 * ======================================================================== */

const glanceImg = (over: Partial<GlanceImage> = {}): GlanceImage =>
  ({
    id: "img-1",
    name: "snap-1",
    status: "active",
    visibility: "private",
    disk_format: "qcow2",
    container_format: "bare",
    size: 40 * 1024 * 1024 * 1024,
    min_disk: 0,
    min_ram: 0,
    owner: "proj",
    created_at: "2026-06-17T02:00:00Z",
    updated_at: "2026-06-17T02:00:00Z",
    protected: false,
    image_type: "snapshot",
    ...over,
  }) as GlanceImage;

const bdmString = (...ids: string[]) =>
  JSON.stringify(
    ids.map((snapshot_id, i) => ({
      boot_index: i === 0 ? 0 : -1,
      source_type: "snapshot",
      snapshot_id,
    })),
  );

describe("mapSnapshotRows — compound selection + representation", () => {
  it("keeps image-backed snapshots (image_type === 'snapshot')", () => {
    const rows = mapSnapshotRows([
      glanceImg({ id: "a", name: "snap-a" }),
      glanceImg({ id: "b", name: "base-image", image_type: undefined }),
      glanceImg({ id: "c", name: "snap-c", image_type: "image" }),
    ]);
    expect(rows.map((r) => r.name)).toEqual(["snap-a"]);
  });

  it("ALSO keeps a BFV snapshot (no image_type, but a block_device_mapping) so its compound delete is reachable", () => {
    const rows = mapSnapshotRows(
      [
        glanceImg({
          id: "bfv",
          name: "bfv-snap",
          image_type: undefined,
          size: 0,
          block_device_mapping: bdmString("cinder-snap-1"),
        }),
      ],
      [{ id: "cinder-snap-1", status: "available", size: 20 } as never],
    );
    expect(rows.map((r) => r.name)).toEqual(["bfv-snap"]);
  });

  it("derives a BFV compound size from summed backing GiB, never Glance's 0 B", () => {
    const [row] = mapSnapshotRows(
      [glanceImg({ id: "bfv", size: 0, image_type: undefined, block_device_mapping: bdmString("s1", "s2") })],
      [
        { id: "s1", status: "available", size: 20 } as never,
        { id: "s2", status: "available", size: 40 } as never,
      ],
    );
    expect(row.size).toBe("60 GB");
    expect(row.status).toBe("available");
  });

  it("derives a compound status of 'backing-missing' when a referenced backing snapshot is gone", () => {
    const [row] = mapSnapshotRows(
      [glanceImg({ id: "bfv", image_type: undefined, block_device_mapping: bdmString("gone") })],
      [],
    );
    expect(row.status).toBe("backing-missing");
  });

  it("carries each backing disk's bootIndex from the bdm, so the disks label as Root Disk / Data Disk", () => {
    // The data disk comes FIRST in the bdm: only boot_index says which is root.
    const bdm = JSON.stringify([
      { boot_index: -1, source_type: "snapshot", snapshot_id: "data", delete_on_termination: false },
      { boot_index: 0, source_type: "snapshot", snapshot_id: "root", delete_on_termination: true },
    ]);
    const [row] = mapSnapshotRows(
      [glanceImg({ id: "bfv", image_type: undefined, block_device_mapping: bdm })],
      [
        { id: "data", status: "available", size: 10 } as never,
        { id: "root", status: "available", size: 20 } as never,
      ],
    );
    expect(row.backing.map((b) => [b.id, b.bootIndex, b.deleteOnTermination])).toEqual([
      ["data", -1, false],
      ["root", 0, true],
    ]);
    expect(backingDiskLabels(row.backing)).toEqual(["Data Disk 1", "Root Disk"]);
  });

  it("maps an image-backed snapshot's size to GB, falls back to the id when unnamed, and derives 'available' from active", () => {
    const [row] = mapSnapshotRows([
      glanceImg({ id: "img-9", name: "   ", size: 40 * 1024 * 1024 * 1024, status: "active" }),
    ]);
    expect(row.name).toBe("img-9");
    expect(row.size).toBe("40 GB");
    expect(row.status).toBe("available");
  });

  it("returns an empty list when there are no instance snapshots", () => {
    expect(mapSnapshotRows([glanceImg({ image_type: "image" })])).toEqual([]);
  });

  it("propagates the Glance `protected` flag (drives the delete-gate on the row)", () => {
    const [locked] = mapSnapshotRows([glanceImg({ protected: true })]);
    const [open] = mapSnapshotRows([glanceImg({ protected: false })]);
    expect(locked.protected).toBe(true);
    expect(open.protected).toBe(false);
  });

  it("carries the Glance image id as the delete target (imageId)", () => {
    const [row] = mapSnapshotRows([glanceImg({ id: "img-del-7" })]);
    expect(row.imageId).toBe("img-del-7");
  });

  // The raw Glance status rides on the row so an unrecognized compound bucket
  // can show it verbatim (via the shared `compoundStatusMeta`), never the
  // synthesized word "Unknown".
  it("carries the raw Glance image status (imageStatus) alongside the derived compound status", () => {
    const [row] = mapSnapshotRows([glanceImg({ status: "importing" })]);
    expect(row.imageStatus).toBe("importing");
  });
});

/* ======================================================================== *
 * The Snapshots section's polling decision.
 *
 * `refetchInterval` and the `useMemo` that renders both go through
 * `deriveSnapshotRows`, so a drift between them cannot stop a settling
 * snapshot from polling. This pins the decision that rides on it.
 * ======================================================================== */

describe("snapshotsPollInterval — polls only while a row is still settling", () => {
  const data = (status: GlanceImage["status"]) => ({
    images: [glanceImg({ id: "img-1", status, instance_uuid: "srv-1" })],
    cinderSnapshots: [],
  });

  it("polls at 5 s while a snapshot is still saving (compound status 'creating')", () => {
    expect(snapshotsPollInterval(data("saving"), "srv-1", [])).toBe(5000);
  });

  it("polls at 5 s while a snapshot is queued", () => {
    expect(snapshotsPollInterval(data("queued"), "srv-1", [])).toBe(5000);
  });

  it("stops once every row is stable", () => {
    expect(snapshotsPollInterval(data("active"), "srv-1", [])).toBe(false);
  });

  it("stops when there is no payload yet", () => {
    expect(snapshotsPollInterval(undefined, "srv-1", [])).toBe(false);
  });

  // The decision is made on the JOINED rows, not the raw payload: an image
  // that is a snapshot of a DIFFERENT server is narrowed away first, so its
  // in-flight status must not keep this section polling.
  it("ignores a settling snapshot that belongs to another server", () => {
    const foreign = {
      images: [glanceImg({ id: "img-2", status: "saving", instance_uuid: "srv-other" })],
      cinderSnapshots: [],
    };
    expect(snapshotsPollInterval(foreign, "srv-1", [])).toBe(false);
    expect(deriveSnapshotRows(foreign, "srv-1", [])).toEqual([]);
  });

  it("derives the same rows the section renders", () => {
    const payload = {
      images: [glanceImg({ id: "img-1", name: "snap-1", instance_uuid: "srv-1" })],
      cinderSnapshots: [],
    };
    expect(deriveSnapshotRows(payload, "srv-1", [])?.map((r) => r.name)).toEqual([
      "snap-1",
    ]);
  });

  /*
   * Each row also carries the COMPOUND row its own View dialog reads — the
   * same shape the Instance Snapshots list builds, from this section's own
   * payload. Without it the section's name has no dialog to open, which is the
   * defect this pins: the name rendered as inert text.
   */
  it("carries the compound row the name's View dialog reads", () => {
    const payload = {
      images: [glanceImg({ id: "img-1", name: "snap-1", instance_uuid: "srv-1" })],
      cinderSnapshots: [],
    };
    const [row] = deriveSnapshotRows(payload, "srv-1", [], "web-prod-01") ?? [];
    expect(row.detail?.id).toBe("img-1");
    expect(row.detail?.name).toBe("snap-1");
    // Source Instance resolves to THIS page's server — no listServers read.
    expect(row.detail?.sourceInstanceId).toBe("srv-1");
    expect(row.detail?.sourceInstanceName).toBe("web-prod-01");
  });

  // The name is display only. Absent (the primary read hasn't settled), the
  // dialog falls back to the raw id rather than inventing one.
  it("leaves Source Instance nameless until the server's own name is known", () => {
    const payload = {
      images: [glanceImg({ id: "img-1", instance_uuid: "srv-1" })],
      cinderSnapshots: [],
    };
    const [row] = deriveSnapshotRows(payload, "srv-1", []) ?? [];
    expect(row.detail?.sourceInstanceId).toBe("srv-1");
    expect(row.detail?.sourceInstanceName).toBeNull();
  });
});

/* ======================================================================== *
 * Invariant — Networks (FIP grouping by port_id → disassociate target)
 * `port` / `fip` / `net` are declared above, next to `novaServer` — also
 * reused by `buildOverview`'s floating-IP tests.
 * ======================================================================== */

describe("mapNetworkRows — FIP grouping + disassociate-target resolution", () => {
  it("binds a port's floating IP id (disassociate target) to the FIP grouped by port_id", () => {
    const [row] = mapNetworkRows([port()], [fip()], [net()]);
    expect(row.floatingIp).toBe("203.0.113.21");
    expect(row.floatingIpId).toBe("fip-1");
    expect(row.portId).toBe("port-1");
    expect(row.network).toBe("default-eu");
  });

  it("cross-links: portHref → /ports/{id}, networkHref → /networks/{network_id}", () => {
    const [row] = mapNetworkRows([port({ id: "port-9", network_id: "net-9" })], [], [net()]);
    expect(row.portHref).toBe("/ports/port-9");
    expect(row.networkHref).toBe("/networks/net-9");
  });

  it("floatingIpId is the FIRST FIP's id when a port carries more than one (matches first displayed address)", () => {
    const [row] = mapNetworkRows(
      [port()],
      [
        fip({ id: "fip-A", floating_ip_address: "203.0.113.10" }),
        fip({ id: "fip-B", floating_ip_address: "203.0.113.11" }),
      ],
      [net()],
    );
    // Display joins both, first-listed first; the disassociate id is the first's.
    expect(row.floatingIp).toBe("203.0.113.10, 203.0.113.11");
    expect(row.floatingIpId).toBe("fip-A");
  });

  it("a port with no floating IP gets a dash and no disassociate target", () => {
    const [row] = mapNetworkRows([port({ id: "port-2" })], [fip()], [net()]);
    expect(row.floatingIp).toBe("—");
    expect(row.floatingIpId).toBeUndefined();
  });

  it("ignores unassociated floating IPs (port_id === null) when grouping", () => {
    const [row] = mapNetworkRows([port()], [fip({ port_id: null })], [net()]);
    expect(row.floatingIp).toBe("—");
    expect(row.floatingIpId).toBeUndefined();
  });

  it("falls back to a short id when the port is unnamed, and to the network id when unknown", () => {
    const [row] = mapNetworkRows(
      [port({ id: "abcdef0123456789", name: "  ", network_id: "net-x" })],
      [],
      [net()],
    );
    expect(row.port).toBe("abcdef01");
    expect(row.network).toBe("net-x");
  });

  it("joins multiple fixed IPs and dashes when there are none", () => {
    const multi = mapNetworkRows(
      [
        port({
          fixed_ips: [
            { subnet_id: "s1", ip_address: "10.0.0.1" },
            { subnet_id: "s2", ip_address: "10.0.0.2" },
          ],
        }),
      ],
      [],
      [net()],
    );
    expect(multi[0].fixed.map((f) => f.ip)).toEqual(["10.0.0.1", "10.0.0.2"]);
    const none = mapNetworkRows([port({ fixed_ips: [] })], [], [net()]);
    expect(none[0].fixed).toEqual([]);
  });
});

/* ======================================================================== *
 * Subnet index + Subnet-column resolution in mapNetworkRows
 * ======================================================================== */

const subnet = (over: Partial<Subnet> = {}): Subnet =>
  ({
    id: "sub-1",
    name: "subnet-a",
    cidr: "10.0.4.0/24",
    network_id: "net-1",
    ip_version: 4,
    ...over,
  }) as Subnet;

describe("indexSubnets — subnet_id → {name, cidr} map", () => {
  it("returns an empty map for an empty list", () => {
    expect(indexSubnets([]).size).toBe(0);
  });

  it("indexes multiple subnets by id, carrying name + cidr", () => {
    const m = indexSubnets([
      subnet({ id: "s1", name: "v4-net", cidr: "10.0.0.0/24" }),
      subnet({ id: "s2", name: "v6-net", cidr: "fd00::/64" }),
    ]);
    expect(m.size).toBe(2);
    expect(m.get("s1")).toEqual({ name: "v4-net", cidr: "10.0.0.0/24" });
    expect(m.get("s2")).toEqual({ name: "v6-net", cidr: "fd00::/64" });
  });

  it("blanks a missing name / cidr (never undefined in the map value)", () => {
    const m = indexSubnets([
      subnet({ id: "s3", name: null as unknown as string, cidr: null as unknown as string }),
    ]);
    expect(m.get("s3")).toEqual({ name: "", cidr: "" });
  });
});

describe("mapNetworkRows — Subnet column resolution", () => {
  it("pairs each fixed IP with its resolved subnet name + cidr", () => {
    const subnetsById = indexSubnets([subnet({ id: "sub-1", name: "subnet-a", cidr: "10.0.4.0/24" })]);
    const [row] = mapNetworkRows([port()], [], [net()], subnetsById);
    expect(row.fixed).toEqual([{ ip: "10.0.4.21", subnet: "subnet-a", cidr: "10.0.4.0/24" }]);
  });

  it("dual-stack — multiple fixed_ips on one port each resolve to their own subnet", () => {
    const subnetsById = indexSubnets([
      subnet({ id: "s4", name: "v4", cidr: "10.0.4.0/24" }),
      subnet({ id: "s6", name: "v6", cidr: "fd00::/64" }),
    ]);
    const [row] = mapNetworkRows(
      [
        port({
          fixed_ips: [
            { subnet_id: "s4", ip_address: "10.0.4.21" },
            { subnet_id: "s6", ip_address: "fd00::21" },
          ],
        }),
      ],
      [],
      [net()],
      subnetsById,
    );
    expect(row.fixed).toEqual([
      { ip: "10.0.4.21", subnet: "v4", cidr: "10.0.4.0/24" },
      { ip: "fd00::21", subnet: "v6", cidr: "fd00::/64" },
    ]);
  });

  it("unknown subnet_id → blank name + cidr fallback (no throw)", () => {
    const subnetsById = indexSubnets([subnet({ id: "known", name: "k", cidr: "1.0.0.0/24" })]);
    const [row] = mapNetworkRows(
      [port({ fixed_ips: [{ subnet_id: "missing", ip_address: "10.0.9.9" }] })],
      [],
      [net()],
      subnetsById,
    );
    expect(row.fixed).toEqual([{ ip: "10.0.9.9", subnet: "", cidr: "" }]);
  });

  it("no subnet map supplied → Subnet column blanks (optional arg)", () => {
    const [row] = mapNetworkRows([port()], [], [net()]);
    expect(row.fixed).toEqual([{ ip: "10.0.4.21", subnet: "", cidr: "" }]);
  });
});

/* ======================================================================== *
 * Invariant 4 — Security groups (name matching + rule mapping)
 * ======================================================================== */

const neutronSG = (name: string, rules: NeutronSG["security_group_rules"] = []): NeutronSG => ({
  id: `sg-${name}`,
  name,
  description: "",
  security_group_rules: rules,
});

describe("mapRule", () => {
  it("maps an ingress TCP single-port rule", () => {
    expect(
      mapRule({
        id: "r1",
        direction: "ingress",
        protocol: "tcp",
        port_range_min: 443,
        port_range_max: 443,
        remote_ip_prefix: "0.0.0.0/0",
        ethertype: "IPv4",
      }),
    ).toEqual({ direction: "Ingress", protocol: "TCP", portRange: "443", remote: "0.0.0.0/0" });
  });

  it("renders a port range when min !== max", () => {
    expect(
      mapRule({
        id: "r2",
        direction: "ingress",
        protocol: "tcp",
        port_range_min: 8000,
        port_range_max: 8100,
        remote_ip_prefix: null,
        ethertype: "IPv4",
      }),
    ).toMatchObject({ portRange: "8000–8100", remote: "Any" });
  });

  it("null protocol ⇒ 'Any', null port range ⇒ 'Any', egress ⇒ Egress", () => {
    expect(
      mapRule({
        id: "r3",
        direction: "egress",
        protocol: null,
        port_range_min: null,
        port_range_max: null,
        remote_ip_prefix: null,
        ethertype: "IPv4",
      }),
    ).toEqual({ direction: "Egress", protocol: "Any", portRange: "Any", remote: "Any" });
  });

  it("remote_group_id resolves to the peer group's NAME (not 'Any') and threads the id through for the cross-link", () => {
    const rule = mapRule(
      {
        id: "r4",
        direction: "ingress",
        protocol: "tcp",
        port_range_min: 6379,
        port_range_max: 6379,
        remote_ip_prefix: null,
        remote_group_id: "sg-cache-tier",
        security_group_id: "sg-web-tier",
        ethertype: "IPv4",
      },
      { "sg-cache-tier": "cache-tier", "sg-web-tier": "web-tier" },
    );
    expect(rule.remote).toBe("cache-tier");
    // Threaded through so the Remote cell can cross-link to
    // /security-groups/{remoteGroupId} instead of leaving the peer group inert.
    expect(rule.remoteIsGroup).toBe(true);
    expect(rule.remoteGroupId).toBe("sg-cache-tier");
    expect(rule.remoteSelf).toBe(false);
  });

  it("a self-referencing rule (remote_group_id === security_group_id) resolves to the BARE name plus remoteSelf/remoteGroupId — never a '(self)' suffix baked into the anchor text", () => {
    const rule = mapRule(
      {
        id: "r5",
        direction: "ingress",
        protocol: null,
        port_range_min: null,
        port_range_max: null,
        remote_ip_prefix: null,
        remote_group_id: "sg-default",
        security_group_id: "sg-default",
        ethertype: "IPv4",
      },
      { "sg-default": "default" },
    );
    expect(rule.remote).toBe("default");
    expect(rule.remoteIsGroup).toBe(true);
    expect(rule.remoteGroupId).toBe("sg-default");
    expect(rule.remoteSelf).toBe(true);
  });

  it("an unresolvable remote_group_id falls back to the raw id (never 'Any')", () => {
    expect(
      mapRule(
        {
          id: "r6",
          direction: "ingress",
          protocol: "tcp",
          port_range_min: 22,
          port_range_max: 22,
          remote_ip_prefix: null,
          remote_group_id: "sg-elsewhere",
          security_group_id: "sg-web-tier",
          ethertype: "IPv4",
        },
        {},
      ).remote,
    ).toBe("sg-elsewhere");
  });
});

describe("buildSecurityGroups — name matching", () => {
  it("matches attached names to neutron groups, preserving the attached order", () => {
    const groups = buildSecurityGroups(
      ["web-tier", "default"],
      [
        neutronSG("default"),
        neutronSG("web-tier", [
          {
            id: "r",
            direction: "ingress",
            protocol: "tcp",
            port_range_min: 80,
            port_range_max: 80,
            remote_ip_prefix: "0.0.0.0/0",
            ethertype: "IPv4",
          },
        ]),
        neutronSG("unrelated"),
      ],
    );
    expect(groups.map((g) => g.name)).toEqual(["web-tier", "default"]);
    expect(groups[0].rules).toHaveLength(1);
  });

  it("renders an attached name neutron does not return, with an empty rule list", () => {
    const groups = buildSecurityGroups(["shared-sg"], []);
    expect(groups).toEqual([{ name: "shared-sg", rules: [] }]);
  });

  it("no attached names ⇒ resolved empty (the query never fires)", () => {
    expect(buildSecurityGroups([], [neutronSG("default")])).toEqual([]);
  });

  it("dedupes a repeated group name (Nova lists SGs per port) — one row, keep first", () => {
    // A multi-port instance repeats `default` once per port; the section must
    // render it exactly once (no duplicate row, no duplicate React key).
    const groups = buildSecurityGroups(
      ["default", "web-tier", "default"],
      [
        neutronSG("default", [
          {
            id: "r",
            direction: "egress",
            protocol: null,
            port_range_min: null,
            port_range_max: null,
            remote_ip_prefix: null,
            ethertype: "IPv4",
          },
        ]),
        neutronSG("web-tier"),
      ],
    );
    expect(groups.map((g) => g.name)).toEqual(["default", "web-tier"]);
    expect(groups.filter((g) => g.name === "default")).toHaveLength(1);
    // Dedupe keeps the matched group's rules (first occurrence).
    expect(groups[0].rules).toHaveLength(1);
  });

  it("resolves a rule's remote_group_id to the peer group's name via the full groups list", () => {
    // web-tier allows Redis FROM cache-tier (remote_group_id), and allows all
    // intra-group traffic FROM itself (self). Both must render names, not "Any".
    const groups = buildSecurityGroups(
      ["web-tier"],
      [
        neutronSG("web-tier", [
          {
            id: "r-peer",
            direction: "ingress",
            protocol: "tcp",
            port_range_min: 6379,
            port_range_max: 6379,
            remote_ip_prefix: null,
            remote_group_id: "sg-cache-tier",
            security_group_id: "sg-web-tier",
            ethertype: "IPv4",
          },
          {
            id: "r-self",
            direction: "ingress",
            protocol: null,
            port_range_min: null,
            port_range_max: null,
            remote_ip_prefix: null,
            remote_group_id: "sg-web-tier",
            security_group_id: "sg-web-tier",
            ethertype: "IPv4",
          },
        ]),
        // cache-tier is in the project list (resolvable) though not attached.
        neutronSG("cache-tier"),
      ],
    );
    // The anchor text is always the bare name — a "(self)" marker is never
    // baked into it (an anchor carries only the bare name; a marker goes in a
    // sibling); `remoteSelf` carries the intra-group fact separately.
    expect(groups[0].rules.map((r) => r.remote)).toEqual([
      "cache-tier",
      "web-tier",
    ]);
    expect(groups[0].rules.map((r) => r.remoteSelf)).toEqual([false, true]);
    expect(groups[0].rules.map((r) => r.remoteGroupId)).toEqual([
      "sg-cache-tier",
      "sg-web-tier",
    ]);
  });

  it("dedupe is case-sensitive (Default and default are distinct groups)", () => {
    const groups = buildSecurityGroups(
      ["default", "Default", "default"],
      [neutronSG("default"), neutronSG("Default")],
    );
    expect(groups.map((g) => g.name)).toEqual(["default", "Default"]);
  });
});

/* ======================================================================== *
 * Misc formatters + action-log humanizer
 * ======================================================================== */

describe("humanizeAction", () => {
  it("maps known Nova action verbs to friendly labels", () => {
    expect(humanizeAction("createImage")).toBe("Snapshot created");
    expect(humanizeAction("confirmResize")).toBe("Confirm resize");
    // "Soft reboot", not "Reboot" — the surface offers both reboots, so the
    // bare verb never says which one ran.
    expect(humanizeAction("reboot")).toBe("Soft reboot");
  });

  it("falls back to underscore-stripped text for unknown verbs", () => {
    expect(humanizeAction("live_migration")).toBe("live migration");
  });
});

/* ======================================================================== *
 * formatActionLogTime (NAIVE-UTC Nova action timestamps)
 * ======================================================================== */

describe("formatActionLogTime — naive Nova timestamps parsed as UTC", () => {
  it("CRITICAL — a NAIVE UTC string is NOT shifted by the runner's local tz", () => {
    // Nova returns "2026-06-17T02:00:00.000000" with NO offset / no Z. If this
    // were parsed as LOCAL time, then rendered in the UTC zone, the hour would
    // drift by the runner's offset (e.g. → 00:00 or 04:00). Because the
    // formatter appends 'Z' (parse as UTC) AND renders timeZone:"UTC", the hour
    // MUST equal the input hour regardless of where this test runs. This
    // assertion FAILS if the 'Z' is dropped and the string is parsed as local.
    const out = formatActionLogTime("2026-06-17T02:00:00.000000");
    expect(out).toContain("02:00");
    expect(out).toContain("UTC");
    expect(out).toContain("17 Jun 2026");
    // Full tz-stable expectation (en-GB long format + explicit UTC label).
    expect(out).toBe("17 Jun 2026, 02:00 UTC");
  });

  it("a naive string and the same instant with an explicit Z render IDENTICALLY", () => {
    // Proves the naive form is treated as UTC, not local: appending Z by hand
    // must not change the output the formatter already produces for the naive form.
    expect(formatActionLogTime("2026-06-17T02:00:00.000000")).toBe(
      formatActionLogTime("2026-06-17T02:00:00.000000Z"),
    );
  });

  it("leaves an already-Z-suffixed string correct (no double-Z, UTC label shown)", () => {
    expect(formatActionLogTime("2026-06-17T23:30:00Z")).toBe("17 Jun 2026, 23:30 UTC");
  });

  it("respects an explicit numeric offset (converted to UTC for display)", () => {
    // 04:00+02:00 == 02:00 UTC → the UTC-rendered hour is 02:00, not 04:00.
    expect(formatActionLogTime("2026-06-17T04:00:00+02:00")).toBe("17 Jun 2026, 02:00 UTC");
  });

  it("trims surrounding whitespace before parsing", () => {
    expect(formatActionLogTime("  2026-06-17T02:00:00.000000  ")).toBe("17 Jun 2026, 02:00 UTC");
  });

  it("null / empty / invalid → the dash fallback", () => {
    expect(formatActionLogTime(null)).toBe(DASH);
    expect(formatActionLogTime(undefined)).toBe(DASH);
    expect(formatActionLogTime("")).toBe(DASH);
    expect(formatActionLogTime("not-a-date")).toBe(DASH);
  });
});

describe("date / size formatters", () => {
  // `formatDate` is not re-exported here: the Snapshots section's Created
  // column renders through `formatDateTime`, like every other timestamp
  // shown as data.
  it("formatDateTime returns a dash for null or invalid input", () => {
    expect(formatDateTime(null)).toBe(DASH);
    expect(formatDateTime("not-a-date")).toBe(DASH);
    expect(formatDateTime(undefined)).toBe(DASH);
  });

  it("formatDateTime renders a real ISO timestamp (no throw)", () => {
    expect(formatDateTime("2026-06-12T14:22:00Z")).not.toBe(DASH);
  });

  it("bytesToGb rounds to whole GB and dashes null", () => {
    expect(bytesToGb(40 * 1024 * 1024 * 1024)).toBe("40 GB");
    expect(bytesToGb(null)).toBe(DASH);
  });
});
