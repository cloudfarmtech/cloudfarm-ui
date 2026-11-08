"use client";

/**
 * ImageListView — data container for the Images (Glance v2) list. Wires the live
 * direct-Glance read (`GET /v2/images`, paged + transient poll) into the
 * config-driven generic `ResourceListClient`. No layout lives here — visuals
 * live in `image-config.tsx` (chrome via `resource-list.module.css`) and
 * `image-list-controller.tsx` (selection bar / row menu / delete dialogs).
 * Mirrors NetworkListView/VmListView. The `admin` role read adds the Owner
 * column (`buildImagesConfig`) + the Deactivate/Reactivate row actions
 * (`useImagesListController`) — both keyed off the same flag via the two
 * module-level config variants below, composed here so `image-config.tsx`
 * never has to import the controller (no config↔controller cycle).
 */

import { useState } from "react";
import { useImageList } from "@/hooks/use-images";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import { ResourceListClient } from "./ResourceListClient";
import { buildImagesConfig, type ImagesConfig } from "./image-config";
import { useImagesListController } from "./image-list-controller";
import type { ListControllerDeps } from "./_lib/list-adapter";
import type { ImageRow } from "./image-config";

// Named module-scope custom hooks (not inline closures) so the generic's
// `config.useController?.(deps)` call site invokes a real `use*` function —
// same shape as servers' `useController: useServersListController`. Both call
// the SAME underlying controller with an identical hook sequence, so an admin
// flip mid-session (config swap on the mounted instance) can never change
// hook order.
function useImagesControllerUser(deps: ListControllerDeps<ImageRow>) {
  return useImagesListController(deps, false);
}
function useImagesControllerAdmin(deps: ListControllerDeps<ImageRow>) {
  return useImagesListController(deps, true);
}

// Two static config variants — the Owner column and the Deactivate/Reactivate
// row actions are both gated on the same `admin` flag, so config + controller
// stay in lockstep by construction.
const IMAGES_CONFIG_USER: ImagesConfig = {
  ...buildImagesConfig(false),
  useController: useImagesControllerUser,
};
const IMAGES_CONFIG_ADMIN: ImagesConfig = {
  ...buildImagesConfig(true),
  useController: useImagesControllerAdmin,
};

export function ImageListView() {
  const { admin } = useSessionSnapshot();

  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useImageList(autoRefreshMs);

  const config = admin ? IMAGES_CONFIG_ADMIN : IMAGES_CONFIG_USER;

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
