"use client";

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { DataTable, type TableColumn } from "@/components/ui/data-table";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { SettingsSectionCard } from "@/components/patterns/SettingsSectionCard";
import { PlusIcon, KpGlyph, KP_PATH } from "@/components/icons";
import { opTitle, VERBS } from "@/lib/notifications";
import {
  useApplicationCredentialList,
  useApplicationCredentialActions,
  type AppCredRow,
} from "@/hooks/use-application-credentials";

import { CreateApplicationCredentialDialog } from "./CreateApplicationCredentialDialog";
import settings from "../_components/settings.module.css";
import styles from "./application-credentials.module.css";

/* --------------------------------- copy ----------------------------------- */
// Section header and lead.
const TITLE = "Application Credentials";
const LEAD = "Project scoped application credentials";
const CREATE_LABEL = "Create credential";
const EMPTY_TITLE = "No application credentials yet";
const EMPTY_BODY =
  "Create a scoped credential to authenticate the CLI, Terraform, or CI without your password. The secret is shown once, at creation.";
// Load failure: the friendly retry line, never a raw service name + HTTP code
// (CONTRIBUTING.md, "Required states").
const ERROR_TITLE = "Couldn’t load application credentials";
const ERROR_BODY = "The identity service is unavailable. Retry in a moment.";

/* -------------------------------- columns --------------------------------- */

const columns: TableColumn<AppCredRow>[] = [
  {
    key: "name",
    header: "Name",
    sortable: true,
    sortAccessor: (r) => r.name,
    cell: (r) => <span className={styles.nameCell}>{r.name}</span>,
  },
  {
    key: "expires",
    header: "Expires",
    sortable: true,
    sortAccessor: (r) => r.expiresIso ?? "",
    cell: (r) => (
      <span className={styles.mutedCell} title={r.expiresIso ?? "Never expires"}>
        {r.expires}
      </span>
    ),
  },
  {
    key: "unrestricted",
    header: "Access",
    sortable: true,
    sortAccessor: (r) => (r.unrestricted ? 1 : 0),
    cell: (r) =>
      r.unrestricted ? (
        <Badge tone="warning" size="sm">Unrestricted</Badge>
      ) : (
        <Badge tone="neutral" size="sm">Restricted</Badge>
      ),
  },
  {
    key: "scope",
    header: "Project",
    sortable: true,
    sortAccessor: (r) => r.scope,
    cell: (r) => <span className={styles.mutedCell}>{r.scope}</span>,
  },
];

/* -------------------------------- section --------------------------------- */

export function ApplicationCredentialsSection() {
  const { rows, isLoading, isError, refetch } = useApplicationCredentialList();
  const { removeCredentials } = useApplicationCredentialActions();

  const [createOpen, setCreateOpen] = React.useState(false);
  const [del, setDel] = React.useState<ConfirmTarget[] | null>(null);
  const clearSelectionRef = React.useRef<(() => void) | null>(null);

  const byId = React.useMemo(
    () => new Map(rows.map((r) => [r.id, r] as const)),
    [rows],
  );

  const handleCreated = React.useCallback((name: string) => {
    toast.success(
      opTitle("success", { verb: VERBS.create, type: "application-credentials", name }),
      `${name} is ready to use with the CLI, Terraform, or CI.`,
    );
  }, []);

  const handleDeleteConfirm = React.useCallback(
    async (targets: ConfirmTarget[]) => {
      await removeCredentials(targets.map((t) => ({ id: t.id, name: t.name })));
      clearSelectionRef.current?.();
    },
    [removeCredentials],
  );

  const selectionBar = React.useCallback(
    (selected: Set<string | number>, clear: () => void): React.ReactNode => {
      clearSelectionRef.current = clear;
      const targets = Array.from(selected)
        .map((id) => byId.get(id as string))
        .filter((r): r is AppCredRow => Boolean(r));
      const n = targets.length;
      return (
        <div className={styles.selBar}>
          <span className={styles.selCount}>{n} selected</span>
          <Button
            variant="danger"
            size="sm"
            iconLeft={<KpGlyph d={KP_PATH.trash} size={15} sw={1.7} />}
            onClick={() => setDel(targets.map((t) => ({ id: t.id, name: t.name })))}
          >
            Delete
          </Button>
          <span className={styles.selSpacer} />
          <Button variant="ghost" size="sm" onClick={() => clear()}>
            Clear
          </Button>
        </div>
      );
    },
    [byId],
  );

  const rowActions = React.useCallback(
    (r: AppCredRow) => {
      const items: DropdownItemSpec[] = [
        {
          label: "Delete",
          icon: <KpGlyph d={KP_PATH.trash} size={16} sw={1.7} />,
          danger: true,
          onClick: () => setDel([{ id: r.id, name: r.name }]),
        },
      ];
      return <Dropdown align="right" width={160} items={items} />;
    },
    [],
  );

  const createButton = (
    <Button variant="primary" iconLeft={<PlusIcon size={18} strokeWidth={1.8} />} onClick={() => setCreateOpen(true)}>
      {CREATE_LABEL}
    </Button>
  );

  /* -------------------------------- body ---------------------------------- */
  const state = isLoading
    ? "loading"
    : isError
      ? "error"
      : rows.length === 0
        ? "empty"
        : "ready";

  const body = (
    <SettingsSectionCard
      state={state}
      skeletonBars={[styles.skelName, styles.skelMid, styles.skelEnd]}
      errorTitle={ERROR_TITLE}
      errorBody={ERROR_BODY}
      onRetry={refetch}
      emptyGlyph="application-credentials"
      emptyTitle={EMPTY_TITLE}
      emptyBody={EMPTY_BODY}
      emptyAction={createButton}
    >
      <DataTable<AppCredRow>
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        rowActions={rowActions}
        selectable
        selectionBar={selectionBar}
        density="compact"
      />
    </SettingsSectionCard>
  );

  return (
    <div>
      <div className={settings.sectionHeaderRow}>
        <div className={settings.sectionHeaderText}>
          <h2 className={settings.sectionTitle}>{TITLE}</h2>
          <p className={settings.sectionLead}>{LEAD}</p>
        </div>
        {state === "ready" ? createButton : null}
      </div>

      {body}

      <CreateApplicationCredentialDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />

      <ConfirmDialog
        open={del != null}
        onOpenChange={(o) => { if (!o) setDel(null); }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="application-credentials"
        targets={del ?? []}
        consequence="Any CLI, Terraform, or CI using this credential loses access immediately. This action cannot be undone."
        onConfirm={() => del && handleDeleteConfirm(del)}
      />
    </div>
  );
}
