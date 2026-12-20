import {
  Archive,
  Camera,
  Disc3,
  type LucideIcon,
} from "lucide-react";
import { renderMark, PathGlyph, type GlyphMark } from "./base";
import { BACKUP_ARCHIVE_PATH } from "./paths";

// ---- Backups ----------------------------------------------------------------
// Inline action / affordance glyphs for the volume-backups dialogs + row menu +
// the Full/Incremental chip. The entity glyph (BackupIcon = BACKUP_ARCHIVE_PATH,
// Lucide `archive`) lives in entities.tsx and is reused for the header + sidebar;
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
  // BACKUP_ARCHIVE_PATH (paths.ts) rather than re-typing it, so the entity icon and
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
// dialog. The flavor entity glyph (FlavorIcon) lives in entities.tsx and is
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
// (globe, public IP) live in entities.tsx; these are the small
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
  // the Floating IP concept (SHIELD_CHECK_PATH in paths.ts). Protect = file-lock,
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
// glyph (KeyPairIcon) lives in entities.tsx; these are the small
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
// The entity glyph (ServerGroupIcon) lives in entities.tsx and is reused for
// the header + empty state; these are the small marks the screen needs:
//   converge / diverge — the 2-axis policy-badge chevrons (pack vs spread)
//   cpu               — a member instance row + the empty-members state
//   chevR             — the member row's open-instance chevron
//   eye / trash       — row actions + delete confirm
//   info / alert      — dialog hint + danger marks
// NOTE: exported as `SgGlyph` (Sg = Server Group) — distinct from the detail-page
// `SecurityGroupGlyph` (Sg = Security Group) in resource-detail-glyphs.tsx.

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
// entity glyph (SnapshotIcon = Camera) lives in entities.tsx and is reused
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
// bootable) draw marks the icon set also carries under other names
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
