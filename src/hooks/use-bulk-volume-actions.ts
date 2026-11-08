"use client";

/**
 * use-bulk-volume-actions.ts — the fan-out runner behind the `/volumes`
 * list selection bar (Detach · Change bootable · Delete).
 *
 * Cinder has NO batch endpoint, so a "bulk" action is a client-side fan-out —
 * one request per volume — with PARTIAL SUCCESS as a first-class outcome. Writes
 * go DIRECT to the OpenStack services (Cinder for delete/bootable, NOVA for
 * detach) via the proxy + X-Auth-Token, never skyline `/extension/*`.
 *
 * Eligibility uses the SAME pure predicate the UI uses (`eligible()` /
 * `reason()` from volume-actions.tsx), so an in-use/transitioning volume is
 * SKIPPED (not an API call, not a "failure"). On any successful 202/200 the
 * `["volumes","list"]` query is invalidated so the list refetches and the
 * transition-poll engages while rows settle.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as cinder from "@/lib/openstack/cinder";
import * as nova from "@/lib/openstack/nova";
import {
  type VolumeActionKey,
  type VolumeFacts,
  eligible,
  isProgress,
  reason,
} from "@/app/[type]/_components/volume-actions";
import type { VolumeRow } from "@/app/[type]/_components/volume-config";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

/** Mirrors the component's result row shape (VolumeListClient.ActionResult). */
export interface VolumeActionResult {
  id: string;
  name: string;
  outcome: "done" | "skipped" | "failed";
  detail: string;
}

export interface BulkVolumeOpts {
  /** Delete cascade (?cascade=true) — also removes dependent snapshots. */
  cascade?: boolean;
}

export function factsOf(r: VolumeRow): VolumeFacts {
  return {
    name: r.name,
    size: r.size,
    status: r.status,
    attached: r.attachments.length > 0,
    bootable: r.bootable,
    hasSnapshots: !!r.hasSnapshots,
    attachments: r.attachments,
  };
}

export function skipReason(key: VolumeActionKey, r: VolumeRow): string {
  if (isProgress(r.status)) return "operation in progress";
  return reason(key, factsOf(r));
}

export function doneDetail(
  key: VolumeActionKey,
  r: VolumeRow,
  opts?: BulkVolumeOpts,
): string {
  switch (key) {
    case "bootable":
      return r.bootable ? "bootable cleared (200)" : "marked bootable (200)";
    case "delete":
      return opts?.cascade
        ? "delete + cascade snapshots (202)"
        : "delete requested (202)";
    case "detach":
      return "detach requested (202)";
    default:
      return "requested (202)";
  }
}

export function failedDetail(err: unknown): string {
  if (err instanceof ApiError) {
    const msg = (err.message ?? "").trim();
    return `failed — ${err.status}${msg ? " " + msg : ""}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `failed — ${msg || "request failed"}`;
}

async function callFor(
  key: VolumeActionKey,
  r: VolumeRow,
  opts?: BulkVolumeOpts,
): Promise<void> {
  switch (key) {
    case "delete":
      await cinder.deleteVolume(r.id, !!opts?.cascade);
      return;
    case "bootable":
      await cinder.setBootable(r.id, !r.bootable);
      return;
    case "detach": {
      // Detach every attachment on the volume; any single detach rejecting
      // fails the whole row.
      const targets = r.attachments.map((a) => a.server_id).filter(Boolean);
      if (targets.length === 0) throw new Error("not attached");
      for (const serverId of targets) {
        await nova.detachVolume(serverId, r.id);
      }
      return;
    }
    default:
      throw new Error("no live bulk action for this key");
  }
}

export async function runOne(
  key: VolumeActionKey,
  r: VolumeRow,
  opts?: BulkVolumeOpts,
): Promise<VolumeActionResult> {
  if (!eligible(key, factsOf(r))) {
    return {
      id: r.id,
      name: r.name,
      outcome: "skipped",
      detail: "skipped — " + skipReason(key, r),
    };
  }
  try {
    await callFor(key, r, opts);
    return { id: r.id, name: r.name, outcome: "done", detail: doneDetail(key, r, opts) };
  } catch (err) {
    return { id: r.id, name: r.name, outcome: "failed", detail: failedDetail(err) };
  }
}

async function fanOut(
  key: VolumeActionKey,
  targets: VolumeRow[],
  opts?: BulkVolumeOpts,
): Promise<VolumeActionResult[]> {
  return runPool(targets, (r) => runOne(key, r, opts));
}

export type BulkVolumeRunner = (
  key: VolumeActionKey,
  targets: VolumeRow[],
  opts?: BulkVolumeOpts,
) => Promise<VolumeActionResult[]>;

/**
 * Returns the fan-out runner the list selection bar consumes. On any `done`
 * result it invalidates the `["volumes","list"]` query so the list refetches and
 * the auto-refresh / transition-poll engages while rows settle.
 */
export function useBulkVolumeActions(): BulkVolumeRunner {
  const queryClient = useQueryClient();
  return useCallback<BulkVolumeRunner>(
    async (key, targets, opts) => {
      const results = await fanOut(key, targets, opts);
      if (results.some((r) => r.outcome === "done")) {
        void queryClient.invalidateQueries({ queryKey: qk.volumes.lists });
      }
      return results;
    },
    [queryClient],
  );
}
