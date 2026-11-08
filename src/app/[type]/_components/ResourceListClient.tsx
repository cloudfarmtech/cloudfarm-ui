"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  type SortState,
  type TableColumn,
} from "@/components/ui/data-table";
import {
  FilterBar,
  type FilterField,
  type FilterToken,
} from "@/components/ui/filter-bar";
import { Pagination } from "@/components/ui/pagination";
import {
  SegmentedControl,
  type SegmentedOption,
} from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { CheckIcon, ChevronDownIcon, Glyph, PlusIcon, RefreshIcon } from "@/components/icons";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import { lowerKeepingAcronyms } from "@/lib/notifications";

import {
  deriveEditGateSession,
  DEFAULT_REFRESH_MESSAGE,
  type AutoInterval,
  type GenericResourceConfig,
} from "./_lib/list-adapter";
import { type BulkActionRunner, simulateBulkAction } from "./vm-actions";
import { ListEmpty, ListError, ListFilteredEmpty, ListLoading } from "./states";
import {
  applyFilterTokens,
  cursorForPage,
  deriveFilterFields,
  effectiveColVis,
  fieldAccessor,
  freeFieldKeys,
  loadColVis,
  orderRows,
  PAGE_RESET_CURSOR,
  pageInfo,
  saveColVis,
  toggleColVis,
} from "./_lib/list-logic";
import styles from "../resource-list.module.css";

const PAGE_SIZES = ["5", "10", "20", "50"];

// Auto-refresh segmented options. The default is Off.
const AUTO_OPTIONS: SegmentedOption[] = [
  { label: "Off", value: "off" },
  { label: "10s", value: "10" },
  { label: "30s", value: "30" },
  { label: "60s", value: "60" },
];

interface ResourceListClientProps<Row extends { id: string }> {
  config: GenericResourceConfig<Row>;
  // A list view drives these from its TanStack Query result. Without them the
  // component renders the config's placeholder rows.
  rows?: Row[];
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  // Bulk fan-out. Defaults to `simulateBulkAction`; a list view injects the
  // per-instance runner here (Nova has no batch endpoint). Servers-shaped and
  // servers-only — threaded straight into the controller's deps; other
  // resources' configs don't read it (see list-adapter.ts).
  onBulkAction?: BulkActionRunner;
  // Manual Refresh + auto-refresh tick. Every list view wires this to its
  // query's `refetch`; it is a no-op for the placeholder render. Each
  // resource's own transition-poll is independent and stays always-on
  // regardless of the Auto setting.
  onRefresh?: () => void;
  // The list container lifts the Auto cadence into its query's refetchInterval
  // and passes this callback (Off → null; 10/30/60s → ms). Its presence ALSO
  // tells this component NOT to run its own setInterval, so the refetch never
  // double-fires and there is exactly ONE timer per list — TanStack's, which it
  // swaps on a cadence change and clears on unmount. Every real list view passes
  // it; only the placeholder render falls back to the local interval below.
  onAutoRefreshChange?: (ms: number | null) => void;
  // Epoch ms of the last successful fetch (query `dataUpdatedAt`). It drives the
  // "Updated HH:MM:SS" stamp, so the stamp tracks every refetch source AND only
  // ever reports a SUCCESSFUL read — a failed refresh leaves it where it was
  // rather than presenting itself as fresh data. Falls back to the local
  // timestamp when 0/absent (placeholder render, and before the first response).
  lastUpdatedAt?: number;
}

/**
 * ResourceListClient — the generic list chrome host. Owns the shared
 * skeleton every resource-list screen needs (filters, sort, paging, column
 * visibility, auto-refresh, the DataTable render) and delegates every
 * resource-specific concern — the selection bar, row-action menu, and dialog
 * set — to `config.useController`. `servers` is the reference adapter: its
 * bulk/tag/delete state machine lives in `useServersListController`
 * (`servers-list-controller.tsx`), rendered through the same slots and the same
 * `resource-list.module.css` as every other list.
 */
export function ResourceListClient<Row extends { id: string }>({
  config,
  rows,
  isLoading = false,
  isError = false,
  onRetry,
  onBulkAction = simulateBulkAction,
  onRefresh,
  onAutoRefreshChange,
  lastUpdatedAt,
}: ResourceListClientProps<Row>) {
  const data = rows ?? config.placeholderRows;

  const [sel, setSel] = useState<Set<string | number>>(() => new Set());
  const [filters, setFilters] = useState<FilterToken[]>([]);
  const [sort, setSort] = useState<SortState>({ key: null, dir: "asc" });
  const [cursor, setCursor] = useState(0);
  const [pageSize, setPageSize] = useState(10);

  // Column visibility map (null = defaults). Loaded from localStorage on
  // mount (client-only, so SSR markup never reads storage).
  const [colVis, setColVis] = useState<Record<string, boolean> | null>(null);
  const [colMenu, setColMenu] = useState(false);

  // Auto-refresh interval + last-updated timestamp. The initial selection
  // honors `config.autoRefreshDefault` (Snapshot/Backup default "30" — their
  // resources are pollable by design); every other config omits it and starts
  // at "off".
  const [autoRefresh, setAutoRefresh] = useState<AutoInterval>(
    config.autoRefreshDefault ?? "off",
  );
  const [lastUpdated, setLastUpdated] = useState(() => Date.now());

  useEffect(() => {
    // One-time hydration from localStorage on mount (client-only, so SSR markup
    // never reads storage). loadColVis reads an external system and swallows its
    // own read/parse errors; the set-state-in-effect heuristic can't see through
    // the helper call, so this legitimate one-shot hydration is disabled inline.
    const stored = loadColVis(config.storageKey);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time mount hydration from an external system (localStorage via loadColVis); mount-only hydration
    if (stored) setColVis(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- storageKey is a per-resource constant on the config prop; re-running this on every config identity change would re-hydrate mid-session
  }, []);

  // Ownership/policy session facts for `resourceEditGate`, computed once here
  // and threaded to every resource's controller via `deriveEditGateSession`
  // below — see `src/lib/resource-edit-gate.ts`.
  const { session } = useSessionSnapshot();

  // Manual + auto refresh. Pulls fresh rows via the injected `onRefresh` (the
  // query refetch); `silent` suppresses the toast for auto ticks. The local
  // `setLastUpdated` here is the PLACEHOLDER-render clock only — on every list
  // with a query `lastUpdatedAt` (the query's `dataUpdatedAt`) wins below, which
  // is what keeps a failed refresh from stamping itself as a successful one.
  const refreshNow = useCallback(
    (silent: boolean) => {
      setLastUpdated(Date.now());
      onRefresh?.();
      if (!silent)
        toast.success(
          "List refreshed",
          config.refreshMessage ?? DEFAULT_REFRESH_MESSAGE,
        );
    },
    [onRefresh, config.refreshMessage],
  );

  // Surface the chosen cadence so the query owns the single timer. Runs on mount
  // AND on every change, so the initial "off" (null) is reported too and a
  // changed interval always replaces the previous one rather than adding to it.
  useEffect(() => {
    if (!onAutoRefreshChange) return;
    onAutoRefreshChange(autoRefresh === "off" ? null : parseInt(autoRefresh, 10) * 1000);
  }, [autoRefresh, onAutoRefreshChange]);

  // Fixed-interval auto-refresh FALLBACK — the PLACEHOLDER render only. Every
  // list view that owns a query passes `onAutoRefreshChange` and so takes
  // the early return here: the query's refetchInterval drives the tick instead
  // and this component starts no timer of its own. Kept for the config-only
  // placeholder branch in `page.tsx`, which has no query to lift the cadence
  // into. The cleanup below still clears the interval on unmount and before any
  // cadence change, so intervals can neither leak nor accumulate.
  useEffect(() => {
    if (autoRefresh === "off" || onAutoRefreshChange) return;
    const ms = parseInt(autoRefresh, 10) * 1000;
    const id = window.setInterval(() => refreshNow(true), ms);
    return () => window.clearInterval(id);
  }, [autoRefresh, refreshNow, onAutoRefreshChange]);

  function handleAutoChange(value: string) {
    setAutoRefresh(value as AutoInterval);
    setLastUpdated(Date.now());
  }

  // Close the Columns menu on Escape (outside-click handled by the backdrop).
  useEffect(() => {
    if (!colMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setColMenu(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [colMenu]);

  // Effective visibility per column: locked → always on; optional →
  // hidden unless enabled; default → shown unless disabled. State overrides the
  // class default once the user touches a toggle.
  const allColumns = config.columns;
  const effVis = useMemo(
    () => effectiveColVis(allColumns, colVis),
    [allColumns, colVis],
  );

  const visibleColumns = useMemo(
    () => allColumns.filter((c) => effVis[c.key]),
    [allColumns, effVis],
  );

  function toggleCol(key: string) {
    const next = toggleColVis(allColumns, effVis, key);
    if (!next) return;
    setColVis(next);
    saveColVis(next, config.storageKey);
  }

  function resetCols() {
    setColVis(null);
    saveColVis(null, config.storageKey);
  }

  const byId = useMemo(() => {
    const map: Record<string, Row> = {};
    for (const r of data) map[r.id] = r;
    return map;
  }, [data]);

  // FilterBar fields — free for name/id/ip, a fixed pick-list when
  // `f.options` is set, otherwise distinct values derived from the rows via
  // each field's own `getValue`. Generic across `Row` via `deriveFilterFields`
  // (`_lib/list-logic.ts`); every adapter (servers via `vmsConfig.filterFields`
  // and every other resource) supplies its own accessors on
  // `FilterFieldConfig`.
  const filterFields = useMemo<FilterField[]>(
    () => deriveFilterFields(config.filterFields, data),
    [config.filterFields, data],
  );

  // OR within a field, AND across fields. `getFilterValue`/`freeFields` are
  // derived from `config.filterFields` so `applyFilterTokens` is fully
  // Row-generic here. For servers, `vmsConfig.filterFields`' three
  // `freeText: true` entries (name/id/ip) are the free-text fields.
  const getFilterValue = useMemo(
    () => fieldAccessor(config.filterFields),
    [config.filterFields],
  );
  const freeFields = useMemo(
    () => freeFieldKeys(config.filterFields),
    [config.filterFields],
  );
  const filtered = useMemo(
    () => applyFilterTokens(data, filters, getFilterValue, freeFields),
    [data, filters, getFilterValue, freeFields],
  );

  // Sort the FULL filtered set before paging, so the page shows the globally
  // first rows for the active sort (not just a reorder of the current page).
  // `orderRows` adds the numeric branch for `config.numericSortKeys`, which is
  // empty for servers (plain string sort).
  const numericKeys = useMemo(
    () => new Set(config.numericSortKeys ?? []),
    [config.numericSortKeys],
  );
  const ordered = useMemo(
    () => orderRows(filtered, sort, config.columns, numericKeys, config.defaultSort),
    [filtered, sort, config.columns, numericKeys, config.defaultSort],
  );

  const total = ordered.length;
  const { safeCursor, start, end, pageNum, pageCount } = pageInfo(
    total,
    pageSize,
    cursor,
  );
  const pagedRows = ordered.slice(safeCursor, safeCursor + pageSize);
  const anyFilter = filters.length > 0;

  // The per-resource controller (bulk state machine, row menu, dialogs).
  // Called unconditionally (not `if (config.useController)`) so hook order
  // stays stable across renders of a given mounted instance; `useController`
  // is undefined only for a resource with no row menu and no dialogs at all —
  // a read-only resource with no bulk/selection (Flavor) still sets it (for
  // its Launch/View row-actions menu and View dialog) — and this call simply
  // no-ops when it is omitted.
  //
  // The invariant this relies on: every resource with its own wrapper component
  // (VmListView, VolumeListView, …) is rendered as a distinct component TYPE at
  // the `page.tsx` call site, so switching `[type]` unmounts the old wrapper and
  // mounts a fresh instance — a config swap can never hit an already-mounted
  // `Row`-generic instance of THOSE wrappers. The one place that does NOT hold
  // on its own is `page.tsx`'s shared fallback branch, `<ResourceListClient
  // config={config}/>`, which renders the SAME component type for every
  // resource without a wrapper — without a `key={type}` there, navigating
  // between two such types would reuse the mounted instance and could change
  // whether `useController` is present between renders, breaking hook order.
  // `key={type}` on that fallback forces the remount (see `page.tsx`).
  const ctrl = config.useController?.({
    rows: data,
    byId,
    onRefresh,
    onBulkAction,
    session: deriveEditGateSession(session),
  });

  /* -------------------------------- footer -------------------------------- */

  const footer = (
    <div className={styles.footer}>
      <label className={styles.rowsPerPage}>
        Rows per page
        <span className={styles.rowsPerPageSelect}>
          <Select
            size="sm"
            value={String(pageSize)}
            aria-label="Rows per page"
            onChange={(e) => {
              setPageSize(parseInt(e.target.value, 10));
              setCursor(PAGE_RESET_CURSOR);
            }}
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </span>
      </label>
      <span className={styles.divider} />
      <span className={styles.showing}>
        Showing{" "}
        <span className={styles.showingMono}>
          {start}–{end}
        </span>{" "}
        of <span className={styles.showingMono}>{total}</span>
      </span>
      <span className={styles.footerSpacer} />
      <Pagination
        page={pageNum}
        pageCount={pageCount}
        size="sm"
        onPageChange={(p) => setCursor(cursorForPage(p, pageCount, pageSize))}
      />
    </div>
  );

  /* -------------------------------- render -------------------------------- */

  const Icon = config.icon;

  // "Updated HH:MM:SS" timestamp text. Prefer the query's last-success time
  // (dataUpdatedAt) when the list container supplies it, so the stamp tracks all
  // refetch sources; fall back to the local timer for the placeholder render
  // (and before the first successful fetch, when dataUpdatedAt is still 0).
  const upd = new Date(
    lastUpdatedAt && lastUpdatedAt > 0 ? lastUpdatedAt : lastUpdated,
  );
  const pad2 = (n: number) => (n < 10 ? "0" : "") + n;
  const updatedText = `${pad2(upd.getHours())}:${pad2(upd.getMinutes())}:${pad2(upd.getSeconds())}`;

  const tableDensity = config.density === "compact" ? "compact" : undefined;

  let body: React.ReactNode;
  if (isLoading) {
    body = config.renderLoading?.() ?? <ListLoading />;
  } else if (isError) {
    body = config.renderError?.(onRetry) ?? (
      <ListError
        onRetry={onRetry}
        resourceLabel={config.errorLabel ?? lowerKeepingAcronyms(config.title)}
        serviceLabel={config.errorServiceLabel ?? "openstack"}
      />
    );
  } else if (data.length === 0) {
    body = config.renderEmpty?.() ?? (
      <ListEmpty
        icon={<Icon size={34} strokeWidth={1.6} aria-hidden="true" />}
        title={config.emptyTitle}
        message={config.emptyMessage}
        createHref={config.createHref ?? ""}
        createLabel={config.createLabel}
      />
    );
  } else {
    body = (
      <DataTable<Row>
        columns={visibleColumns as TableColumn<Row>[]}
        data={pagedRows}
        getRowId={(r) => r.id}
        selectable={config.selectable ?? true}
        selected={sel}
        onSelectedChange={setSel}
        sort={sort}
        onSortChange={(s) => {
          setSort(s);
          setCursor(0);
        }}
        selectionBar={ctrl?.renderSelectionBar}
        footer={footer}
        rowActions={ctrl?.renderRowActions}
        onRowClick={ctrl?.onRowClick}
        resizable
        density={tableDensity}
        storageKey={config.columnStorageKey}
        emptyText={
          anyFilter ? (
            <ListFilteredEmpty
              title={config.emptyFilteredText}
              message={config.emptyFilteredMessage}
            />
          ) : (
            config.emptyTitle
          )
        }
      />
    );
  }

  /* The toolbar belongs to the SCREEN, not to the table.
   *
   * It is built outside the data-state branch and renders through loading,
   * empty and error alike; only the count pill reacts, reading "— of —" before
   * the first response and disappearing entirely on a load failure (there is no
   * count to report when the read failed). Filter, Refresh, auto-refresh and
   * Columns stay reachable throughout — a user who lands on a failed list can
   * still retry or change what it asks for. */
  const toolbar = (
    <div className={styles.toolbar}>
          <div className={styles.toolbarSearch}>
            <FilterBar
              fields={filterFields}
              value={filters}
              compact
              placeholder={config.filterPlaceholder}
              onChange={(next) => {
                setFilters(next);
                setCursor(0);
              }}
            />
          </div>

          {/* No count while the read is failing — the pill (and its divider) is
              dropped entirely rather than reporting a stale or zero total for a
              list nobody could load. */}
          {config.toolbarCount && !isError ? (
            <>
              {isLoading
                ? config.toolbarCount("—", "—")
                : config.toolbarCount(total, data.length)}
              <span className={styles.divider} />
            </>
          ) : null}

          {/* The complete refresh block — Updated stamp, manual Refresh, Auto
              cadence — renders on EVERY list, unconditionally, so a list never
              ships "Refresh" with no stamp, or a stamp with no Auto control. A
              resource with no lifecycle state of its own still gets the
              control — it defaults to Off (`config.autoRefreshDefault`) and
              issues no polling until the user asks for it. */}
          <div className={styles.refreshControls}>
            <span className={styles.refreshUpdated}>
              Updated{" "}
              <span className={styles.refreshUpdatedTime}>{updatedText}</span>
            </span>
            <Button
              variant="ghost"
              size="sm"
              title="Refresh now"
              iconLeft={<RefreshIcon size={15} strokeWidth={1.7} />}
              onClick={() => refreshNow(false)}
            >
              Refresh
            </Button>
            <span className={styles.refreshAuto}>
              <span className={styles.refreshAutoLabel}>Auto</span>
              <SegmentedControl
                size="sm"
                aria-label="Auto-refresh interval"
                value={autoRefresh}
                options={AUTO_OPTIONS}
                onChange={handleAutoChange}
              />
            </span>
          </div>

          <div className={styles.columnsControl}>
            {colMenu ? (
              <div
                className={styles.colBackdrop}
                aria-hidden="true"
                onClick={() => setColMenu(false)}
              />
            ) : null}
            <Button
              variant="outline"
              size="sm"
              aria-haspopup="menu"
              aria-expanded={colMenu}
              iconLeft={<Glyph name="columns" size={16} strokeWidth={1.6} />}
              iconRight={<ChevronDownIcon size={14} strokeWidth={2} />}
              onClick={() => setColMenu((open) => !open)}
            >
              Columns
            </Button>
            {colMenu ? (
              <div className={styles.colPanel}>
                <div className={styles.colPanelHead}>
                  <span id={config.colvisTitleId} className={styles.colPanelTitle}>
                    Show columns
                  </span>
                  <button
                    type="button"
                    className={styles.colPanelReset}
                    onClick={resetCols}
                  >
                    Reset
                  </button>
                </div>
                <div role="menu" aria-labelledby={config.colvisTitleId}>
                  {allColumns.map((c) => {
                    const on = effVis[c.key];
                    const locked = c.colClass === "locked";
                    return (
                      <button
                        key={c.key}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={on}
                        disabled={locked}
                        className={styles.colRow}
                        onClick={locked ? undefined : () => toggleCol(c.key)}
                      >
                        <span
                          className={cn(
                            styles.colRowCheck,
                            on && styles.colRowCheckOn,
                            locked && styles.colRowCheckLocked,
                          )}
                        >
                          {on ? (
                            <CheckIcon size={11} strokeWidth={2.8} />
                          ) : null}
                        </span>
                        <span className={styles.colRowLabel}>{c.header}</span>
                        {c.hint ? (
                          <span
                            className="ml-auto rounded-[var(--radius-sm)] bg-[var(--color-surface-muted)] px-[var(--space-1)] font-[family-name:var(--font-heading)] text-[length:var(--fs-xs)] uppercase tracking-[var(--ls-wide)] text-[var(--text-muted)]"
                            title={c.hint.title}
                          >
                            {c.hint.label}
                          </span>
                        ) : null}
                        {/* An always-shown (locked) column carries the lock marker
                            on EVERY list. The marker means column visibility
                            ("Always shown"), not permission. */}
                        {locked ? (
                          <span
                            className={styles.colRowLock}
                            title="Always shown"
                          >
                            <Glyph name="lock" size={13} strokeWidth={1.7} />
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        </div>
  );

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        {config.subtitle ? (
          <div className={styles.headerMain}>
            <h1 className={styles.title}>
              <span className={styles.titleIcon}>
                <Icon size={26} strokeWidth={1.6} />
              </span>
              {config.title}
            </h1>
            <p className={styles.subtitle}>{config.subtitle}</p>
          </div>
        ) : (
          <h1
            className={styles.title}
            style={
              config.titleMarginBottom ? { marginBottom: config.titleMarginBottom } : undefined
            }
          >
            <span className={styles.titleIcon}>
              <Icon size={26} strokeWidth={1.6} />
            </span>
            {config.title}
          </h1>
        )}
        {config.createHref ? (
          <Link href={config.createHref}>
            <Button variant="primary" iconLeft={<PlusIcon size={18} strokeWidth={1.8} />}>
              {config.createLabel}
            </Button>
          </Link>
        ) : (
          config.headerActions?.()
        )}
      </div>

      {toolbar}

      {body}

      {ctrl?.renderDialogs?.()}
    </div>
  );
}
