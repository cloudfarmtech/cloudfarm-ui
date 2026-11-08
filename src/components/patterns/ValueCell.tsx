"use client";

// ValueCell — the per-data-type value presentation.
// One rendering per API data type, identical on every detail page AND inside a
// dialog: `ViewDialog` rows and `FormDialog`'s read-only groups render through
// the same family, so "a field on a page" and "a field in a dialog" cannot fork.
//
// Rules carried here, not by per-screen CSS:
//   1. Resource links are Sans 14 / 500 `--text-link` everywhere (`--fw-link`).
//   2. Project = name Sans 14 + id Mono 13 muted.
//   3. A boolean is never a status dot — plain `Enabled`/`Disabled` text only
//      (a dot is admitted only for values the backend changes on its own;
//      `StatusIndicator` owns the dot for those).
//   4. Mono values are Mono 13 everywhere; long values wrap, never shrink.
//   5. Counts of things are proportional Sans 14 (tabular); numeric service
//      parameters (MTU, revision, VLAN ID, port) are Mono 13.
//   6. An absent value is always <MissDash /> — muted, never heading-colored,
//      never blank, never "n/a".
//
import * as React from "react";

import Link from "next/link";

import { Glyph } from "@/components/icons";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { formatCount, formatDateTime, formatSize, type SizeUnit } from "@/lib/format";

import styles from "./ValueCell.module.css";

function isEmpty(v: unknown): boolean {
  return (
    v == null ||
    v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === "number" && !Number.isFinite(v))
  );
}

/** The ONE empty-value primitive. Always muted, never heading-colored.
 *  `dense` renders at the sub-table body-cell size (13, SubResourceTable card
 *  `.plain`) instead of the Overview value size (14) — same primitive, same
 *  role/title contract, the one size difference the two contexts need. */
export function MissDash({
  dense,
  title = "No value",
  label,
}: {
  dense?: boolean;
  /**
   * Why the value is absent, when the caller knows something more useful than
   * "no value" — a counter the store does not keep is NOT the same as a field
   * nobody filled in, and the difference decides whether a bucket reading "—"
   * is safe to delete.
   */
  title?: string;
  /**
   * Pass this when the dash CARRIES that meaning rather than merely marking an
   * empty cell, and the meaning exists nowhere else on the row.
   *
   * The default dash is decorative on purpose: its column header already says
   * what is missing, and announcing "No value" on all forty-odd of them would
   * be noise rather than access. But a dash that means "the store never
   * reported this, and it is NOT zero" is the only carrier of that fact, and
   * `docs/UI-CONVENTIONS.md` is explicit that a tooltip may supplement an
   * accessible name and never be the only way to reach the information. A
   * `title` on a `role="presentation"` span is exactly that — invisible to the
   * accessibility tree and out of reach of anyone not hovering a mouse.
   */
  label?: string;
} = {}) {
  const meaningful = label != null;
  return (
    <span
      // `img` rather than a bare `aria-label`, which is not reliably announced
      // on a generic span: this is a glyph standing for a fact.
      role={meaningful ? "img" : "presentation"}
      aria-label={meaningful ? label : undefined}
      title={title}
      className={cn(styles.text, styles.miss, dense && styles.missDense)}
    >
      —
    </span>
  );
}

export interface ValueTextProps {
  value?: React.ReactNode;
  children?: React.ReactNode;
  /** Tabular figures — on for anything numeric. */
  tabular?: boolean;
  /**
   * Keep a long value on ONE line, ellipsised at the end, instead of wrapping.
   * Opt-in per call — the default still wraps. `ValueMono`'s `clip` is
   * `"middle"` because an identifier's tail is what distinguishes it; a NAME
   * distinguishes itself at the front, so this one truncates at the end. The
   * full string stays in the tooltip either way.
   */
  clip?: "end";
  /** Append the copy affordance — for a value an operator retypes elsewhere. */
  copyable?: boolean;
  /** Accessible label for the copy button. Defaults to `Copy <value>`. */
  copyLabel?: string;
}

/** Plain / long text — Sans 14 / 400 / 1.5, heading ink. The default value type. */
export function ValueText({ value, children, tabular, clip, copyable, copyLabel }: ValueTextProps) {
  const content = children != null ? children : value;
  if (isEmpty(content)) return <MissDash />;
  const clipped = clip === "end" && (typeof content === "string" || typeof content === "number");
  const text = (
    <span
      className={cn(styles.text, tabular && styles.tabular, clipped && styles.textClip)}
      title={clipped ? String(content) : undefined}
    >
      {content}
    </span>
  );
  if (!copyable) return text;
  return (
    <span className={styles.copyRow}>
      {text}
      <CopyButton text={String(content)} label={copyLabel} />
    </span>
  );
}

/**
 * Counts — how many of a thing (interfaces, nodes, rules, listeners).
 * NOT for numeric service parameters (MTU, revision, VLAN ID, port): those are
 * technical values and render through `ValueMono`.
 */
export function ValueCount({ value }: { value?: number | string | null }) {
  const text = formatCount(value);
  if (text == null) return <MissDash />;
  return <ValueText value={text} tabular />;
}

/**
 * Copy affordance — muted, heading on hover, success on copied, ring on focus.
 * Exported so a cross-link that also needs the copy affordance (a MonoLink
 * value slot — e.g. a floating IP that is both a `/floating-ips` cross-link
 * and a copyable address) can compose it without re-declaring the button.
 */
export function CopyButton({
  text,
  label,
  onCopied,
}: {
  text: string;
  label?: string;
  /** Fires after a successful clipboard write, e.g. so a caller can also toast. */
  onCopied?: () => void;
}) {
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        onCopied?.();
      },
      () => {},
    );
  };
  const name = copied ? "Copied" : (label ?? `Copy ${text}`);
  return (
    <button
      type="button"
      onClick={copy}
      title={name}
      aria-label={name}
      className={cn(styles.copyBtn, copied && styles.copyBtnCopied)}
    >
      <Glyph name={copied ? "check" : "copy"} size={14} strokeWidth={1.8} />
    </button>
  );
}

/**
 * One-line middle truncation for an identifier — head clips with an ellipsis,
 * the last `tail` characters stay, so two long values that differ only at the
 * end are still told apart. Pure CSS (no measurement); the full value is
 * always in `title`.
 */
export function MidClip({ text, tail = 6 }: { text: string | number; tail?: number }) {
  const s = String(text);
  if (s.length <= tail + 4) return <span className={styles.midClipShort}>{s}</span>;
  let splitAt = s.length - tail;
  // A trailing space surviving in the DOM still collapses in CSS at the end of
  // `midClipHead`'s inline box, so a split that lands right after a word
  // ("Rebuild instance" at tail=8 → head "Rebuild ", tail "instance") painted
  // as "Rebuildinstance". Shift the boundary space onto the tail instead — its
  // box has no such edge-collapse — so it stays visible; `s` split this way is
  // still byte-identical when the two halves are put back together (the
  // accessible name, per DetailHeader's sibling comment, is computed from
  // exactly these children).
  if (s[splitAt - 1] === " ") splitAt -= 1;
  return (
    <span title={s} className={styles.midClip}>
      <span className={styles.midClipHead}>{s.slice(0, splitAt)}</span>
      <span className={styles.midClipTail}>{s.slice(splitAt)}</span>
    </span>
  );
}

export interface ValueMonoProps {
  value?: React.ReactNode;
  children?: React.ReactNode;
  /** Append the copy affordance. */
  copyable?: boolean;
  /** Accessible label for the copy button. Defaults to `Copy <value>`. */
  copyLabel?: string;
  /** Keep a long identifier on one line, truncated in the middle, instead of
   *  wrapping. Opt-in per row — the default (rule 4 above) still wraps. */
  clip?: "middle";
}

/**
 * Technical value — IDs, UUIDs, versions, enums, checksums, metadata values,
 * and numeric service parameters. Mono 13. No dense tier: long values
 * wrap, unless the row opts into `clip="middle"`.
 */
export function ValueMono({ value, children, copyable, copyLabel, clip }: ValueMonoProps) {
  const content = children != null ? children : value;
  if (isEmpty(content)) return <MissDash />;
  const mid = clip === "middle" && (typeof content === "string" || typeof content === "number");
  const text = mid ? (
    <span className={cn(styles.mono, styles.monoClip)}>
      <MidClip text={content as string | number} />
    </span>
  ) : (
    <span className={styles.mono}>{content}</span>
  );
  if (!copyable) return text;
  return (
    <span className={styles.copyRow}>
      {text}
      <CopyButton text={String(content)} label={copyLabel} />
    </span>
  );
}

/**
 * IP / MAC address — Mono 13 plus the copy affordance on EVERY screen.
 */
export function ValueAddress({
  value,
  copyable = true,
  copyLabel,
}: {
  value?: string | null;
  copyable?: boolean;
  copyLabel?: string;
}) {
  return (
    <ValueMono
      value={value}
      copyable={copyable}
      copyLabel={copyLabel ?? (value ? `Copy ${value}` : undefined)}
    />
  );
}

/** Storage / memory — binary math with binary labels. Never SI. */
export function ValueSize({ value, from = "B" }: { value?: number | string | null; from?: SizeUnit }) {
  const text = formatSize(value, from);
  if (text == null) return <MissDash />;
  return <ValueMono value={text} />;
}

/**
 * Timestamp — `05 Jun 2026, 12:34`, zero-padded, tabular figures.
 *
 * There is no date-only variant: a cell that drops the time of day cannot be
 * told from one recorded 23 hours later, so `"datetime"` is the only
 * timestamp type.
 */
export function ValueDateTime({ value }: { value?: string | null }) {
  if (isEmpty(value)) return <MissDash />;
  const iso = String(value);
  const text = formatDateTime(iso, "");
  if (!text || text === "—") return <MissDash />;
  return (
    <ValueText tabular>
      <time dateTime={iso}>{text}</time>
    </ValueText>
  );
}

export interface ValueBooleanProps {
  value?: boolean | string | null;
  /** Override the label pair. Only when the API concept genuinely isn't Enabled/Disabled. */
  labels?: { on: string; off: string };
}

/**
 * Boolean — plain Enabled/Disabled text, always. A status dot is admitted
 * only for values the backend changes on its own, so an operator-set boolean
 * is never a status dot, however state-like it reads. One vocabulary
 * (Enabled/Disabled text) replaces Up/Down chips, Yes/No text and on/off mono.
 */
export function ValueBoolean({ value, labels }: ValueBooleanProps) {
  if (value == null || value === "") return <MissDash />;
  const on = value === true || value === "true" || value === "UP" || value === "up";
  const set = labels ?? { on: "Enabled", off: "Disabled" };
  const label = on ? set.on : set.off;
  return <ValueText value={label} />;
}

/** Availability zone(s) — plain Sans 14 text, comma-separated. No badge. */
export function ValueAZ({ zones }: { zones?: string | string[] | null }) {
  const list = Array.isArray(zones) ? zones.filter((z) => !isEmpty(z)) : isEmpty(zones) ? [] : [zones as string];
  if (!list.length) return <MissDash />;
  return <ValueText value={list.join(", ")} />;
}

/** Project — name Sans 14 over id Mono 13 muted. */
export function ValueProject({ name, id }: { name?: string | null; id?: string | null }) {
  if (isEmpty(name) && isEmpty(id)) return <MissDash />;
  return (
    <span className={styles.project}>
      {!isEmpty(name) ? <span className={styles.text}>{name}</span> : null}
      {!isEmpty(id) ? <span className={cn(styles.mono, styles.projectId)}>{id}</span> : null}
    </span>
  );
}

export interface ValueLinkProps {
  href?: string;
  value?: React.ReactNode;
  children?: React.ReactNode;
  /**
   * The `Open <resource> <name>` phrase callers pass. It is not written to the
   * DOM as a native `title`: every caller's phrase restates the visible value,
   * so a browser tooltip would only repeat what the reader can already see —
   * and on hover alone, out of reach of the keyboard. A value slot WRAPS rather
   * than clipping, so there is nothing here for a truncation tooltip to reveal
   * either. Kept in the type so the intent stays legible at the call.
   */
  title?: string;
  /**
   * The link's full name, when its own children cannot supply it — the one case
   * being a MIDDLE-CLIPPED value (`MidClip`).
   *
   * `.midClip` is a flex container, so head and tail are separate line boxes,
   * and name-from-contents joins them with a space: "net-cluster-0001" split at
   * ten characters announces as "net-cluste r-0001", and no accessible-name
   * query finds the link by the name a reader sees. `DetailHeader` hit exactly
   * this and solved it exactly this way — naming the element outright, so the
   * announced name is independent of where the split lands. It is the same
   * string as the visible text, so it introduces no name/content mismatch.
   */
  fullName?: string;
}

/**
 * Cross-resource link in a value slot — Sans 14 / `--fw-link` / `--text-link`.
 * A value with no route renders as plain text, never a link-styled span with a
 * fake href — but a PRESENT value degrades to STRONG
 * heading text (`.linkUnrouted`), not the body-weight `.text` used for
 * ordinary prose: a resource identity that this session can't route to is
 * still a resource identity, not an absent value (muted `—` is reserved for
 * that). Mirrors the sub-table tier's `ResourceLink` no-href branch.
 */
export function ValueLink({ href, value, children, fullName }: ValueLinkProps) {
  const content = children != null ? children : value;
  if (isEmpty(content)) return <MissDash />;
  if (!href) return <span className={styles.linkUnrouted} aria-label={fullName}>{content}</span>;
  return (
    <Link className={`cf-resource-link ${styles.link}`} href={href} aria-label={fullName}>
      {content}
    </Link>
  );
}

/**
 * A value whose detail surface is a DIALOG, not a route — flavors and key pairs
 * have no per-id page in this UI, but they do have the shared View dialogs the
 * Flavors / Key Pairs lists open. Typography is `ValueLink`'s exactly (it
 * `composes` the same class), because the reader's question is the same one:
 * "this value leads somewhere". Only the element differs — a button, since it
 * opens something rather than navigating.
 */
export function ValueLinkButton({
  value,
  children,
  title,
  onClick,
}: {
  value?: string | null;
  children?: React.ReactNode;
  /**
   * Unlike `ValueLink`'s, this title is written to the DOM — because a caller
   * can use it to say something the content does NOT: the Flavor slot rides
   * the specs on it ("View m1.large — 4 vCPU · 8 GiB · 80 GiB"). Never pass a
   * bare `View <name>` here: a tooltip that only repeats the label the reader
   * is already looking at is redundant.
   */
  title?: string;
  onClick: () => void;
}) {
  const content = children != null ? children : value;
  if (isEmpty(content)) return <MissDash />;
  return (
    <button
      type="button"
      className={`cf-resource-link ${styles.linkButton}`}
      title={title}
      onClick={onClick}
    >
      {content}
    </button>
  );
}

/** Tag chips — the shared `Tag` (freeform resource tag), wrapped. Empty
 *  renders <MissDash />. Kept distinct from Badge so an arbitrary operator
 *  string is never read as a system classification. */
export function ValueTags({ tags }: { tags?: string[] | null }) {
  const list = Array.isArray(tags) ? tags.filter((t) => !isEmpty(t)) : [];
  if (!list.length) return <MissDash />;
  return (
    <span className={styles.tags}>
      {list.map((t) => (
        <Tag key={t}>{t}</Tag>
      ))}
    </span>
  );
}

/**
 * The data types a value slot can hold. `numeric` and `mono` are the same
 * rendering under two names, because a call site reads better saying which one
 * it means (`type="numeric"` for MTU, `type="mono"` for a disk format).
 */
export type ValueType =
  | "text"
  | "count"
  | "numeric"
  | "mono"
  | "id"
  | "ip"
  | "mac"
  | "size"
  | "datetime"
  | "boolean"
  | "az"
  | "project"
  | "link"
  | "tags";

export interface ValueCellProps {
  /** Which data type this field holds. */
  type?: ValueType;
  /** The raw value. Absent/empty renders <MissDash /> for every type. */
  value?: unknown;
  /** `size` only — the unit the API reports (Glance bytes, Cinder GiB). */
  from?: SizeUnit;
  /** `mono`/`id` — append the copy affordance (`id` and addresses default on). */
  copyable?: boolean;
  /** Accessible label for the copy button. Defaults to `Copy <value>`. */
  copyLabel?: string;
  /**
   * Keep a long value on one line instead of wrapping.
   * `"middle"` — `mono`/`id`: an identifier's tail is what distinguishes it.
   * `"end"` — `text`: a name distinguishes itself at the front.
   */
  clip?: "middle" | "end";
  /** `boolean` — override the label pair. */
  labels?: { on: string; off: string };
  /** `project` — the project's name; `value` carries the id. */
  name?: string | null;
  /** `link` — the route. */
  href?: string;
  /** `link` — the `Open …` title. */
  title?: string;
}

/**
 * Type-dispatching value cell: `<ValueCell type="ip" value="10.20.0.14" />`.
 * The named primitives above are the same renderings — use whichever reads
 * better at the call site.
 */
export function ValueCell({ type = "text", value, from, copyable, copyLabel, clip, labels, name, href, title }: ValueCellProps) {
  switch (type) {
    case "count":
      return <ValueCount value={value as number | string | null} />;
    case "numeric":
    case "mono":
      return (
        <ValueMono
          value={value as React.ReactNode}
          copyable={copyable}
          copyLabel={copyLabel}
          clip={clip === "middle" ? "middle" : undefined}
        />
      );
    case "id":
      return (
        <ValueMono
          value={value as React.ReactNode}
          copyable={copyable ?? true}
          copyLabel={copyLabel}
          clip={clip === "middle" ? "middle" : undefined}
        />
      );
    case "ip":
    case "mac":
      return <ValueAddress value={value as string | null} copyable={copyable} copyLabel={copyLabel} />;
    case "size":
      return <ValueSize value={value as number | string | null} from={from} />;
    case "datetime":
      return <ValueDateTime value={value as string | null} />;
    case "boolean":
      return <ValueBoolean value={value as boolean | string | null} labels={labels} />;
    case "az":
      return <ValueAZ zones={value as string | string[] | null} />;
    case "project":
      return <ValueProject name={name} id={value as string | null} />;
    case "link":
      return <ValueLink href={href} value={value as React.ReactNode} title={title} />;
    case "tags":
      return <ValueTags tags={value as string[] | null} />;
    default:
      return (
        <ValueText
          value={value as React.ReactNode}
          clip={clip === "end" ? "end" : undefined}
          copyable={copyable}
          copyLabel={copyLabel}
        />
      );
  }
}
