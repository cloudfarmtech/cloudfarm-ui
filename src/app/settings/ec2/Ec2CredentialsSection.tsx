"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { DataTable, type TableColumn } from "@/components/ui/data-table";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { SecretField } from "@/components/patterns/SecretField";
import { SettingsSectionCard } from "@/components/patterns/SettingsSectionCard";
import { PlusIcon, KpGlyph, KP_PATH } from "@/components/icons";
import { VERBS } from "@/lib/notifications";
import { useEc2Credentials } from "@/hooks/use-ec2-credentials";
import type { Ec2Credential } from "@/lib/openstack/keystone";

import settings from "../_components/settings.module.css";
import styles from "./ec2-credentials.module.css";

/* --------------------------------- copy ----------------------------------- */
// Casing splits by slot: the nav label and this HEADING are Title Case, naming
// the surface the way the sibling "Application Credentials" does; everything that
// reads as running prose about the collection — lead, CTA, empty and error —
// stays sentence case.
const TITLE = "EC2 Credentials";
const LEAD =
  "EC2 credentials for accessing Object Storage with S3-compatible clients";
const CREATE_LABEL = "Create EC2 credentials";
// Empty / error titles name the COLLECTION ("EC2 credentials") to match the
// header + CTA; the individual row is still an "access key".
const EMPTY_TITLE = "No EC2 credentials yet";
const EMPTY_BODY =
  "Create an access key to authenticate S3/EC2-compatible tooling against object storage. The access and secret keys are shown here, masked at rest and revealable at any time.";
// Load failure: the friendly retry line, never a raw service name + HTTP code
// (CONTRIBUTING.md, "Required states"). Curly apostrophe, no period.
const ERROR_TITLE = "Couldn’t load EC2 credentials";
const ERROR_BODY = "The identity service is unavailable. Retry in a moment.";

// SecretField mono size for the EC2 table cells (--fs-cell-meta).
const MONO = "var(--fs-cell-meta)";

/* -------------------------------- columns --------------------------------- */
// Access key: always shown (revealable=false), copy-only — not a secret.
// Secret key: masked at rest with a reveal toggle (re-fetchable, not one-time).
const columns: TableColumn<Ec2Credential>[] = [
  {
    key: "access",
    header: "Access key",
    sortable: true,
    sortAccessor: (r) => r.access,
    cell: (r) => (
      <SecretField value={r.access} revealable={false} truncate monoSize={MONO} />
    ),
  },
  {
    key: "secret",
    header: "Secret key",
    cell: (r) => <SecretField value={r.secret} truncate monoSize={MONO} />,
  },
];

/* -------------------------------- section --------------------------------- */

export function Ec2CredentialsSection() {
  const { credentials, isLoading, isError, refetch, create, isCreating, remove } =
    useEc2Credentials();

  const [del, setDel] = React.useState<ConfirmTarget[] | null>(null);

  const handleDeleteConfirm = React.useCallback(() => {
    if (del) void remove(del.map((t) => ({ access: t.id })));
  }, [del, remove]);

  const rowActions = React.useCallback(
    (r: Ec2Credential) => {
      const items: DropdownItemSpec[] = [
        {
          label: "Delete access key",
          icon: <KpGlyph d={KP_PATH.trash} size={16} sw={1.7} />,
          danger: true,
          onClick: () => setDel([{ id: r.access, name: r.access }]),
        },
      ];
      return <Dropdown align="right" width={180} items={items} />;
    },
    [],
  );

  const CreateButton = (
    <Button
      variant="primary"
      iconLeft={<PlusIcon size={18} strokeWidth={1.8} />}
      onClick={create}
      disabled={isCreating}
    >
      {CREATE_LABEL}
    </Button>
  );

  /* -------------------------------- body ---------------------------------- */
  const state = isLoading
    ? "loading"
    : isError
      ? "error"
      : credentials.length === 0
        ? "empty"
        : "ready";

  const body = (
    <SettingsSectionCard
      state={state}
      skeletonBars={[styles.skelKey, styles.skelSecret]}
      errorTitle={ERROR_TITLE}
      errorBody={ERROR_BODY}
      onRetry={refetch}
      emptyGlyph="ec2"
      emptyTitle={EMPTY_TITLE}
      emptyBody={EMPTY_BODY}
      emptyAction={CreateButton}
    >
      <DataTable<Ec2Credential>
        columns={columns}
        data={credentials}
        getRowId={(r) => r.access}
        rowActions={rowActions}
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
        {state === "ready" ? CreateButton : null}
      </div>

      {body}

      <ConfirmDialog
        open={del != null}
        onOpenChange={(o) => {
          if (!o) setDel(null);
        }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="access-keys"
        targets={del ?? []}
        consequence="Any S3/EC2 tooling using this access key loses access immediately. This action cannot be undone."
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}
