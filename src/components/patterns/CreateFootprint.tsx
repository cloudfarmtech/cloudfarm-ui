/**
 * CreateFootprint — the live resource readout in the `CreateShell` footer.
 *
 * One row of large value + small unit pairs answering "what will this form
 * actually provision?" while the user fills it in: nodes/vCPU/RAM on Kubernetes,
 * instances/vCPU/RAM/disk on Instances, the listener tree on Load Balancers.
 * It is passed to `CreateShell` through its `footprint` slot — the shell only
 * positions it.
 *
 * It is one shared component so every create screen draws the same
 * three-metric row in tokens.
 *
 * NO label row. The unit carries the meaning, so units must be self-describing
 * ("GB RAM", not "GB", when a disk figure sits beside it), and a value that
 * cannot be read without a caption does not belong in the footer. Adding a
 * second line here would also change the footer's height, which `CreateShell`
 * keeps fixed on purpose (see its `ctaReasonRegion` comment).
 */

import { formatCount } from "@/lib/format";

import styles from "./CreateFootprint.module.css";

export interface FootprintMetric {
  /** The figure shown large. Callers format it — the component never rounds. */
  value: string;
  /** The self-describing unit shown small beside it ("vCPU", "GB RAM", "nodes"). */
  unit: string;
}

/**
 * `countMetric(3, "node")` → `{ value: "3", unit: "nodes" }`.
 *
 * Pass `plural` for anything the trailing "s" gets wrong.
 */
export function countMetric(n: number, singular: string, plural = `${singular}s`): FootprintMetric {
  return { value: formatCount(n) ?? "0", unit: n === 1 ? singular : plural };
}

/** `gaugeMetric(12, "vCPU")` → a thousands-separated figure with a fixed unit. */
export function gaugeMetric(n: number, unit: string): FootprintMetric {
  return { value: formatCount(n) ?? "0", unit };
}

export function CreateFootprint({ metrics }: { metrics: FootprintMetric[] }) {
  return (
    <span className={styles.root}>
      {metrics.map((m, i) => (
        // The space between value and unit is a real text node, not a CSS
        // margin: a margin would give the textContent "3nodes", which is what a
        // screen reader reads out.
        // Keyed by position, not by unit: `countMetric` flips the unit between
        // singular and plural as the user types, which would remount the node.
        <span key={i} className={styles.footprintMetric}>
          <span className={styles.footprintValue}>{m.value}</span>{" "}
          <span className={styles.footprintUnit}>{m.unit}</span>
        </span>
      ))}
    </span>
  );
}
