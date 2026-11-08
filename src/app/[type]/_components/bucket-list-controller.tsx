"use client";

/**
 * bucket-list-controller.tsx — builds the render-ready bucket-list config from
 * the live state `BucketListView` owns (the three dialogs, the endpoint read,
 * the delete target).
 *
 * A plain factory, not a hook: everything it needs is closed over from
 * `BucketListView`'s own hooks, so it calls none itself. The header CTA, the
 * toolbar action, the empty-state CTA and the row menu all need live setters,
 * which is why the static `bucketsConfig` export cannot be handed to
 * `ResourceListClient` as-is.
 *
 * NO selection bar — `selectable: false`. Swift refuses to delete a non-empty
 * bucket and offers no recursive variant, so a multi-select delete fails
 * partially by construction on most real selections. See `bucket-config.tsx`.
 */

import type * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { BucketIcon, PlusIcon, SgGlyph, SG_PATH } from "@/components/icons";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { VERBS } from "@/lib/notifications";
import { formatCount, formatSize } from "@/lib/format";

import type { ListController } from "./_lib/list-adapter";
import type { BucketRow } from "@/hooks/use-buckets";
import { bucketsConfig } from "./bucket-config";
import { CreateBucketDialog } from "./CreateBucketDialog";
import { S3AccessDialog } from "./S3AccessDialog";
import { ListEmpty } from "./states";
import kp from "./keypair.module.css";

export interface BucketsControllerArgs {
  rows: BucketRow[];

  createOpen: boolean;
  setCreateOpen: (open: boolean) => void;
  /** Verbatim RGW error from the last failed create, rendered inline in the
   *  Create dialog (null hides the region). */
  createError: string | null;
  /** The bucket the S3 access dialog is about, or null for the project-level
   *  view. The empty state has no row to scope to, so it opens the dialog with no
   *  subject. `s3Open` is what opens it, not this. */
  s3For: BucketRow | null;
  setS3For: (row: BucketRow | null) => void;
  /** Whether the S3 access dialog is open. Separate from `s3For` so a
   *  subject-less open is expressible. */
  s3Open: boolean;
  setS3Open: (open: boolean) => void;
  /** The bucket awaiting delete confirmation, or null. */
  del: BucketRow | null;
  setDel: (row: BucketRow | null) => void;

  /** S3 endpoint read — only issued while the dialog is open. */
  endpoint: string | null;
  endpointLoading: boolean;
  endpointError: boolean;
  /** Region shown in the S3 dialog. */
  region: string | null;
  /** Deep-link from the S3 dialog to the EC2/S3 credential surface. */
  onOpenSettings: () => void;

  /** Fire-and-forget from the Create dialog (`keepOpenOnSubmit`). */
  onCreate: (name: string) => void;
  /** Tracked single delete. Never throws. */
  removeBucket: (name: string) => Promise<void>;
}

export function buildBucketsConfig(args: BucketsControllerArgs) {
  const { setCreateOpen, setS3Open } = args;

  return {
    ...bucketsConfig,
    // S3 access is per-bucket, in each row's actions menu — the dialog names the bucket
    // and its command lists that bucket, so a project-level toolbar button would be scoped
    // to nothing.
    headerActions: () => (
      <div className={kp.headerActions}>
        <Button
          variant="primary"
          iconLeft={<PlusIcon size={18} strokeWidth={1.8} />}
          onClick={() => setCreateOpen(true)}
        >
          {bucketsConfig.createLabel}
        </Button>
      </div>
    ),
    renderEmpty: () => (
      <ListEmpty
        icon={<BucketIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
        title={bucketsConfig.emptyTitle}
        message={bucketsConfig.emptyMessage}
        // Two actions, so the built-in single button is replaced. The second one is the
        // bucket-less S3 view: with no bucket yet, project-level S3 access is the thing a
        // user actually needs next.
        action={
          <>
            <Button
              variant="primary"
              iconLeft={<PlusIcon size={16} strokeWidth={1.9} />}
              onClick={() => setCreateOpen(true)}
            >
              {bucketsConfig.createLabel}
            </Button>
            <Button variant="outline" onClick={() => setS3Open(true)}>
              View S3 access
            </Button>
          </>
        }
      />
    ),
    useController: () => buildBucketsController(args),
  };
}

function buildBucketsController(args: BucketsControllerArgs): ListController<BucketRow> {
  const {
    rows,
    createOpen,
    setCreateOpen,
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
    onOpenSettings,
    onCreate,
    removeBucket,
  } = args;

  function renderRowActions(r: BucketRow): React.ReactNode {
    // S3 access carries the `info` glyph: the dialog is reference information about the
    // bucket, not an operation, so no bespoke "API endpoint" mark exists. It stays on a
    // System bucket for the same reason — the operator may legitimately read from one with
    // a client.
    const items: DropdownItemSpec[] = [
      {
        label: "S3 access",
        icon: <SgGlyph d={SG_PATH.info} size={16} sw={1.7} />,
        onClick: () => {
          setS3For(r);
          setS3Open(true);
        },
      },
    ];

    // Delete is ABSENT on a System bucket, not held closed. A disabled control
    // is one refactor away from being re-enabled on a bucket a platform service
    // owns; an item that was never handed to the menu cannot be.
    if (!r.system) {
      items.push(
        { divider: true },
        {
          label: "Delete",
          icon: <SgGlyph d={SG_PATH.trash} size={16} sw={1.7} />,
          danger: true,
          onClick: () => setDel(r),
        },
      );
    }
    return <Dropdown align="right" width={230} items={items} />;
  }

  function renderDialogs(): React.ReactNode {
    return (
      <>
        <CreateBucketDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          existingNames={rows.map((r) => r.name)}
          submitError={createError}
          onCreate={onCreate}
        />

        <S3AccessDialog
          bucket={s3For}
          open={s3Open}
          onClose={() => {
            setS3Open(false);
            setS3For(null);
          }}
          endpoint={endpoint}
          isLoading={endpointLoading}
          isError={endpointError}
          region={region}
          onOpenSettings={onOpenSettings}
        />

        <ConfirmDialog
          open={del != null}
          onOpenChange={(o) => {
            if (!o) setDel(null);
          }}
          tone="destructive"
          verb={VERBS.delete}
          resourceType="buckets"
          targets={del ? [{ id: del.id, name: del.name }] : []}
          // Facts band — Objects and Size, so the operator sees what will make the delete
          // fail BEFORE it does. It is also why there is no type-to-confirm gate: that gate
          // is for a delete that destroys data, and this one cannot — Swift 409s unless the
          // bucket is already empty.
          facts={
            del
              ? [
                  { label: "Objects", value: formatCount(del.objectCount) ?? "—" },
                  { label: "Size", value: formatSize(del.bytes, "B") ?? "—" },
                ]
              : undefined
          }
          consequence="Everything in this bucket must be deleted first. This action cannot be undone."
          onConfirm={() => {
            if (!del) return;
            void removeBucket(del.name);
          }}
        />
      </>
    );
  }

  return { renderRowActions, renderDialogs };
}
