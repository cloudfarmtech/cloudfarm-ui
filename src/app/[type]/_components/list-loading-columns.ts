import type { ListLoadingColumn } from "./states";

/**
 * Per-list `loading` skeleton specs, one constant per registered list slug —
 * `rows`, `rowPaddingY` and `columns` sized to match each list's first paint.
 * `ListLoading`'s defaults (`rowPaddingY: 15`, 4 generic columns) cover an
 * unmeasured caller; every list below should pass its own instead.
 */

export const FLAVORS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "55%", flex: 2 },
  { headerWidth: 80, rowWidth: "40%", flex: 1 },
  { headerWidth: 80, rowWidth: "40%", flex: 1 },
  { headerWidth: 90, rowWidth: "40%", flex: 1 },
  { headerWidth: 120, rowWidth: "40%", flex: 1 },
];
export const FLAVORS_LOADING = { rows: 6, rowPaddingY: 15, columns: FLAVORS_LOADING_COLUMNS };

export const IMAGES_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 180, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "45%", flex: 1 },
  { headerWidth: 80, rowWidth: "45%", flex: 1 },
  { headerWidth: 70, rowWidth: "45%", flex: 1 },
  { headerWidth: 70, rowWidth: "45%", flex: 1 },
];
export const IMAGES_LOADING = { rows: 8, rowPaddingY: 13, columns: IMAGES_LOADING_COLUMNS };

export const INSTANCE_SNAPSHOTS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "70%", flex: 2 },
  { headerWidth: 110, rowWidth: "55%", flex: 1 },
  { headerWidth: 70, rowWidth: "55%", flex: 1 },
];
export const INSTANCE_SNAPSHOTS_LOADING = { rows: 6, rowPaddingY: 15, columns: INSTANCE_SNAPSHOTS_LOADING_COLUMNS };

export const KEY_PAIRS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 130, rowWidth: "55%", flex: 1 },
  { headerWidth: 200, rowWidth: "70%", flex: 2 },
  { headerWidth: 70, rowWidth: "55%", flex: 1 },
];
export const KEY_PAIRS_LOADING = { rows: 6, rowPaddingY: 15, columns: KEY_PAIRS_LOADING_COLUMNS };

export const LOAD_BALANCERS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 2 },
  { headerWidth: 110, rowWidth: "46%", flex: 1 },
  { headerWidth: 110, rowWidth: "46%", flex: 1 },
  { headerWidth: 100, rowWidth: "46%", flex: 1 },
  { headerWidth: 80, rowWidth: "46%", flex: 1 },
  { headerWidth: 70, rowWidth: "46%", flex: 1 },
];
export const LOAD_BALANCERS_LOADING = { rows: 7, rowPaddingY: 14, columns: LOAD_BALANCERS_LOADING_COLUMNS };

export const NETWORKS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 180, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "42%", flex: 1 },
  { headerWidth: 90, rowWidth: "42%", flex: 1 },
  { headerWidth: 70, rowWidth: "42%", flex: 1 },
  { headerWidth: 70, rowWidth: "42%", flex: 1 },
  { headerWidth: 70, rowWidth: "42%", flex: 1 },
];
export const NETWORKS_LOADING = { rows: 8, rowPaddingY: 13, columns: NETWORKS_LOADING_COLUMNS };

export const PORTS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 180, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "42%", flex: 1 },
  { headerWidth: 90, rowWidth: "42%", flex: 1 },
  { headerWidth: 110, rowWidth: "42%", flex: 1 },
  { headerWidth: 70, rowWidth: "42%", flex: 1 },
];
export const PORTS_LOADING = { rows: 8, rowPaddingY: 13, columns: PORTS_LOADING_COLUMNS };

export const ROUTERS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 180, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "42%", flex: 1 },
  { headerWidth: 90, rowWidth: "42%", flex: 1 },
  { headerWidth: 120, rowWidth: "42%", flex: 1 },
  { headerWidth: 70, rowWidth: "42%", flex: 1 },
  { headerWidth: 70, rowWidth: "42%", flex: 1 },
];
export const ROUTERS_LOADING = { rows: 8, rowPaddingY: 13, columns: ROUTERS_LOADING_COLUMNS };

export const SECURITY_GROUPS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 170, rowWidth: "50%", flex: 1 },
  { headerWidth: 240, rowWidth: "70%", flex: 2 },
  { headerWidth: 80, rowWidth: "50%", flex: 1 },
];
export const SECURITY_GROUPS_LOADING = { rows: 7, rowPaddingY: 14, columns: SECURITY_GROUPS_LOADING_COLUMNS };

export const VOLUME_BACKUPS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "70%", flex: 2 },
  { headerWidth: 110, rowWidth: "55%", flex: 1 },
  { headerWidth: 70, rowWidth: "55%", flex: 1 },
];
export const VOLUME_BACKUPS_LOADING = { rows: 6, rowPaddingY: 15, columns: VOLUME_BACKUPS_LOADING_COLUMNS };

export const VOLUME_SNAPSHOTS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "70%", flex: 2 },
  { headerWidth: 110, rowWidth: "55%", flex: 1 },
  { headerWidth: 70, rowWidth: "55%", flex: 1 },
];
export const VOLUME_SNAPSHOTS_LOADING = { rows: 6, rowPaddingY: 15, columns: VOLUME_SNAPSHOTS_LOADING_COLUMNS };

export const VOLUMES_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 170, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "42%", flex: 1 },
  { headerWidth: 60, rowWidth: "42%", flex: 1 },
  { headerWidth: 110, rowWidth: "42%", flex: 1 },
  { headerWidth: 120, rowWidth: "42%", flex: 1 },
  { headerWidth: 80, rowWidth: "42%", flex: 1 },
];
export const VOLUMES_LOADING = { rows: 8, rowPaddingY: 13, columns: VOLUMES_LOADING_COLUMNS };

export const SERVER_GROUPS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 2 },
  { headerWidth: 130, rowWidth: "45%", flex: 1 },
  { headerWidth: 90, rowWidth: "45%", flex: 1 },
];
export const SERVER_GROUPS_LOADING = { rows: 6, rowPaddingY: 15, columns: SERVER_GROUPS_LOADING_COLUMNS };

export const DATABASES_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 2 },
  { headerWidth: 110, rowWidth: "46%", flex: 1 },
  { headerWidth: 120, rowWidth: "46%", flex: 1 },
  { headerWidth: 100, rowWidth: "46%", flex: 1 },
  { headerWidth: 120, rowWidth: "46%", flex: 1 },
  { headerWidth: 90, rowWidth: "46%", flex: 1 },
  { headerWidth: 80, rowWidth: "46%", flex: 1 },
];
export const DATABASES_LOADING = { rows: 7, rowPaddingY: 14, columns: DATABASES_LOADING_COLUMNS };

export const FLOATING_IPS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 1 },
  { headerWidth: 90, rowWidth: "60%", flex: 1 },
  { headerWidth: 160, rowWidth: "55%", flex: 2 },
];
export const FLOATING_IPS_LOADING = { rows: 6, rowPaddingY: 15, columns: FLOATING_IPS_LOADING_COLUMNS };

export const DATABASE_CONFIGURATIONS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "52%", flex: 1 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
  { headerWidth: 180, rowWidth: "78%", flex: 2 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
];
export const DATABASE_CONFIGURATIONS_LOADING = { rows: 6, rowPaddingY: 14, columns: DATABASE_CONFIGURATIONS_LOADING_COLUMNS };

// `database-backups` — seven default columns: Name, Status, Database,
// Datastore, Type, Size, Created. Description is optional and draws no bar.
export const DATABASE_BACKUPS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "46%", flex: 1 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
  { headerWidth: 80, rowWidth: "40%", flex: 1 },
  { headerWidth: 70, rowWidth: "36%", flex: 1 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
];
export const DATABASE_BACKUPS_LOADING = { rows: 6, rowPaddingY: 14, columns: DATABASE_BACKUPS_LOADING_COLUMNS };

// `key-manager` — four default columns: Name, Type, Expiration, Created.
// Status is `optional` and off by default (see `key-manager-config.tsx`), so it
// draws no bar here: the skeleton must match the columns the first paint
// actually renders, not every column the resource declares.
export const KEY_MANAGER_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "46%", flex: 1 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
];
export const KEY_MANAGER_LOADING = { rows: 6, rowPaddingY: 14, columns: KEY_MANAGER_LOADING_COLUMNS };

// `secret-containers` — four default columns: Name, Type, Secrets, Created.
// Status is `optional` and off by default, so it draws no bar here.
export const SECRET_CONTAINERS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 2 },
  { headerWidth: 90, rowWidth: "46%", flex: 1 },
  { headerWidth: 80, rowWidth: "30%", flex: 1 },
  { headerWidth: 110, rowWidth: "52%", flex: 1 },
];
export const SECRET_CONTAINERS_LOADING = { rows: 6, rowPaddingY: 14, columns: SECRET_CONTAINERS_LOADING_COLUMNS };

// `certificates` — default columns: Common name, Status, Role, Expires, Issuer,
// Stored name, Added; the skeleton draws bars for the first five.
export const CERTIFICATES_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: "60%", flex: 2 },
  { headerWidth: 80, rowWidth: "40%", flex: 1 },
  { headerWidth: 70, rowWidth: "35%", flex: 1 },
  { headerWidth: 90, rowWidth: "46%", flex: 1 },
  { headerWidth: 150, rowWidth: "55%", flex: 1 },
];
export const CERTIFICATES_LOADING = { rows: 6, rowPaddingY: 14, columns: CERTIFICATES_LOADING_COLUMNS };

// `resource-list` — the generic shared list skeleton. No `flex`: row bars use the SAME fixed px
// widths as the header, and the header bar is 11px tall (every other list's header bar is 12).
export const RESOURCE_LIST_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 150, rowWidth: 150 },
  { headerWidth: 110, rowWidth: 110 },
  { headerWidth: 90, rowWidth: 90 },
  { headerWidth: 120, rowWidth: 120 },
];
export const RESOURCE_LIST_LOADING = {
  rows: 6,
  rowPaddingY: 15,
  headerBarHeight: 11,
  columns: RESOURCE_LIST_LOADING_COLUMNS,
};

// `buckets-list` — four columns, sized for the bucket table rather than
// `ListLoading`'s generic 4-column default.
export const BUCKETS_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 170, rowWidth: "72%", flex: 2 },
  { headerWidth: 80, rowWidth: "48%", flex: 1 },
  { headerWidth: 80, rowWidth: "48%", flex: 1 },
  { headerWidth: 110, rowWidth: "48%", flex: 1 },
];
export const BUCKETS_LOADING = { rows: 6, rowPaddingY: 14, columns: BUCKETS_LOADING_COLUMNS };

// `buckets-detail` — a file-manager table, not a registered list slug, but
// the same shared `ListLoading` skeleton renders it. The name column
// alternates row width 38%/52% rather than repeating one value, and the
// trailing actions column right-aligns its fixed-width bar.
export const BUCKETS_DETAIL_LOADING_COLUMNS: ListLoadingColumn[] = [
  { headerWidth: 180, rowWidth: (row) => (row % 2 ? "52%" : "38%"), flex: 2 },
  { headerWidth: 110, rowWidth: "46%", flex: 1 },
  { headerWidth: 60, rowWidth: 56, flex: 1, align: "end" },
];
export const BUCKETS_DETAIL_LOADING = {
  rows: 7,
  rowPaddingY: 12,
  headerPaddingY: 13,
  columns: BUCKETS_DETAIL_LOADING_COLUMNS,
};
