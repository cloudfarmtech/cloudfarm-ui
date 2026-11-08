"use client";

/**
 * BucketListView — data + state container for the bucket list (`/buckets`).
 *
 * Calls `useBucketList` (the fully-paged Swift account listing) and
 * `useBucketActions` (create + tracked single delete), owns the three dialogs'
 * state, and renders the shared `ResourceListClient` chrome through a config
 * built fresh each render by `buildBucketsConfig`.
 *
 * Object storage absent from the service catalog renders the non-retryable
 * `unavailable` state instead of the retryable load error, by an
 * explicit `hasService("swift")` catalog probe: `swiftBase()` throws the SAME
 * code-less Error for a missing catalog entry AND for a session with no active
 * project, so keying the copy off the error's shape would mislabel one of them.
 */

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { hasService } from "@/lib/openstack/catalog";
import { formatSwiftError } from "@/lib/openstack/swift";

import { useBucketActions } from "@/hooks/use-bucket-actions";
import { useBucketList, useObjectStoreEndpoint } from "@/hooks/use-buckets";
import { useScope } from "@/hooks/use-overview";
import { ResourceListClient } from "./ResourceListClient";
import { ListUnavailable } from "./states";
import {
  BUCKETS_CATALOG_MISSING_MESSAGE,
  BUCKETS_CATALOG_MISSING_TITLE,
} from "./bucket-config";
import { buildBucketsConfig } from "./bucket-list-controller";
import type { BucketRow } from "@/hooks/use-buckets";

export function BucketListView() {
  const router = useRouter();
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useBucketList(autoRefreshMs);
  const { createBucket, removeBucket } = useBucketActions();

  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // The BUCKET whose S3 dialog is open — per-bucket, not a project-level
  // open/closed flag.
  const [s3For, setS3For] = useState<BucketRow | null>(null);
  // Open is its own state: the empty-state entry point has no bucket to be
  // "about", so a null subject cannot mean closed.
  const [s3Open, setS3Open] = useState(false);
  const [del, setDel] = useState<BucketRow | null>(null);

  const { region } = useScope();

  // Only read the catalog while the dialog is open — a screen nobody opens it
  // on never issues the call.
  const {
    endpoint,
    isLoading: endpointLoading,
    isError: endpointError,
  } = useObjectStoreEndpoint(s3Open);

  // Fire-and-forget: the FormDialog-based Create dialog does not await this
  // (`keepOpenOnSubmit`). On success we close it ourselves; on failure we set
  // the verbatim RGW message into `createError` and leave the dialog open with
  // the user's input intact.
  const handleCreate = useCallback(
    (name: string) => {
      setCreateError(null);
      void (async () => {
        try {
          await createBucket({ name });
          setCreateOpen(false);
        } catch (err) {
          setCreateError(formatSwiftError(err));
        }
      })();
    },
    [createBucket],
  );

  const closeCreate = useCallback(() => {
    setCreateOpen(false);
    setCreateError(null);
  }, []);

  const config = useMemo(
    () =>
      buildBucketsConfig({
        rows,
        createOpen,
        setCreateOpen: (open) => (open ? setCreateOpen(true) : closeCreate()),
        createError,
        s3For,
        setS3For,
        s3Open,
        setS3Open,
        del,
        setDel,
        endpoint,
        endpointLoading,
        endpointError,
        region,
        onOpenSettings: () => router.push("/settings/ec2"),
        onCreate: handleCreate,
        removeBucket,
      }),
    [
      rows,
      createOpen,
      closeCreate,
      createError,
      s3For,
      s3Open,
      del,
      endpoint,
      endpointLoading,
      endpointError,
      region,
      handleCreate,
      removeBucket,
      router,
    ],
  );

  const finalConfig = hasService("swift")
    ? config
    : {
        ...config,
        renderError: () => (
          <ListUnavailable
            title={BUCKETS_CATALOG_MISSING_TITLE}
            message={BUCKETS_CATALOG_MISSING_MESSAGE}
          />
        ),
      };

  return (
    <ResourceListClient
      config={finalConfig}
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
