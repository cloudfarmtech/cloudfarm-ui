"use client";

/**
 * bucket-cells.tsx — the cell renderers for the bucket list (`/buckets`).
 */

import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import { MissDash } from "@/components/patterns/ValueCell";

import { formatCount, formatSize } from "@/lib/format";

import styles from "./bucket-cells.module.css";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/** The em-dash every list uses for a value that is absent or unknown. */
const DASH = "—";

/**
 * What a System row can and cannot do. The object browser lets the user read and
 * download a System bucket's contents, so the sentence states the whole model, not
 * just the prohibition.
 */
export const SYSTEM_REASON =
  "OpenStack services manage this bucket. You can browse and download its contents, but you can’t change them.";

/**
 * Bucket name, plus the Managed marker when a platform service owns it.
 *
 * A link to the object browser at `/buckets/[name]`.
 */
export function BucketNameCell({ name, system }: { name: string; system: boolean }) {
  return (
    <span className={styles.nameRow}>
      <ResourceNameLink
        href={`/buckets/${encodeURIComponent(name)}`}
        name={name}
        className={`cf-resource-link ${styles.name}`}
        onClick={(e) => e.stopPropagation()}
      />
      {system ? <SystemMarker /> : null}
    </span>
  );
}

/**
 * Marks a bucket a CloudFarm service owns and writes to (volume backups,
 * database backups, database logs).
 *
 * The shared ATTRIBUTE-MARKER tier, not a `Badge` — Badge is the chip tier,
 * and this is the same marker `security-groups-list` puts beside `default`: a
 * binary fact qualifying whose the record is.
 */
function SystemMarker() {
  return <AttributeMarker label="System" reason={SYSTEM_REASON} />;
}

/**
 * Why a counter cell has THREE states, not two.
 *
 * S3’s `ListBuckets` returns only a name and a creation date, so the two
 * numeric columns are filled by a per-bucket `HeadBucket` that lands after the
 * row does. That makes "not here yet" a real, visible state — distinct from
 * "the store never reported it", and both distinct from a genuine zero.
 *
 * Collapsing any pair of them is the failure this guards: a bucket rendered
 * "0 objects" that actually holds hundreds of backups reads as safe to delete.
 * A skeleton says wait, a dash says unknown, and `0` is only ever a number the
 * store actually computed.
 */
const UNKNOWN_TITLE = "The object store hasn’t reported this. It isn’t zero.";
/**
 * The dash's accessible NAME, deliberately short, with `UNKNOWN_TITLE` riding
 * along as its description. Naming it with the full sentence would make a
 * screen reader read that sentence twice — once as the name, once as the
 * description a `title` becomes when a name is already present.
 */
const UNKNOWN_LABEL = "Unknown";

function PendingMetric() {
  // A bar in the CELL, not a skeleton row: the name and the date beside it are
  // real data and must keep reading as real.
  return (
    <InlineSkeleton
      title="Still counting…"
      className="ml-auto h-[12px] w-[46px] rounded-[var(--radius-sm)]"
    />
  );
}

/**
 * Object count. `pending` while its `HeadBucket` is in flight, an em-dash when
 * the store reported nothing, the number otherwise.
 */
export function ObjectCountCell({ value, pending }: { value: number | null; pending?: boolean }) {
  if (pending) return <PendingMetric />;
  if (value == null) return <MissDash title={UNKNOWN_TITLE} label={UNKNOWN_LABEL} />;
  return <span className={styles.metric}>{formatCount(value) ?? DASH}</span>;
}

/** Bytes stored, on the shared size scale. Same three states as the count. */
export function BucketSizeCell({ value, pending }: { value: number | null; pending?: boolean }) {
  if (pending) return <PendingMetric />;
  if (value == null) return <MissDash title={UNKNOWN_TITLE} label={UNKNOWN_LABEL} />;
  return <span className={styles.metric}>{formatSize(value, "B") ?? DASH}</span>;
}
