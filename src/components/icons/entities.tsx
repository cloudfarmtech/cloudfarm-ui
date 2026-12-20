import {
  Box,
  Boxes,
  Camera,
  Clock,
  Disc3,
  HardDrive,
  Image as ImageLucideGlyph,
  LayoutGrid,
  MonitorCog,
  Network as NetworkGlyph,
  Route,
  Router as RouterLucideIcon,
  Scale as ScaleGlyph,
  Package,
  Shield as ShieldGlyph,
  ShipWheel,
  Vault,
  Waypoints,
} from "lucide-react";
import { Icon, LucideEntity, renderMark, type IconProps } from "./base";
import { SHIELD_CHECK_PATH, GLOBE_PATH, BACKUP_ARCHIVE_PATH } from "./paths";

/* ---- Resource / nav glyphs ------------------------------------------------ */

export const VmIcon = (p: IconProps) => <LucideEntity glyph={MonitorCog} {...p} />;

export const VmDenseIcon = (p: IconProps) => <LucideEntity glyph={MonitorCog} {...p} />;

/**
 * Kubernetes — the mark for `/k8s`, its list, and every cluster row.
 *
 * Lucide `ship-wheel`, the helm — Kubernetes' own emblem, and what the
 * ecosystem has meant by the word since it was named (κυβερνήτης, helmsman).
 * It names the thing that steers the cluster rather than its payload; `boxes`
 * ("several containers") would sit a box away from buckets and from `Package`
 * (secret containers) in the same sidebar. `boxes` belongs to `BucketIcon`,
 * where the stack means what it draws.
 *
 * One glyph per concept, system-wide: every cluster surface draws THIS —
 * sidebar, list header and empty state, detail header, node-group rows. The
 * k8s-detail section glyphs (`workers`, `controlplane`, `infrastructure`) name
 * parts of a cluster, never the cluster, and stay distinct from it.
 */
export const KubernetesIcon = (p: IconProps) => <LucideEntity glyph={ShipWheel} {...p} />;

export const VolumeIcon = (p: IconProps) => <LucideEntity glyph={HardDrive} {...p} />;

export const VolumeDenseIcon = (p: IconProps) => <LucideEntity glyph={HardDrive} {...p} />;

/**
 * Object Storage — the mark for the COLLECTION: the sidebar row, the `/buckets`
 * list header and its empty state, the overview's Object Storage row.
 *
 * Lucide `boxes`, the stack — many buckets, or the store that holds them; a
 * single `box` would read as one stored item rather than as the store. The two
 * never share a mark: Kubernetes draws the helm — see `KubernetesIcon`.
 *
 * ONE bucket, on its own page, is `SingleBucketIcon` below.
 */
export const BucketIcon = (p: IconProps) => <LucideEntity glyph={Boxes} {...p} />;

/**
 * One bucket — the mark for `/buckets/[name]`, where a single bucket is the
 * subject of the page rather than one of many.
 *
 * Lucide `box`, the single container. The stack above says "the object store";
 * on a page about one bucket it would over-count, naming the collection the
 * reader has just left. Same resource, two tiers — the
 * split `VmIcon`/`VmDenseIcon` and `SnapshotIcon`/`InstanceSnapshotIcon`
 * already make elsewhere — so one glyph per concept still holds: the concepts
 * are "the store" and "a bucket in it".
 */
export const SingleBucketIcon = (p: IconProps) => <LucideEntity glyph={Box} {...p} />;

export const SnapshotIcon = (p: IconProps) => <LucideEntity glyph={Camera} {...p} />;

export const ImageIcon = (p: IconProps) => <LucideEntity glyph={Disc3} {...p} />;

// Instance Snapshot entity glyph — Lucide `image`. Three marks, three concepts,
// one each: the Glance Image entity is `ImageIcon` (Disc3), the Volume Snapshot
// entity is `SnapshotIcon` (Camera), and the Instance Snapshot entity is this
// one. Distinct again from the instance-snapshot `protected` MARKER, which is
// `IMG_PATH.fileLock` (action-glyphs.tsx) — an attribute of a row, not the entity. Shared by the
// sidebar nav item and the list H1 / empty state.
export const InstanceSnapshotIcon = (p: IconProps) => (
  <LucideEntity glyph={ImageLucideGlyph} {...p} />
);

// Load Balancer entity glyph — Lucide Scale. Shared by the nav item, the Overview
// resource-type selector card, and the list header.
export const LoadBalancerIcon = (p: IconProps) => <LucideEntity glyph={ScaleGlyph} {...p} />;

export const NetworkIcon = (p: IconProps) => <LucideEntity glyph={NetworkGlyph} {...p} />;

// Ethernet-port glyph — the port/interface concept, one geometry system-wide
// (matches routers Interfaces + SG Associated Ports). Shared by the nav item, the
// list header, and the ports-config entity icon.
export const ETHERNET_PORT_PATH = [
  "m15 20 3-3h2a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2l3 3z",
  "M6 8v1",
  "M10 8v1",
  "M14 8v1",
  "M18 8v1",
] as const;

export const PortIcon = (p: IconProps) => (
  <Icon {...p}>
    {ETHERNET_PORT_PATH.map((d) => (
      <path key={d} d={d} />
    ))}
  </Icon>
);

export const GlobeIcon = (p: IconProps) => (
  <Icon {...p}>
    {GLOBE_PATH.map((d) => (
      <path key={d} d={d} />
    ))}
  </Icon>
);

// Floating IP entity glyph — shield-check on the nav item, the list header, and
// the list empty state. The globe is reserved for external/gateway alone.
export const PublicIpIcon = (p: IconProps) => (
  <Icon {...p}>
    {SHIELD_CHECK_PATH.map((d) => (
      <path key={d} d={d} />
    ))}
  </Icon>
);

// Security Groups (Neutron) entity icon. Uses the plain lucide Shield glyph, so
// the nav, list header, and detail header all share one glyph for this concept.
export const FirewallIcon = (p: IconProps) => <LucideEntity glyph={ShieldGlyph} {...p} />;

export const DatabaseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M20.25 6.375c0 2.278-3.694 4.125-8.25 4.125S3.75 8.653 3.75 6.375m16.5 0c0-2.278-3.694-4.125-8.25-4.125S3.75 4.097 3.75 6.375m16.5 0v11.25c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125V6.375m16.5 0v3.75m-16.5-3.75v3.75m16.5 0v3.75C20.25 16.153 16.556 18 12 18s-8.25-1.847-8.25-4.125v-3.75" />
  </Icon>
);

export const KeyPairIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.169.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 0 1 21.75 8.25Z" />
  </Icon>
);

/**
 * Key Manager — the mark for `/key-manager` (Barbican secrets).
 *
 * Lucide `Vault`: a safe door. A stored secret is material put away rather than
 * a key you hold, and the safe says that without borrowing from any mark
 * already spoken for. Every nearby candidate was: a key is `KeyPairIcon`
 * (Compute → Key Pairs), a plain shield is `FirewallIcon` (Security Groups),
 * a shield-check is `PublicIpIcon` (Floating IPs), and an open padlock is
 * `LockOpen` (image unprotect). One glyph per concept, system-wide.
 */
export const KeyManagerIcon = (p: IconProps) => <LucideEntity glyph={Vault} {...p} />;

/**
 * Secret Containers — the mark for `/secret-containers`.
 *
 * Lucide `Package`: a closed box holding things that travel together, which is
 * exactly what a container is — a named group of secrets used as a unit. It
 * reads as a sibling of `KeyManagerIcon` (the safe) without repeating it, so
 * the two Security nav rows stay distinguishable at a glance.
 *
 * Distinct from `BucketIcon` (object storage, the `boxes` stack), the mark a
 * "container" concept could otherwise collide with here — one glyph per
 * concept, system-wide. Kubernetes does not compete for a box: it is the helm
 * (`KubernetesIcon`, ship-wheel).
 */
export const SecretContainerIcon = (p: IconProps) => <LucideEntity glyph={Package} {...p} />;

/**
 * Certificates — the mark for `/certificates` (Security ▸ Certificates).
 *
 * `badge-check` — the same seal-and-checkmark path carried as
 * `KP_PATH.badgeCheck`, Key Pairs' X.509 type-badge mark (`keypair-cells.tsx`).
 * An X.509 key pair IS a certificate, so the badge names the concept
 * system-wide rather than a second mark being invented for it. `lock` means
 * transport encryption in general, `vault` (`KeyManagerIcon`) is the secret
 * store, and `shield-check` is reserved for `PublicIpIcon` (Floating IPs).
 */
export const CertificateIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
    <path d="m9 12 2 2 4-4" />
  </Icon>
);

/**
 * Database Configuration Groups — the mark for `/database-configurations`
 * (Lucide sliders-horizontal: sliders read as "parameter values", which is what
 * a configuration group is). `DatabaseIcon` means Databases only, and
 * `GearIcon` stays bound to account Settings (one glyph per concept).
 *
 * AUTHORED PATHS, NOT `SlidersHorizontal` FROM `lucide-react`, deliberately.
 * The lucide-react outline sits its rows at y=5/12/19 (`M10 5H3`, `M12 19H3`,
 * `M14 3v4`, `M16 17v4`); these paths use y=4/12/20 (`M10 4H3`, `M12 20H3`,
 * `M14 2v4`, `M16 18v4`), so the mark is a stable geometry that does not move
 * when the library redraws it.
 */
export const DbConfigIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M21 4h-7" />
    <path d="M10 4H3" />
    <path d="M21 12h-9" />
    <path d="M8 12H3" />
    <path d="M21 20h-5" />
    <path d="M12 20H3" />
    <path d="M14 2v4" />
    <path d="M8 10v4" />
    <path d="M16 18v4" />
  </Icon>
);

export const RouterIcon = (p: IconProps) => <LucideEntity glyph={RouterLucideIcon} {...p} />;

// Routers-list empty-state glyph — Lucide Route. Distinct from RouterIcon (the router
// entity mark, lucide `Router`): this is the list's empty-state illustration.
export const RouterListEmptyIcon = (p: IconProps) => <LucideEntity glyph={Route} {...p} />;

// Routers-detail "building" indicator — Lucide Clock, shown inline while a
// router action is in flight.
export const BuildingClockIcon = (p: IconProps) => <LucideEntity glyph={Clock} {...p} />;

export const FlavorIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 4h16v16H4z" />
    <path d="M9 9h6v6H9z" />
    <path d="M9 1.5V4" />
    <path d="M15 1.5V4" />
    <path d="M9 20v2.5" />
    <path d="M15 20v2.5" />
    <path d="M1.5 9H4" />
    <path d="M1.5 15H4" />
    <path d="M20 9h2.5" />
    <path d="M20 15h2.5" />
  </Icon>
);

export const BackupIcon = (p: IconProps) => (
  <Icon {...p}>{BACKUP_ARCHIVE_PATH.map(renderMark)}</Icon>
);

// Server Group entity glyph — Lucide LayoutGrid (four equal squares in a 2x2
// grid).
export const ServerGroupIcon = (p: IconProps) => <LucideEntity glyph={LayoutGrid} {...p} />;

// Allowed-address-pairs section glyph — Lucide Waypoints (three nodes joined by
// connectors). The ports detail page draws this mark for the Allowed address
// pairs accordion section; one home, one concept.
export const WaypointsIcon = (p: IconProps) => <LucideEntity glyph={Waypoints} {...p} />;
