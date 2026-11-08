"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

import { ChevronRightIcon } from "@/components/icons";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import { Panel } from "./Panel";
import {
  RESOURCE_ROW_GROUPS,
  rowHref,
  rowLabel,
  type ResourceRowSpec,
} from "./resource-rows";
import styles from "./overview.module.css";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySpec = ResourceRowSpec<any>;

/** What a settled row reports upward: its count, or that its read failed. */
type RowResult = number | "error";

const ALL_SPECS: AnySpec[] = RESOURCE_ROW_GROUPS.flat();

interface ResourceRowProps {
  spec: AnySpec;
  /** False while the panel shows its empty state — the query still runs. */
  visible: boolean;
  onSettled: (type: string, result: RowResult) => void;
}

/**
 * One resource row. It owns its own read entirely: CONTRIBUTING.md, "Required
 * states", requires independently queried sections to own their loading, error
 * and retry state, and eighteen independent queries means eighteen independent
 * failures. A row
 * whose list read failed degrades to its name alone — it never escalates into
 * a panel-level error card that would blank the seventeen rows that did load.
 */
function ResourceRow({ spec, visible, onSettled }: ResourceRowProps) {
  const { rows, isLoading, isError } = spec.useList();
  const settled = !isLoading;
  const count = rows.length;

  useEffect(() => {
    if (settled) onSettled(spec.type, isError ? "error" : count);
  }, [settled, isError, count, onSettled, spec.type]);

  if (!visible) return null;

  const Icon = spec.icon;

  return (
    <Link href={rowHref(spec)} className={styles.resRow}>
      <span className={styles.resIco}>
        <Icon size={20} strokeWidth={1.5} />
      </span>
      <span className={styles.resCol}>
        <span className={styles.resName}>
          {!settled ? (
            <InlineSkeleton className={styles.skLine1} />
          ) : isError ? (
            // Name alone: the row still says WHICH resource failed and still
            // links to its list, where the reader gets the real error and a
            // retry. A count would be a lie and a skeleton would imply the
            // read is still coming.
            spec.many
          ) : (
            rowLabel(spec, count)
          )}
        </span>
        {/* The ONLY secondary line a row carries. Every row is otherwise just
            its count and its name — no per-type breakdown of what is running,
            attached or healthy. */}
        {isError && <span className={styles.resMeta}>Couldn’t load</span>}
      </span>
      <span className={styles.chev}>
        <ChevronRightIcon size={18} strokeWidth={2} />
      </span>
    </Link>
  );
}

/**
 * Resources — every project resource type the console can show, in the
 * sidebar's own order, each row linking to its list.
 *
 * Groups load IN SEQUENCE, not all at once: Compute
 * settles before Storage starts, and so on. Eighteen simultaneous list reads
 * on the post-login page is a burst the backend does not need to absorb, and
 * the reads are the real list queries, so each one also warms the cache for
 * the page it links to.
 *
 * The panel body is a FIXED height that scrolls (`--overview-resources-h`),
 * identical in every state, so the column below never jumps as groups land.
 */
export function ResourcesPanel() {
  const [results, setResults] = useState<Record<string, RowResult>>({});

  const onSettled = useCallback((type: string, result: RowResult) => {
    setResults((prev) =>
      prev[type] === result ? prev : { ...prev, [type]: result },
    );
  }, []);

  // A group may start once every row of every earlier group has settled.
  let openGroups = 1;
  for (const group of RESOURCE_ROW_GROUPS) {
    if (!group.every((s) => s.type in results)) break;
    openGroups += 1;
  }
  const mounted = RESOURCE_ROW_GROUPS.slice(0, openGroups).flat();

  const allSettled = ALL_SPECS.every((s) => s.type in results);
  // Empty only once EVERYTHING has answered: under staged loading a project
  // cannot be called empty while a group has not been read yet.
  const isEmpty =
    allSettled && ALL_SPECS.every((s) => results[s.type] === 0);

  // This panel is ALWAYS in the ready state, and both its loading and empty
  // presentations live inside the body below. That is not a shortcut — it is
  // required: `Panel` renders `children` only when ready, so handing it a
  // loading state would unmount the very rows whose queries have to resolve
  // for the panel to leave that state, and handing it an empty state would
  // unmount the rows that must stay live to notice a project's first instance.
  // Each row renders its own skeleton until it settles.
  return (
    <Panel title="Resources" state="ready">
      <div
        className={`${styles.resList} ${isEmpty ? styles.resListEmpty : ""}`}
      >
        {isEmpty && (
          <p className={styles.stateText}>
            No resources yet.{" "}
            <Link href="/servers/new" className={styles.link}>
              Create instance
            </Link>
          </p>
        )}
        {mounted.map((spec) => (
          <ResourceRow
            key={spec.type}
            spec={spec}
            visible={!isEmpty}
            onSettled={onSettled}
          />
        ))}
      </div>
    </Panel>
  );
}
