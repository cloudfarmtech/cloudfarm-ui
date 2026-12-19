// Pure validators and target selection for the k8s cluster DETAIL-page action
// dialogs (resize node group, resize control plane, add node group). Distinct
// from the create-form validator (`k8s-create-validate.ts`) — the thresholds and
// copy differ. The node group name rule is reused from the create flow.
//
// Resize's node-count field binds its bounds to the SELECTED node group's own
// `min_node_count`/`max_node_count`, not a static floor — Magnum enforces the
// group's own bounds synchronously and rejects an out-of-range request with
// HTTP 400 `NGResizeOutBounds` (upstream source; not observed), and groups
// differ (e.g. `default-worker` 3–6, `gpu-pool` 0+). See `nodeCountRangeText` /
// `nodeCountHint` / `validateNodeCountInRange` below. Add-node-group's own count
// field is OUT of that scope and keeps a static `min: 1`
// ("Node count must be at least 1.", `validateAddNodegroup` below).

import { isValidClusterName } from "@/app/[type]/new/_lib/k8s-create-validate";
import { integerError } from "@/lib/validation/field-rules";
import { K8S_MIN_VCPUS, isK8sEligibleFlavor } from "@/app/[type]/new/_lib/k8s-flavors";

const NODE_COUNT_MIN = "Node count must be at least 1.";
const CP_SIZE = "Control plane size must be 1 or 3 nodes";
const NAME_REQUIRED = "A node group name is required.";
const NAME_INVALID = "Use lowercase letters, digits and hyphens; start with a letter (max 30)";
const MIN_AT_LEAST_1 = "Minimum nodes must be at least 1";
const MAX_LT_MIN = "Maximum must be greater than or equal to minimum.";
const COUNT_OUT_OF_RANGE = "Desired count must be between the minimum and maximum";
const FLAVOR_TOO_SMALL = `Kubernetes needs a flavor with at least ${K8S_MIN_VCPUS} vCPUs.`;

/** "N or more nodes" (a `null` max is a real, unbounded ceiling — not a
 *  missing value) | "N–M nodes" (bounded). The shared range phrasing for both
 *  the helper line and the out-of-range error. */
export function nodeCountRangeText(min: number, max: number | null): string {
  return max == null ? `${min} or more nodes` : `${min}–${max} nodes`;
}

/** The Resize count field's helper line, bound to the SELECTED node group:
 *  "Allowed range for gpu-pool: 0 or more nodes. It has 2 now."
 *  `current` is the group's own node-count FACT, not the field's live typed
 *  value — the caller must not re-derive this from the in-progress input. */
export function nodeCountHint(groupName: string, min: number, max: number | null, current: number): string {
  return `Allowed range for ${groupName}: ${nodeCountRangeText(min, max)}. It has ${current} now.`;
}

/** Resize count field validator, bound to the SELECTED node group's own
 *  bounds. Empty input reads "Enter a node count."; anything that is not a
 *  whole number (`abc`, `3abc`, `1.5`) reads the shared whole-number rule; out
 *  of range names the group and its range ("gpu-pool accepts 0 or more
 *  nodes."). The caller must show this error IN PLACE of `nodeCountHint`'s
 *  helper line, never both. */
export function validateNodeCountInRange(
  raw: string,
  groupName: string,
  min: number,
  max: number | null,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "Enter a node count.";
  const wholeError = integerError(raw, "Node count");
  if (wholeError) return wholeError;
  const n = Number(trimmed);
  if (n < min || (max != null && n > max)) return `${groupName} accepts ${nodeCountRangeText(min, max)}.`;
  return null;
}

/** The Resize node-group picker's per-option label: the plain name when the
 *  group is Ready, else the name suffixed with its state
 *  ("gpu-pool — Failed") — so a non-Ready group is never picked blind. Every
 *  option stays selectable regardless of state (shrinking a failed group is a
 *  recovery path — see `workerResizeTargets` below). */
export function ngOptionLabel(name: string, statusLabel: string): string {
  return statusLabel === "Ready" ? name : `${name} — ${statusLabel}`;
}

/** The node-group facts the header Resize picker needs. Structural on purpose:
 *  `_lib` stays free of a dependency on the `_components` view model. */
export interface ResizeTargetNodegroup {
  name: string;
  role: string;
  status: string;
  isDefault: boolean;
}

export interface WorkerResizeTargets<T> {
  /** Worker groups, in row order — the picker's options. Masters are excluded:
   *  they resize through the control-plane dialog, which constrains size to
   *  1 or 3 (`validateControlPlaneSize`). */
  groups: T[];
  /** Pre-selection: the default worker group, else the first worker group,
   *  else null when the cluster exposes no worker group at all. Keeps the
   *  header Resize a single click for the common one-worker-group cluster. */
  selected: T | null;
}

/** Split node-group rows into the header Resize picker's options and its
 *  initial selection: the `nodegroup` select lists the worker groups and
 *  starts on the default worker group.
 *
 *  A `*_FAILED` or `*_IN_PROGRESS` group stays offered on purpose: Magnum
 *  checks node-group status on resize at neither the API nor the conductor
 *  layer (upstream source; not observed), and shrinking a failed group is
 *  exactly how an operator recovers one — the same reasoning that keeps row
 *  Delete ungated (`K8sDetailClient.tsx`). Only a group already being deleted
 *  drops out; it is going away regardless. */
export function workerResizeTargets<T extends ResizeTargetNodegroup>(
  rows: readonly T[],
): WorkerResizeTargets<T> {
  const groups = rows.filter((r) => r.role !== "master" && r.status !== "DELETE_IN_PROGRESS");
  return { groups, selected: groups.find((r) => r.isDefault) ?? groups[0] ?? null };
}

/**
 * The lowest node count Resize may OFFER for a group, given the group's own
 * advertised `min_node_count`.
 *
 * Magnum can report `min_node_count: 0` for a worker group, and the field's
 * bounds bind to that value — so the dialog would advertise "0 or more nodes"
 * and leave Resize enabled on 0. That request cannot succeed: `magnum.ts` pins
 * `container-infra 1.9` and resizing a nodegroup to zero requires 1.10+, so
 * Magnum answers 400 "Resizing a nodegroup to zero is not supported in the
 * provided microversion." The UI therefore never offers a floor below 1.
 *
 * This clamps only the OFFER. If the pinned microversion is ever raised to 1.10+
 * this becomes the thing to revisit — resize-to-zero is a legitimate operation
 * on a driver that supports it, and the group's own bound would then be honest.
 */
export function resizeFloor(min: number | null | undefined): number {
  return Math.max(1, min ?? 1);
}

/** Control-plane size — masters ∈ {1,3} (driver `validate_master_resize`). */
export function validateControlPlaneSize(size: number): string | null {
  return size === 1 || size === 3 ? null : CP_SIZE;
}

export interface AddNodegroupInput {
  name: string;
  /** The selected flavor, when one is selectable at all (the picker is empty on
   *  a project with no eligible flavor, and the node group then inherits the
   *  cluster's). Only `vcpus` is judged — see `k8s-flavors.ts` rule 1. */
  flavor?: { vcpus: number };
  nodeCount: number;
  autoscale: boolean;
  minNodes: number;
  maxNodes: number;
}

export interface AddNodegroupResult {
  ok: boolean;
  name?: string;
  flavor?: string;
  nodeCount?: string;
  minNodes?: string;
  maxNodes?: string;
}

/** Add-node-group form validator. Field-keyed errors mirror the create
 *  validator's result shape so the dialog can bind each message to its field. */
export function validateAddNodegroup(input: AddNodegroupInput): AddNodegroupResult {
  const r: AddNodegroupResult = { ok: true };
  const fail = (k: keyof Omit<AddNodegroupResult, "ok">, msg: string) => {
    if (!r[k]) r[k] = msg;
    r.ok = false;
  };

  const name = input.name.trim();
  if (!name) fail("name", NAME_REQUIRED);
  else if (!isValidClusterName(name)) fail("name", NAME_INVALID);

  // Defence in depth: the picker already offers eligible flavors only, so this
  // fires solely if an ineligible one ever reaches the form (a seed resolved
  // against an unfiltered list). Magnum would reject the node group in
  // pre-flight and leave the whole cluster UPDATE_FAILED.
  if (input.flavor && !isK8sEligibleFlavor(input.flavor)) fail("flavor", FLAVOR_TOO_SMALL);

  if (!(Number.isInteger(input.nodeCount) && input.nodeCount >= 1)) {
    fail("nodeCount", NODE_COUNT_MIN);
  }

  if (input.autoscale) {
    if (!(input.minNodes >= 1)) fail("minNodes", MIN_AT_LEAST_1);
    if (!(input.maxNodes >= input.minNodes)) fail("maxNodes", MAX_LT_MIN);
    else if (input.nodeCount < input.minNodes || input.nodeCount > input.maxNodes) {
      fail("nodeCount", COUNT_OUT_OF_RANGE);
    }
  }

  return r;
}
