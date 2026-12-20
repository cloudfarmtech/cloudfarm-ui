/**
 * Playwright route interception for the Instance DETAIL screen
 * (`/servers/[id]`).
 *
 * The screen reads the authoritative instance state from NOVA via the
 * same-origin OpenStack proxy (`/api/openstack/<region>/<svc>/...`) and
 * enriches it with one skyline call.
 * `src/hooks/use-server-detail.ts` + `use-server-actions.ts` fire:
 *
 *   skyline  GET  /api/v1/extension/servers?uuid=<id>     → image_name etc.
 *   nova     GET  /api/openstack/<r>/nova/v2.1/servers/<id>            (primary + poll)
 *   nova     GET  …/servers/<id>/os-volume_attachments     → Volumes
 *   nova     GET  …/servers/<id>/os-instance-actions        → Action Log
 *   nova     POST …/servers/<id>/action                     → lifecycle actions
 *   nova     DELETE …/servers/<id>                          → delete
 *   cinder   GET  …/cinder/v3/volumes/<vid>                 → Volumes detail
 *   neutron  GET  …/neutron/v2.0/ports?device_id=<id>       ┐
 *   neutron  GET  …/neutron/v2.0/floatingips                ├→ Networks
 *   neutron  GET  …/neutron/v2.0/networks                   ┘
 *   neutron  GET  …/neutron/v2.0/security-groups            → Security
 *   neutron  GET  …/neutron/v2.0/extensions                 → floating-IP capability probe
 *   glance   GET  …/glance/v2/images?instance_uuid=<id>     → Snapshots
 *
 * Because `serviceBase()` (catalog.ts) resolves the per-service proxy base from
 * the Keystone catalog persisted in localStorage, the installer ALSO seeds a
 * minimal catalog/token/region (via an init script) so the detail hooks can
 * build their URLs. The non-secret session snapshot is seeded separately by the
 * spec via `seedSession(...)` from mock-overview.
 *
 * Every sub-fetch has its OWN failure switch so a spec can prove section
 * isolation, and the mutable `nova` object lets a spec simulate a live
 * action's status transition (poll → settle) and ERROR-during-poll outcomes.
 */
import type { Page, Route } from "@playwright/test";

/* --------------------------------- shapes --------------------------------- */

export interface NovaAddress {
  addr: string;
  version: number;
  "OS-EXT-IPS:type": "fixed" | "floating";
}

export interface NovaServer {
  id: string;
  name: string;
  status: string;
  "OS-EXT-STS:task_state": string | null;
  "OS-EXT-STS:vm_state": string;
  locked?: boolean;
  locked_reason?: string | null;
  fault?: { code: number; created: string; message: string; details?: string } | null;
  addresses?: Record<string, NovaAddress[]>;
  image?: { id: string };
  flavor?: {
    original_name?: string;
    vcpus?: number;
    ram?: number;
    disk?: number;
  };
  key_name?: string | null;
  "OS-EXT-AZ:availability_zone"?: string;
  security_groups?: Array<{ name: string }>;
  description?: string | null;
  tags?: string[];
  created?: string;
  updated?: string;
  metadata?: Record<string, string>;
}

export interface SkylineServer {
  id: string;
  image_name?: string | null;
  fixed_addresses?: string[] | null;
  floating_addresses?: string[] | null;
  flavor?: string | null;
  origin_data?: { name?: string; status?: string } | null;
}

export interface NeutronPort {
  id: string;
  name: string;
  status: string;
  network_id: string;
  mac_address: string;
  fixed_ips: Array<{ subnet_id: string; ip_address: string }>;
  device_id: string;
  device_owner: string;
  security_groups: string[];
  admin_state_up: boolean;
}

export interface NeutronFloatingIp {
  id: string;
  floating_ip_address: string;
  floating_network_id: string;
  port_id: string | null;
  fixed_ip_address: string | null;
  status: string;
}

export interface NeutronNetwork {
  id: string;
  name: string;
  /** External networks are the only valid floating_network_id for "allocate new". */
  "router:external"?: boolean;
}

/**
 * Neutron subnet (Networks column + subnet pickers). The
 * Networks section fetches the full project set (`GET /subnets`) and joins
 * `port.fixed_ips[].subnet_id` → { name, cidr }; the attach-interface and
 * assign-FIP dialogs fetch a single network's subnets (`GET /subnets?network_id`).
 */
export interface NeutronSubnet {
  id: string;
  name: string;
  cidr: string;
  network_id: string;
  ip_version: 4 | 6;
}

/** Nova flavor (resize picker — GET /flavors/detail). */
export interface NovaFlavor {
  id: string;
  name: string;
  vcpus: number;
  ram: number; // MB
  disk: number;
}

export interface NeutronSecurityGroup {
  id: string;
  name: string;
  description: string;
  security_group_rules: Array<{
    id: string;
    direction: "ingress" | "egress";
    protocol: string | null;
    port_range_min: number | null;
    port_range_max: number | null;
    remote_ip_prefix: string | null;
    remote_group_id?: string | null;
    security_group_id?: string;
    ethertype: "IPv4" | "IPv6";
  }>;
}

export interface NovaVolumeAttachment {
  id: string;
  volumeId: string;
  serverId: string;
  device: string;
  delete_on_termination?: boolean;
}

export interface CinderVolume {
  id: string;
  name: string;
  status: string;
  size: number;
  volume_type: string;
  bootable: string;
  /** Cinder's own per-attachment record (`attached_at` feeds the Snapshots
   *  section's boot-from-volume source-instance time gate,
   *  `_lib/snapshot-join.ts`). Optional: most tests don't need it. */
  attachments?: { server_id: string; attached_at?: string | null }[];
}

export interface GlanceImage {
  id: string;
  name: string;
  status: string;
  size: number | null;
  created_at: string;
  image_type?: string;
  instance_uuid?: string;
  /** Glance `protected` flag — DELETE 403s + the UI disables the control. */
  protected?: boolean;
  /** A boot-from-volume snapshot's backing Cinder snapshot
   *  id(s), JSON-encoded (Glance's wire shape). Absent for an
   *  image-backed snapshot (the compound delete then skips straight to the
   *  image DELETE). */
  block_device_mapping?: string;
}

/** A backing Cinder volume snapshot for a BFV instance-snapshot image
 *  (the `deleteSnapshot` → `deleteInstanceSnapshotCompound` join). */
export interface CinderSnapshot {
  id: string;
  name: string;
  status: string;
  size: number;
  volume_id: string;
  /** Feeds the Snapshots section's boot-from-volume source-instance time
   *  gate (`_lib/snapshot-join.ts`): the backing
   *  volume's CURRENT attachment must predate this. Optional: most tests
   *  don't resolve a source instance through the volume chain. */
  created_at?: string;
}

export interface NovaInstanceAction {
  action: string;
  request_id: string;
  user_id: string | null;
  project_id: string | null;
  start_time: string;
  message: string | null;
}

/* ------------------------------ fixture data ------------------------------ */

export const DETAIL_SERVER_ID = "11111111-aaaa-4c8a-9f2e-0b7a1c3d5e60";
export const DETAIL_SERVER_NAME = "web-frontend";
export const DETAIL_VOLUME_ID = "vol-aaaa-1111-2222-3333-444455556666";
const REGION = "eu1";

/** The authoritative Nova read for the happy path: ACTIVE, unlocked, populated. */
export function makeNovaServer(over: Partial<NovaServer> = {}): NovaServer {
  return {
    id: DETAIL_SERVER_ID,
    name: DETAIL_SERVER_NAME,
    status: "ACTIVE",
    "OS-EXT-STS:task_state": null,
    "OS-EXT-STS:vm_state": "active",
    locked: false,
    fault: null,
    addresses: {
      "default-eu": [
        { addr: "10.0.4.21", version: 4, "OS-EXT-IPS:type": "fixed" },
        { addr: "203.0.113.21", version: 4, "OS-EXT-IPS:type": "floating" },
      ],
    },
    image: { id: "img-base-0001" },
    flavor: { original_name: "m1.large", vcpus: 4, ram: 8192, disk: 80 },
    key_name: "deploy@example.test",
    "OS-EXT-AZ:availability_zone": "eu1-a",
    security_groups: [{ name: "web-tier" }],
    description: "Primary production web node.",
    tags: ["web", "prod"],
    created: "2026-06-12T14:22:00Z",
    updated: "2026-06-24T09:40:00Z",
    metadata: { environment: "production" },
    ...over,
  };
}

export const detailSkyline: SkylineServer = {
  id: DETAIL_SERVER_ID,
  image_name: "Ubuntu 24.04 LTS",
  fixed_addresses: ["10.0.4.21"],
  floating_addresses: ["203.0.113.21"],
  flavor: "m1.large",
  origin_data: { name: DETAIL_SERVER_NAME, status: "ACTIVE" },
};

export const detailPorts: NeutronPort[] = [
  {
    id: "port-eth0-1111",
    name: "eth0",
    status: "ACTIVE",
    network_id: "net-eu-1",
    mac_address: "fa:16:3e:1a:2b:01",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.4.21" }],
    device_id: DETAIL_SERVER_ID,
    device_owner: "compute:nova",
    security_groups: ["sg-web"],
    admin_state_up: true,
  },
];

export const detailFloatingIps: NeutronFloatingIp[] = [
  {
    id: "fip-1",
    floating_ip_address: "203.0.113.21",
    floating_network_id: "net-ext",
    port_id: "port-eth0-1111",
    fixed_ip_address: "10.0.4.21",
    status: "ACTIVE",
  },
  // Unassociated FIP — surfaces in the Attach-floating-IP "associate" picker
  // (port_id null). Ignored by the Networks section (no port to group under).
  {
    id: "fip-free-2",
    floating_ip_address: "203.0.113.88",
    floating_network_id: "net-ext",
    port_id: null,
    fixed_ip_address: null,
    status: "DOWN",
  },
];

/**
 * `detailFloatingIps` WITHOUT `fip-1`'s association — the default fixture's
 * only port (`port-eth0-1111`) already carries a floating IP on its only
 * fixed IP: the target-port picker excludes a fixed IP that already has one,
 * so the Assign-FIP tests — which target this SAME port to associate/allocate a
 * NEW floating IP — need a variant where the port can still take one.
 * `fip-free-2` stays the only free FIP either way.
 */
export const detailFloatingIpsPortFree: NeutronFloatingIp[] = detailFloatingIps.filter(
  (f) => f.id !== "fip-1",
);

export const detailNetworks: NeutronNetwork[] = [
  // net-eu-1 carries TWO subnets (dual-stack) → the attach-interface Subnet
  // select is SHOWN for it (>1 subnet) and a dual-stack port renders two
  // stacked Subnet lines.
  { id: "net-eu-1", name: "default-eu" },
  // net-mgmt carries a SINGLE subnet → the attach-interface Subnet select
  // AUTO-COLLAPSES for it (≤1 subnet), proving the conditional.
  { id: "net-mgmt", name: "management" },
  // External network — the only valid floating_network_id for "allocate new".
  // Carries one external subnet.
  { id: "net-ext", name: "public", "router:external": true },
];

/** Port created by the attach-interface 2-call flow — deterministic so
 *  the leaked-port error message can be asserted by id. */
export const CREATED_PORT_ID = "port-created-9f2e1a";

/**
 * Project subnets. `GET /subnets` (no params) returns this whole set for the
 * Networks-section join; `GET /subnets?network_id=<id>` returns the per-network
 * slice for the attach-interface / assign-FIP pickers.
 *
 *   net-eu-1 → web-subnet (v4) + web-subnet6 (v6)   [>1 → picker field shown]
 *   net-mgmt → mgmt-subnet (v4)                      [1  → picker field hidden]
 *   net-ext  → public-subnet (v4)                    [external-subnet picker]
 */
export const detailSubnets: NeutronSubnet[] = [
  { id: "sub-1", name: "web-subnet", cidr: "10.0.4.0/24", network_id: "net-eu-1", ip_version: 4 },
  { id: "sub-1b", name: "web-subnet6", cidr: "2001:db8:4::/64", network_id: "net-eu-1", ip_version: 6 },
  { id: "sub-mgmt", name: "mgmt-subnet", cidr: "10.20.0.0/24", network_id: "net-mgmt", ip_version: 4 },
  { id: "ext-sub", name: "public-subnet", cidr: "203.0.113.0/24", network_id: "net-ext", ip_version: 4 },
];

/** A dual-stack port (two fixed IPs across sub-1 + sub-1b) — exercises the
 *  stacked Fixed-IP / Subnet rendering of the Networks table. */
export const detailDualStackPorts: NeutronPort[] = [
  {
    id: "port-eth0-1111",
    name: "eth0",
    status: "ACTIVE",
    network_id: "net-eu-1",
    mac_address: "fa:16:3e:1a:2b:01",
    fixed_ips: [
      { subnet_id: "sub-1", ip_address: "10.0.4.21" },
      { subnet_id: "sub-1b", ip_address: "2001:db8:4::21" },
    ],
    device_id: DETAIL_SERVER_ID,
    device_owner: "compute:nova",
    security_groups: ["sg-web"],
    admin_state_up: true,
  },
];

export const detailSecurityGroups: NeutronSecurityGroup[] = [
  {
    id: "sg-web",
    name: "web-tier",
    description: "web ingress",
    security_group_rules: [
      {
        id: "r1",
        direction: "ingress",
        protocol: "tcp",
        port_range_min: 443,
        port_range_max: 443,
        remote_ip_prefix: "0.0.0.0/0",
        ethertype: "IPv4",
      },
      {
        id: "r2",
        direction: "egress",
        protocol: null,
        port_range_min: null,
        port_range_max: null,
        remote_ip_prefix: null,
        ethertype: "IPv4",
      },
      // Intra-group rule: allows all traffic from this group's own members
      // (remote_group_id === security_group_id ⇒ renders "web-tier (self)",
      // never "Any").
      {
        id: "r-self",
        direction: "ingress",
        protocol: null,
        port_range_min: null,
        port_range_max: null,
        remote_ip_prefix: null,
        remote_group_id: "sg-web",
        security_group_id: "sg-web",
        ethertype: "IPv4",
      },
      // Peer-group rule: allows postgres FROM the db-access group by
      // remote_group_id (resolves to the peer group's name "db-access").
      {
        id: "r-peer",
        direction: "ingress",
        protocol: "tcp",
        port_range_min: 5432,
        port_range_max: 5432,
        remote_ip_prefix: null,
        remote_group_id: "sg-db",
        security_group_id: "sg-web",
        ethertype: "IPv4",
      },
    ],
  },
  // Additional PROJECT groups (not attached to the instance) — these populate
  // the "Available" column of the Manage-security-groups transfer list. The
  // Security SECTION stays filtered to the instance's own groups (web-tier).
  {
    id: "sg-db",
    name: "db-access",
    description: "postgres from app tier",
    security_group_rules: [
      {
        id: "r3",
        direction: "ingress",
        protocol: "tcp",
        port_range_min: 5432,
        port_range_max: 5432,
        remote_ip_prefix: "10.0.0.0/16",
        ethertype: "IPv4",
      },
    ],
  },
  {
    id: "sg-mon",
    name: "monitoring",
    description: "node-exporter scrape",
    security_group_rules: [
      {
        id: "r4",
        direction: "ingress",
        protocol: "tcp",
        port_range_min: 9100,
        port_range_max: 9100,
        remote_ip_prefix: "10.0.0.0/16",
        ethertype: "IPv4",
      },
    ],
  },
];

/* ── picker fixtures (only fetched once a parameter dialog opens) ─────────── */

/** Resize flavor picker (nova GET /flavors/detail). Sorted by vCPU in the UI. */
export const detailFlavors: NovaFlavor[] = [
  { id: "flv-small", name: "m1.small", vcpus: 2, ram: 4096, disk: 40 },
  { id: "flv-large", name: "m1.large", vcpus: 4, ram: 8192, disk: 80 },
  { id: "flv-xlarge", name: "m1.xlarge", vcpus: 8, ram: 16384, disk: 160 },
];

/** Rescue / Rebuild image picker (glance GET /images?status=active, no instance_uuid). */
export const detailPickerImages: GlanceImage[] = [
  {
    id: "img-ubuntu-2404",
    name: "Ubuntu 24.04 LTS",
    status: "active",
    size: 2 * 1024 * 1024 * 1024,
    created_at: "2026-05-01T00:00:00Z",
  },
  {
    id: "img-rocky-94",
    name: "Rocky Linux 9.4",
    status: "active",
    size: 2 * 1024 * 1024 * 1024,
    created_at: "2026-04-15T00:00:00Z",
  },
];

/** Attach-volume picker (cinder GET /volumes/detail?status=available). */
export const detailAvailableVolumes: CinderVolume[] = [
  {
    id: "vol-data-02",
    name: "data-02",
    status: "available",
    size: 100,
    volume_type: "ssd",
    bootable: "false",
  },
  {
    id: "vol-scratch",
    name: "backup-scratch",
    status: "available",
    size: 250,
    volume_type: "hdd",
    bootable: "false",
  },
];

/** Attach-interface "existing port" picker (neutron GET /ports, NO device_id). */
export const detailUnboundPorts: NeutronPort[] = [
  {
    id: "port-free-aaaa",
    name: "port-free-a3f9",
    status: "DOWN",
    network_id: "net-eu-1",
    mac_address: "fa:16:3e:cc:dd:01",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.4.50" }],
    device_id: "",
    device_owner: "",
    security_groups: [],
    admin_state_up: true,
  },
];

/** os-getConsoleOutput tail returned by the Console panel Refresh. */
export const DETAIL_CONSOLE_OUTPUT = [
  "[    0.000000] Linux version 6.8.0-generic",
  "[    1.214500] cloud-init[789]: Cloud-init v. 24.1 running 'modules:final'",
  "[    2.880100] systemd[1]: Reached target multi-user.target.",
  "web-frontend login:",
].join("\n");

export const detailVolumeAttachments: NovaVolumeAttachment[] = [
  {
    id: DETAIL_VOLUME_ID,
    volumeId: DETAIL_VOLUME_ID,
    serverId: DETAIL_SERVER_ID,
    device: "/dev/vda",
    delete_on_termination: true,
  },
];

export const detailCinderVolumes: Record<string, CinderVolume> = {
  [DETAIL_VOLUME_ID]: {
    id: DETAIL_VOLUME_ID,
    name: "root-disk",
    status: "in-use",
    size: 80,
    volume_type: "ssd",
    bootable: "true",
    // Attached to DETAIL_SERVER_ID well before any test's snapshot
    // `created_at` — satisfies the Snapshots section's time gate
    // (`_lib/snapshot-join.ts`) for a BFV row backed by this volume.
    attachments: [{ server_id: DETAIL_SERVER_ID, attached_at: "2026-01-01T00:00:00Z" }],
  },
};

const GB = 1024 * 1024 * 1024;

export const detailImages: GlanceImage[] = [
  {
    id: "img-snap-1",
    name: "nightly-backup",
    status: "active",
    size: 80 * GB,
    created_at: "2026-06-17T02:00:00Z",
    image_type: "snapshot",
    instance_uuid: DETAIL_SERVER_ID,
  },
];

export const detailInstanceActions: NovaInstanceAction[] = [
  {
    action: "reboot",
    request_id: "req-2",
    user_id: "ops@example.test",
    project_id: "proj-a-0001",
    start_time: "2026-06-13T22:41:00Z",
    message: null,
  },
  {
    action: "create",
    request_id: "req-1",
    user_id: "deploy@example.test",
    project_id: "proj-a-0001",
    start_time: "2026-06-12T14:22:00Z",
    message: null,
  },
];

/* --------------------------------- context -------------------------------- */

export interface RecordedAction {
  /** First key of the Nova action body, e.g. "os-stop", "reboot", "lock". */
  key: string;
  /** For reboot, the SOFT/HARD type. */
  type?: string;
  /** The inner value of the action body (e.g. { flavorRef }, { name }, { imageRef }). */
  body?: unknown;
}

export interface RecordedFipCreate {
  floating_network_id: string;
  port_id?: string;
  fixed_ip_address?: string;
  /** Optional external subnet the allocation is pinned to. */
  subnet_id?: string;
}

/** A POST /ports body captured by the attach-interface 2-call flow. */
export interface RecordedPortCreate {
  network_id: string;
  fixed_ips?: Array<{ subnet_id: string; ip_address?: string }>;
}

export interface ServerDetailMockCtx {
  /** Mutable authoritative Nova read — set to `null` for the 404/not-found path. */
  nova: NovaServer | null;
  /** Skyline enrichment row — `null` → `servers: []`. */
  skyline: SkylineServer | null;
  ports: NeutronPort[];
  floatingIps: NeutronFloatingIp[];
  networks: NeutronNetwork[];
  subnets: NeutronSubnet[];
  securityGroups: NeutronSecurityGroup[];
  volumeAttachments: NovaVolumeAttachment[];
  cinderVolumes: Record<string, CinderVolume>;
  images: GlanceImage[];
  /** Backing Cinder volume snapshots for a BFV instance-snapshot delete
   *  A DELETE removes the id immediately UNLESS it's in
   *  `abortRevert` / `abortError` (kept, status flipped — simulates a
   *  Cinder-side abort so the compound delete's poll GET throws). */
  cinderSnapshots: CinderSnapshot[];
  abortRevert: Set<string>;
  abortRevertPolled: Set<string>;
  abortError: Set<string>;
  instanceActions: NovaInstanceAction[];

  /** Parameter-dialog picker sources (fetched only when a dialog opens). */
  flavors: NovaFlavor[];
  pickerImages: GlanceImage[];
  availableVolumes: CinderVolume[];
  unboundPorts: NeutronPort[];
  /** Text returned by os-getConsoleOutput (Console panel Refresh). */
  consoleOutput: string;

  /** Once true, the Nova GET 404s (delete settled / gone). */
  serverGone: boolean;

  failServer: boolean; // nova GET 500 (with skyline empty ⇒ page error)
  failNetworks: boolean; // neutron ports 500 ⇒ Networks section error
  failVolumes: boolean; // nova os-volume_attachments 500 ⇒ Volumes section error
  failSnapshots: boolean; // glance images 500 ⇒ Snapshots section error
  failSecurity: boolean; // neutron security-groups 500 ⇒ Security section error
  failActionLog: boolean; // nova os-instance-actions 500 ⇒ Action Log section error
  /** Every parameter-dialog picker GET 500s ⇒ dialog inline "could not load". */
  failPickers: boolean;
  /** 404 the per-name key-pair read — the key pair was deleted after launch. */
  keypairMissing: boolean;
  /** os-getConsoleOutput 500s ⇒ Console panel error treatment. */
  failConsole: boolean;
  /** POST /servers/{id}/remote-consoles 400s ⇒ noVNC confirm-mint failure toast. */
  failRemoteConsole: boolean;
  /** The noVNC session URL POST /remote-consoles returns on success. */
  remoteConsoleUrl: string;
  /**
   * Nova POST /os-interface 500s. Used by the leaked-port test — the
   * Neutron port is created OK, then the Nova attach fails, so the UI must name
   * the leaked port. The POST /ports create still succeeds.
   */
  failInterfaceAttach: boolean;
  /**
   * When set, Neutron POST /floatingips 400s with this message wrapped
   * as a NeutronError, exercising the verbatim ExternalGatewayForFloatingIP
   * NotFound surface (the app must NOT mask it).
   */
  fipAllocateError: string | null;

  /** Latency applied to the SUB-section reads (drives per-section loading). */
  sectionDelayMs: number;
  /** Latency applied to the PRIMARY reads (drives the page skeleton). */
  primaryDelayMs: number;
  /** Latency applied to the POST action response (widens the optimistic window). */
  actionDelayMs: number;
  rescueAdminPass: string | null;
  /** Latency applied to the parameter-dialog picker GETs (drives dialog loading). */
  pickerDelayMs: number;

  calls: {
    skyline: string[];
    novaGet: string[];
    actions: RecordedAction[];
    deletes: number;
    ports: string[];
    /** GET /subnets URLs (section join + picker, ?network_id). */
    subnets: string[];
    /** POST /ports bodies (create-port-then-attach). */
    portCreate: RecordedPortCreate[];
    volumeAttachments: string[];
    cinder: string[];
    images: string[];
    security: string[];
    instanceActions: string[];
    // Picker GETs + write captures.
    flavors: string[];
    pickerImages: string[];
    availableVolumes: string[];
    unboundPorts: string[];
    console: number[]; // requested tail lengths
    /** Each POST /remote-consoles body's `remote_console` (noVNC mint). */
    remoteConsole: Array<{ protocol?: string; type?: string }>;
    tags: string[][]; // each PUT /tags body
    interfaceAttach: Array<{
      net_id?: string;
      port_id?: string;
      fixed_ips?: Array<{ ip_address: string }>;
    }>;
    volumeAttach: string[]; // attached volume ids
    volumeAttachBodies: Array<{ volumeId?: string; device?: string }>; // full attach bodies
    fipCreate: RecordedFipCreate[];
    fipAssociate: Array<{ id: string; port_id: string | null }>;
    // ── Write captures ────────────────────────────────────────────────────────
    /** Each PUT /servers/{id} body's `server.description` (edit description). */
    descUpdate: string[];
    /** Each POST /servers/{id}/metadata body's `metadata` object (per-row Add — MERGE). */
    metadataAdd: Array<Record<string, string>>;
    /** Each PUT /servers/{id}/metadata/{key} as [urlKey, body.meta] (per-row Edit). */
    metadataSet: Array<[string, Record<string, string>]>;
    /** Each DELETE /servers/{id}/metadata/{key} url key (per-row Remove). */
    metadataDelete: string[];
    /** Each GET /os-keypairs/{name} name (Overview View-key-pair dialog). */
    keypairGet: string[];
    /** Each `os-extend` from the Volumes section's Resize action. */
    volumeExtend: Array<{ volumeId: string; newSize: number }>;
    /** Each DELETE os-interface/{port} port id (detach interface). */
    interfaceDetach: string[];
    /** Each DELETE os-volume_attachments/{vol} volume id (detach volume). */
    volumeDetach: string[];
    /** Each PUT /floatingips/{id} that set port_id=null (disassociate). */
    fipDisassociate: string[];
    /** Each DELETE /v2/images/{id} image id (delete snapshot). */
    imageDelete: string[];
    /** Each GET /v2/images/{id} (single) — the compound-delete's bdm read. */
    imageGetOne: string[];
    /** Each DELETE Cinder snapshot id (BFV compound delete, backing step). */
    snapshotDelete: string[];
    /** Every snapshot/image DELETE in RECEIPT order — `snapshot:<id>` /
     *  `image:<id>` — asserts the compound delete's backing-first ordering. */
    deleteOrder: string[];
  };
}

export interface ServerDetailMockInit {
  nova?: NovaServer | null;
  skyline?: SkylineServer | null;
  ports?: NeutronPort[];
  floatingIps?: NeutronFloatingIp[];
  networks?: NeutronNetwork[];
  subnets?: NeutronSubnet[];
  securityGroups?: NeutronSecurityGroup[];
  volumeAttachments?: NovaVolumeAttachment[];
  cinderVolumes?: Record<string, CinderVolume>;
  images?: GlanceImage[];
  /** Backing Cinder volume snapshots for a BFV instance-snapshot. */
  cinderSnapshots?: CinderSnapshot[];
  /** Backing snapshot ids that ABORT the compound delete (busy/revert case). */
  abortRevert?: string[];
  /** Backing snapshot ids that ABORT the compound delete (error_deleting case). */
  abortError?: string[];
  instanceActions?: NovaInstanceAction[];
  flavors?: NovaFlavor[];
  pickerImages?: GlanceImage[];
  availableVolumes?: CinderVolume[];
  unboundPorts?: NeutronPort[];
  consoleOutput?: string;
  failServer?: boolean;
  failNetworks?: boolean;
  failVolumes?: boolean;
  failSnapshots?: boolean;
  failSecurity?: boolean;
  failActionLog?: boolean;
  failPickers?: boolean;
  /** 404 the per-name key-pair read — the key pair was deleted after launch. */
  keypairMissing?: boolean;
  failConsole?: boolean;
  failRemoteConsole?: boolean;
  remoteConsoleUrl?: string;
  failInterfaceAttach?: boolean;
  fipAllocateError?: string | null;
  sectionDelayMs?: number;
  primaryDelayMs?: number;
  actionDelayMs?: number;
  /** Password Nova GENERATES for a rescue sent without one — returned once,
   *  at the 200, and never again. `null` models a cloud with
   *  `[api] enable_instance_password` off, which answers with no body. */
  rescueAdminPass?: string | null;
  pickerDelayMs?: number;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

/* ----------------------------- catalog seeding ---------------------------- */

/** Seed the catalog/region in localStorage so `serviceBase()`
 *  can resolve the OpenStack proxy bases. Must run before any app script. */
export async function seedCatalog(page: Page, region = REGION) {
  await page.addInitScript(
    ([r]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r);
      window.localStorage.setItem(
        "cloudfarm.catalog",
        JSON.stringify({
          nova: `${base}/nova`,
          glance: `${base}/glance`,
          neutron: `${base}/neutron`,
          cinder: `${base}/cinder`,
        }),
      );
    },
    [region] as const,
  );
}

/* ------------------------------- installer -------------------------------- */

const NOVA_RE = /\/api\/openstack\/[^/]+\/nova\//;
const NEUTRON_RE = /\/api\/openstack\/[^/]+\/neutron\//;
const CINDER_RE = /\/api\/openstack\/[^/]+\/cinder\//;
const GLANCE_RE = /\/api\/openstack\/[^/]+\/glance\//;

export async function installServerDetailMock(
  page: Page,
  init: ServerDetailMockInit = {},
): Promise<ServerDetailMockCtx> {
  const ctx: ServerDetailMockCtx = {
    nova: init.nova === undefined ? makeNovaServer() : init.nova,
    skyline: init.skyline === undefined ? detailSkyline : init.skyline,
    ports: init.ports ?? detailPorts,
    floatingIps: init.floatingIps ?? detailFloatingIps,
    networks: init.networks ?? detailNetworks,
    subnets: init.subnets ?? detailSubnets,
    securityGroups: init.securityGroups ?? detailSecurityGroups,
    volumeAttachments: init.volumeAttachments ?? detailVolumeAttachments,
    cinderVolumes: init.cinderVolumes ?? detailCinderVolumes,
    images: init.images ?? detailImages,
    cinderSnapshots: init.cinderSnapshots ?? [],
    abortRevert: new Set(init.abortRevert ?? []),
    abortRevertPolled: new Set<string>(),
    abortError: new Set(init.abortError ?? []),
    instanceActions: init.instanceActions ?? detailInstanceActions,
    flavors: init.flavors ?? detailFlavors,
    pickerImages: init.pickerImages ?? detailPickerImages,
    availableVolumes: init.availableVolumes ?? detailAvailableVolumes,
    unboundPorts: init.unboundPorts ?? detailUnboundPorts,
    consoleOutput: init.consoleOutput ?? DETAIL_CONSOLE_OUTPUT,
    serverGone: false,
    failServer: init.failServer ?? false,
    failNetworks: init.failNetworks ?? false,
    failVolumes: init.failVolumes ?? false,
    failSnapshots: init.failSnapshots ?? false,
    failSecurity: init.failSecurity ?? false,
    failActionLog: init.failActionLog ?? false,
    failPickers: init.failPickers ?? false,
    keypairMissing: init.keypairMissing ?? false,
    failConsole: init.failConsole ?? false,
    failRemoteConsole: init.failRemoteConsole ?? false,
    remoteConsoleUrl:
      init.remoteConsoleUrl ??
      "https://openstack.example.com:6080/vnc_lite.html?path=%3Ftoken%3Dmock-novnc-token",
    failInterfaceAttach: init.failInterfaceAttach ?? false,
    fipAllocateError: init.fipAllocateError ?? null,
    sectionDelayMs: init.sectionDelayMs ?? 0,
    primaryDelayMs: init.primaryDelayMs ?? 0,
    actionDelayMs: init.actionDelayMs ?? 0,
    rescueAdminPass: init.rescueAdminPass ?? null,
    pickerDelayMs: init.pickerDelayMs ?? 0,
    calls: {
      skyline: [],
      novaGet: [],
      actions: [],
      deletes: 0,
      ports: [],
      subnets: [],
      portCreate: [],
      volumeAttachments: [],
      cinder: [],
      images: [],
      security: [],
      instanceActions: [],
      flavors: [],
      pickerImages: [],
      availableVolumes: [],
      unboundPorts: [],
      console: [],
      remoteConsole: [],
      tags: [],
      interfaceAttach: [],
      volumeAttach: [],
      volumeAttachBodies: [],
      fipCreate: [],
      fipAssociate: [],
      descUpdate: [],
      metadataAdd: [],
      metadataSet: [],
      metadataDelete: [],
      keypairGet: [],
      volumeExtend: [],
      interfaceDetach: [],
      volumeDetach: [],
      fipDisassociate: [],
      imageDelete: [],
      imageGetOne: [],
      snapshotDelete: [],
      deleteOrder: [],
    },
  };


  await seedCatalog(page);

  // The console tab opens on the minted URL's own host. Serve a stub page there, on the
  // context so the popup is covered too, instead of resolving a hostname over the network.
  const consoleOrigin = new URL(ctx.remoteConsoleUrl).origin;
  await page.context().route(`${consoleOrigin}/**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>noVNC</title>",
    }),
  );

  // Catch-alls FIRST (lowest precedence) — any unmocked proxy/skyline call 404s
  // instead of hanging against the dev server's nonexistent backend.
  await page.route("**/api/openstack/**", (route) => fulfillJson(route, {}, 404));
  await page.route("**/api/v1/**", (route) => fulfillJson(route, {}, 404));

  // ── Sidebar (ConsoleShell counts) — succeed quietly, never fail. ──────────
  await page.route("**/api/v1/query**", (route) =>
    fulfillJson(route, {
      status: "success",
      data: {
        resultType: "vector",
        result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }],
      },
    }),
  );
  await page.route("**/api/v1/contrib/regions", (route) => fulfillJson(route, [REGION]));
  // skyline `flavor_families` taxonomy — the Category row inside the Overview's
  // View-flavor dialog joins it, exactly as the /flavors screen does. The hook
  // already degrades to "no families" on any failure, so this only has to exist
  // for the page to make a clean read (a 404 here is a console error, not a
  // functional one).
  await page.route("**/api/v1/setting/flavor_families", (route) =>
    fulfillJson(route, { key: "flavor_families", value: [] }),
  );
  await page.route("**/api/v1/extension/volumes**", (route) =>
    fulfillJson(route, { count: 0, volumes: [] }),
  );
  await page.route("**/api/v1/extension/volume_snapshots**", (route) =>
    fulfillJson(route, { count: 0, volume_snapshots: [] }),
  );

  // ── Skyline servers — `?uuid=` is the detail enrichment; else sidebar. ────
  await page.route("**/api/v1/extension/servers**", async (route) => {
    const url = route.request().url();
    const isDetail = new URL(url).searchParams.has("uuid");
    if (isDetail) {
      ctx.calls.skyline.push(url);
      if (ctx.primaryDelayMs) await sleep(ctx.primaryDelayMs);
      return fulfillJson(route, { servers: ctx.skyline ? [ctx.skyline] : [] });
    }
    await fulfillJson(route, { servers: [] }); // sidebar count
  });

  // ── Nova proxy — one handler, branched on path + method. ──────────────────
  await page.route(NOVA_RE, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    // POST /servers/{id}/action  — lifecycle + parameterized actions + console.
    if (method === "POST" && path.endsWith("/action")) {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      const key = Object.keys(body)[0] ?? "";
      const inner = body[key] as { type?: string; length?: number } | null;

      // os-getConsoleOutput is a READ (200 { output }), not a fire-and-poll
      // action — handle it before recording into `actions`.
      if (key === "os-getConsoleOutput") {
        ctx.calls.console.push(inner?.length ?? 50);
        if (ctx.pickerDelayMs) await sleep(ctx.pickerDelayMs);
        if (ctx.failConsole) return fulfillJson(route, {}, 500);
        return fulfillJson(route, { output: ctx.consoleOutput }, 200);
      }

      ctx.calls.actions.push({ key, type: inner?.type, body: body[key] });
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      // Rescue is the one action that answers 200 WITH a body: Nova generates
      // the password (the product never sends one), hands it back exactly here,
      // and keeps no copy of it.
      if (key === "rescue" && ctx.rescueAdminPass) {
        return fulfillJson(route, { adminPass: ctx.rescueAdminPass }, 200);
      }
      return fulfillJson(route, {}, 202);
    }

    // POST /servers/{id}/remote-consoles — mint a one-time noVNC session URL.
    // A DEDICATED endpoint (not /action) — see nova.ts createRemoteConsole.
    if (method === "POST" && path.endsWith("/remote-consoles")) {
      let body: { remote_console?: { protocol?: string; type?: string } } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      ctx.calls.remoteConsole.push(body.remote_console ?? {});
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      if (ctx.failRemoteConsole) {
        return fulfillJson(
          route,
          {
            badRequest: {
              message: "Instance is not ready to jump to console.",
              code: 400,
            },
          },
          400,
        );
      }
      return fulfillJson(route, {
        remote_console: { protocol: "vnc", type: "novnc", url: ctx.remoteConsoleUrl },
      });
    }

    // GET /flavors/detail  (Resize flavor picker)
    if (method === "GET" && path.endsWith("/flavors/detail")) {
      ctx.calls.flavors.push(url.href);
      if (ctx.pickerDelayMs) await sleep(ctx.pickerDelayMs);
      if (ctx.failPickers) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { flavors: ctx.flavors });
    }

    // GET /os-keypairs/{name}  (Overview "View key pair" dialog). The per-NAME
    // read, not the list — only this one carries `created_at`, which the dialog's
    // Created row shows. `keypairMissing` models the ordinary case of a key pair
    // deleted while the instances built from it keep running.
    if (method === "GET" && /\/os-keypairs\/[^/]+$/.test(path)) {
      const name = decodeURIComponent(path.split("/os-keypairs/")[1]);
      ctx.calls.keypairGet.push(name);
      if (ctx.keypairMissing) {
        return fulfillJson(route, { itemNotFound: { message: "Keypair not found." } }, 404);
      }
      return fulfillJson(route, {
        keypair: {
          name,
          type: "ssh",
          fingerprint: "3f:1c:9a:44:b0:2e:77:81:5d:c3:0a:19:6b:e4:52:88",
          public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ9Yq2rK4mB1sTn0dEwFhLc7 deploy@example.test",
          created_at: "2026-05-04T09:12:00Z",
          user_id: "user-0001",
        },
      });
    }

    // POST /servers/{id}/metadata  (per-row Add — MERGE, never replace-all)
    if (method === "POST" && path.endsWith("/metadata")) {
      let body: { metadata?: Record<string, string> } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      const pairs = body.metadata ?? {};
      ctx.calls.metadataAdd.push(pairs);
      // MERGE: every key already on the server survives.
      if (ctx.nova) ctx.nova.metadata = { ...(ctx.nova.metadata ?? {}), ...pairs };
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return fulfillJson(route, { metadata: ctx.nova?.metadata ?? pairs });
    }

    // PUT /servers/{id}/metadata/{key}  (per-row Edit — merge-one)
    if (method === "PUT" && /\/metadata\/[^/]+$/.test(path)) {
      const key = decodeURIComponent(path.split("/metadata/")[1]);
      let body: { meta?: Record<string, string> } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      const meta = body.meta ?? {};
      ctx.calls.metadataSet.push([key, meta]);
      if (ctx.nova) ctx.nova.metadata = { ...(ctx.nova.metadata ?? {}), ...meta };
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return fulfillJson(route, { meta });
    }

    // DELETE /servers/{id}/metadata/{key}  (per-row Remove)
    if (method === "DELETE" && /\/metadata\/[^/]+$/.test(path)) {
      const key = decodeURIComponent(path.split("/metadata/")[1]);
      ctx.calls.metadataDelete.push(key);
      if (ctx.nova?.metadata) {
        const next = { ...ctx.nova.metadata };
        delete next[key];
        ctx.nova.metadata = next;
      }
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return route.fulfill({ status: 204, body: "" });
    }

    // PUT /servers/{id}/tags  (Edit tags)
    if (method === "PUT" && path.endsWith("/tags")) {
      let body: { tags?: string[] } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      ctx.calls.tags.push(body.tags ?? []);
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return fulfillJson(route, { tags: body.tags ?? [] });
    }

    // POST /servers/{id}/os-interface  (Attach interface)
    if (method === "POST" && path.endsWith("/os-interface")) {
      let body: { interfaceAttachment?: { net_id?: string; port_id?: string } } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      ctx.calls.interfaceAttach.push(body.interfaceAttachment ?? {});
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      // The Nova attach fails AFTER a port was created → leaked port.
      if (ctx.failInterfaceAttach) return fulfillJson(route, {}, 500);
      return fulfillJson(route, {
        interfaceAttachment: {
          port_id: body.interfaceAttachment?.port_id ?? "port-new-xyz",
          net_id: body.interfaceAttachment?.net_id ?? "net-eu-1",
          mac_addr: "fa:16:3e:ab:cd:ef",
          port_state: "DOWN",
          fixed_ips: [{ ip_address: "10.0.4.99", subnet_id: "sub-1" }],
        },
      });
    }

    // POST /servers/{id}/os-volume_attachments  (Attach volume)
    if (method === "POST" && path.endsWith("/os-volume_attachments")) {
      let body: { volumeAttachment?: { volumeId?: string; device?: string } } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      ctx.calls.volumeAttach.push(body.volumeAttachment?.volumeId ?? "");
      ctx.calls.volumeAttachBodies.push(body.volumeAttachment ?? {});
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return fulfillJson(route, {
        volumeAttachment: {
          id: body.volumeAttachment?.volumeId ?? "vol-x",
          volumeId: body.volumeAttachment?.volumeId ?? "vol-x",
          serverId: DETAIL_SERVER_ID,
          device: "/dev/vdc",
        },
      });
    }

    // DELETE /servers/{id}/os-interface/{port}  (detach interface, 202 async)
    if (method === "DELETE" && /\/os-interface\/[^/]+$/.test(path)) {
      const portId = decodeURIComponent(path.split("/").pop() ?? "");
      ctx.calls.interfaceDetach.push(portId);
      // Drop the port from BOTH the os-interface listing (poll-until-gone source)
      // AND the Neutron `?device_id=` list (the Networks-section row source), so
      // the row actually leaves after the poll settles.
      ctx.ports = ctx.ports.filter((p) => p.id !== portId);
      // An associated floating IP auto-returns to the pool (Neutron behaviour):
      // the FIP is KEPT but its port_id is cleared — never deleted.
      ctx.floatingIps = ctx.floatingIps.map((f) =>
        f.port_id === portId ? { ...f, port_id: null, fixed_ip_address: null, status: "DOWN" } : f,
      );
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return route.fulfill({ status: 202, body: "" });
    }

    // DELETE /servers/{id}/os-volume_attachments/{volId}  (detach, 202 async)
    if (method === "DELETE" && /\/os-volume_attachments\/[^/]+$/.test(path)) {
      const volId = decodeURIComponent(path.split("/").pop() ?? "");
      ctx.calls.volumeDetach.push(volId);
      ctx.volumeAttachments = ctx.volumeAttachments.filter(
        (a) => (a.volumeId ?? a.id) !== volId,
      );
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return route.fulfill({ status: 202, body: "" });
    }

    // GET /servers/{id}/os-interface  (detach-interface poll-until-gone source)
    if (method === "GET" && path.endsWith("/os-interface")) {
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      const interfaceAttachments = ctx.ports.map((p) => ({
        port_id: p.id,
        net_id: p.network_id,
        mac_addr: p.mac_address,
        port_state: p.status,
        fixed_ips: p.fixed_ips,
      }));
      return fulfillJson(route, { interfaceAttachments });
    }

    // PUT /servers/{id}  (edit description; NOT /tags or /metadata)
    if (method === "PUT" && /\/servers\/[^/]+$/.test(path)) {
      let body: { server?: { description?: string } } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      const description = body.server?.description ?? "";
      ctx.calls.descUpdate.push(description);
      if (ctx.nova) ctx.nova.description = description;
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return fulfillJson(route, { server: ctx.nova ?? makeNovaServer({ description }) });
    }

    // DELETE /servers/{id}
    if (method === "DELETE" && /\/servers\/[^/]+$/.test(path)) {
      ctx.calls.deletes += 1;
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      ctx.serverGone = true; // subsequent GETs 404 ⇒ poll settles "gone"
      return route.fulfill({ status: 204, body: "" });
    }

    // GET /servers/{id}/os-volume_attachments
    if (path.endsWith("/os-volume_attachments")) {
      ctx.calls.volumeAttachments.push(url.href);
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      if (ctx.failVolumes) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { volumeAttachments: ctx.volumeAttachments });
    }

    // GET /servers/{id}/os-instance-actions
    if (path.endsWith("/os-instance-actions")) {
      ctx.calls.instanceActions.push(url.href);
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      if (ctx.failActionLog) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { instanceActions: ctx.instanceActions });
    }

    // GET /servers/{id}  (primary read + action poll)
    if (method === "GET" && /\/servers\/[^/]+$/.test(path)) {
      ctx.calls.novaGet.push(url.href);
      if (ctx.primaryDelayMs) await sleep(ctx.primaryDelayMs);
      if (ctx.serverGone || ctx.nova === null) return fulfillJson(route, {}, 404);
      if (ctx.failServer) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { server: ctx.nova });
    }

    return fulfillJson(route, {}, 404);
  });

  // ── Neutron proxy ─────────────────────────────────────────────────────────
  await page.route(NEUTRON_RE, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    // POST /ports — create-port-then-attach (specific-subnet flow).
    if (method === "POST" && path.endsWith("/ports")) {
      let body: { port?: RecordedPortCreate } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      ctx.calls.portCreate.push(body.port ?? { network_id: "" });
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return fulfillJson(route, {
        port: {
          id: CREATED_PORT_ID,
          name: "",
          status: "DOWN",
          network_id: body.port?.network_id ?? "net-eu-1",
          mac_address: "fa:16:3e:99:88:77",
          fixed_ips: body.port?.fixed_ips ?? [],
          device_id: "",
          device_owner: "",
          security_groups: [],
          admin_state_up: true,
        },
      });
    }

    // GET /subnets — `?network_id=<id>` → that network's slice (attach-interface
    // + assign-FIP pickers); no param → the whole project set (Networks join).
    if (method === "GET" && path.endsWith("/subnets")) {
      ctx.calls.subnets.push(url.href);
      const netId = url.searchParams.get("network_id");
      if (netId) {
        if (ctx.pickerDelayMs) await sleep(ctx.pickerDelayMs);
        if (ctx.failPickers) return fulfillJson(route, {}, 500);
        return fulfillJson(route, {
          subnets: ctx.subnets.filter((s) => s.network_id === netId),
        });
      }
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      if (ctx.failNetworks) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { subnets: ctx.subnets });
    }

    if (path.endsWith("/ports")) {
      // `?device_id=<id>` → the instance's OWN ports (Networks section + the
      // FIP target-port picker). No device_id → the UNBOUND-ports picker for
      // Attach-interface "Existing port" mode.
      const byDevice = url.searchParams.has("device_id");
      if (byDevice) {
        ctx.calls.ports.push(url.href);
        if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
        if (ctx.failNetworks) return fulfillJson(route, {}, 500);
        return fulfillJson(route, { ports: ctx.ports });
      }
      ctx.calls.unboundPorts.push(url.href);
      if (ctx.pickerDelayMs) await sleep(ctx.pickerDelayMs);
      if (ctx.failPickers) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { ports: ctx.unboundPorts });
    }

    // POST /floatingips  (allocate-new during Attach floating IP)
    if (method === "POST" && path.endsWith("/floatingips")) {
      let body: { floatingip?: RecordedFipCreate } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      ctx.calls.fipCreate.push(
        body.floatingip ?? { floating_network_id: "" },
      );
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      // Neutron rejects the (external-net, port) pair as unroutable.
      // Surface the message wrapped as a NeutronError so the app can pass it
      // through verbatim.
      if (ctx.fipAllocateError) {
        return fulfillJson(
          route,
          { NeutronError: { type: "ExternalGatewayForFloatingIPNotFound", message: ctx.fipAllocateError } },
          400,
        );
      }
      return fulfillJson(route, {
        floatingip: {
          id: "fip-new-zzz",
          floating_ip_address: "203.0.113.200",
          floating_network_id: body.floatingip?.floating_network_id ?? "net-ext",
          port_id: body.floatingip?.port_id ?? null,
          fixed_ip_address: body.floatingip?.fixed_ip_address ?? null,
          status: "DOWN",
        },
      });
    }

    // PUT /floatingips/{id}  (associate an existing FIP)
    if (method === "PUT" && /\/floatingips\/[^/]+$/.test(path)) {
      const id = path.split("/").pop() ?? "";
      let body: { floatingip?: { port_id?: string | null } } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      const newPort = body.floatingip?.port_id ?? null;
      // port_id:null ⇒ disassociate; a real port id ⇒ associate. Either way the
      // FIP PERSISTS (never deleted) — we only flip its port_id in ctx so the
      // Assign-FIP picker (port_id==null only) reflects the change after refetch.
      if (newPort === null) ctx.calls.fipDisassociate.push(id);
      else ctx.calls.fipAssociate.push({ id, port_id: newPort });
      ctx.floatingIps = ctx.floatingIps.map((f) =>
        f.id === id
          ? {
              ...f,
              port_id: newPort,
              fixed_ip_address: newPort ? f.fixed_ip_address : null,
              status: newPort ? "ACTIVE" : "DOWN",
            }
          : f,
      );
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      const updated = ctx.floatingIps.find((f) => f.id === id);
      return fulfillJson(route, {
        floatingip: updated ?? {
          id,
          floating_ip_address: "203.0.113.88",
          floating_network_id: "net-ext",
          port_id: newPort,
          fixed_ip_address: newPort ? "10.0.4.21" : null,
          status: newPort ? "ACTIVE" : "DOWN",
        },
      });
    }

    // /floatingips, /networks, /security-groups are SHARED by the detail
    // sections AND the parameter-dialog pickers, so they honour only the
    // section switches (failNetworks/failSecurity) — the picker switches
    // (failPickers/pickerDelay) are reserved for picker-EXCLUSIVE endpoints
    // (flavors, volumes/detail, unbound-ports, active-images) to avoid
    // collateral section breakage.
    if (path.endsWith("/floatingips")) {
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      if (ctx.failNetworks) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { floatingips: ctx.floatingIps });
    }
    if (path.endsWith("/networks")) {
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      if (ctx.failNetworks) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { networks: ctx.networks });
    }
    // GET /extensions — the floating-IP capability probe the Attach-floating-IP
    // flow shares with the floating-IP list. An empty set leaves every optional
    // capability off; an unstubbed 404 would log a browser console error.
    if (method === "GET" && path.endsWith("/extensions")) {
      return fulfillJson(route, { extensions: [] });
    }
    if (path.endsWith("/security-groups")) {
      ctx.calls.security.push(url.href);
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      if (ctx.failSecurity) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { security_groups: ctx.securityGroups });
    }
    return fulfillJson(route, {}, 404);
  });

  // ── Cinder proxy — GET /volumes/detail (picker) + /volumes/{id} (section) ──
  await page.route(CINDER_RE, async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    // Attach-volume picker — list of `available` volumes.
    if (path.endsWith("/volumes/detail")) {
      ctx.calls.availableVolumes.push(url.href);
      if (ctx.pickerDelayMs) await sleep(ctx.pickerDelayMs);
      if (ctx.failPickers) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { volumes: ctx.availableVolumes });
    }

    // GET /snapshots/detail — the Snapshots section's backing-id JOIN read
    // (compound representation). Best-effort on the app side, but
    // served here so a BFV row resolves its backing size/status.
    if (method === "GET" && /\/snapshots\/detail$/.test(path)) {
      return fulfillJson(route, { snapshots: ctx.cinderSnapshots });
    }

    // ── BFV compound delete — the Cinder half ────────────────────────────────
    // DELETE /snapshots/{id} — backing step. Succeeds (202) whether or not the
    // id is a configured abort; the ABORT is signalled on the FOLLOWING poll
    // GET (mirrors real Cinder: the delete accepts, then the async revert /
    // failure surfaces on a later read).
    const snapDelMatch = path.match(/\/snapshots\/([^/]+)$/);
    if (snapDelMatch && method === "DELETE") {
      const id = decodeURIComponent(snapDelMatch[1]);
      ctx.calls.snapshotDelete.push(id);
      ctx.calls.deleteOrder.push(`snapshot:${id}`);
      if (!ctx.abortRevert.has(id) && !ctx.abortError.has(id)) {
        ctx.cinderSnapshots = ctx.cinderSnapshots.filter((s) => s.id !== id);
      }
      return route.fulfill({ status: 202, body: "" });
    }
    // GET /snapshots/{id} — the compound delete's poll. A removed id 404s
    // (happy path, first poll — no wall-clock wait); an abort id keeps
    // reporting its abort status so the poll throws on its first read.
    const snapGetMatch = path.match(/\/snapshots\/([^/]+)$/);
    if (snapGetMatch && method === "GET") {
      const id = decodeURIComponent(snapGetMatch[1]);
      if (ctx.abortRevert.has(id)) {
        // Real busy sequence: `deleting` (RBD flatten) first, THEN reverts to
        // `available` (SnapshotIsBusy). The poll only treats `available` as a
        // revert after observing `deleting` — so the first read must be `deleting`.
        if (!ctx.abortRevertPolled.has(id)) {
          ctx.abortRevertPolled.add(id);
          return fulfillJson(route, { snapshot: { id, status: "deleting" } });
        }
        return fulfillJson(route, { snapshot: { id, status: "available" } });
      }
      if (ctx.abortError.has(id)) {
        return fulfillJson(route, { snapshot: { id, status: "error_deleting" } });
      }
      const snap = ctx.cinderSnapshots.find((s) => s.id === id);
      if (!snap) return fulfillJson(route, { message: "not found" }, 404);
      return fulfillJson(route, { snapshot: snap });
    }
    // GET /messages — deliberately unstubbed (falls through to the volumes
    // per-id 404 below): the compound delete's `busyReason` best-effort read
    // fails closed to the library's own default reason text.

    // POST /volumes/{id}/action — the Volumes section's Resize (`os-extend`).
    // Cinder answers 202 and the volume goes to `extending`; the tracked action
    // then polls it back. Here it grows immediately, so the poll settles on its
    // first read and the row shows the new size.
    const actionMatch = path.match(/\/volumes\/([^/]+)\/action$/);
    if (actionMatch && method === "POST") {
      const volId = decodeURIComponent(actionMatch[1]);
      let body: { "os-extend"?: { new_size?: number } } = {};
      try {
        body = JSON.parse(req.postData() ?? "{}");
      } catch {
        /* ignore */
      }
      const newSize = body["os-extend"]?.new_size;
      if (newSize != null) {
        ctx.calls.volumeExtend.push({ volumeId: volId, newSize });
        const vol = ctx.cinderVolumes[volId];
        if (vol) ctx.cinderVolumes[volId] = { ...vol, size: newSize };
      }
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return route.fulfill({ status: 202, body: "" });
    }

    // Volumes section — per-id detail join.
    const m = path.match(/\/volumes\/([^/]+)$/);
    ctx.calls.cinder.push(url.href);
    if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
    const vol = m ? ctx.cinderVolumes[m[1]] : undefined;
    if (!vol) return fulfillJson(route, {}, 404);
    return fulfillJson(route, { volume: vol });
  });

  // ── Glance proxy ──────────────────────────────────────────────────────────
  //   no `status` param  → Snapshots section (project-wide, paginated read —
  //                         not scoped by `instance_uuid`: Nova's
  //                         boot-from-volume snapshot path never writes it, so
  //                         an instance_uuid-scoped read would hide every BFV
  //                         snapshot)
  //   `?status=active`  → Rescue / Rebuild image picker
  await page.route(GLANCE_RE, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    // DELETE /v2/images/{id}  (delete snapshot). A `protected` image 403s
    // (Glance refuses); the UI also disables the control, so this is a backstop.
    if (req.method() === "DELETE" && /\/images\/[^/]+$/.test(path)) {
      const imageId = decodeURIComponent(path.split("/").pop() ?? "");
      const img = ctx.images.find((i) => i.id === imageId);
      if (img?.protected) return fulfillJson(route, { message: "Image is protected" }, 403);
      ctx.calls.imageDelete.push(imageId);
      ctx.calls.deleteOrder.push(`image:${imageId}`);
      ctx.images = ctx.images.filter((i) => i.id !== imageId);
      if (ctx.actionDelayMs) await sleep(ctx.actionDelayMs);
      return route.fulfill({ status: 204, body: "" });
    }

    // GET /v2/images/{id}  (single, flat JSON) — the compound delete's OWN
    // pre-read (`use-server-param-actions.deleteSnapshot` fetches the image to
    // parse `block_device_mapping` before routing to
    // `deleteInstanceSnapshotCompound`). MUST be matched before the
    // `instance_uuid` / picker fallbacks below, which return the wrapped
    // `{ images: [...] }` list shape, not a flat image.
    if (
      req.method() === "GET" &&
      /\/images\/[^/]+$/.test(path) &&
      !url.searchParams.has("instance_uuid") &&
      !url.searchParams.has("status")
    ) {
      const imageId = decodeURIComponent(path.split("/").pop() ?? "");
      ctx.calls.imageGetOne.push(imageId);
      const img = ctx.images.find((i) => i.id === imageId);
      if (!img) return fulfillJson(route, { message: "Image not found." }, 404);
      return fulfillJson(route, img); // Glance returns the flat image object
    }

    if (!url.searchParams.has("status")) {
      // Snapshots section's widened, project-wide read (`listAllImages`,
      // paginated). This mock never returns a `next` link, so the real
      // pagination loop stops after this one page.
      ctx.calls.images.push(url.href);
      if (ctx.sectionDelayMs) await sleep(ctx.sectionDelayMs);
      if (ctx.failSnapshots) return fulfillJson(route, {}, 500);
      return fulfillJson(route, { images: ctx.images });
    }
    ctx.calls.pickerImages.push(url.href);
    if (ctx.pickerDelayMs) await sleep(ctx.pickerDelayMs);
    if (ctx.failPickers) return fulfillJson(route, {}, 500);
    return fulfillJson(route, { images: ctx.pickerImages });
  });

  return ctx;
}
