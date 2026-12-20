"use client";

/**
 * BucketsDetailClient.tsx — the Object Storage OBJECT BROWSER,
 * `/buckets/[name]?prefix=…`.
 *
 * A FILE-MANAGER archetype, not the detail-family accordion: header, toolbar,
 * one table, a drop target. It therefore composes `DataTable` / `Breadcrumb` /
 * `ListEmpty` / the dialog patterns rather than `DetailHeader` + `Accordion`.
 *
 * ── What is deliberately NOT here ────────────────────────────────────────────
 * **Change ACL** and **Rotate signing key** are absent rather than disabled.
 * `setBucketPublic` and `bucketMeta`'s `readAcl` exist in `swift.ts` but no
 * screen calls them.
 *
 * ── The four constraints Swift imposes on this shape ─────────────────────────
 *  1. **No numbered pagination.** `marker` is a cursor, not an offset — there
 *     is no page count and nothing to count towards, so the footer appends via
 *     Load more.
 *  2. **The total is whole-bucket.** `x-container-object-count` is per bucket,
 *     so the meta line shows at the ROOT only; inside a prefix it is absent,
 *     not zero.
 *  3. **Sorting is client-side over the LOADED set** and says so in the footer
 *     whenever the order departs from the server's continuation order.
 *  4. **A folder is a listing artefact.** It has no size and no timestamp
 *     (MissDash on both) and deleting one means expanding the prefix first.
 */

import * as React from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";

import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { DataTable, type SortState, type TableColumn } from "@/components/ui/data-table";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { SYSTEM_REASON } from "@/app/[type]/_components/bucket-cells";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { GenerateDialog } from "@/components/patterns/GenerateDialog";
import { ViewDialog } from "@/components/patterns/ViewDialog";
import { MissDash } from "@/components/patterns/ValueCell";
import { Glyph, RefreshIcon, SearchIcon, SingleBucketIcon } from "@/components/icons";
import { VERBS } from "@/lib/notifications";
import { formatCount, formatDateTime, formatSize } from "@/lib/format";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useBucketActions } from "@/hooks/use-bucket-actions";
import { useObjectMutations } from "@/hooks/use-object-mutations";
import { useUnfinishedUploads } from "@/hooks/use-unfinished-uploads";
import { useFolderLevel } from "@/hooks/use-folder-level";
import { useS3Uploads } from "@/hooks/use-s3-uploads";
import type { ConflictResolution } from "./_lib/upload-conflicts";
import {
  SHARE_EXPIRIES,
  SHARE_EXPIRY_DEFAULT,
  useObjectLinks,
} from "@/hooks/use-object-links";
import { useBucketDetail, type BucketDetail } from "@/hooks/use-bucket-detail";
import { useBucketObjects, type BrowserEntry } from "@/hooks/use-bucket-objects";
import {
  useBucketObjectActions,
  useDeleteExpansion,
  type DeleteExpansion,
} from "@/hooks/use-bucket-object-actions";
import type { BulkDeleteResult as BulkDeleteOutcome } from "@/lib/openstack/swift";
import {
  readDroppedFiles,
  type PendingUpload,
} from "@/hooks/use-bucket-uploads";

import { ListEmpty, ListFilteredEmpty, ListLoading } from "../../_components/states";
import { BUCKETS_DETAIL_LOADING } from "../../_components/list-loading-columns";
import { DetailLoadError, DetailNotFound } from "./detail-chrome";
import {
  DeleteEntriesDialog,
  DeleteReportDialog,
  DropOverlay,
  LoadMoreButton,
  MoveObjectDialog,
  NewFolderDialog,
  RenameObjectDialog,
  UnfinishedUploadsDialog,
  UploadDialog,
  type DeleteOutcome,
  type UploadConflict,
  type UnfinishedUpload,
  OverwriteDialog,
} from "./buckets-detail-dialogs";
import {
  browserRows,
  bucketMetaLine,
  folderTrail,
  footerSummary,
  loadedCount,
  rowKey,
  type BrowserSort,
} from "./buckets-detail-view";
import styles from "./buckets-detail.module.css";

const BACK_LABEL = "Back to Object Storage";

type OpenDialog =
  | { kind: "upload" }
  | { kind: "deleteEntries"; targets: BrowserEntry[] }
  | { kind: "deleteBucket" }
  | { kind: "object"; row: BrowserEntry }
  | { kind: "share"; row: BrowserEntry }
  | { kind: "newFolder" }
  | { kind: "rename"; row: BrowserEntry }
  | { kind: "move"; row: BrowserEntry }
  | { kind: "unfinished" }
  | { kind: "deleteReport"; outcome: DeleteOutcome }
  | null;

/* --------------------------------- screen ---------------------------------- */

export interface BucketsDetailScreenProps {
  bucketName: string;
  bucket: BucketDetail | null;
  prefix: string;
  entries: BrowserEntry[];
  isLoading: boolean;
  isNotFound: boolean;
  isError: boolean;
  hasMore: boolean;
  isLoadingMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onRefresh: () => void;
  onBack: () => void;
  /** Navigate to another prefix inside this bucket. */
  onNavigate: (prefix: string) => void;
  /** Upload a set of files into the current prefix. */
  onUpload: (files: PendingUpload[]) => void;
  /** Resolves the per-key outcome so the confirm can open the report. */
  onDeleteEntries: (
    targets: BrowserEntry[],
    expansion: DeleteExpansion,
  ) => Promise<BulkDeleteOutcome | null>;
  onDeleteBucket: () => void;
  /** The overwrite decision the running drop is waiting on, or null. */
  conflict: UploadConflict | null;
  conflictKeepName: string;
  onResolveConflict: (resolution: ConflictResolution, applyToAll: boolean) => void;
}

export function BucketsDetailScreen({
  bucketName,
  bucket,
  prefix,
  entries,
  isLoading,
  isNotFound,
  isError,
  hasMore,
  isLoadingMore,
  onLoadMore,
  onRetry,
  onRefresh,
  onBack,
  onNavigate,
  onUpload,
  onDeleteEntries,
  onDeleteBucket,
  conflict,
  conflictKeepName,
  onResolveConflict,
}: BucketsDetailScreenProps) {
  const [find, setFind] = React.useState("");
  const [sort, setSort] = React.useState<BrowserSort>({ key: "name", dir: "asc" });
  const [selected, setSelected] = React.useState<Set<string | number>>(() => new Set());
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  // Leaving a folder must drop the selection with it: a checked row from the
  // previous prefix is invisible here and would join the next bulk delete.
  //
  // This is the whole detail SCREEN, not a dialog — there is no `open` prop
  // and no separable "body" to key/remount without restructuring the browser
  // table out of this component. Adjust state during render instead (React's
  // documented escape hatch, the same one `ConfirmDialog` uses to clear its
  // gate on close): no effect, no extra render the user could see stale state in.
  const folderKey = `${bucketName}:${prefix}`;
  const [prevFolderKey, setPrevFolderKey] = React.useState(folderKey);
  if (folderKey !== prevFolderKey) {
    setPrevFolderKey(folderKey);
    setSelected(new Set());
    setFind("");
  }

  // Download and Share are the same mechanism — one presigned URL — and both
  // need the EC2 key the console never creates. When it is missing the actions
  // still render and say so on use, rather than vanishing: an absent Download
  // would read as "this file cannot be downloaded", which is a different and
  // untrue statement.
  const links = useObjectLinks();
  const unfinished = useUnfinishedUploads(bucketName);

  const onDownload = React.useCallback(
    (row: BrowserEntry) => {
      void links.download(bucketName, row.name).catch((error: unknown) => {
        toast.error(
          "We couldn’t download the object.",
          { description: error instanceof Error ? error.message : undefined },
        );
      });
    },
    [links, bucketName],
  );
  // A depth counter, not a boolean: dragging over a child element fires
  // dragleave on the parent, and a boolean would flicker the overlay off.
  const [dragDepth, setDragDepth] = React.useState(0);

  const system = bucket?.system ?? false;
  const atRoot = prefix === "";

  const rows = React.useMemo(
    () => browserRows(entries, prefix, find, sort),
    [entries, prefix, find, sort],
  );
  const count = React.useMemo(() => loadedCount(entries, find), [entries, find]);
  const byKey = React.useMemo(() => {
    const map = new Map<string, BrowserEntry>();
    for (const row of rows) map.set(rowKey(row), row);
    return map;
  }, [rows]);

  const trail = folderTrail(prefix);
  const destination = prefix ? `${bucketName}/${prefix}` : `${bucketName}/`;

  /* ------------------------------ page states ----------------------------- */

  if (isLoading) {
    return (
      <div className={styles.page}>
        <ListLoading {...BUCKETS_DETAIL_LOADING} />
      </div>
    );
  }
  if (isNotFound) {
    return (
      <div className={styles.page}>
        <DetailNotFound
          title="This bucket doesn’t exist"
          body="It may have been deleted, or the name in the address is wrong."
          backLabel={BACK_LABEL}
          onBack={onBack}
        />
      </div>
    );
  }

  /* --------------------------------- header -------------------------------- */

  const metaLine = atRoot
    ? bucketMetaLine(
        bucket?.objectCount ?? null,
        bucket?.bytes ?? null,
        (v) => formatCount(v) ?? String(v),
        (v) => formatSize(v, "B") ?? String(v),
        bucket?.createdAt ? formatDateTime(bucket.createdAt) : null,
      )
    : null;

  // Mutating affordances are ABSENT on a System bucket, never disabled: a
  // disabled control is one refactor away from being re-enabled on a bucket a
  // platform service owns.
  const moreMenu: DropdownItemSpec[] = [
    {
      label: "New folder",
      icon: <Glyph name="folderOpen" size={16} strokeWidth={1.7} />,
      onClick: () => setDialog({ kind: "newFolder" }),
    },
    // ABSENT when there are none, not disabled: an always-present entry for a
    // surface that is empty for almost every operator is noise.
    ...(unfinished.uploads.length > 0
      ? [
          {
            label: `Unfinished uploads (${unfinished.uploads.length})`,
            icon: <Glyph name="upload" size={16} strokeWidth={1.7} />,
            onClick: () => setDialog({ kind: "unfinished" }),
          },
        ]
      : []),
    {
      label: "Delete",
      icon: <Glyph name="trash" size={16} strokeWidth={1.7} />,
      danger: true,
      onClick: () => setDialog({ kind: "deleteBucket" }),
    },
  ];

  const header = (
    <div className={styles.header}>
      <div className={styles.headerMain}>
        <div className={styles.titleRow}>
          {/* The bucket's own mark, leading its name the way every other
              detail page's `DetailHeader` leads with the resource glyph. This
              page is the file-manager archetype and builds its own header, so
              it carries the glyph itself rather than inheriting one.
              `SingleBucketIcon` (box), never the Object Storage stack: one
              bucket is the subject here, and the stack would name the
              collection the reader has just left. */}
          <span className={styles.titleIcon}>
            <SingleBucketIcon size={26} strokeWidth={1.6} aria-hidden="true" />
          </span>
          <h1 className={styles.title} title={bucketName}>
            {bucketName}
          </h1>
          {system ? (
            <AttributeMarker label="System" reason={SYSTEM_REASON} />
          ) : null}
        </div>
        {trail.length > 0 ? (
          <div className={styles.trail}>
            {/* The bucket name is the h1 and is never repeated here; the root
                crumb is "/" and links back to the bucket root. */}
            <Breadcrumb
              aria-label="Folder trail"
              items={trail.map((crumb) => ({
                key: crumb.prefix,
                label: crumb.label,
                title: crumb.prefix === "" ? "Bucket root" : crumb.label,
                onClick: () => onNavigate(crumb.prefix),
              }))}
            />
          </div>
        ) : null}
        {metaLine ? <p className={styles.bucketMeta}>{metaLine}</p> : null}
      </div>
      {!system && !isError ? (
        <div className={styles.headerActions}>
          <Button
            variant="primary"
            iconLeft={<Glyph name="upload" size={17} strokeWidth={1.8} />}
            onClick={() => setDialog({ kind: "upload" })}
          >
            Upload
          </Button>
          <Dropdown
            items={moreMenu}
            align="right"
            width={210}
            label="More actions"
            trigger={
              <Button
                variant="outline"
                iconLeft={<Glyph name="more" size={18} strokeWidth={1.9} />}
                iconRight={<Glyph name="chevronDown" size={14} strokeWidth={1.8} />}
              >
                More
              </Button>
            }
          />
        </div>
      ) : null}
    </div>
  );

  if (isError) {
    return (
      // No header: the listing did not load, so there is nothing to put a
      // breadcrumb under — no identity chrome over an object the screen could
      // not read. The card carries its own way back.
      <div className={styles.page}>
        <DetailLoadError
          title="Couldn’t load this folder"
          body="The object-storage service didn’t return the listing — retry in a moment."
          backLabel={BACK_LABEL}
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  /* -------------------------------- toolbar -------------------------------- */

  const toolbar = (
    <div className={styles.toolbar}>
      <div className={styles.findField}>
        <span className={styles.findGlyph}>
          <SearchIcon size={16} strokeWidth={1.7} aria-hidden="true" />
        </span>
        <Input
          className={styles.findInput}
          value={find}
          aria-label="Find by prefix in this folder"
          placeholder="Find by prefix in this folder…"
          onChange={(e) => setFind(e.target.value)}
        />
      </div>
      <div className={styles.toolbarSpacer} />
      <Button
        variant="ghost"
        size="sm"
        iconLeft={<RefreshIcon size={15} strokeWidth={1.7} />}
        title="Refresh now"
        onClick={onRefresh}
      >
        Refresh
      </Button>
    </div>
  );

  /* --------------------------------- empties ------------------------------- */
  // Empty REPLACES the table rather than filling it: with no rows there is no
  // ".."-only table to draw, and root and folder are distinct situations with
  // distinct copy.
  //
  // It becomes the page BODY rather than its own early return: `Dialogs` is
  // mounted once, below, so the upload report and the pending delete expansion
  // are not torn down when the first file lands and the empty panel gives way
  // to the table.
  let body: React.ReactNode;

  if (entries.length === 0 && !find) {
    const emptyPanel = atRoot ? (
      <ListEmpty
        icon={<SingleBucketIcon size={34} strokeWidth={1.5} aria-hidden="true" />}
        title="This bucket is empty"
        message={
          system
            ? "OpenStack services write to this bucket. Nothing has landed yet."
            : "Drop files anywhere on this page, or write to it from an S3 tool with the bucket’s endpoint."
        }
        action={
          system ? null : (
            <Button
              variant="primary"
              iconLeft={<Glyph name="upload" size={17} strokeWidth={1.8} />}
              onClick={() => setDialog({ kind: "upload" })}
            >
              Upload
            </Button>
          )
        }
      />
    ) : (
      <ListEmpty
        icon={<SingleBucketIcon size={34} strokeWidth={1.5} aria-hidden="true" />}
        title="This folder is empty"
        message="A folder disappears once nothing inside it is left, so upload something to keep it."
        action={
          system ? null : (
            <Button
              variant="primary"
              iconLeft={<Glyph name="upload" size={17} strokeWidth={1.8} />}
              onClick={() => setDialog({ kind: "upload" })}
            >
              Upload here
            </Button>
          )
        }
      />
    );

    body = emptyPanel;
  } else {

  /* --------------------------------- table --------------------------------- */

  const columns: TableColumn<BrowserEntry>[] = [
    {
      key: "name",
      header: "Name",
      sortable: true,
      cell: (row) => (
        <span className={styles.nameCell}>
          {row.kind === "object" ? (
            <span className={styles.objectName} title={row.label}>
              {row.label}
            </span>
          ) : (
            // A folder is marked by the LINK treatment alone — no glyph, no
            // chevron, no type chip. `..` uses the same treatment because it
            // navigates the same way.
            //
            // The accessible name says what the control DOES, because the
            // visible label alone cannot: a bucket can hold an object and a
            // folder of the same name in the same listing (`report` beside
            // `report/`), so "report" would announce two different rows
            // identically — and ".." would announce as "dot dot".
            <button
              type="button"
              className={styles.folderLink}
              aria-label={row.kind === "up" ? "Up one level" : `Open folder ${row.label}`}
              title={row.kind === "up" ? "Up one level" : `Open folder ${row.label}`}
              onClick={(e) => {
                e.stopPropagation();
                onNavigate(row.prefix ?? "");
              }}
            >
              {row.label}
            </button>
          )}
        </span>
      ),
    },
    {
      key: "modified",
      header: "Last modified",
      sortable: true,
      width: 220,
      // A folder holds no timestamp, and neither does the navigation row.
      cell: (row) =>
        row.modified ? (
          <span className={styles.modCell}>{formatDateTime(row.modified)}</span>
        ) : (
          <MissDash />
        ),
    },
    {
      key: "bytes",
      header: "Size",
      sortable: true,
      align: "right",
      width: 130,
      cell: (row) =>
        row.bytes == null ? (
          <MissDash />
        ) : (
          <span className={styles.sizeCell}>{formatSize(row.bytes, "B")}</span>
        ),
    },
  ];

  const sortState: SortState = { key: sort.key, dir: sort.dir };

  body = (
    <DataTable<BrowserEntry>
      columns={columns}
      data={rows}
      getRowId={rowKey}
      // Both halves are required. Passing `sort` alone leaves the table
      // uncontrolled, and its internal comparator would re-sort the array —
      // destroying folders-first and unpinning the ".." row.
      sort={sortState}
      onSortChange={(next) =>
        setSort({ key: (next.key ?? "name") as BrowserSort["key"], dir: next.dir })
      }
      // The column STAYS on a System bucket, held closed. The mutations it
      // would lead to are absent — no bulk bar, no writing row items — but the
      // table keeps the shape it has on every other bucket, so the columns do
      // not shift between the two.
      selectable
      selectionDisabled={system}
      selectionDisabledReason={system ? SYSTEM_REASON : undefined}
      // The ".." row is a navigation artefact with no object behind it: it must
      // not be reachable by a checkbox OR by select-all.
      isRowSelectable={(row) => row.kind !== "up"}
      selected={selected}
      onSelectedChange={setSelected}
      // An object row has no row-level action — only its folders and the ".."
      // artefact navigate. `isRowClickable` keeps object rows out of the
      // clickable cursor, tabIndex and focus ring entirely, so they never
      // offer a keyboard (or mouse) path to an action that does nothing.
      isRowClickable={(row) => row.kind !== "object"}
      onRowClick={(row) => onNavigate(row.prefix ?? "")}
      rowActions={(row) => {
        // A folder has no row menu at all: a recursive prefix delete is not an
        // API operation, and the reads below are about an object's own bytes.
        if (row.kind !== "object") return null;

        // A System bucket keeps exactly the two READS. Every other item is a
        // mutation and is ABSENT rather than disabled — including Share, which
        // is an act performed with the project's key rather than the plain link
        // Download is. This gate is per ITEM: the menu itself survives on a
        // System bucket.
        const reads = [
          {
            label: "Details",
            icon: <Glyph name="info" size={16} strokeWidth={1.7} />,
            onClick: () => setDialog({ kind: "object", row }),
          },
          {
            label: "Download",
            icon: <Glyph name="download" size={16} strokeWidth={1.7} />,
            onClick: () => onDownload(row),
          },
        ];

        return (
          <Dropdown
            align="right"
            width={218}
            label="Actions"
            items={
              system
                ? reads
                : [
                    ...reads,
                    {
                      label: "Share link",
                      icon: <Glyph name="share" size={16} strokeWidth={1.7} />,
                      onClick: () => setDialog({ kind: "share", row }),
                    },
                    {
                      label: "Rename",
                      icon: <Glyph name="pencil" size={16} strokeWidth={1.7} />,
                      onClick: () => setDialog({ kind: "rename", row }),
                    },
                    {
                      label: "Move",
                      icon: <Glyph name="arrowRight" size={16} strokeWidth={1.7} />,
                      onClick: () => setDialog({ kind: "move", row }),
                    },
                    {
                      label: "Delete",
                      icon: <Glyph name="trash" size={16} strokeWidth={1.7} />,
                      danger: true,
                      onClick: () => setDialog({ kind: "deleteEntries", targets: [row] }),
                    },
                  ]
            }
          />
        );
      }}
      selectionBar={
        system
          ? undefined
          : (sel, clear) => {
              const targets = [...sel]
                .map((key) => byKey.get(String(key)))
                .filter((entry): entry is BrowserEntry => entry != null);
              return (
                <div className={styles.selectionBar}>
                  <span className={styles.selectionCount}>{targets.length} selected</span>
                  <span className={styles.selectionRule} />
                  <Button
                    variant="danger"
                    size="sm"
                    iconLeft={<Glyph name="trash" size={15} strokeWidth={1.7} />}
                    onClick={() => setDialog({ kind: "deleteEntries", targets })}
                  >
                    Delete
                  </Button>
                  <div className={styles.selectionSpacer} />
                  <Button variant="ghost" size="sm" onClick={clear}>
                    Clear
                  </Button>
                </div>
              );
            }
      }
      footer={
        <div className={styles.footer}>
          <span className={styles.footerSummary}>{footerSummary(count, hasMore, sort)}</span>
          <div className={styles.footerSpacer} />
          {hasMore ? <LoadMoreButton onClick={onLoadMore} pending={isLoadingMore} /> : null}
        </div>
      }
      emptyText={
        <ListFilteredEmpty
          title="Nothing here matches that prefix"
          // The find runs over the LOADED entries only. The sort footer names the
          // same partial window and this message agrees with it, so a prefix that
          // exists three pages down does not read as absent.
          message={
            hasMore
              ? "Only the entries loaded so far were searched. Load more, or clear the prefix to see the whole folder."
              : "Clear the prefix to see the whole folder."
          }
        />
      }
    />
  );

  }
  return (
    <DropSurface
      system={system}
      dragDepth={dragDepth}
      setDragDepth={setDragDepth}
      destination={destination}
      onFiles={onUpload}
    >
      {header}
      {toolbar}
      {body}
      <Dialogs
        dialog={dialog}
        entries={entries}
        unfinishedUploads={unfinished.uploads}
        setDialog={setDialog}
        bucketName={bucketName}
        prefix={prefix}
        objectCount={bucket?.objectCount ?? null}
        bytes={bucket?.bytes ?? null}
        onUpload={onUpload}
        onDeleteEntries={onDeleteEntries}
        onDeleteBucket={onDeleteBucket}
        conflict={conflict}
        conflictKeepName={conflictKeepName}
        onResolveConflict={onResolveConflict}
        clearSelection={() => setSelected(new Set())}
        onRefresh={onRefresh}
      />
    </DropSurface>
  );
}

/* ------------------------------- drop surface ------------------------------- */

/**
 * The whole page is the drop target, which is why the handlers live on the page
 * wrapper rather than on the table. A Managed bucket registers none of them: an
 * inert overlay that appears and then refuses the drop would be a worse lie
 * than no overlay at all.
 */
function DropSurface({
  system,
  dragDepth,
  setDragDepth,
  destination,
  onFiles,
  children,
}: {
  system: boolean;
  dragDepth: number;
  setDragDepth: React.Dispatch<React.SetStateAction<number>>;
  destination: string;
  onFiles: (files: PendingUpload[]) => void;
  children: React.ReactNode;
}) {
  if (system) return <div className={styles.page}>{children}</div>;

  const stop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      className={styles.page}
      onDragEnter={(e) => {
        stop(e);
        setDragDepth((d) => d + 1);
      }}
      onDragOver={stop}
      onDragLeave={(e) => {
        stop(e);
        setDragDepth((d) => Math.max(0, d - 1));
      }}
      onDrop={(e) => {
        stop(e);
        setDragDepth(0);
        void readDroppedFiles(e.dataTransfer)
          .then((files) => {
            if (files.length > 0) onFiles(files);
          })
          // A drop the browser refuses to enumerate yields no files. Caught here
          // so it stays a no-op instead of an uncaught rejection no boundary sees.
          .catch(() => {});
      }}
    >
      {children}
      {dragDepth > 0 ? <DropOverlay destination={destination} /> : null}
    </div>
  );
}

/* --------------------------------- dialogs ---------------------------------- */

function Dialogs({
  dialog,
  setDialog,
  entries,
  unfinishedUploads,
  bucketName,
  prefix,
  objectCount,
  bytes,
  onUpload,
  onDeleteEntries,
  onDeleteBucket,
  conflict,
  conflictKeepName,
  onResolveConflict,
  clearSelection,
  onRefresh,
}: {
  dialog: OpenDialog;
  setDialog: (next: OpenDialog) => void;
  /** The loaded level, for the duplicate-name checks. */
  entries: BrowserEntry[];
  unfinishedUploads: UnfinishedUpload[];
  bucketName: string;
  prefix: string;
  /** Whole-bucket counters for the delete confirm's facts. `null` = unknown. */
  objectCount: number | null;
  bytes: number | null;
  onUpload: (files: PendingUpload[]) => void;
  /** Resolves the per-key outcome so the confirm can open the report. */
  onDeleteEntries: (
    targets: BrowserEntry[],
    expansion: DeleteExpansion,
  ) => Promise<BulkDeleteOutcome | null>;
  onDeleteBucket: () => void;
  /** The overwrite decision the running drop is waiting on, or null. */
  conflict: UploadConflict | null;
  conflictKeepName: string;
  onResolveConflict: (resolution: ConflictResolution, applyToAll: boolean) => void;
  clearSelection: () => void;
  /** Re-read the listing. Folder create, rename and move all change it, and no
   *  query key reaches it — see `useObjectMutations`. */
  onRefresh: () => void;
}) {
  const links = useObjectLinks();
  const [shareExpiry, setShareExpiry] = React.useState<string>(SHARE_EXPIRY_DEFAULT);
  const [shareLink, setShareLink] = React.useState<string | null>(null);
  // Stamped when the link is minted, not derived at render: the operator judges
  // the link by WHEN it dies, and "24 hours" counts from a moment they can no
  // longer see.
  const [shareExpiresAt, setShareExpiresAt] = React.useState<string | null>(null);
  const [shareError, setShareError] = React.useState<string | null>(null);
  const [sharePending, setSharePending] = React.useState(false);

  const mutations = useObjectMutations(onRefresh);
  const [moveDestination, setMoveDestination] = React.useState("");

  const shareRow = dialog?.kind === "share" ? dialog.row : null;
  const renameRow = dialog?.kind === "rename" ? dialog.row : null;
  const moveRow = dialog?.kind === "move" ? dialog.row : null;

  // The Move picker opens in the object's CURRENT folder, so the submit starts
  // held closed — seeding the root would arm a copy-then-delete on first click.
  React.useEffect(() => {
    if (moveRow) setMoveDestination(prefix);
  }, [moveRow, prefix]);

  // The picker BROWSES, so each level it shows is fetched for the level it is
  // standing in — not taken from the level the operator left behind.
  const moveLevel = useFolderLevel(bucketName, moveDestination, moveRow != null);

  const folderNames = entries.filter((e) => e.kind === "folder").map((e) => e.label);
  const objectNames = entries.filter((e) => e.kind === "object").map((e) => e.label);
  const objectRow = dialog?.kind === "object" ? dialog.row : null;

  // Every open starts from the choose stage: a link minted for a previous
  // object must never be shown under a new one's name.
  const closeShare = () => {
    setDialog(null);
    setShareLink(null);
    setShareExpiresAt(null);
    setShareError(null);
    setShareExpiry(SHARE_EXPIRY_DEFAULT);
  };

  const generateShare = async () => {
    if (!shareRow) return;
    setSharePending(true);
    setShareError(null);
    try {
      setShareLink(await links.share(bucketName, shareRow.name, Number(shareExpiry)));
      setShareExpiresAt(new Date(Date.now() + Number(shareExpiry) * 1000).toISOString());
    } catch (error) {
      setShareError(
        error instanceof Error ? error.message : "The link couldn’t be created.",
      );
    } finally {
      setSharePending(false);
    }
  };

  const deleteTargets = dialog?.kind === "deleteEntries" ? dialog.targets : [];
  const { expansion, isLoading: expanding, isError: expansionFailed } = useDeleteExpansion(
    bucketName,
    deleteTargets,
    dialog?.kind === "deleteEntries",
  );

  return (
    <>
      {/* Object detail — the reads the listing already returns.

          Row ORDER: the facts about the object first, its address last. The ETag sits
          in the technical zone rather than beside them — it is an integrity token,
          not something an operator reads at a glance — and it carries NO quotes: the
          store wraps it in them as transport syntax, and they are not part of the
          value.

          Labelled ETag and never MD5: a multipart object's is `<md5>-<N>` and
          is not the object's MD5 at all, so "MD5" would be a lie for exactly
          the large files multipart upload introduces.

          NO footer and NO action: this dialog READS an object, and Download
          already sits on the row the operator opened it from. */}
      <ViewDialog
        open={objectRow != null}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        resourceType="object"
        subject={objectRow?.label}
        icon={<Glyph name="file" size={18} strokeWidth={1.6} />}
        rows={
          objectRow
            ? [
                { label: "Size", value: objectRow.bytes, type: "size", from: "B" },
                {
                  label: "Content type",
                  value: objectRow.contentType ?? "application/octet-stream",
                },
                { label: "Last modified", value: objectRow.modified ?? null, type: "datetime" },
                {
                  label: "Path",
                  value: `${bucketName}/${objectRow.name}`,
                  type: "mono",
                  copyable: true,
                  copyLabel: "Copy object path",
                },
              ]
            : []
        }
        technical={
          objectRow?.etag ? [{ label: "ETag", value: objectRow.etag, type: "mono" }] : undefined
        }
      />

      {/* Share — one presigned link. The expiry list stops at 7 days because
          that is the gateway's hard ceiling; offering more would mint a request
          the store refuses. The list ending there IS the statement. */}
      <GenerateDialog
        open={shareRow != null}
        onClose={closeShare}
        verb="Share"
        resourceType="share link"
        subject={shareRow?.label}
        icon={<Glyph name="share" size={18} strokeWidth={1.7} />}
        stage={shareLink ? "result" : "choose"}
        pending={sharePending}
        context={
          shareRow
            ? [
                { label: "Object", value: `${bucketName}/${shareRow.name}`, mono: true },
                ...(shareExpiresAt
                  ? [{ label: "Expires", value: formatDateTime(shareExpiresAt) }]
                  : []),
              ]
            : []
        }
        choice={{
          label: "Link expires in",
          id: "share-expiry",
          control: (
            <Select
              id="share-expiry"
              value={shareExpiry}
              onChange={(e) => setShareExpiry(e.target.value)}
            >
              {SHARE_EXPIRIES.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          ),
        }}
        notice="Anyone with the link can download this object until it expires. It can’t be revoked on its own once you have shared it."
        noticeTone="warning"
        generateLabel="Create link"
        onGenerate={() => void generateShare()}
        value={shareLink ?? undefined}
        valueLabel="Share link"
        copyLabel="Copy link"
        error={shareError}
      />

      <UnfinishedUploadsDialog
        open={dialog?.kind === "unfinished"}
        bucket={bucketName}
        uploads={unfinishedUploads}
        onClose={() => setDialog(null)}
        onAbort={(upload) => {
          setDialog(null);
          void mutations.abortUpload(bucketName, upload.key, upload.uploadId);
        }}
        onAbortAll={() => {
          setDialog(null);
          for (const upload of unfinishedUploads) {
            void mutations.abortUpload(bucketName, upload.key, upload.uploadId);
          }
        }}
      />

      <DeleteReportDialog
        open={dialog?.kind === "deleteReport"}
        bucket={bucketName}
        outcome={dialog?.kind === "deleteReport" ? dialog.outcome : null}
        onClose={() => setDialog(null)}
      />

      <NewFolderDialog
        open={dialog?.kind === "newFolder"}
        bucket={bucketName}
        prefix={prefix}
        existingFolders={folderNames}
        onClose={() => setDialog(null)}
        onSubmit={(name) => void mutations.createFolder(bucketName, prefix, name)}
      />

      <RenameObjectDialog
        open={renameRow != null}
        target={renameRow}
        siblingNames={objectNames}
        onClose={() => setDialog(null)}
        onSubmit={(target, nextLabel) =>
          void mutations.renameObject(bucketName, target.name, nextLabel)
        }
      />

      <MoveObjectDialog
        open={moveRow != null}
        bucket={bucketName}
        prefix={prefix}
        target={moveRow}
        destination={moveDestination}
        // One level at a time, fetched for wherever the picker currently is.
        folders={moveLevel.folders.map((name) => ({ name }))}
        foldersState={moveLevel.state}
        onFoldersRetry={moveLevel.refetch}
        onDestinationChange={setMoveDestination}
        onClose={() => setDialog(null)}
        onSubmit={(target, destination) =>
          void mutations.moveObject(bucketName, target.name, destination)
        }
      />

      <UploadDialog
        open={dialog?.kind === "upload"}
        bucket={bucketName}
        prefix={prefix}
        onClose={() => setDialog(null)}
        onSubmit={onUpload}
      />

      <DeleteEntriesDialog
        open={dialog?.kind === "deleteEntries"}
        targets={deleteTargets}
        expansion={expansion}
        expanding={expanding}
        expansionFailed={expansionFailed}
        onClose={() => setDialog(null)}
        onConfirm={(resolved) => {
          void onDeleteEntries(deleteTargets, resolved).then((outcome) => {
            // Only when the store actually REFUSED something. A clean delete
            // already said so in its toast, and a report over it would be a
            // dialog announcing that nothing went wrong.
            if (!outcome || outcome.errors.length === 0) return;
            const refused = new Set(outcome.errors.map(([key]: [string, string]) => key));
            setDialog({
              kind: "deleteReport",
              outcome: {
                deleted: resolved.names.filter((name) => !refused.has(name)),
                failed: outcome.errors.map(([key, message]: [string, string]) => ({ key, code: "", message })),
              },
            });
          });
          clearSelection();
          setDialog(null);
        }}
      />

      {/* The bucket delete: the same ungated contract as the list's row Delete.
          Swift refuses unless the bucket is already empty, so there is nothing
          for a type-to-confirm gate to protect — and the facts show what
          will make it fail before it does. Both are `—` when RGW reported no
          counters; a fabricated 0 would read as "safe to delete". */}
      <ConfirmDialog
        open={dialog?.kind === "deleteBucket"}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="buckets"
        targets={[{ id: bucketName, name: bucketName }]}
        facts={[
          { label: "Objects", value: formatCount(objectCount) ?? "—" },
          { label: "Size", value: formatSize(bytes, "B") ?? "—" },
        ]}
        consequence="Everything in this bucket must be deleted first. This action cannot be undone."
        onConfirm={() => {
          setDialog(null);
          onDeleteBucket();
        }}
      />

      {/* The overwrite decision. The runner parks on it: a choice made half-way
          through a drop cannot un-replace what already landed. */}
      <OverwriteDialog
        open={conflict != null}
        conflict={conflict}
        keepName={conflictKeepName}
        onClose={() => onResolveConflict("skip", false)}
        onResolve={onResolveConflict}
      />
    </>
  );
}

/* ---------------------------------- client ---------------------------------- */

export function BucketsDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const bucketName = decodeURIComponent(params.id ?? "");
  const prefix = search.get("prefix") ?? "";

  const { session, resolved } = useAuthenticatedSession();

  const detail = useBucketDetail(bucketName);
  const listing = useBucketObjects(bucketName, prefix);
  // The S3 runner reports progress in the app-root tray, which outlives a
  // route change, and an upload that would overwrite something asks first.
  const uploads = useS3Uploads(listing.refresh);
  const objectActions = useBucketObjectActions(bucketName, listing.refresh);
  const { removeBucket } = useBucketActions();

  const navigate = React.useCallback(
    (next: string) => {
      const query = next ? `?prefix=${encodeURIComponent(next)}` : "";
      router.push(`/buckets/${encodeURIComponent(bucketName)}${query}`);
    },
    [bucketName, router],
  );

  const refresh = React.useCallback(() => {
    detail.refetch();
    listing.refresh();
  }, [detail, listing]);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="buckets">
      <BucketsDetailScreen
        bucketName={bucketName}
        bucket={detail.bucket}
        prefix={prefix}
        entries={listing.entries}
        // The bucket read owns not-found and the listing owns the folder, so a
        // transient listing failure can never claim the bucket is gone.
        isLoading={detail.isLoading || listing.isLoading}
        isNotFound={detail.isNotFound}
        isError={detail.isError || listing.isError}
        hasMore={listing.hasMore}
        isLoadingMore={listing.isLoadingMore}
        onLoadMore={listing.loadMore}
        onRetry={refresh}
        onRefresh={refresh}
        onBack={() => router.push("/buckets")}
        onNavigate={navigate}
        onUpload={(files) => void uploads.upload(bucketName, prefix, files)}
        onDeleteEntries={(targets, expansion) => {
          return objectActions.removeEntries(targets, expansion);
        }}
        onDeleteBucket={() => {
          void removeBucket(bucketName);
          router.push("/buckets");
        }}
        conflict={uploads.pendingConflict}
        conflictKeepName={uploads.keepName}
        onResolveConflict={uploads.resolveConflict}
      />
    </ConsoleShell>
  );
}
