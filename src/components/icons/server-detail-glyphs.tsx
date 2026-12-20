import {
  Camera,
  CircleGauge,
  FileClock,
  HardDrive,
  Hourglass,
  Import,
  LockOpen,
  MapPinHouse,
  MonitorCog,
  Moon,
  MoveRight,
  Dices,
  Network as NetworkGlyph,
  RefreshCcwDot,
  Scaling,
  Scroll,
  type LucideIcon,
} from "lucide-react";
import { BK_PATH, KP_PATH } from "./action-glyphs";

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
  // (SHIELD_CHECK_PATH in paths.ts, PublicIpIcon). Path is the exact Lucide `Shield`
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
