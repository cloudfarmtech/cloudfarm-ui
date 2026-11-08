"use client";

/**
 * FlavorListView — data container for the read-only Flavors list. Calls the
 * `useFlavorList` TanStack Query hook (the only place server state is read for
 * this screen — the live Nova `flavors/detail` list at MV 2.79, joined against
 * the skyline `flavor_families` taxonomy for the derived Category), then feeds
 * the generic `ResourceListClient` the rows + loading / empty / error wiring.
 * READ-ONLY — no create / delete / manage-access. No layout lives here.
 *
 * Owns the one piece of state the generic can't: the View dialog's open row.
 * The Name column (a "locked" column with a click-to-view button) and the row
 * kebab's "View details" item both need to open the SAME dialog instance, and
 * `config.columns` is read directly off the `config` prop by `ResourceListClient`
 * (no hook of its own) — so the Name column's `onView` handler and the
 * controller's `renderRowActions`/`renderDialogs` must all close over the exact
 * same `[view, setView]` state. That state therefore lives HERE, and the whole
 * `GenericResourceConfig` (columns, controller, filter surface — everything that
 * depends on `taxonomyAbsent` or `view`) is rebuilt via `useMemo` whenever either
 * changes, so `config.useController`'s returned `renderDialogs` never closes over
 * a stale `view`. (`config.useController` itself calls no React hooks — it is a
 * plain closure factory over this state, which is why calling it unconditionally
 * from `ResourceListClient`, every render, is safe — see `_lib/list-adapter.ts`.)
 */

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { useFlavorList } from "@/hooks/use-flavors";
import { ResourceListClient } from "./ResourceListClient";
import { ViewFlavorDialog } from "./ViewFlavorDialog";
import {
  buildFlavorNameColumn,
  buildFlavorRowActions,
  flavorBodyColumns,
  flavorFilterFields,
  flavorPlaceholderRows,
  FLAVOR_NUMERIC_SORT_KEYS,
  FLAVORS_EMPTY_FILTERED_TEXT,
  FLAVORS_EMPTY_MESSAGE,
  FLAVORS_EMPTY_TITLE,
  FLAVORS_FILTER_PLACEHOLDER,
  FLAVORS_FILTER_PLACEHOLDER_NO_TAXONOMY,
  FLAVORS_ICON,
  FLAVORS_SUBTITLE,
  FLAVORS_TITLE,
  renderFlavorsEmpty,
  type FlavorListConfig,
  type FlavorRow,
} from "./flavor-config";
import { canLaunchFlavor, defaultFlavorSort } from "./_lib/flavor-format";
import { ListLoading } from "./states";
import { FLAVORS_LOADING } from "./list-loading-columns";

export function FlavorListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, taxonomyAbsent, refetch, dataUpdatedAt } = useFlavorList(autoRefreshMs);
  const router = useRouter();

  // Deep-link to the instance-create flow with the flavor preselected. Disabled
  // flavors never launch (the kebab item is disabled-with-reason).
  const launch = useCallback(
    (r: FlavorRow) => {
      if (!canLaunchFlavor(r)) return;
      router.push(`/servers/new?flavor=${encodeURIComponent(r.id)}`);
    },
    [router],
  );

  const [view, setView] = useState<FlavorRow | null>(null);

  const config = useMemo<FlavorListConfig>(() => {
    const bodyColumns = taxonomyAbsent
      ? flavorBodyColumns.filter((c) => c.key !== "category")
      : flavorBodyColumns;
    const filterFields = flavorFilterFields.filter((f) =>
      taxonomyAbsent ? f.key !== "category" : true,
    );

    return {
      type: "flavors",
      apiResource: "flavors",
      apiPath: "/extension/flavors",
      title: FLAVORS_TITLE,
      subtitle: FLAVORS_SUBTITLE,
      icon: FLAVORS_ICON,
      createLabel: "",
      filterPlaceholder: taxonomyAbsent
        ? FLAVORS_FILTER_PLACEHOLDER_NO_TAXONOMY
        : FLAVORS_FILTER_PLACEHOLDER,
      filterFields,
      columns: [buildFlavorNameColumn(setView), ...bodyColumns],
      placeholderRows: flavorPlaceholderRows,
      numericSortKeys: FLAVOR_NUMERIC_SORT_KEYS,
      defaultSort: defaultFlavorSort,
      storageKey: "cf-flavors-colvis",
      colvisTitleId: "cf-fl-colvis-title",
      columnStorageKey: "cf-flavors-cols",
      density: "compact",
      selectable: false,
      refreshMessage: "Showing the latest flavors.",
      emptyTitle: FLAVORS_EMPTY_TITLE,
      emptyMessage: FLAVORS_EMPTY_MESSAGE,
      emptyFilteredText: FLAVORS_EMPTY_FILTERED_TEXT,
      renderEmpty: renderFlavorsEmpty,
      renderLoading: () => <ListLoading {...FLAVORS_LOADING} />,
      errorLabel: "flavors",
      errorServiceLabel: "compute",
      // Not a real hook — a closure over this component's `view`/`setView`/
      // `launch`/`taxonomyAbsent`. Rebuilt (along with the rest of `config`)
      // whenever `view` or `taxonomyAbsent` changes so `renderDialogs` always
      // reads the current `view`. See the file-header note.
      useController: () => ({
        renderRowActions: buildFlavorRowActions(setView, launch),
        renderDialogs: () => (
          <ViewFlavorDialog
            open={view != null}
            onClose={() => setView(null)}
            flavor={view}
            taxonomyAbsent={taxonomyAbsent}
            onLaunch={launch}
          />
        ),
      }),
    };
  }, [taxonomyAbsent, view, launch]);

  return (
    <ResourceListClient
      config={config}
      rows={rows}
      isLoading={isLoading}
      isError={isError}
      onRetry={refetch}
      onRefresh={refetch}
      onAutoRefreshChange={setAutoRefreshMs}
      lastUpdatedAt={dataUpdatedAt}
    />
  );
}
