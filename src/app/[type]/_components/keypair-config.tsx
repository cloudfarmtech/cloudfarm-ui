"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { KeyPairIcon, PlusIcon, KpGlyph, KP_PATH } from "@/components/icons";
import { opTitle, VERBS } from "@/lib/notifications";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import { useKeypairActions } from "@/hooks/use-keypair-actions";
import { useKeypairDetail } from "@/hooks/use-keypairs";

import { CopyCell } from "./cells";
import { KeyPairNameCell, TypeBadge, typeLabel, type KeypairType } from "./keypair-cells";
import { CreateKeyPairDialog } from "./CreateKeyPairDialog";
import { ImportKeyPairDialog } from "./ImportKeyPairDialog";
import { ViewKeyPairDialog } from "./ViewKeyPairDialog";
import type { GenericResourceConfig, ListControllerDeps } from "./_lib/list-adapter";
import type { FilterFieldConfig, ListColumnOf } from "./_lib/list-config";
import { keypairDeleteGate, type KeypairEditGateSession } from "./_lib/keypair-edit-gate";
import rlStyles from "../resource-list.module.css";
import styles from "./keypair.module.css";
import { ListEmpty, ListLoading } from "./states";
import { KEY_PAIRS_LOADING } from "./list-loading-columns";

/* ---------------------------------- types --------------------------------- */

export interface KeypairRow {
  /** Stable row id (mapped from Nova's per-user name+fingerprint). */
  id: string;
  /** `keypair.name` — the row identity (opens View-details). */
  name: string;
  /** `keypair.type` — ssh | x509. */
  type: KeypairType;
  /** `keypair.fingerprint` — mono, copy affordance. */
  fp: string;
  /** `keypair.created_at`, pre-formatted for display ("04 Jun 2026") — the
   *  list column's date-only density. */
  created: string;
  /** `keypair.created_at`, raw ISO — the View dialog's Created row renders
   *  the full date AND time from this, never from the pre-formatted
   *  date-only `created` above. `null` when Nova omitted it (LIST at MV
   *  2.79, before the per-name GET enriches the row). */
  createdAt: string | null;
  /** `keypair.user_id` — admin/all-users context only. */
  user: string;
  /** `keypair.public_key` — dialog-only (View details); never a column. */
  pub: string;
}

export type ListColumn = ListColumnOf<KeypairRow>;

/* ------------------------ config-owned copy (not generic) ----------------- */
// These strings have no slot on `GenericResourceConfig` (Import is a KeyPair-only
// concept the generic doesn't model) — kept as plain module constants that the
// bespoke render functions below close over, instead of excess properties on the
// typed config object.

const CREATE_LABEL = "Create Key Pair";
const IMPORT_LABEL = "Import Key Pair";
const EMPTY_TITLE = "No key pairs yet";
const EMPTY_MESSAGE =
  "Create a new key pair to have one generated for you, or import a public key you already manage. You’ll select it when you launch an instance.";
const EMPTY_FILTERED_TEXT = "No key pairs match your filters";

/* --------------------------------- columns -------------------------------- */
// Default visible: Name (locked) · Fingerprint · Type.
// Optional (column popover, hidden): Created · User (admin sessions only, see
// `keypairAdminColumn` below). Name needs a live `onView` closure (opens the
// View dialog, whose open-state lives in `useKeypairsListController`) so it is
// built inside the hook (`buildNameColumn`), NOT here as a static column — a
// static config-level closure has no lint-safe way to reach per-render dialog
// state without mutating a module-scope variable (forbidden by
// `react-hooks/immutability`). Fingerprint · Type · Created have no such need
// and stay static.
// No status column, no project column — key pairs are per-user and stateless.

const bodyColumns: ListColumn[] = [
  {
    key: "fp",
    header: "Fingerprint",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.fp,
    cell: (r) => <CopyCell value={r.fp} label="fingerprint" muted />,
  },
  {
    key: "type",
    header: "Type",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => typeLabel(r.type),
    cell: (r) => <TypeBadge type={r.type} />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.created,
    cell: (r) => <span className={styles.createdCell}>{r.created}</span>,
  },
];

/** Admin/all-users-only optional column, appended by `useKeypairsListController`
 *  when the session carries an admin role. Not part of `bodyColumns`. */
export const keypairAdminColumn: ListColumn = {
  key: "user",
  header: "User",
  colClass: "optional",
  sortable: true,
  sortAccessor: (r) => r.user,
  cell: (r) => <CopyCell value={r.user} label="user" muted />,
};

const filterFields: FilterFieldConfig<KeypairRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "type",
    label: "Type",
    options: [
      { value: "ssh", label: "SSH" },
      { value: "x509", label: "X.509" },
    ],
    getValue: (r) => r.type,
  },
];

/* ------------------------------ placeholder data -------------------------- */

const PUB_RSA =
  "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQDb2pK9Vr5xQ8nW3yU0aJ6oRtZ1cM4dF7gP2eK9sX0bH5iL8mN3qT6wY1uC4vE7rA0jD2fG5hI8kB3lO6pS9xZ aQ7wE2rT4yU6iO8pA1sD3fG5hJ7kL9zX0cV2bN4mQ6wE8rT0yU2iO4pA6sD8fG jenkins@ci-01";
const PUB_CERT = [
  "-----BEGIN CERTIFICATE-----",
  "MIIDXTCCAkWgAwIBAgIJAKL0UG+0a1B2MA0GCSqGSIb3DQEBCwUAMEUxCzAJBgNV",
  "BAYTAlVTMRMwEQYDVQQIDApDYWxpZm9ybmlhMSEwHwYDVQQKDBhJbnRlcm5ldCBX",
  "aWRnaXRzIFB0eSBMdGQwHhcNMjUwNjA0MDAwMDAwWhcNMjcwNjA0MDAwMDAwWjBF",
  "MQswCQYDVQQGEwJVUzETMBEGA1UECAwKQ2FsaWZvcm5pYTEhMB8GA1UECgwYSW50",
  "ZXJuZXQgV2lkZ2l0cyBQdHkgTHRkMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIB",
  "CgKCAQEA0Z3VS5JJcds3xfnB+Zk7Tn1m9aQpY8WuR4tL2cF6gH9iK0jD3eG5hI8k",
  "B3lO6pS9xZaQ7wE2rT4yU6iO8pA1sD3fG5hJ7kL9zX0cV2bN4mQ6wE8rT0yU2iO",
  "-----END CERTIFICATE-----",
].join("\n");

// Placeholder rows (five SSH + one X.509, across created dates and users) for
// the generic's fallback shape; the live Nova os-keypairs list replaces them.
const placeholderRows: KeypairRow[] = [
  { id: "k1", name: "prod-deploy", type: "ssh", fp: "3a:bf:9c:7e:1d:42:08:b5:6c:e9:af:30:71:2c:84:dd", created: "04 Jun 2026", createdAt: "2026-06-04T09:12:00Z", user: "svc-deploy", pub: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIH7Qm0r2vL9pXcWb3y8eK0sQn4tZ1aRjUo6mC2dF5gP deploy@cloudfarm" },
  { id: "k2", name: "jenkins-ci", type: "ssh", fp: "7e:11:a0:3d:5f:82:c4:96:0b:dd:21:48:6a:9c:e3:07", created: "09 Jun 2026", createdAt: "2026-06-09T14:47:00Z", user: "svc-ci", pub: PUB_RSA },
  { id: "k3", name: "backup-agent", type: "ssh", fp: "c2:48:9b:1e:77:30:a5:6d:e0:42:8f:13:bb:5c:90:71", created: "12 Jun 2026", createdAt: "2026-06-12T08:30:00Z", user: "svc-backup", pub: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILr8Wq3vN5pX1cM4dF7gP2eK9sX0bH5iL8mN3qT6wY1u backup@agent" },
  { id: "k4", name: "laptop-2025", type: "ssh", fp: "f0:5d:23:8a:61:4c:9e:07:b2:38:dd:46:71:0a:c5:92", created: "18 Jun 2026", createdAt: "2026-06-18T17:05:00Z", user: "user.one", pub: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK2jD3eG5hI8kB3lO6pS9xZaQ7wE2rT4yU6iO8pA1sD user.one@laptop" },
  { id: "k5", name: "smartcard-admin", type: "x509", fp: "b1:77:0c:42:9d:3e:56:a8:14:f0:2b:6d:88:31:c9:55", created: "21 Jun 2026", createdAt: "2026-06-21T11:58:00Z", user: "user.three", pub: PUB_CERT },
  { id: "k6", name: "legacy-rsa", type: "ssh", fp: "9d:34:e1:50:22:7b:46:8c:03:af:5e:18:69:d2:71:40", created: "24 Jun 2026", createdAt: "2026-06-24T20:41:00Z", user: "user.two", pub: PUB_RSA },
];

/* ------------------------------ bespoke slots ------------------------------ */
// Loading goes through the shared `ListLoading`; see `list-loading-columns.ts`
// for the per-column spec.

/* ------------------------------- controller -------------------------------- */
// Owns every stateful KeyPair concern: the Name column's onView, the header's
// Import+Create buttons, the true-empty state's CTAs, the row-actions dropdown,
// the bulk selection bar's Delete-all, and the four dialogs
// (Create/Import/View/Delete). Called directly by `KeyPairListView` (a real
// top-level hook call, not routed through `config.useController`) so every
// piece below is a genuine closure over this render's `useState` — no
// module-scope mutation (which `react-hooks/immutability` forbids) is needed
// to give the header/empty/name-column slots access to the dialog-open state.
export interface KeypairListController {
  columns: ListColumn[];
  headerActions: () => ReactNode;
  renderEmpty: () => ReactNode;
  renderSelectionBar: (selected: Set<string | number>, clear: () => void) => ReactNode;
  renderRowActions: (row: KeypairRow) => ReactNode;
  renderDialogs: () => ReactNode;
}

export function useKeypairsListController(
  deps: ListControllerDeps<KeypairRow>,
  admin: boolean,
  gateSession: KeypairEditGateSession,
): KeypairListController {
  const { byId } = deps;
  const router = useRouter();

  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [view, setView] = useState<KeypairRow | null>(null);
  const [del, setDel] = useState<ConfirmTarget[] | null>(null);
  const clearSelectionRef = useRef<() => void>(() => {});

  const { removeKeypairs } = useKeypairActions();
  // The LIST's `view` row is enough to open the dialog instantly (name, type,
  // fingerprint, public key); the per-name GET is the only Nova call that
  // carries `created_at` (and a stable `user_id`), so the View dialog reads
  // the enriched row once it lands and keeps the list row as a fallback —
  // deleted-between-list-and-open (404) or still in flight.
  const viewDetail = useKeypairDetail(view?.name);
  const viewRow = viewDetail.row ?? view;

  const openCreate = useCallback(() => setCreateOpen(true), []);
  const openImport = useCallback(() => setImportOpen(true), []);

  // Name (locked, opens View) + body columns + User (admin sessions only).
  const columns = useMemo<ListColumn[]>(() => {
    const nameColumn: ListColumn = {
      key: "name",
      header: "Name",
      colClass: "locked",
      sortable: true,
      sortAccessor: (r) => r.name,
      cell: (r) => <KeyPairNameCell name={r.name} onView={() => setView(r)} />,
    };
    const cols = [nameColumn, ...bodyColumns];
    return admin ? [...cols, keypairAdminColumn] : cols;
  }, [admin]);

  const headerActions = useCallback((): ReactNode => (
    <div className={styles.headerActions}>
      <Button
        variant="outline"
        iconLeft={<KpGlyph d={KP_PATH.upload} size={17} sw={1.7} />}
        onClick={openImport}
      >
        {IMPORT_LABEL}
      </Button>
      <Button variant="primary" iconLeft={<PlusIcon size={18} strokeWidth={1.8} />} onClick={openCreate}>
        {CREATE_LABEL}
      </Button>
    </div>
  ), [openImport, openCreate]);

  const renderEmpty = useCallback((): ReactNode => (
    <ListEmpty
      icon={<KeyPairIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
      title={EMPTY_TITLE}
      message={EMPTY_MESSAGE}
      /* Two CTAs — Create and Import — which the createHref/onClick pair
         cannot express, so they ride in the `action` slot. */
      action={
        <div className={styles.emptyCtas}>
        <Button variant="primary" iconLeft={<PlusIcon size={18} strokeWidth={1.8} />} onClick={openCreate}>
          {CREATE_LABEL}
        </Button>
        <Button
          variant="outline"
          iconLeft={<KpGlyph d={KP_PATH.upload} size={17} sw={1.7} />}
          onClick={openImport}
        >
          {IMPORT_LABEL}
        </Button>
        </div>
      }
    />
  ), [openCreate, openImport]);

  // Live Nova create / import / delete (each pinned < microversion 2.92 so the
  // Create reveal's server-side generation keeps working). Create/import own
  // their inline verbatim errors inside their dialogs; success toasts route
  // through the central copy.ts grammar (opTitle/VERBS).

  // List-only resource (no per-id key-pair detail route) → the collection deep-link.
  const openKeyPairs = useCallback(
    () => ({ label: "Open key pairs", onClick: () => router.push("/key-pairs") }),
    [router],
  );

  const handleCreated = useCallback(
    (name: string) => {
      toast.success(
        opTitle("success", { verb: VERBS.create, type: "key-pairs", name }),
        `${name} is ready to select when launching instances.`,
        { action: openKeyPairs() },
      );
    },
    [openKeyPairs],
  );

  const handleImported = useCallback(
    (name: string) => {
      toast.success(
        opTitle("success", { verb: VERBS.import, type: "key-pairs", name }),
        `${name} is registered and ready to select.`,
        { action: openKeyPairs() },
      );
    },
    [openKeyPairs],
  );

  // Nova has NO batch delete — a fan-out DELETE per name. All outcomes (single,
  // bulk-all-success, bulk-all-fail, bulk-partial) are reported through the
  // tracked Sonner operations store inside removeKeypairs.
  const handleDeleteConfirm = useCallback(
    async (targets: ConfirmTarget[]) => {
      clearSelectionRef.current();
      await removeKeypairs(targets);
    },
    [removeKeypairs],
  );

  const renderRowActions = useCallback((r: KeypairRow): ReactNode => {
    const gate = keypairDeleteGate(r, gateSession);
    const items: DropdownItemSpec[] = [
      { label: "View details", icon: <KpGlyph d={KP_PATH.eye} size={16} sw={1.7} />, onClick: () => setView(r) },
      { divider: true },
      {
        label: "Delete",
        icon: <KpGlyph d={KP_PATH.trash} size={16} sw={1.7} />,
        danger: true,
        disabled: !gate.editable,
        hint: gate.editable ? undefined : LOCK_REASON_SHORT[gate.lockReason ?? "not-owned"],
        onClick: gate.editable ? () => setDel([{ id: r.id, name: r.name }]) : undefined,
      },
    ];
    return <Dropdown align="right" width={200} items={items} />;
  }, [gateSession]);

  const renderSelectionBar = useCallback(
    (selected: Set<string | number>, clear: () => void): ReactNode => {
      clearSelectionRef.current = clear;
      const targets = Array.from(selected).map((id) => byId[id as string]).filter(Boolean);
      const m = targets.length;
      const elig = targets.filter((r) => keypairDeleteGate(r, gateSession).editable);
      const disabled = elig.length === 0;
      const title =
        elig.length === 0
          ? "None of your selected key pairs can be deleted"
          : elig.length < m
            ? `Applies to ${elig.length} of ${m}. The other ${m - elig.length} are skipped.`
            : `Delete all ${m}`;
      return (
        <div className={rlStyles.selBar}>
          <span className={rlStyles.selCount}>{m} selected</span>
          <span className={rlStyles.divider} />
          <ReasonTooltip reason={title}>
            <Button
              variant="danger"
              size="sm"
              disabled={disabled}
              iconLeft={<KpGlyph d={KP_PATH.trash} size={15} sw={1.7} />}
              onClick={disabled ? undefined : () => setDel(elig.map((t) => ({ id: t.id, name: t.name })))}
            >
              Delete
            </Button>
          </ReasonTooltip>
          <span className={rlStyles.selSpacer} />
          <Button variant="ghost" size="sm" onClick={() => clear()}>Clear</Button>
        </div>
      );
    },
    [byId, gateSession],
  );

  const renderDialogs = useCallback((): ReactNode => (
    <>
      <CreateKeyPairDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />

      <ImportKeyPairDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleImported}
      />

      <ViewKeyPairDialog
        open={view != null}
        onClose={() => setView(null)}
        keypair={viewRow}
        admin={admin}
      />

      <ConfirmDialog
        open={del != null}
        onOpenChange={(o) => { if (!o) setDel(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="key-pairs"
        targets={del ?? []}
        consequence="Instances already using this key keep their access. This only removes it from new-instance selection. This action cannot be undone."
        onConfirm={() => del && handleDeleteConfirm(del)}
      />
    </>
  ), [createOpen, importOpen, view, viewRow, del, admin, handleCreated, handleImported, handleDeleteConfirm]);

  return { columns, headerActions, renderEmpty, renderSelectionBar, renderRowActions, renderDialogs };
}

/* ------------------------------- config map ------------------------------- */
// Static base config, the single source of truth for every resource-invariant
// field. `columns`/`headerActions`/`renderEmpty`/`useController` are the pieces
// that genuinely depend on live dialog state; `KeyPairListView` composes those
// from `useKeypairsListController`'s output into the live config it actually
// passes to `ResourceListClient` (mirrors the "admin-augmented config" pattern
// for the admin-only column, extended to the other dialog-state-dependent
// slots this resource needs).

export const keypairsConfig: GenericResourceConfig<KeypairRow> = {
  type: "key-pairs",
  apiResource: "os-keypairs",
  apiPath: "/os-keypairs",
  title: "Key Pairs",
  subtitle: "SSH and X.509 keys",
  icon: KeyPairIcon,
  createLabel: CREATE_LABEL,
  filterPlaceholder: "Filter by name or type…",
  filterFields,
  columns: bodyColumns,
  placeholderRows,
  numericSortKeys: [],
  storageKey: "cf-keypairs-colvis",
  colvisTitleId: "cf-kp-colvis-title",
  columnStorageKey: "cf-keypairs-cols",
  density: "compact",
  refreshMessage: "Showing the latest key pairs.",
  emptyTitle: EMPTY_TITLE,
  emptyMessage: EMPTY_MESSAGE,
  emptyFilteredText: EMPTY_FILTERED_TEXT,
  renderLoading: () => <ListLoading {...KEY_PAIRS_LOADING} />,
  errorLabel: "key pairs",
  errorServiceLabel: "compute",
};
