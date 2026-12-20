"use client";

import type { ReactNode } from "react";

import { FlavorIcon, FlGlyph, FL_PATH } from "@/components/icons";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { MENU_HINT_SHORT } from "@/lib/notifications/copy";

import {
  AccessCell,
  CAT,
  CAT_ORDER,
  CategoryCell,
  FlavorNameCell,
  type FlavorCategory,
  MutedDash,
  NumCell,
  ramGiB,
  fmtInt,
} from "./flavor-cells";
import { canLaunchFlavor } from "./_lib/flavor-format";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import fl from "./flavor.module.css";
import { ListEmpty } from "./states";

/** What a `disk: 0` flavor means. The root disk is sized by whatever boots the
 *  instance, and `buildServerCreatePayload` (`src/app/[type]/new/_lib/server-payload.ts`)
 *  has both cases: booting from an image with no boot volume sizes the root disk
 *  from the image, and booting from a volume lets the volume decide the size.
 *  Shared by the list cell and the View dialog — the same fact may not read two ways. */
export const ZERO_DISK = "Sized from the image or boot volume";

/* ---------------------------------- types --------------------------------- */

export interface FlavorRow {
  /** `flavor.id` — mono, copy affordance (dialog-only). */
  id: string;
  /** `flavor.name` — the row identity (opens View-details). */
  name: string;
  /** `flavor.vcpus`. */
  vcpus: number;
  /** `flavor.ram` in MiB (rendered GiB). */
  ram: number;
  /** `flavor.disk` — root disk in GiB. */
  disk: number;
  /** `OS-FLV-EXT-DATA:ephemeral` in GiB (0 = none). */
  ephemeral: number;
  /** `flavor.swap` in MiB (0 = none). */
  swap: number;
  /** `os-flavor-access:is_public`. */
  isPublic: boolean;
  /** `OS-FLV-DISABLED:disabled` — true suppresses Launch. */
  disabled: boolean;
  /** Derived family (skyline flavor_families + extra_specs); null = no match. */
  category: FlavorCategory | null;
  /** `description` (MV >= 2.55); null when unset. */
  description: string | null;
  /** `rxtx_factor` — network receive/transmit weighting; null when Nova omits
   *  it. Dialog-only, and in the machine-facing zone: it takes effect only when
   *  the network backend supports the QoS extension, and MV 2.102 removes it. */
  rxtx: number | null;
  /** `extra_specs` dict; null when the read was unavailable (see specsUnavailable). */
  specs: Record<string, string> | null;
  /** Older MV / member 403 — the extra_specs read was unavailable (honest fallback). */
  specsUnavailable?: boolean;
}

export type { FilterFieldConfig };
export type ListColumn = ListColumnOf<FlavorRow>;
export type FlavorListConfig = GenericResourceConfig<FlavorRow>;

/* --------------------------------- columns -------------------------------- */
// Default visible: Name (locked) · vCPUs · RAM · Root disk · Category.
// Optional (column popover, hidden): Access · Ephemeral · Swap.
// No status column — flavors are stateless reference data. Name is built
// separately (`buildFlavorNameColumn`) — it carries the View-open handler, which
// is instance state owned by `FlavorListView`, not something this static column
// list can close over.

export const flavorBodyColumns: ListColumn[] = [
  {
    key: "vcpus",
    header: "vCPUs",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.vcpus,
    cell: (r) => <NumCell value={r.vcpus} />,
  },
  {
    key: "ram",
    header: "RAM",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.ram,
    cell: (r) => <NumCell value={ramGiB(r.ram).replace(" GiB", "")} unit="GiB" />,
  },
  {
    key: "disk",
    header: "Root Disk",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.disk,
    cell: (r) =>
      r.disk === 0 ? (
        <span className={fl.muted}>{ZERO_DISK}</span>
      ) : (
        <NumCell value={r.disk} unit="GiB" />
      ),
  },
  {
    key: "category",
    header: "Category",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.category && CAT[r.category] ? CAT[r.category].label : "zzz"),
    cell: (r) => <CategoryCell category={r.category} />,
  },
  {
    key: "access",
    header: "Access",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => (r.isPublic ? 0 : 1),
    cell: (r) => <AccessCell isPublic={r.isPublic} />,
  },
  {
    key: "ephemeral",
    header: "Ephemeral",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.ephemeral,
    cell: (r) => (r.ephemeral ? <NumCell value={r.ephemeral} unit="GiB" /> : <MutedDash />),
  },
  {
    key: "swap",
    header: "Swap",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.swap,
    cell: (r) => (r.swap ? <NumCell value={fmtInt(r.swap)} unit="MiB" /> : <MutedDash />),
  },
];

/** Column keys whose `sortAccessor` returns a NUMBER — the generic's `orderRows`
 *  only compares numerically for keys listed here (see `numericSortKeys` in
 *  `_lib/list-adapter.ts`). `access`'s accessor is also numeric (0/1) even
 *  though it happens to sort identically as a string for single-digit values —
 *  listed anyway so the declared set matches the accessors' real return types. */
export const FLAVOR_NUMERIC_SORT_KEYS = [
  "vcpus",
  "ram",
  "disk",
  "ephemeral",
  "swap",
  "access",
];

/** The Name column carries the View-open handler — instance state owned by
 *  `FlavorListView` (`setView`), not something a static module-level column
 *  array can close over. Built fresh per render from that state. */
export function buildFlavorNameColumn(onView: (row: FlavorRow) => void): ListColumn {
  return {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name,
    width: 190,
    cell: (r) => (
      <FlavorNameCell name={r.name} disabled={r.disabled} onView={() => onView(r)} />
    ),
  };
}

/** Row-actions kebab (Launch + View) — closes over the View-open + Launch
 *  handlers owned by `FlavorListView`. */
export function buildFlavorRowActions(
  onView: (row: FlavorRow) => void,
  onLaunch: (row: FlavorRow) => void,
): (row: FlavorRow) => ReactNode {
  return function renderFlavorRowActions(r: FlavorRow) {
    const launchable = canLaunchFlavor(r);
    const items: DropdownItemSpec[] = [
      {
        label: "Launch instance with this flavor",
        icon: <FlGlyph d={FL_PATH.rocket} size={16} sw={1.6} />,
        disabled: !launchable,
        hint: launchable ? undefined : MENU_HINT_SHORT["flavor-disabled"],
        onClick: launchable ? () => onLaunch(r) : undefined,
      },
      { divider: true },
      { label: "View details", icon: <FlGlyph d={FL_PATH.eye} size={16} sw={1.7} />, onClick: () => onView(r) },
    ];
    return <Dropdown align="right" width={264} items={items} />;
  };
}

/* ------------------------------ filter fields ------------------------------ */

export const flavorFilterFields: FilterFieldConfig<FlavorRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "category",
    label: "Category",
    options: CAT_ORDER.map((id) => ({ value: id, label: CAT[id].label })),
    getValue: (r) => r.category ?? "",
  },
  {
    key: "access",
    label: "Access",
    options: [
      { value: "public", label: "Public" },
      { value: "private", label: "Private" },
    ],
    getValue: (r) => (r.isPublic ? "public" : "private"),
  },
];

/* ------------------------------ placeholder data -------------------------- */
// Placeholder flavor directory shaped like Nova GET /flavors/detail (MV >= 2.61),
// pre-sorted vCPUs asc -> RAM asc. Exercises every View variant: m1.private
// (private), p1.large (disabled), m1.xlarge (specs unavailable), t1.nano (empty
// specs), x1.custom (no matching family). The wired view replaces it with the
// live Nova list.
export const flavorPlaceholderRows: FlavorRow[] = [
  { id: "fl-001-t1nano", name: "t1.nano", vcpus: 1, ram: 512, disk: 8, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "general", description: null, specs: {} },
  { id: "fl-002-m1small", name: "m1.small", vcpus: 1, ram: 2048, disk: 20, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "general", description: "Balanced entry-level profile for light services.", specs: { "hw_rng:allowed": "true" } },
  { id: "fl-003-m1med", name: "m1.medium", vcpus: 2, ram: 4096, disk: 40, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "general", description: null, specs: { "hw:watchdog_action": "reset", "hw_rng:allowed": "true" } },
  { id: "fl-004-c1med", name: "c1.medium", vcpus: 4, ram: 4096, disk: 40, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "compute", description: "Pinned vCPUs for latency-sensitive, CPU-bound workloads.", specs: { "aggregate_instance_extra_specs:pinned": "true", "hw:cpu_policy": "dedicated", "hw:cpu_thread_policy": "prefer" } },
  { id: "fl-005-z1lg", name: "z1.large", vcpus: 4, ram: 8192, disk: 60, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "highclock", description: "High base clock for single-thread-bound workloads.", specs: { "aggregate_instance_extra_specs:cpu_class": "highfreq", "hw:cpu_max_freq": "3.8GHz" } },
  { id: "fl-006-m1lg", name: "m1.large", vcpus: 4, ram: 8192, disk: 80, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "general", description: null, specs: { "hw_rng:allowed": "true" } },
  { id: "fl-007-r1lg", name: "r1.large", vcpus: 4, ram: 32768, disk: 80, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "memory", description: "Memory-dense profile for in-memory caches and databases.", specs: { "aggregate_instance_extra_specs:class": "memory_optimized", "hw:mem_page_size": "large" } },
  { id: "fl-008-m1priv", name: "m1.private", vcpus: 4, ram: 16384, disk: 100, ephemeral: 50, swap: 2048, isPublic: false, disabled: false, rxtx: 1.0, category: "memory", description: "Reserved profile for the data-platform tenant.", specs: { "hw:mem_page_size": "large", "hw:numa_nodes": "1" } },
  { id: "fl-009-x1cust", name: "x1.custom", vcpus: 6, ram: 12288, disk: 64, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: null, description: null, specs: { "capabilities:cpu_info:vendor": "Intel" } },
  { id: "fl-010-m1xl", name: "m1.xlarge", vcpus: 8, ram: 16384, disk: 160, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "general", description: null, specsUnavailable: true, specs: null },
  { id: "fl-011-p1lg", name: "p1.large", vcpus: 8, ram: 16384, disk: 120, ephemeral: 0, swap: 0, isPublic: true, disabled: true, rxtx: 1.0, category: "gpu", description: "Legacy V100 profile — retired, kept for existing instances.", specs: { "pci_passthrough:alias": "v100:1", "resources:VGPU": "1" } },
  { id: "fl-012-r1xl", name: "r1.xlarge", vcpus: 8, ram: 65536, disk: 160, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "memory", description: null, specs: { "hw:mem_page_size": "large", "hw:numa_mempolicy": "strict", "hw:numa_nodes": "1" } },
  { id: "fl-013-g1xl", name: "g1.xlarge", vcpus: 8, ram: 32768, disk: 200, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "gpu", description: "Accelerated profile with a dedicated NVIDIA A100 partition.", specs: { "hw:cpu_policy": "dedicated", "pci_passthrough:alias": "a100:1", "resources:VGPU": "1", "trait:CUSTOM_HW_GPU_NVIDIA_A100_80GB": "required" } },
  { id: "fl-014-c1xl", name: "c1.xlarge", vcpus: 16, ram: 16384, disk: 80, ephemeral: 0, swap: 0, isPublic: true, disabled: false, rxtx: 1.0, category: "compute", description: "Maximum pinned-core density, NUMA-isolated.", specs: { "aggregate_instance_extra_specs:pinned": "true", "hw:cpu_policy": "dedicated", "hw:cpu_thread_policy": "isolate", "hw:numa_mempolicy": "strict", "hw:numa_nodes": "2" } },
];

/* --------------------------------- copy ------------------------------------ */

// No explicit `ComponentType<IconProps>` annotation here — that widens the
// static type enough to pull in `FunctionComponent`'s `defaultProps?:
// Partial<IconProps>` field, which then fails to structurally match
// `GenericResourceConfig.icon`'s narrower `{ size?: number; strokeWidth?:
// number }` (IconProps' inherited `strokeWidth` is `string | number`). Left
// inferred, `FlavorIcon`'s own `(p: IconProps) => ReactElement` type carries no
// `defaultProps` member to conflict — exactly how `vmsConfig.icon = VmDenseIcon`
// already compiles.
export const FLAVORS_ICON = FlavorIcon;
export const FLAVORS_TITLE = "Flavors";
export const FLAVORS_SUBTITLE =
  "Hardware profiles — vCPU, memory, and disk — you can launch an instance with.";
export const FLAVORS_FILTER_PLACEHOLDER = "Filter by name, category or access…";
export const FLAVORS_FILTER_PLACEHOLDER_NO_TAXONOMY = "Filter by name or access…";
export const FLAVORS_EMPTY_TITLE = "No flavors available";
export const FLAVORS_EMPTY_MESSAGE =
  "No flavors are published in this region yet. Flavors are defined by your cloud operator and appear here once available.";
export const FLAVORS_EMPTY_FILTERED_TEXT = "No flavors match your filters";

/* ------------------------------ bespoke states ------------------------------ */
// The error tone is the shared `ListError`, reached through
// `errorLabel`/`errorServiceLabel` on the config. Loading goes through the
// shared `ListLoading`; see `list-loading-columns.ts` for the per-column spec.


export function renderFlavorsEmpty(): ReactNode {
  return (
    <ListEmpty
      icon={<FlavorIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
      title={FLAVORS_EMPTY_TITLE}
      message={FLAVORS_EMPTY_MESSAGE}
    />
  );
}
