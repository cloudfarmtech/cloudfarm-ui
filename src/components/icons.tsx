import * as React from "react";
import {
  Archive,
  Box,
  Boxes,
  Bug as BugGlyph,
  Camera,
  CircleGauge,
  Clock,
  Disc3,
  FileClock,
  HardDrive,
  Hourglass,
  Image as ImageLucideGlyph,
  Import,
  LayoutGrid,
  LockOpen,
  MapPinHouse,
  MonitorCog,
  Moon,
  MoveRight,
  Dices,
  Network as NetworkGlyph,
  RefreshCcwDot,
  Route,
  Router as RouterLucideIcon,
  Scale as ScaleGlyph,
  Scaling,
  Package,
  Scroll,
  Shield as ShieldGlyph,
  ShipWheel,
  Vault,
  Waypoints,
  type LucideIcon,
} from "lucide-react";

// Heroicons (outline), 1.5px stroke. Decorative by default (aria-hidden); pass a
// `title`/`aria-label` upstream where meaning is carried by the icon alone.
export interface IconProps extends React.SVGProps<SVGSVGElement> {
  size?: number;
}

// Lucide glyphs for resource entities. Rendered at strokeWidth 1.5 to match the
// Heroicons weight; size/strokeWidth/className/aria pass through.
function LucideEntity({
  glyph: Glyph,
  size = 24,
  strokeWidth = 1.5,
  ...props
}: IconProps & { glyph: typeof MonitorCog }) {
  return (
    <Glyph
      size={size}
      strokeWidth={strokeWidth}
      aria-hidden="true"
      focusable="false"
      {...props}
    />
  );
}

// One element of a glyph mark: a `d` string rendered as a `<path>`, or a
// non-path SVG primitive spelled `{ t, a }`. Only `<rect>` is needed today: the
// Lucide `archive` lid is a `<rect rx="1">`, and flattening it into a path would
// lose the rounded lid.
export type GlyphMark =
  | string
  | { readonly t: "rect"; readonly a: React.SVGProps<SVGRectElement> };

function renderMark(mark: GlyphMark, key: number) {
  return typeof mark === "string" ? (
    <path key={key} d={mark} />
  ) : (
    <rect key={key} {...mark.a} />
  );
}

function Icon({
  size = 24,
  strokeWidth = 1.5,
  children,
  ...props
}: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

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
// `IMG_PATH.fileLock` — an attribute of a row, not the entity. Shared by the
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

// The external/gateway concept ALONE — the external network a floating IP is
// drawn from, and a router's external gateway. A 3-path mark (circle + equator +
// 15.3-ellipse longitude meridian) — transcribed rather than the lucide-react
// `Globe` component, whose outline draws a DIFFERENT 14.5-arc meridian. Single
// home: also read by ROUTER_DETAIL_PATHS.globe below, so the routers list/detail
// and floating-ips planes draw one geometry.
export const GLOBE_PATH = [
  "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0",
  "M2 12h20",
  "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z",
] as const;

export const GlobeIcon = (p: IconProps) => (
  <Icon {...p}>
    {GLOBE_PATH.map((d) => (
      <path key={d} d={d} />
    ))}
  </Icon>
);

// The Floating IP concept glyph (shield-check). Single home: the nav/list entity
// icon below and the two detail path sets both read it, so one concept keeps one
// geometry. Transcribed rather than lucide `ShieldCheck`, whose outline differs
// from this mark.
export const SHIELD_CHECK_PATH = [
  "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  "m9 12 2 2 4-4",
] as const;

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

/* ---- Chrome / action glyphs ----------------------------------------------- */

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
  </Icon>
);

/**
 * Feedback — the one glyph for "tell us something": the lucide bug. Reporting a
 * bug is what the button is reached for; a speech bubble would read as chat
 * or support.
 */
export const FeedbackIcon = (p: IconProps) => <LucideEntity glyph={BugGlyph} {...p} />;

export const FolderIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z" />
  </Icon>
);

export const SelectorIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8.25 15 12 18.75 15.75 15m-7.5-6L12 5.25 15.75 9" />
  </Icon>
);

export const PanelLeftIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 6.75A2.25 2.25 0 0 1 6 4.5h12a2.25 2.25 0 0 1 2.25 2.25v10.5A2.25 2.25 0 0 1 18 19.5H6a2.25 2.25 0 0 1-2.25-2.25V6.75Z" />
    <path d="M9.75 4.5v15" />
  </Icon>
);

export const PlusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 4.5v15m7.5-7.5h-15" />
  </Icon>
);

export const UserIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" />
    <path d="M4.5 20.1a7.5 7.5 0 0 1 15 0" />
  </Icon>
);

export const GearIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a6.759 6.759 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.02-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.759 6.759 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.281Z" />
    <path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
  </Icon>
);

export const SignOutIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 21H5.25A1.25 1.25 0 0 1 4 19.75V4.25A1.25 1.25 0 0 1 5.25 3H9" />
    <path d="M16 17l5-5-5-5" />
    <path d="M21 12H9" />
  </Icon>
);

export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m4.5 12.75 6 6 9-13.5" />
  </Icon>
);

export const CopyIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 8V5.25A2.25 2.25 0 0 1 10.25 3h9.5A2.25 2.25 0 0 1 22 5.25v9.5A2.25 2.25 0 0 1 19.75 17H17M4.25 21h9.5A2.25 2.25 0 0 0 16 18.75v-9.5A2.25 2.25 0 0 0 13.75 7h-9.5A2.25 2.25 0 0 0 2 9.25v9.5A2.25 2.25 0 0 0 4.25 21Z" />
  </Icon>
);

// Reveal-at-rest eye toggle (SecretField): EyeIcon = "Reveal", EyeOffIcon =
// "Hide". Lucide geometry, transcribed verbatim. One glyph per concept — the
// single home for the reveal/hide eye. Default 1.7 stroke to match the field buttons.
export const EyeIcon = (p: IconProps) => (
  <Icon strokeWidth={1.7} {...p}>
    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
    <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
  </Icon>
);

export const EyeOffIcon = (p: IconProps) => (
  <Icon strokeWidth={1.7} {...p}>
    <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
    <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
    <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
    <path d="m2 2 20 20" />
  </Icon>
);

export const ChevronRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m9 18 6-6-6-6" />
  </Icon>
);

export const ChevronDownIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m6 9 6 6 6-6" />
  </Icon>
);

// "Open a floating date picker" — distinct from `clock` (this file,
// `SERVER_DETAIL_PATHS.clock`), which means "this value is a moment in time."
// `clock` labels the Expiration/Expires value itself elsewhere in the console;
// this is the trigger affordance that opens the picker for it. Lucide
// `calendar`, transcribed geometry (one glyph per concept, hand-authored into
// this file's Icon wrapper like every other glyph above, never a raw lucide-react
// import for a decorative mark).
export const CalendarIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </Icon>
);

// ---- Settings section glyphs (SettingsNav rail) ----------------------------
// The leading nav glyph for each /settings section, one glyph per concept per
// the settings-tab-shell convention: Profile → user, Password → lock,
// Application Credentials → key-round, EC2 credentials → wallet-cards. Paths are
// Lucide geometry, transcribed verbatim. Rendered at 18px / 1.7 stroke by the
// rail items.
const SETTINGS_SECTION_GLYPHS = {
  profile: (
    <>
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx={12} cy={7} r={4} />
    </>
  ),
  password: (
    <>
      <rect x={3} y={11} width={18} height={11} rx={2} />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>
  ),
  "application-credentials": (
    <>
      <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
      <circle cx={16.5} cy={7.5} r={0.6} fill="currentColor" />
    </>
  ),
  ec2: (
    <>
      <rect x={3} y={3} width={18} height={18} rx={2} />
      <path d="M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2" />
      <path d="M3 11h3c.8 0 1.6.3 2.1.9l1.1.9c1.6 1.6 4.1 1.6 5.7 0l1.1-.9c.5-.6 1.3-.9 2.1-.9H21" />
    </>
  ),
} as const;

export type SettingsSectionName = keyof typeof SETTINGS_SECTION_GLYPHS;

export function SettingsSectionGlyph({
  name,
  size = 18,
  strokeWidth = 1.7,
  className,
}: {
  name: SettingsSectionName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {SETTINGS_SECTION_GLYPHS[name]}
    </svg>
  );
}

export const RefreshIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M2.985 14.652A8.25 8.25 0 0 1 16.788 5.79l3.182 3.183m0-4.99v4.99" />
  </Icon>
);

export const InviteIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15 19.5v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 3 18v1.5M19 8v6m3-3h-6M11.5 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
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

/**
 * The filtered-empty funnel — `ListStateCard`'s `tone: 'filtered'` glyph.
 * Rendered above "No <resource> match your filters" on every list.
 *
 * Authored here rather than imported from `lucide-react` for the same reason as
 * `DbConfigIcon` above: a library that redraws the mark would change the funnel
 * on every list route.
 */
export const FilterFunnelIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" />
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

// Backup entity glyph — Lucide `archive` verbatim. The lid is a `<rect rx="1">`,
// not a path, so the box keeps its rounded lid. This is the one geometry home:
// `BK_PATH.archive` below reads it, so the nav item, the list H1, the Create
// button, the empty state and the FULL chip can never drift apart.
export const BACKUP_ARCHIVE_PATH: readonly GlyphMark[] = [
  { t: "rect", a: { width: 20, height: 5, x: 2, y: 3, rx: 1 } },
  "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8",
  "M10 12h4",
];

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

/* ============================================================================
 * Per-resource action/affordance glyphs
 * Shared by the resource lists, dialogs and row menus. Server-group's glyph is
 * `SgGlyph`, distinct from the security-group detail-page glyph
 * `SecurityGroupGlyph` — see the "Detail-page section glyphs" block below.
 * ==========================================================================*/

// ---- Backups ----------------------------------------------------------------
// Inline action / affordance glyphs for the volume-backups dialogs + row menu +
// the Full/Incremental chip. The entity glyph (BackupIcon = BACKUP_ARCHIVE_PATH,
// Lucide `archive`) lives in this module and is reused for the header + sidebar;
// `archive` below is the SAME constant so the Create button, empty state, and the
// Full chip all read as the one archive mark.
//   eye / edit / trash — row actions + delete confirm
//   restore            — Restore action + View footer + Restore card
//   archive            — entity mark: Create button/source meta + empty + FULL chip
//   incr               — the Incremental chip (full uses `archive`); glyph + text, not colour alone
//   hdd                — Create source-volume meta line
//   ext                — View source-volume / snapshot-source external link
//   info / alert       — dialog hint + warning / danger marks (triangle alert)

export const BK_PATH = {
  // The one Backup entity mark — Lucide `archive`. Reads
  // BACKUP_ARCHIVE_PATH above rather than re-typing it, so the entity icon and
  // every inline site are the same bytes by construction.
  archive: BACKUP_ARCHIVE_PATH,
  hdd: [
    "M22 12H2",
    "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
    "M6 16h.01",
    "M10 16h.01",
  ],
  // Restore action — Lucide `archive-restore` verbatim: the same `<rect rx="1">`
  // lid as `archive` above, so the screen carries ONE archive lid geometry. The
  // FULL chip draws the entity mark — `archive` — not this one.
  restore: [
    { t: "rect", a: { width: 20, height: 5, x: 2, y: 3, rx: 1 } },
    "M4 8v11a2 2 0 0 0 2 2h2",
    "M20 8v11a2 2 0 0 1-2 2h-2",
    "m9 15 3-3 3 3",
    "M12 12v9",
  ],
  incr: [
    "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
    "M14 2v4a2 2 0 0 0 2 2h4",
    "M9 10h6",
    "M12 13v6",
    "M9 16h6",
  ],
  edit:
    "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  alert:
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  info:
    "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  eye: [
    "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  ],
  ext: "M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25",
  columns: ["M3.75 5.25h16.5v13.5H3.75z", "M9 5.25v13.5M15 5.25v13.5"],
} as const;

export function BkGlyph({
  d,
  size = 16,
  sw = 1.7,
}: {
  // `GlyphMark`, not `string`: the archive/restore lid is a `<rect rx="1">`.
  d: string | readonly GlyphMark[];
  size?: number;
  sw?: number;
}) {
  const marks: readonly GlyphMark[] = Array.isArray(d) ? d : [d as string];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {marks.map(renderMark)}
    </svg>
  );
}

// ---- Flavors ----------------------------------------------------------------
// Inline action/affordance glyphs for the flavors list cells and the View
// dialog. The flavor entity glyph (FlavorIcon) lives in this module and is
// reused for the header + empty state (one glyph per concept, matching the
// sidebar). These are the small marks the screen itself needs:
//   rocket            — the Launch-instance action (row kebab + View footer)
//   unlock / lock     — the Public / Private access chip
//   ban               — the disabled-flavor "can't launch" note
//   eye               — the View-details row action
//   columns / chev    — the Columns menu trigger
//   alert / info      — error / disabled / specs-unavailable marks

export const FL_PATH = {
  check: "m4.5 12.75 6 6 9-13.5",
  alert:
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  chev: "m6 9 6 6 6-6",
  info:
    "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  columns: ["M3.75 5.25h16.5v13.5H3.75z", "M9 5.25v13.5M15 5.25v13.5"],
  eye: [
    "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  ],
  rocket:
    "M15.59 14.37a6 6 0 0 1-5.84 7.38v-4.8m5.84-2.58a14.98 14.98 0 0 0 6.16-12.12A14.98 14.98 0 0 0 9.631 8.41m5.96 5.96a14.926 14.926 0 0 1-5.841 2.58m-.119-8.54a6 6 0 0 0-7.381 5.84h4.8m2.581-5.84a14.927 14.927 0 0 0-2.58 5.84m2.699 2.7c-.103.021-.207.041-.311.06a15.09 15.09 0 0 1-2.448-2.448 14.9 14.9 0 0 1 .06-.312m-2.24 2.39a4.493 4.493 0 0 0-1.757 4.306 4.493 4.493 0 0 0 4.306-1.758M16.5 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z",
  lock: [
    "M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75",
    "M3.75 21.75h16.5a.75.75 0 0 0 .75-.75v-9a.75.75 0 0 0-.75-.75H3.75a.75.75 0 0 0-.75.75v9c0 .414.336.75.75.75Z",
  ],
  // Open padlock — flavor Public access (paired with `lock` for Private). It
  // replaces the globe, whose geometry is reserved for the external/gateway
  // concept alone.
  unlock: [
    "M7.5 10.5V6.75a4.5 4.5 0 0 1 9 0",
    "M3.75 21.75h16.5a.75.75 0 0 0 .75-.75v-9a.75.75 0 0 0-.75-.75H3.75a.75.75 0 0 0-.75.75v9c0 .414.336.75.75.75Z",
  ],
  globe: [
    "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0",
    "M2 12h20",
    "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z",
  ],
  ban: ["M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0", "m4.93 4.93 14.14 14.14"],
} as const;

/** Renders exactly what `PathGlyph` renders — see the note there. */
export const FlGlyph = PathGlyph;

// ---- Floating IPs -----------------------------------------------------------
// Shared inline glyphs for the floating-IP dialogs. The entity/nav glyphs
// (globe, public IP) live in this module too; these are the small
// action/affordance glyphs the dialogs need (info, alert, link).

export const FIP_PATH = {
  info:
    "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  alert:
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  link: [
    "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
    "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  ],
  // No `unlink`: Disassociate reuses the shared Detach `unplug` glyph. No `vm` or
  // `port` either: Associate floating IP draws the console's own `VmIcon` /
  // `PortIcon` — one glyph per concept.
} as const;

/** Renders exactly what `PathGlyph` renders — see the note there. */
export const FipGlyph = PathGlyph;

// ---- Images -----------------------------------------------------------------
// Inline action / affordance glyphs for the Images list row menu + selection
// bar + delete dialogs + error card.
//   eye / pencil       — View details / Edit metadata row actions
//   fileLock / file    — Protect / Unprotect row action + the instance-snapshot
//                        `protected` row marker
//   power              — Deactivate / Reactivate (admin) row action
//   trash              — Delete row action + selection-bar Delete button
//   info               — selection-bar caption hint + protected-blocker intro
//   alert              — delete-dialog intro icon + error-card icon

export const IMG_PATH = {
  eye: [
    "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  ],
  pencil:
    "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  // No `shield` / `shieldOff` here: shield-CHECK geometry is the mark reserved for
  // the Floating IP concept (SHIELD_CHECK_PATH above). Protect = file-lock,
  // Unprotect = file.
  fileLock: [
    "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
    "M14 2v4a2 2 0 0 0 2 2h4",
    "M9.5 14.5h5a.75.75 0 0 1 .75.75v3a.75.75 0 0 1-.75.75h-5a.75.75 0 0 1-.75-.75v-3a.75.75 0 0 1 .75-.75z",
    "M10.5 14.5v-1a1.5 1.5 0 0 1 3 0v1",
  ],
  file: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4"],
  power: ["M12 3v9", "M5.636 5.636a9 9 0 1 0 12.728 0"],
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  alert:
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  info: "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
} as const;

/** Renders exactly what `PathGlyph` renders — see the note there. */
export const IGlyph = PathGlyph;

// ---- Key pairs --------------------------------------------------------------
// Shared inline glyphs for the key-pair list cells + dialogs. The entity/nav
// glyph (KeyPairIcon) lives in this module too; these are the small
// action/affordance glyphs the screen needs (info, alert, trash, download,
// upload, eye, user, plus the two Type-badge marks).

export const KP_PATH = {
  info:
    "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  alert:
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  check: "m4.5 12.75 6 6 9-13.5",
  download: "M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3",
  upload: "M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5",
  eye: [
    "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  ],
  columns: ["M3.75 5.25h16.5v13.5H3.75z", "M9 5.25v13.5M15 5.25v13.5"],
  user: [
    "M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z",
    "M4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z",
  ],
  // Type-badge marks: keyLuc (SSH) and badgeCheck (X.509).
  keyLuc: [
    "M2 15.5a5.5 5.5 0 1 0 11 0 5.5 5.5 0 1 0 -11 0",
    "m21 2-9.6 9.6",
    "m15.5 7.5 3 3L22 7l-3-3",
  ],
  badgeCheck: [
    "M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z",
    "m9 12 2 2 4-4",
  ],
} as const;

/** Renders exactly what `PathGlyph` renders — see the note there. */
export const KpGlyph = PathGlyph;

// ---- Server groups ----------------------------------------------------------
// Inline action/affordance glyphs for the server-groups list cells + dialogs.
// The entity glyph (ServerGroupIcon) lives in this module too and is reused for
// the header + empty state; these are the small marks the screen needs:
//   converge / diverge — the 2-axis policy-badge chevrons (pack vs spread)
//   cpu               — a member instance row + the empty-members state
//   chevR             — the member row's open-instance chevron
//   eye / trash       — row actions + delete confirm
//   info / alert      — dialog hint + danger marks
// NOTE: exported as `SgGlyph` (Sg = Server Group) — distinct from the detail-page
// `SecurityGroupGlyph` (Sg = Security Group) below.

export const SG_PATH = {
  info:
    "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  alert:
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  eye: [
    "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  ],
  chevR: "m9 18 6-6-6-6",
  columns: ["M3.75 5.25h16.5v13.5H3.75z", "M9 5.25v13.5M15 5.25v13.5"],
  converge: ["m20 17-5-5 5-5", "m4 7 5 5-5 5"],
  diverge: ["m9 7-5 5 5 5", "m15 7 5 5-5 5"],
  cpu: [
    "M4 4h16v16H4z",
    "M9 9h6v6H9z",
    "M9 1.5V4",
    "M15 1.5V4",
    "M9 20v2.5",
    "M15 20v2.5",
    "M1.5 9H4",
    "M1.5 15H4",
    "M20 9h2.5",
    "M20 15h2.5",
  ],
} as const;

/** Renders exactly what `PathGlyph` renders — see the note there. */
export const SgGlyph = PathGlyph;

// ---- Snapshots --------------------------------------------------------------
// Inline action / affordance glyphs for the snapshots dialogs + row menu. The
// entity glyph (SnapshotIcon = Camera) lives in this module too and is reused
// for the header + empty state + Create button; these are the small marks the
// dialogs need.
//   eye / edit / trash — row actions + delete confirm
//   restore (hdd)      — Create-volume-from-snapshot action + source meta
//   ext                — the View source-volume external link
//   info / alert       — dialog hint + warning / danger marks (triangle alert)

export const SNAP_PATH = {
  info:
    "M11.25 11.25l.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  alert:
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  eye: [
    "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  ],
  edit:
    "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  restore: [
    "M22 12H2",
    "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
    "M6 16h.01",
    "M10 16h.01",
  ],
  ext: "M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25",
  columns: ["M3.75 5.25h16.5v13.5H3.75z", "M9 5.25v13.5M15 5.25v13.5"],
} as const;

/** Renders exactly what `PathGlyph` renders — see the note there. */
export const SnapGlyph = PathGlyph;

// ---- Volumes ----------------------------------------------------------------
// Inline action/affordance glyphs for the Volumes row menu, selection bar,
// detail action bar and action dialogs, keyed by `VOL_PATH`, like the sibling
// `BK_PATH` / `KP_PATH` / `SG_PATH` maps.
// `backup` below is a string that never renders: `VOL_LUCIDE.backup` overrides
// it, so both the volumes "Create backup" action and the volumes-detail Backups
// section draw whatever that map says — the plain `archive` entity mark.
// `archive-restore` is exclusively the Restore action (`BK_PATH.restore`).
// Roughly ten keys here (attach/detach/edit/trash/info/check/plus/copy/reset/
// bootable) draw marks this module also carries under other names
// (plug/unplug/pencil/trash/info/check/plus/copy/refresh/play). The duplication
// is intentional: each string is its own copy, not re-pointed at a sibling key.

export const VOL_PATH = {
  edit: "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  snapshot: [
    "M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.774 48.774 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z",
    "M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Z",
  ],
  backup: [
    "M3 7.5l1.409 12.673A2.25 2.25 0 0 0 6.647 22.5h10.706a2.25 2.25 0 0 0 2.238-2.327L21 7.5",
    "M21 7.5H3m12 4.5a3 3 0 1 1-6 0",
  ],
  image:
    "m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5Z",
  clone:
    "M16 8V5.25A2.25 2.25 0 0 0 13.75 3h-9.5A2.25 2.25 0 0 0 2 5.25v9.5A2.25 2.25 0 0 0 4.25 17H8m0 1.75A2.25 2.25 0 0 0 10.25 21h9.5A2.25 2.25 0 0 0 22 18.75v-9.5A2.25 2.25 0 0 0 19.75 7h-9.5A2.25 2.25 0 0 0 8 9.25v9.5Z",
  revert: "M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3",
  attach:
    "M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244",
  detach: [
    "m19 5 3-3M2 22l3-3M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z",
    "m7.5 13.5 2-2M10.5 16.5l2-2M12 18l6-6M12 6l6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z",
  ],
  extend: "M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9m11.25 11.25v-4.5m0 4.5h-4.5m4.5 0L15 15",
  retype: [
    "M15.6 2.7a10 10 0 1 0 5.7 5.7",
    "M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
    "M13.4 10.6 19 5",
  ],
  bootable:
    "M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.347a1.125 1.125 0 0 1 0 1.972l-11.54 6.347a1.125 1.125 0 0 1-1.667-.986V5.653Z",
  transfer: "M7.5 21 3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5",
  // octagon-x (Lucide) — the cancel-transfer concept (distinct from `transfer`).
  cancelTransfer: [
    "M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z",
    "m15 9-6 6",
    "m9 9 6 6",
  ],
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  reset:
    "M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M2.985 14.652A8.25 8.25 0 0 1 16.788 5.79l3.182 3.183m0-4.99v4.99",
  migrate:
    "M9 8.25H7.5a2.25 2.25 0 0 0-2.25 2.25v9a2.25 2.25 0 0 0 2.25 2.25h9a2.25 2.25 0 0 0 2.25-2.25v-9a2.25 2.25 0 0 0-2.25-2.25H15M9 12l3 3m0 0 3-3m-3 3V2.25",
  info: "m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  check: "m4.5 12.75 6 6 9-13.5",
  plus: "M12 4.5v15m7.5-7.5h-15",
  copy: [
    "M8 8V5.25A2.25 2.25 0 0 1 10.25 3h9.5A2.25 2.25 0 0 1 22 5.25v9.5A2.25 2.25 0 0 1 19.75 17H17",
    "M4.25 21h9.5A2.25 2.25 0 0 0 16 18.75v-9.5A2.25 2.25 0 0 0 13.75 7h-9.5A2.25 2.25 0 0 0 2 9.25v9.5A2.25 2.25 0 0 0 4.25 21Z",
  ],
} as const;

export type VolumeGlyphName = keyof typeof VOL_PATH;

// Lucide glyphs for resource entities + the detach action. When the icon key
// resolves here it renders the Lucide component (a multi-element SVG a single
// path string can't express) instead of the Heroicons `VOL_PATH` entry.
const VOL_LUCIDE: Partial<Record<VolumeGlyphName, LucideIcon>> = {
  snapshot: Camera,
  // `Archive`, not `ArchiveRestore`. Same geometry as `BACKUP_ARCHIVE_PATH` /
  // `BK_PATH.archive`, so the volumes Backup sites and the backups screen draw one
  // entity mark. It cannot READ that constant: the mark opens with a `<rect>`, and
  // this map's fallback renderer below emits `<path>` only.
  backup: Archive,
  image: Disc3,
  // NOTE: no `detach` entry here. `VolumeGlyph` checks this Lucide map first, so a
  // one-path Lucide `Unlink2` override would make `VOL_PATH.detach` (the correct
  // 2-path Detach/Disassociate geometry, the same paths as
  // `SERVER_DETAIL_PATHS.unplug`) unreachable for volumes' Detach action. Omitted so
  // the app's one Detach mark is consistent across servers/ports/floating-ips/volumes.
};

export function VolumeGlyph({
  icon,
  size = 16,
  strokeWidth = 1.7,
}: {
  icon: VolumeGlyphName;
  size?: number;
  strokeWidth?: number;
}) {
  const Lucide = VOL_LUCIDE[icon];
  if (Lucide) {
    return <Lucide size={size} strokeWidth={strokeWidth} aria-hidden="true" focusable="false" />;
  }
  const d: string | readonly string[] = VOL_PATH[icon];
  const paths: readonly string[] = Array.isArray(d) ? d : [d];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}

/* ============================================================================
 * Detail-page section glyphs
 * Glyphs for the instance, image, network, router and security-group detail
 * pages, plus the shared `Glyph` component + `GlyphName` type. Every per-section
 * internal `PATHS` const below is file-scoped (never exported).
 * ==========================================================================*/

// ---- Server detail ----------------------------------------------------------
// Heroicons (24px outline, 1.5–1.8px stroke) used across the instance detail screen.

const SERVER_DETAIL_PATHS = {
  back: ["M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"],
  vm: [
    "M8.25 3v1.5M4.5 8.25H3m18 0h-1.5M4.5 12H3m18 0h-1.5m-15 3.75H3m18 0h-1.5M8.25 19.5V21M12 3v1.5m0 15V21m3.75-18v1.5m0 15V21M6.75 6.75h10.5a.75.75 0 0 1 .75.75v9a.75.75 0 0 1-.75.75H6.75A.75.75 0 0 1 6 16.5v-9a.75.75 0 0 1 .75-.75Z",
    "M9.75 9.75h4.5v4.5h-4.5z",
  ],
  play: [
    "M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.347a1.125 1.125 0 0 1 0 1.972l-11.54 6.347a1.125 1.125 0 0 1-1.667-.986V5.653Z",
  ],
  stop: [
    "M5.25 7.5A2.25 2.25 0 0 1 7.5 5.25h9a2.25 2.25 0 0 1 2.25 2.25v9a2.25 2.25 0 0 1-2.25 2.25h-9a2.25 2.25 0 0 1-2.25-2.25v-9Z",
  ],
  reboot: [
    "M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M2.985 14.652A8.25 8.25 0 0 1 16.788 5.79l3.182 3.183m0-4.99v4.99",
  ],
  // Pause — Lucide circle-pause (outer circle + two bars). A bare two-bar mark (no
  // enclosing circle) reads as a text-formatting glyph rather than a transport
  // control at 16px.
  pause: ["M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0", "M10 15V9", "M14 15V9"],
  // Shelve — 4-path open-rack outline, not the Heroicons archive-box, which also
  // reads as the Backup archive mark (one glyph per concept). Unshelve reuses
  // this same mark.
  shelve: ["M3 4v16", "M3 8h16a2 2 0 0 1 2 2v3", "M3 20h16a2 2 0 0 0 2-2v-3", "M17 8v12"],
  console: [
    "M6.75 7.5l3 2.25-3 2.25m4.5 0h3m-9.75 6h13.5A2.25 2.25 0 0 0 21 16.5v-9A2.25 2.25 0 0 0 18.75 5.25H5.25A2.25 2.25 0 0 0 3 7.5v9A2.25 2.25 0 0 0 5.25 18.75Z",
  ],
  camera: [
    "M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.774 48.774 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z",
    "M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Z",
  ],
  resize: [
    "M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9m11.25-5.25h-4.5m4.5 0v4.5m0-4.5L15 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15m11.25 5.25h-4.5m4.5 0v-4.5m0 4.5L15 15",
  ],
  trash: [
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  ],
  lock: [
    "M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z",
  ],
  clock: ["M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"],
  alert: [
    "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
  ],
  // Circle alert (state) — circle = status/error/info STATE, triangle (`alert`
  // above) = warning/destructive/risk. Same circle path as StatusIndicator's local
  // `AlertGlyph` (patterns/status-indicator.tsx), so every state-error reads
  // identically system-wide.
  alertState: [
    "M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z",
  ],
  more: [
    "M6.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM12.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM18.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z",
  ],
  chevronDown: ["m6 9 6 6 6-6"],
  key: [
    "M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H9v1.5H7.5v1.5H4.5a1.125 1.125 0 0 1-1.125-1.125v-1.5c0-.298.119-.585.33-.796l5.677-5.677c.404-.404.527-1 .43-1.563A6 6 0 1 1 21.75 8.25Z",
  ],
  // Security Groups (plain Shield, no checkmark): the per-group row glyph is the
  // Lucide Shield, so the checkmark stays unique to the Floating-IP glyph
  // (SHIELD_CHECK_PATH above, PublicIpIcon). Path is the exact Lucide `Shield`
  // outline, transcribed so this Heroicons-style single-path-string renderer
  // draws the identical mark FirewallIcon renders via the Lucide component.
  shield: [
    "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
  ],
  grid: [
    "M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25A2.25 2.25 0 0 1 13.5 18v-2.25Z",
  ],
  net: [
    "M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418",
  ],
  vol: [
    "M6 20.25h12M6 3.75h12M6.75 3.75v16.5M17.25 3.75v16.5M3.75 7.5h2.25m-2.25 4.5h2.25m-2.25 4.5h2.25M18 7.5h2.25M18 12h2.25m-2.25 4.5h2.25",
  ],
  refresh: [
    "M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M2.985 14.652A8.25 8.25 0 0 1 16.788 5.79l3.182 3.183m0-4.99v4.99",
  ],
  pencil: [
    "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  ],
  // Heroicons link (two interlocking half-links). Two readers, one mark: the
  // volume/instance Attach action, and the image-create From-URL tab + Source
  // URL prefix.
  plug: [
    "M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244",
  ],
  unplug: [
    "m19 5 3-3M2 22l3-3M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z",
    "m7.5 13.5 2-2M10.5 16.5l2-2M12 18l6-6M12 6l6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z",
  ],
  close: ["M6 6l12 12M18 6 6 18"],
  /* Object-storage transfers. Two opposed arrows — the concept is a TRANSFER in
     flight, distinct from `upload`, which marks the action that starts one. */
  transfer: ["m21 16-4 4-4-4", "M17 20V4", "m3 8 4-4 4 4", "M7 4v16"],
  /* Cancel one row in a list. Distinct from `close`, which dismisses a surface:
     this revokes an operation. The circle is written as an arc path because the
     glyph helper emits <path> only. */
  xCircle: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20", "m15 9-6 6", "m9 9 6 6"],
  /* A single stored object. */
  file: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z", "M15 2v5h5"],
  /* Hand something out. Distinct from `link`, which marks a cross-reference
     between two records in this product. */
  share: [
    "M21 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    "M9 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    "M21 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    "m8.59 13.51 6.83 3.98",
    "m15.41 6.51-6.82 3.98",
  ],
  tag: [
    "M9.568 3H5.25A2.25 2.25 0 0 0 3 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 0 0 5.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 0 0 9.568 3Z",
    "M6 6h.008v.008H6V6Z",
  ],
  copy: [
    "M8 8V5.25A2.25 2.25 0 0 1 10.25 3h9.5A2.25 2.25 0 0 1 22 5.25v9.5A2.25 2.25 0 0 1 19.75 17H17",
    "M4.25 21h9.5A2.25 2.25 0 0 0 16 18.75v-9.5A2.25 2.25 0 0 0 13.75 7h-9.5A2.25 2.25 0 0 0 2 9.25v9.5A2.25 2.25 0 0 0 4.25 21Z",
  ],
  check: ["M4.5 12.75l6 6 9-13.5"],
  // No `globe` here. The external/gateway concept uses the Lucide 3-path globe
  // (ROUTER_DETAIL_PATHS.globe), not a Heroicons single-meridian mark.
  info: [
    "m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z",
  ],
  plus: ["M12 4.5v15m7.5-7.5h-15"],
  minus: ["M5 12h14"],
  arrowRight: ["M4.5 12h15m0 0-6-6m6 6-6 6"],
  // Back-link chevron-arrow — the home of the create-flow back link.
  arrowLeft: ["M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"],
  // "Up one level" — the FolderPicker trail's ascend button. The same geometry
  // sits in SECURITY_GROUP_DETAIL_PATHS.up, but that entry means EGRESS DIRECTION
  // on the rules table, a different concept in a private registry that `Glyph`
  // cannot reach; this is the shared navigation mark.
  arrowUp: ["M12 19V5", "m5 12 7-7 7 7"],
  question: [
    "M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 5.25h.008v.008H12v-.008Z",
  ],
  // k8s-detail glyphs: `activity` = Health section pulse; `controlplane` /
  // `infrastructure` / `workers` = per-component Health rows. `workers` (layers)
  // also fronts the Node Groups accordion — distinct from the header cluster
  // glyph (KubernetesIcon = ship-wheel), which one-glyph-per-concept forbids
  // reusing there.
  activity: ["M22 12h-4l-3 9L9 3l-3 9H2"],
  controlplane: [
    "M5 4h14a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
    "M5 14h14a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2z",
    "M6 8h.01",
    "M6 18h.01",
  ],
  infrastructure: [
    "M5 10H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-1",
    "M5 22h14a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2z",
    "M6 6h.01",
    "M6 18h.01",
  ],
  workers: [
    "m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.57 3.91a2 2 0 0 0 1.66 0l8.57-3.9a1 1 0 0 0 0-1.84z",
    "m2 12 8.6 3.91a2 2 0 0 0 1.65 0L21 12",
    "m2 17 8.6 3.91a2 2 0 0 0 1.65 0L21 17",
  ],
  // Lucide `package-plus` — the ADD-A-NODE-GROUP action. Its own key rather than
  // the generic `plus`: a node group is a package of nodes, and this names that
  // act specifically, the way `workers` above names the plane. The bare `plus`
  // stays the generic add.
  packagePlus: [
    "M16 16h6",
    "M19 13v6",
    "M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0",
    "m7.5 4.27 9 5.15",
    "m3.29 7 8.71 5 8.71-5",
    "M12 22V12",
  ],
  // K8s-detail "Get kubeconfig" action glyph — a Lucide-style rounded-square
  // terminal (frame + prompt chevron + cursor underscore). Deliberately a NEW key,
  // not a reuse of the `console` key above: `console` is the servers Console
  // action's Heroicons CommandLineIcon, a different geometry, and changing the
  // shared `console` key would change servers Console.
  kubeconfig: [
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    "m7 9 3 3-3 3",
    "M13 15h3",
  ],
  // Download action (tray + down arrow) — the shared-registry entry for the
  // concept. Same geometry as `KP_PATH.download` and `IMAGE_DETAIL_PATHS.download`,
  // which stay put as each screen's own set; a surface reaching for Download
  // through `Glyph` uses this key rather than borrowing another screen's set.
  download: [
    "M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3",
  ],
  // Clipboard-with-checkmark — the review-before-create Summary section trigger.
  // Distinct from `grid`, which fronts every detail page's Overview section;
  // Summary is a different concept and must not reuse it (one-glyph-per-concept).
  clipboardCheck: [
    "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2",
    "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
    "m9 14 2 2 4-4",
  ],
  // Column-visibility "Columns" toolbar trigger — the SAME geometry the
  // per-resource `*_PATH.columns` entries already carry, read from one of them
  // rather than re-typed, so the shared list toolbar and the per-screen menus
  // can never drift apart.
  columns: BK_PATH.columns,
  // Upload tray + up arrow — the Upload-file concept. Same mark as
  // `KP_PATH.upload` (key-pair import), read from that one home rather than
  // re-typed; the image-create Upload tab/dropzone reads it here.
  upload: [KP_PATH.upload],
  // Heroicons folder-open — the "Empty" volume-create source card. Distinct from
  // `FolderIcon` (closed folder).
  folderOpen: [
    "M3.75 9.776c.112-.017.227-.026.344-.026h15.812c.117 0 .232.009.344.026m-16.5 0a2.25 2.25 0 0 0-1.883 2.542l.857 6a2.25 2.25 0 0 0 2.227 1.932H19.05a2.25 2.25 0 0 0 2.227-1.932l.857-6a2.25 2.25 0 0 0-1.883-2.542m-16.5 0V6A2.25 2.25 0 0 1 6 3.75h3.879a1.5 1.5 0 0 1 1.06.44l2.122 2.12a1.5 1.5 0 0 0 1.06.44H18A2.25 2.25 0 0 1 20.25 9v.776",
  ],
  // K8s More-menu "Upgrade cluster" action glyph — Lucide `CircleArrowUp`
  // (circle + up-chevron + stem), transcribed verbatim from lucide-react's
  // circle-arrow-up. Distinct from `rebuild` (Lucide RefreshCcwDot, the
  // Rebuild-instance mark) — Upgrade cluster is its own concept and must not
  // borrow that glyph.
  upgrade: ["M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0", "m16 12-4-4-4 4", "M12 16V8"],
  // ---- Databases detail -------------------------------------------
  // Schema concept ("Add database" action, Databases section) — distinct from
  // the DatabaseIcon entity mark (the instance itself).
  dbDown: [
    "M3 5a9 3 0 0 1 18 0a9 3 0 0 1-18 0",
    "M3 5v6c0 1.66 4.03 3 9 3 .66 0 1.31-.02 1.94-.07",
    "M3 11v6c0 1.66 4.03 3 9 3",
    "M18 14v7",
    "m15 18 3 3 3-3",
  ],
  // Users section (Trove instance users) — Lucide `Users`.
  users: [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
    "M22 21v-2a4 4 0 0 0-3-3.87",
    "M16 3.13a4 4 0 0 1 0 7.75",
  ],
  // Promote / eject replica — a topology swap, distinct from any resize/
  // upgrade concept.
  replace: [
    "M14 4c0-1.1.9-2 2-2",
    "M20 2c1.1 0 2 .9 2 2",
    "M22 8c0 1.1-.9 2-2 2",
    "M16 10c-1.1 0-2-.9-2-2",
    "m3 7 3 3 3-3",
    "M6 10V5c0-1.7 1.3-3 3-3h1",
    "M4 14h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z",
  ],
  // Trove configuration group.
  sliders: ["M4 21v-7", "M4 10V3", "M12 21v-9", "M12 8V3", "M20 21v-5", "M20 12V3", "M1 14h6", "M9 8h6", "M17 16h6"],
  // "Detach from primary" — a replication link. Distinct from `FIP_PATH.link`
  // (a different resource's own icon set).
  link: ["M9 17H7A5 5 0 0 1 7 7h2", "M15 7h2a5 5 0 1 1 0 10h-2", "M8 12h8"],
  // ViewDialog footer `noteTone="unavailable"` — the withdrawn-action mark, same
  // geometry `FL_PATH.ban` already carries for the disabled-flavor case. Lives
  // here too so any ViewDialog consumer can reach it through the shared
  // name-keyed `Glyph`, not just Flavors.
  ban: ["M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0", "m4.93 4.93 14.14 14.14"],
  // DialogSection row-glyph cross-link mark — the same external-link geometry
  // `BK_PATH.ext` already carries for the backup source-volume link, generalized
  // here so `DialogIdentity` can reach it for ANY resource's row.
  ext: [
    "M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25",
  ],
} as const;

// Lucide glyphs for resource entities + lifecycle actions. When a name resolves
// here it renders the Lucide component (multi-element SVG a single path string
// can't express) instead of the Heroicons `SERVER_DETAIL_PATHS` entry. New names
// (`rebuild`, `az`, `actionlog`) exist only here. Pause / Shelve / Hard reboot
// render the `SERVER_DETAIL_PATHS` geometry (pause/shelve/reboot), matching the
// list — not a Lucide override. Reuses the same Lucide bindings already imported
// above for `vm`/`vol`/`net`/`camera` (identical icons, one import).
const SERVER_DETAIL_LUCIDE = {
  // Lucide `dices` — "roll me a new one". The generate-a-password affordance,
  // taken from Lucide directly rather than transcribed: the package is already a
  // dependency, so the geometry cannot drift.
  dices: Dices,
  vm: MonitorCog,
  vol: HardDrive,
  net: NetworkGlyph,
  camera: Camera,
  resize: Scaling,
  // NOTE: no `unplug` entry here. `Glyph` checks this Lucide map before falling
  // through to `SERVER_DETAIL_PATHS`, so a one-path Lucide `Unlink2` override would
  // make the correct 2-path `SERVER_DETAIL_PATHS.unplug` (the Detach/Disassociate
  // mark) unreachable. Omitted so the name resolves to that geometry.
  rebuild: RefreshCcwDot,
  az: MapPinHouse,
  actionlog: FileClock,
  voltype: CircleGauge,
  // Instance Suspend glyph: Lucide `moon` IS the Suspend mark. `clock` would
  // collide with the disabled-action transient-block hint that also reads
  // `clock`. The servers list reads this key too, so there is one Suspend mark.
  moon: Moon,
  // Instance Unlock action: canonical name `lock-open`, Lucide open padlock — the
  // counterpart of the `lock` above. NOT `FL_PATH.unlock`: the flavor list's open
  // padlock means PUBLIC VISIBILITY, a different concept that keeps its own entry.
  lockOpen: LockOpen,
  // Certificates. `hourglass` is registered for a signing request awaiting
  // signature (the `pending` row's Expires cell); `scroll` is the CSR document
  // mark, carried by the row's "Complete signing" action. Both match the
  // lucide-react `Hourglass`/`Scroll` geometry exactly, so the component is
  // imported rather than transcribed (same precedent as `moon`/`lockOpen` above).
  // Neither collides with an existing concept: `clock` already means a countdown
  // badge (expiring-soon), `lock` means transport encryption in general, and
  // `badge-check` (`CertificateIcon`) is the certificate mark itself.
  hourglass: Hourglass,
  scroll: Scroll,
  // Import certificate: Lucide `import` — a downward arrow into an open box,
  // distinct from `upload`'s arrow into a tray (import is not upload). It matches
  // the lucide-react `Import` geometry, so the component is imported rather than
  // transcribed (same precedent as `hourglass`/`scroll` above).
  import: Import,
  // Forward port: Lucide `move-right`, an arrow crossing a boundary — the public
  // side reaching the private one. Registered for the port-forwarding create
  // affordance only; the Port Forwardings section header stays glyphless, because
  // the Neutron-port mark (`NetGlyph name="ports"`) means a network port and would
  // then carry two concepts.
  moveRight: MoveRight,
} satisfies Record<string, LucideIcon>;

export type GlyphName = keyof typeof SERVER_DETAIL_PATHS | keyof typeof SERVER_DETAIL_LUCIDE;

export function Glyph({
  name,
  size = 16,
  strokeWidth = 1.7,
  className,
}: {
  name: GlyphName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const Lucide = (SERVER_DETAIL_LUCIDE as Record<string, LucideIcon>)[name];
  if (Lucide) {
    return (
      <Lucide
        size={size}
        strokeWidth={strokeWidth}
        className={className}
        aria-hidden="true"
        focusable="false"
      />
    );
  }
  const paths = SERVER_DETAIL_PATHS[name as keyof typeof SERVER_DETAIL_PATHS];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

// ---- Shared inline path-glyph wrapper ---------------------------------------
// The `<svg>` wrapper shared by the per-resource glyph maps: viewBox "0 0 24 24",
// size=16, sw=1.7, fill none / stroke currentColor / round caps+joins,
// aria-hidden. Each caller keeps its own local `PATH`/`d` string constants; only
// the wrapper lives here. Distinct from the name-keyed `Glyph` above.
/**
 * The one stroked-glyph renderer: a 24-viewBox `svg` carrying one path or
 * several, at the house stroke defaults.
 *
 * The per-resource names (`FlGlyph`, `FipGlyph`, `IGlyph`, `KpGlyph`, `SgGlyph`,
 * `SnapGlyph`) are aliases of this component. `d` takes a single string (one
 * `<path>`) or a list.
 */
export function PathGlyph({
  d,
  size = 16,
  sw = 1.7,
}: {
  d: string | readonly string[];
  size?: number;
  sw?: number;
}) {
  const paths = Array.isArray(d) ? d : [d as string];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}

// ---- Images detail ----------------------------------------------------------
// Image-detail glyphs the shared server-detail glyph set doesn't carry: the
// Properties section (braces), the Deactivation section + action (power), the
// Download action, the Protected STATE marker (fileLock/file), and the
// Protect/Unprotect ACTION pair (shieldKeyhole/shieldOff). The images-LIST row
// marker is unaffected and is still fileLock/file. Multi-element outline paths.
// The image entity disc is the shared ImageIcon (lucide Disc3) — reuse it directly.

const IMAGE_DETAIL_PATHS = {
  // Properties section (curly braces)
  braces: [
    "M7.5 3.75H6A2.25 2.25 0 0 0 3.75 6v1.5a1.5 1.5 0 0 1-1.5 1.5v0a1.5 1.5 0 0 1 1.5 1.5V18A2.25 2.25 0 0 0 6 20.25h1.5M16.5 3.75H18A2.25 2.25 0 0 1 20.25 6v1.5a1.5 1.5 0 0 0 1.5 1.5v0a1.5 1.5 0 0 0-1.5 1.5V18A2.25 2.25 0 0 1 18 20.25h-1.5",
  ],
  // Deactivation section + Deactivate / Reactivate action (power)
  power: ["M12 3v9", "M5.636 5.636a9 9 0 1 0 12.728 0"],
  // Download action (tray + down arrow)
  download: "M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3",
  // Unused: shield-check is reserved for Floating IP.
  shieldCheck: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", "m9 12 2 2 4-4"],
  // Protect ACTION — Lucide shield-keyhole.
  shieldKeyhole: [
    "M20 13c0 5-3.5 7.5-7.71 8.95a1 1 0 0 1-.61-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
    "M13.5 10.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z",
    "M12 12v3",
  ],
  // Unprotect ACTION — Lucide shield-off.
  shieldOff: [
    "m2 2 20 20",
    "M5 5a1 1 0 0 0-1 1v7c0 5 3.5 7.5 7.67 8.94a1 1 0 0 0 .67.01c2.35-.82 4.48-1.97 5.9-3.71",
    "M9.309 3.652A12.252 12.252 0 0 0 11.24 2.28a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1v7a9.784 9.784 0 0 1-.08 1.264",
  ],
  // Protected STATE marker — the preflight blocker's "Protection" section
  // (fileLock is unrelated to the Protect/Unprotect ACTION icons above). The
  // images-LIST row marker is a SEPARATE, independent `IMG_PATH.fileLock`/`file`
  // pair (above) — same geometry, deliberately not shared.
  fileLock: [
    "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
    "M14 2v4a2 2 0 0 0 2 2h4",
    "M9.5 14.5h5a.75.75 0 0 1 .75.75v3a.75.75 0 0 1-.75.75h-5a.75.75 0 0 1-.75-.75v-3a.75.75 0 0 1 .75-.75z",
    "M10.5 14.5v-1a1.5 1.5 0 0 1 3 0v1",
  ],
} as const;

export type ImgGlyphName = keyof typeof IMAGE_DETAIL_PATHS;

export function ImgGlyph({
  name,
  size = 16,
  strokeWidth = 1.7,
  className,
}: {
  name: ImgGlyphName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const d: string | readonly string[] = IMAGE_DETAIL_PATHS[name];
  const paths: readonly string[] = Array.isArray(d) ? d : [d];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {paths.map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}

// ---- Networks detail --------------------------------------------------------
// Network-detail glyphs that the shared server-detail glyph set does not carry
// (the accordion section icons for Subnets/Ports/DHCP-agents and the friendly
// device-owner / delete-blocker icons). Multi-element outline paths.

const NETWORK_DETAIL_PATHS = {
  // Subnets section + (stacked) layers
  layers: [
    "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.57 3.91a2 2 0 0 0 1.66 0l8.57-3.9a1 1 0 0 0 0-1.84z",
    "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12",
    "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17",
  ],
  // Ports section (ethernet) — one icon for the port/interface concept
  // system-wide, matching routers Interfaces + SG Associated ports.
  ports: [
    "m15 20 3-3h2a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2l3 3z",
    "M6 8v1",
    "M10 8v1",
    "M14 8v1",
    "M18 8v1",
  ],
  // Router interface (device-owner + blocker)
  router: [
    "M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z",
    "M6 18h.01",
    "M10 18h.01",
    "M15 10v4",
    "M17.84 7.17a4 4 0 0 0-5.66 0",
    "M20.66 4.34a8 8 0 0 0-11.31 0",
  ],
  // DHCP agents section + DHCP device-owner (rack server)
  server: [
    "M5 10H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-1",
    "M5 22h14a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2z",
    "M6 6h.01",
    "M6 18h.01",
  ],
  // Floating-IP device-owner — the single Floating IP concept glyph. Key is `fip`
  // so the concept name matches the mark; geometry comes from the one shared home.
  fip: SHIELD_CHECK_PATH,
} as const;

export type NetGlyphName = keyof typeof NETWORK_DETAIL_PATHS;

export function NetGlyph({
  name,
  size = 16,
  strokeWidth = 1.7,
  className,
}: {
  name: NetGlyphName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {NETWORK_DETAIL_PATHS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

// ---- Routers detail ---------------------------------------------------------
// Router-detail glyphs the shared server-detail glyph set doesn't carry (the
// router entity icon + the accordion section / action-bar icons). Multi-element
// outline paths.

const ROUTER_DETAIL_PATHS = {
  // Router entity (front panel + wifi arcs)
  router: [
    "M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z",
    "M6 18h.01",
    "M10 18h.01",
    "M15 10v4",
    "M17.84 7.17a4 4 0 0 0-5.66 0",
    "M20.66 4.34a8 8 0 0 0-11.31 0",
  ],
  // Interfaces section (stacked layers) — retained for the delete pre-flight.
  layers: [
    "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.57 3.91a2 2 0 0 0 1.66 0l8.57-3.9a1 1 0 0 0 0-1.84z",
    "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12",
    "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17",
  ],
  // Looping-route glyph — reserved for the router entity / routers empty-state
  // concept. The external gateway is `globe` alone; Floating IP has its own mark.
  route: [
    "M6 16a3 3 0 1 0 0 6a3 3 0 1 0 0-6z",
    "M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15",
    "M18 2a3 3 0 1 0 0 6a3 3 0 1 0 0-6z",
  ],
  // Static routes section + Add-static-route action (list tree)
  listTree: [
    "M21 12h-8",
    "M21 6H8",
    "M21 18h-8",
    "M3 6v4c0 1.1.9 2 2 2h3",
    "M3 10v6c0 1.1.9 2 2 2h3",
  ],
  // Interfaces section (ethernet port)
  ethernet: [
    "m15 20 3-3h2a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2l3 3z",
    "M6 8v1",
    "M10 8v1",
    "M14 8v1",
    "M18 8v1",
  ],
  // Connect-subnet action (network nodes)
  network: [
    "M17 16h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z",
    "M3 16h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z",
    "M10 2h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
    "M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3",
    "M12 12V8",
  ],
  // External-gateway section (public globe) — the external/gateway concept alone.
  // Reads the one shared globe geometry (GLOBE_PATH / GlobeIcon above) rather than
  // a second copy.
  globe: GLOBE_PATH,
  // Floating IPs section + delete-blocker/pre-flight rows — the single Floating
  // IP concept glyph, from the one shared home it shares with
  // NETWORK_DETAIL_PATHS.fip and PublicIpIcon.
  fip: SHIELD_CHECK_PATH,
} as const;

export type RouterGlyphName = keyof typeof ROUTER_DETAIL_PATHS;

export function RouterGlyph({
  name,
  size = 16,
  strokeWidth = 1.7,
  className,
}: {
  name: RouterGlyphName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {ROUTER_DETAIL_PATHS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

// ---- Security groups detail -------------------------------------------------
// Security-group-detail glyphs the shared server-detail glyph set doesn't carry
// (the Rules section lines, the ingress/egress arrows, the Associated-ports
// section + source-type icons). Multi-element outline paths. The SG entity
// shield is the shared FirewallIcon (lucide Shield); reuse it directly.
// `SecurityGroupGlyph`/`SecurityGroupGlyphName` (Security Group) are distinct
// from the server-group `SgGlyph` (Server Group) above.

const SECURITY_GROUP_DETAIL_PATHS = {
  // Rules section + Direction-segmented placeholder (three lines)
  lines: ["M3.75 5.25h16.5", "M3.75 12h16.5", "M3.75 18.75h16.5"],
  // Ingress arrow (down)
  down: ["M12 5v14", "m19 12-7 7-7-7"],
  // Egress arrow (up)
  up: ["M12 19V5", "m5 12 7-7 7 7"],
  // Associated-ports section (ethernet port)
  ethernet: ["m15 20 3-3h2a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2l3 3z", "M6 8v1", "M10 8v1", "M14 8v1", "M18 8v1"],
  // Source: instance — MonitorCog (the canonical VmIcon glyph)
  vm: ["M12 17v4", "M8 21h8", "m14.305 7.53.923-.382", "m15.228 4.852-.923-.383", "m16.852 3.228-.383-.924", "m16.852 8.772-.383.923", "m19.148 3.228.383-.924", "m19.53 9.696-.382-.924", "m20.772 4.852.924-.383", "m20.772 7.148.924.383", "M22 13v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7", "M15 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"],
  // Source: router (front panel + arcs)
  router: ["M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z", "M6 18h.01", "M10 18h.01", "M15 10v4", "M17.84 7.17a4 4 0 0 0-5.66 0", "M20.66 4.34a8 8 0 0 0-11.31 0"],
  // Source: load balancer (scales)
  lb: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z", "M7 21h10", "M12 3v18", "M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"],
  // Source: other / generic port (document with lines)
  port: ["M7 8h10", "M7 12h10", "M7 16h6", "M3 4h18a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"],
} as const;

export type SecurityGroupGlyphName = keyof typeof SECURITY_GROUP_DETAIL_PATHS;

export function SecurityGroupGlyph({
  name,
  size = 16,
  strokeWidth = 1.7,
  className,
}: {
  name: SecurityGroupGlyphName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {SECURITY_GROUP_DETAIL_PATHS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

// ---- Load balancer detail ---------------------------------------------------
// Tree-node glyphs for the load-balancer detail tree. `listener` covers
// TCP/UDP/SCTP listeners; `httpsListener` (globe+lock) covers
// HTTP/HTTPS/TERMINATED_HTTPS ones (`/HTTP/.test(protocol)`) — independent of
// whether TERMINATED_HTTPS itself is offered as a create option.
const LB_DETAIL_PATHS = {
  listener: [
    "M4.9 19.1C1 15.2 1 8.8 4.9 4.9",
    "M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5",
    "M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5",
    "M19.1 4.9C23 8.8 23 15.2 19.1 19.1",
    "M13 12a1 1 0 1 0-2 0 1 1 0 0 0 2 0z",
  ],
  httpsListener: [
    "M15.686 15A14.5 14.5 0 0 1 12 22a14.5 14.5 0 0 1 0-20 10 10 0 0 1 9.542 13",
    "M2 12h8.5",
    "M20 6V4a2 2 0 1 0-4 0v2",
    "M15 6h6a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z",
  ],
  pool: [
    "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.57 3.91a2 2 0 0 0 1.66 0l8.57-3.9a1 1 0 0 0 0-1.84z",
    "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12",
    "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17",
  ],
  // OVN provider glyph — the lightning bolt (lightweight/fast L4).
  zap: ["M13 2 3 14h9l-1 8 10-12h-9l1-6z"],
  member: [
    "M5 10H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-1",
    "M5 22h14a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2z",
    "M6 6h.01",
    "M6 18h.01",
  ],
  healthMonitor: ["M22 12h-4l-3 9L9 3l-3 9H2"],
  l7Policy: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z"],
  // The L7 rule row icon (three list/filter lines).
  rule: ["M3 6h18", "M7 12h10", "M10 18h4"],
  // The admin-state row-action glyph for an LB child node. Verbatim path from
  // SERVER_DETAIL_PATHS.power — one glyph per concept system-wide, not a second
  // drawing of the same icon.
  power: ["M12 3v9", "M5.636 5.636a9 9 0 1 0 12.728 0"],
  lock: [
    "M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75",
    "M4.5 10.5h15a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19.5V12a1.5 1.5 0 0 1 1.5-1.5z",
  ],
  failover: ["M23 4v6h-6", "M20.49 15a9 9 0 1 1-2.12-9.36L23 10"],
  // Stats section (traffic metrics) — a new concept, no cross-resource reuse
  // yet; lives here rather than the shared SERVER_DETAIL_PATHS registry.
  chart: ["M3 3v18h18", "m19 9-5 5-4-4-3 3"],
  // Expand/collapse chevron for the tree rows — chevron-right at rest
  // (collapsed), rotated 90deg clockwise by CSS when open. Same path as
  // `ChevronRightIcon`/`SG_PATH.chevR` elsewhere in this file — reused verbatim
  // rather than hand-typed.
  chevron: ["m9 18 6-6-6-6"],
  // Summary section (create flow) — clipboard-with-checkmark. Distinct from the
  // shared `grid` glyph that means "Overview" system-wide (every
  // `*DetailClient`'s Overview tab, incl. LoadBalancersDetailClient) — one glyph
  // per concept.
  summary: [
    "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2",
    "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
    "m9 14 2 2 4-4",
  ],
} as const;

export type LbGlyphName = keyof typeof LB_DETAIL_PATHS;

export function LbGlyph({
  name,
  size = 16,
  strokeWidth = 1.7,
  className,
}: {
  name: LbGlyphName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {LB_DETAIL_PATHS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}
