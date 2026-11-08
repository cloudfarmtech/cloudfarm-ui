const DASH = "—";

/**
 * Several OpenStack services (Cinder, Nova) return `created_at`/`updated_at`
 * as NAIVE ISO-8601 — UTC with no trailing `Z` / offset — while others
 * (Neutron) always carry `Z`. `new Date(naive)` parses a naive string as
 * browser-LOCAL time, so the raw UTC digits get displayed unconverted (e.g. a
 * 10:10 CEST volume renders "08:10"), while a `Z`-suffixed sibling resource
 * correctly converts to local and shows "10:10" — the same instant, two
 * different clocks. Normalize by appending `Z` whenever the string carries no
 * zone marker, so every timestamp is parsed as UTC and then rendered in the
 * browser's local zone — one policy, everywhere. Strings that already carry a
 * zone (`Z` or `±HH:MM`) parse as-is.
 */
const HAS_TZ = /([zZ])|([+-]\d{2}:?\d{2})$/;
// A date-time has a `T` separating the date and time parts. A bare
// "YYYY-MM-DD" (no `T`) is already spec-defined as UTC midnight — appending
// `Z` to it would produce a non-standard "YYYY-MM-DDZ" string with
// unspecified parsing behaviour, so only naive *datetimes* get normalized.
const HAS_TIME = /T/;

// Exported so other in-app formatters that need their own output shape
// (e.g. `formatBackupDateTime`'s space-joined "date time" string) can still
// share the one naive-timestamp normalization instead of re-deriving it.
export function toUtcDate(iso: string): Date {
  const trimmed = iso.trim();
  const needsUtc = HAS_TIME.test(trimmed) && !HAS_TZ.test(trimmed);
  return new Date(needsUtc ? `${trimmed}Z` : trimmed);
}

/**
 * "05 Jun 2026" (en-GB, 2-digit day) — a date in PROSE, where a clock time
 * would read as noise: "Expires 05 Jun 2026" in a picker option, and nothing
 * else. Every timestamp a screen presents AS DATA — created, updated,
 * expiration, a table's Created column — goes through `formatDateTime`, so
 * that no surface shows a day without the time of day.
 */
export function formatDate(iso?: string | null, empty: string = DASH): string {
  if (!iso) return empty;
  const d = toUtcDate(iso);
  if (Number.isNaN(d.getTime())) return empty;
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

/** "05 Jun 2026, 12:34" (en-GB). Returns `empty` for missing/bad input. */
export function formatDateTime(iso?: string | null, empty: string = DASH): string {
  if (!iso) return empty;
  const d = toUtcDate(iso);
  if (Number.isNaN(d.getTime())) return empty;
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Abbreviated UUID for the dense ID column: strip dashes, take the first 8 hex
// chars, render them UNBROKEN (e.g. 0a1b2c3d-4e5f-… → 0a1b2c3d). The full UUID
// stays the copied value + cell title, so the affordance remains honest.
//
// No `xxxx-xxxx` hyphen is inserted: a UUID's own dashes fall at 8/4/4/4, so a
// dash after the fourth character would cut the abbreviation where the real
// value does not, and a reader matching the short form against a full id would
// have to mentally delete a separator that is not in the id.
// `_lib/port-model.ts`'s `portDisplayName` spells the short form the same way.
export function shortId(id: string): string {
  const hex = id.replace(/-/g, "").slice(0, 8);
  if (hex.length < 8) return id;
  return hex;
}

// Exported so a formatter that must NOT go through `toUtcDate` (whose forced
// UTC interpretation is wrong for a value that is already a local wall clock —
// see `date-picker.tsx`'s trigger label) can still spell a month/day identically
// to every date column in the console, rather than re-deriving its own list.
export const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

// There is no list-specific date formatter: a list's Created / Updated column
// uses `formatDateTime`, like the detail page one click away, so the two show
// the same value and snapshots taken on the same day stay distinguishable.
// Sorting is unaffected, since each column sorts on the raw ISO string.

/**
 * The ONE size formatter — binary math with BINARY labels (KiB/MiB/GiB/TiB).
 * There is no SI (kB/MB/GB) rendering anywhere in the console, no
 * binary-math-with-SI-labels, no `GB / MB` labels on GiB/MiB data and no raw
 * `100 GiB` string templates.
 *
 * `from` is the unit the API reports — Glance returns bytes, Cinder returns
 * GiB, Nova's flavor RAM is MiB. One decimal below 100, whole numbers above.
 * Returns `null` for an unusable input so the caller renders `<MissDash />`,
 * never a blank cell and never "n/a".
 */
export type SizeUnit = "B" | "KiB" | "MiB" | "GiB" | "TiB" | "PiB";

const SIZE_UNITS: SizeUnit[] = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

export function formatSize(value?: number | string | null, from: SizeUnit = "B"): string | null {
  if (value == null || value === "") return null;
  const n0 = Number(value);
  if (!Number.isFinite(n0) || n0 < 0) return null;
  let n = n0;
  let i = Math.max(0, SIZE_UNITS.indexOf(from));
  while (n >= 1024 && i < SIZE_UNITS.length - 1) {
    n /= 1024;
    i += 1;
  }
  const rounded = n >= 100 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${rounded} ${SIZE_UNITS[i]}`;
}

/** Integer count with thousands separators — `1240` → "1,240". */
export function formatCount(value?: number | string | null): string | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString("en-US");
}

