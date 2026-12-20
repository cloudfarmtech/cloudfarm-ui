import { type GlyphMark } from "./base";

// The external/gateway concept ALONE — the external network a floating IP is
// drawn from, and a router's external gateway. A 3-path mark (circle + equator +
// 15.3-ellipse longitude meridian) — transcribed rather than the lucide-react
// `Globe` component, whose outline draws a DIFFERENT 14.5-arc meridian. Single
// home: also read by ROUTER_DETAIL_PATHS.globe (resource-detail-glyphs.tsx), so the routers list/detail
// and floating-ips planes draw one geometry.
export const GLOBE_PATH = [
  "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0",
  "M2 12h20",
  "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z",
] as const;

// The Floating IP concept glyph (shield-check). Single home: the nav/list entity
// icon (`PublicIpIcon` in entities.tsx) and the two detail path sets both read it, so one concept keeps one
// geometry. Transcribed rather than lucide `ShieldCheck`, whose outline differs
// from this mark.
export const SHIELD_CHECK_PATH = [
  "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  "m9 12 2 2 4-4",
] as const;

// Backup entity glyph — Lucide `archive` verbatim. The lid is a `<rect rx="1">`,
// not a path, so the box keeps its rounded lid. This is the one geometry home:
// `BK_PATH.archive` (action-glyphs.tsx) reads it, so the nav item, the list H1, the Create
// button, the empty state and the FULL chip can never drift apart.
export const BACKUP_ARCHIVE_PATH: readonly GlyphMark[] = [
  { t: "rect", a: { width: 20, height: 5, x: 2, y: 3, rx: 1 } },
  "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8",
  "M10 12h4",
];
