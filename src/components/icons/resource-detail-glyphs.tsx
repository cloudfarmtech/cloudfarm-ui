import { SHIELD_CHECK_PATH, GLOBE_PATH } from "./paths";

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
  // (fileLock is unrelated to the Protect/Unprotect ACTION icons `shieldKeyhole`
  // and `shieldOff` above). The images-LIST row marker is a SEPARATE, independent
  // `IMG_PATH.fileLock`/`file` pair (action-glyphs.tsx) — same geometry,
  // deliberately not shared.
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
  // Reads the one shared globe geometry (GLOBE_PATH in paths.ts / GlobeIcon in entities.tsx) rather than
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
// from the server-group `SgGlyph` (Server Group) in action-glyphs.tsx.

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
  // `ChevronRightIcon` (chrome.tsx) and `SG_PATH.chevR` (action-glyphs.tsx) — reused verbatim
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
