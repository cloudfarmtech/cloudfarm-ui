"use client";

/**
 * SecretContainerDetailClient — `/secret-containers/[id]`.
 *
 * The counterpart of `KeyManagerDetailClient` and built on the same shell:
 * `DetailBackLink`, `DetailHeader`, `SectionState`, `SubResourceTable`,
 * `DetailField`/`ValueCell`, `DetailSkeleton`/`DetailNotFound`/
 * `DetailLoadError`, `ConfirmDialog`, `FormDialog`. Every piece is an approved
 * pattern; this file composes and never redraws one.
 *
 * All view logic lives in `secret-container-detail-view.ts`.
 *
 * WHY A PAGE AND NOT A DIALOG: a container is not a read-only parameter list —
 * it holds a sub-resource table with row actions, which is the one shape
 * `ViewDialog`'s contract excludes. Every detail in this console is a page.
 *
 * THE STATUS CHIP SAYS THE RESOURCE EXISTS, NOT THAT IT IS INTACT. A container
 * is ACTIVE from creation and STAYS ACTIVE even when a referenced secret is
 * deleted out from under it, so the chip is not a health signal. The honest
 * signal is the reference count, which sits on the Secrets section header. An
 * unmapped status stays visible as its raw value rather than being silently
 * rendered as a synthetic Active.
 *
 * THE TYPE CHIP TAKES THE BADGE SLOT, and earns it where the sibling retired
 * Type from the same slot: here the type is not a classification, it is the
 * page's capability switch. Generic means membership can be edited; Certificate
 * and RSA mean it never can.
 *
 * NO PENCIL, NO MORE MENU, NO RENAME ANYWHERE. `PATCH` and `PUT` are both 405:
 * name and type can never change. That is carried by not drawing an edit, not
 * by a banner.
 *
 * MEMBERSHIP IS DRAWN OR ABSENT, NEVER DISABLED-WITH-A-TOOLTIP. Add and Remove
 * render on a Generic container only; on the other two the service refuses the
 * add outright, which is structural and permanent rather than a state that will
 * pass. The ONE held control is Remove on the last remaining reference, and
 * that floor is ours — see `removeBlockedReason`.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Glyph, KeyManagerIcon, SecretContainerIcon } from "@/components/icons";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { SectionState } from "@/components/patterns/SectionState";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { FormDialog } from "@/components/patterns/FormDialog";
import { SecretRefPicker, type StoredSecretRef } from "@/components/patterns/SecretRefPicker";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { ValueCell, MissDash } from "@/components/patterns/ValueCell";
import { CopyCell } from "@/app/[type]/_components/cells";
import { VERBS } from "@/lib/notifications";
import { readyMeta } from "@/lib/async-state";
import { formatDateTime, shortId } from "@/lib/format";
import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useSecretContainerDetail } from "@/hooks/use-secret-container-detail";
import { useSecretContainerActions } from "@/hooks/use-secret-container-actions";
import {
  useContainerMembership,
  referenceLabel,
} from "@/hooks/use-container-membership";
import type { SectionStateMap, PageState } from "@/lib/async-state";

import { DetailField } from "./detail-field";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections } from "./detail-chrome";
import {
  containerLabel,
  emptyContainerDetailView,
  removeBlockedReason,
  type ContainerDetailView,
  type ContainerReferenceRow,
} from "./secret-container-detail-view";
import {
  KEY_MANAGER_CATALOG_MISSING_MESSAGE,
  KEY_MANAGER_CATALOG_MISSING_TITLE,
} from "@/app/[type]/_components/key-manager-config";
import {
  SECRET_TYPE_LABEL,
  STATUS_KIND,
  STATUS_LABEL,
} from "@/app/[type]/_components/key-manager-cells";
import { CONTAINER_TYPE_LABEL } from "@/app/[type]/_components/secret-container-cells";
// The list's one wording for what a container delete does and does not do —
// imported rather than restated, the same call the secret detail page makes.
import { DELETE_CONSEQUENCE } from "@/app/[type]/_components/secret-container-list-controller";
import styles from "../resource-detail.module.css";

const BACK_LABEL = "Back to Secret Containers";
const LIST_HREF = "/secret-containers";

type OpenDialog =
  | { kind: "delete" }
  | { kind: "remove"; row: ContainerReferenceRow }
  | { kind: "add" }
  | null;

/* ------------------------------- the screen -------------------------------- */

export function SecretContainerDetailScreen({
  view,
  pageState,
  sectionStates,
  onRetry,
  onBack,
  onDelete,
  onAdd,
  onRemove,
  pickerSecrets,
  pickerLoading,
  pickerError,
  addPending,
}: {
  view: ContainerDetailView;
  pageState: PageState;
  sectionStates: SectionStateMap;
  onRetry: () => void;
  onBack: () => void;
  onDelete: () => void;
  onAdd: (refName: string, secretRef: string, done: { ok: () => void; fault: (m: string) => void }) => void;
  onRemove: (row: ContainerReferenceRow) => void;
  pickerSecrets: StoredSecretRef[];
  pickerLoading: boolean;
  pickerError: boolean;
  addPending: boolean;
}) {
  const [openSections, setOpenSections] = React.useState<string[]>(["overview", "secrets"]);
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const [addName, setAddName] = React.useState("");
  const [addRef, setAddRef] = React.useState("");
  const [addFault, setAddFault] = React.useState<string | null>(null);

  const backLink = <DetailBackLink label={BACK_LABEL} onClick={onBack} />;

  if (pageState === "loading") {
    return (
      <div className={styles.container}>
        {backLink}
        {/* Three fields over three tracks — the Overview grid's count. */}
        <DetailSkeleton specRows={3} columns={3} sections={1} />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backLink}
        <DetailNotFound
          title="Secret container not found"
          // ONE cause, unlike the secret page's two. A secret 404s when it
          // merely expires; a container has no expiration and no such filter,
          // so here a 404 really does mean gone.
          body="No secret container with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel={BACK_LABEL}
          onBack={onBack}
        />
      </div>
    );
  }
  if (pageState === "error") {
    return (
      <div className={styles.container}>
        {backLink}
        <DetailLoadError
          title="Couldn’t load this secret container"
          body="The key manager service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel={BACK_LABEL}
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  const label = containerLabel(view);
  const floorReason = removeBlockedReason(view);

  const actionBar = (
    <div className={styles.actionBar}>
      <div className={styles.actionRow}>
        <Button
          variant="danger"
          size="sm"
          iconLeft={<Glyph name="trash" size={16} strokeWidth={1.8} />}
          onClick={() => setDialog({ kind: "delete" })}
        >
          Delete
        </Button>
      </div>
    </div>
  );

  /* -------------------------------- overview ------------------------------- */

  const overview = (
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Created">
          <ValueCell type="datetime" value={view.created} />
        </DetailField>
        <DetailField label="Last Updated">
          {/* Earns its slot for a non-obvious reason: on a resource whose
              identity is immutable this moves ONLY when membership changes,
              so it is genuinely "when this container last gained or lost a
              secret". */}
          <ValueCell type="datetime" value={view.updated} />
        </DetailField>
        <DetailField label="Container Href">
          {/* The literal an operator pastes into a ticket or an Octavia
              listener's `default_tls_container_ref`. Barbican's OWN host and
              port — never fetched, never linked. `clip="middle"` keeps the
              uuid tail on screen beside a long internal hostname. */}
          <ValueCell
            type="id"
            value={view.containerRef}
            clip="middle"
            copyLabel="Copy container href"
          />
        </DetailField>
      </div>
    </SectionState>
  );

  /* -------------------------------- secrets -------------------------------- */

  const columns: SubColumn<ContainerReferenceRow>[] = [
    {
      key: "refName",
      header: "Reference Name",
      preset: "text",
      maxWidth: 200,
      // "Reference name", never "role": `role` is a Keystone term in this
      // product. An empty name is legal on a lone reference.
      cell: (r) => (r.refName ? <ValueCell type="mono" value={r.refName} /> : <MissDash />),
    },
    {
      key: "secret",
      header: "Secret",
      preset: "text",
      cell: (r) =>
        r.unresolved ? (
          <ReasonTooltip reason="This reference points at a secret that isn’t visible. It may have expired, been deleted, or belong to another project.">
            <span tabIndex={0} className="text-[length:var(--fs-cell)] text-[var(--text-muted)]">
              Not available
            </span>
          </ReasonTooltip>
        ) : r.secretName ? (
          <a
            href={`/key-manager/${r.secretId}`}
            className="cf-resource-link"
            title={`Open secret ${r.secretName}`}
          >
            {r.secretName}
          </a>
        ) : (
          <a
            href={`/key-manager/${r.secretId}`}
            className="cf-resource-link"
            title="Open this secret — it has no name"
          >
            Unnamed secret
          </a>
        ),
    },
    {
      key: "type",
      header: "Type",
      preset: "text",
      maxWidth: 160,
      // Worth a column: nothing server-side checks a secret's type against the
      // reference name it fills, so a mismatch here is a real operator signal.
      cell: (r) =>
        r.secretType ? (
          <ValueCell value={SECRET_TYPE_LABEL[r.secretType] ?? r.secretType} />
        ) : (
          <MissDash />
        ),
    },
    {
      key: "expiration",
      header: "Expiration",
      preset: "text",
      maxWidth: 180,
      cell: (r) =>
        r.expiration ? (
          <ValueCell value={formatDateTime(r.expiration)} />
        ) : r.unresolved ? (
          <MissDash />
        ) : (
          <span
            title="The key manager removes this secret when it expires"
            className="text-[length:var(--fs-cell)] text-[var(--text-muted)]"
          >
            Never
          </span>
        ),
    },
    {
      key: "secretId",
      header: "Secret ID",
      preset: "text",
      maxWidth: 140,
      // Trimmed to the shared short id form, with the WHOLE id on the
      // clipboard — `CopyCell`'s contract, so what an operator pastes is the
      // real identifier rather than the abbreviation they were shown.
      //
      // Always present, even on a row that cannot be resolved, which is
      // exactly when it is the only handle the operator has left.
      cell: (r) => (
        <CopyCell value={r.secretId} display={shortId(r.secretId)} label="secret ID" muted />
      ),
    },
  ];

  const rowActions = view.editable
    ? (r: ContainerReferenceRow) => {
        const held = floorReason != null;
        const btn = (
          <IconButton
            size="sm"
            variant="ghost"
            tone="danger"
            disabled={held}
            label={`Remove ${referenceLabel(r.refName, r.secretId)}`}
            onClick={held ? undefined : () => setDialog({ kind: "remove", row: r })}
          >
            <Glyph name="trash" size={16} strokeWidth={1.8} />
          </IconButton>
        );
        // A disabled button fires no pointer events, so the reason rides a
        // focusable wrapper rather than a native `title`.
        return held ? <ReasonTooltip reason={floorReason}>{btn}</ReasonTooltip> : btn;
      }
    : undefined;

  const addButton = (
    <Button
      variant="outline"
      size="sm"
      iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />}
      onClick={() => {
        setAddName("");
        setAddRef("");
        setAddFault(null);
        setDialog({ kind: "add" });
      }}
    >
      Add secret
    </Button>
  );

  const secretsSection = (
    <SectionState
      state={sectionStates.secrets ?? "ready"}
      label="secrets in this container"
      onRetry={onRetry}
      columns={columns}
      actionCount={rowActions ? 1 : 0}
    >
      <SubResourceTable
        tableId="secret-containers:references"
        columns={columns}
        rows={view.references}
        actionCount={rowActions ? 1 : 0}
        rowActions={rowActions}
        // Reachable only for a container created outside the console: create
        // requires one reference and Remove holds the last one.
        empty="This secret container holds no secrets."
      />
      {view.editable && view.references.length > 0 ? (
        <div className="mt-[var(--space-3)] flex justify-end">{addButton}</div>
      ) : null}
      {view.editable && view.references.length === 0 ? (
        <div className="mt-[var(--space-3)] flex justify-center">{addButton}</div>
      ) : null}
    </SectionState>
  );

  /* -------------------------------- dialogs -------------------------------- */

  const sections = [
    {
      id: "overview",
      label: "Overview",
      icon: <Glyph name="grid" size={18} strokeWidth={1.6} />,
      body: overview,
      // The type, because it is what the page's capability hangs on — the one
      // fact worth restating in a collapsed header.
      meta: (CONTAINER_TYPE_LABEL[view.type] ?? view.type) || undefined,
    },
    {
      id: "secrets",
      label: "Secrets",
      icon: <KeyManagerIcon size={18} strokeWidth={1.6} />,
      body: secretsSection,
      // The reference count — the honest health signal on this resource, since
      // the header status chip only says it exists. It comes off the
      // CONTAINER read, which has already settled by the time this renders, so
      // unlike the sibling's cross-reference count it is never a fabricated
      // zero: a container that holds nothing really does hold nothing, whether
      // or not the secrets join has landed.
      meta: readyMeta("ready", view.references.length),
    },
  ];

  const removeRow = dialog?.kind === "remove" ? dialog.row : null;
  const addValid = addName.trim().length > 0 && addRef.length > 0;

  return (
    <div className={styles.container}>
      {backLink}
      <DetailHeader
        icon={<SecretContainerIcon size={26} strokeWidth={1.6} />}
        title={label}
        // Status sits in the HEADER, where every detail page carries it. A
        // container reports ACTIVE even after it has silently lost a secret, so
        // the chip cannot be read as health; that is why the REFERENCE COUNT
        // leads the Secrets section: the chip says the resource exists, the
        // count says whether it is intact.
        statusKind={STATUS_KIND[view.statusBucket]}
        statusLabel={
          view.statusBucket === "unknown" ? view.status : STATUS_LABEL[view.statusBucket]
        }
        id={view.id}
        idNoun="secret container"
        badges={
          view.type ? (
            <Badge tone="neutral">{CONTAINER_TYPE_LABEL[view.type] ?? view.type}</Badge>
          ) : undefined
        }
        actions={actionBar}
      />

      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="secret-containers"
        targets={[{ id: view.id, name: label }]}
        gate
        consequence={DELETE_CONSEQUENCE}
        consequenceTone="warning"
        onConfirm={() => {
          setDialog(null);
          onDelete();
        }}
      />

      <ConfirmDialog
        open={dialog?.kind === "remove"}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        tone="destructive"
        verb={VERBS.remove}
        resourceType="secret-containers"
        targets={
          removeRow
            ? [{ id: removeRow.key, name: referenceLabel(removeRow.refName, removeRow.secretId) }]
            : []
        }
        // The assumption running the wrong way, exactly as on the container
        // delete: this takes the reference out of the group, it does not touch
        // the secret.
        consequence="The secret itself is not deleted — only its reference is taken out of this container. You can add it back."
        onConfirm={() => {
          const row = removeRow;
          setDialog(null);
          if (row) onRemove(row);
        }}
      />

      <FormDialog
        open={dialog?.kind === "add"}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        onSubmit={() => {
          if (!addValid) return;
          setAddFault(null);
          // `keepOpenOnSubmit`: this write can be REJECTED — a stale secret, a
          // duplicate name, a non-generic container — and the rejection has to
          // land on the form the operator filled in. The dialog closes from
          // the write's own success.
          onAdd(addName.trim(), addRef, {
            ok: () => setDialog(null),
            fault: setAddFault,
          });
        }}
        verb={VERBS.add}
        resourceType="secret-containers"
        // Two fields in one column — `standard`, not the form default of wide.
        size="standard"
        pending={addPending}
        keepOpenOnSubmit
        error={addFault ?? undefined}
        groups={[
          {
            columns: 1,
            fields: [
              {
                id: "add-ref-name",
                label: "Reference name",
                required: true,
                control: (
                  <Input
                    id="add-ref-name"
                    value={addName}
                    autoComplete="off"
                    placeholder="e.g. passphrase"
                    onChange={(e) => setAddName(e.target.value)}
                  />
                ),
              },
              {
                id: "add-secret",
                label: "Secret",
                required: true,
                control: (
                  <SecretRefPicker
                    id="add-secret"
                    value={addRef}
                    onChange={setAddRef}
                    secrets={pickerSecrets}
                    loading={pickerLoading}
                    error={pickerError}
                    empty={{
                      text: "No secrets stored yet",
                      hint: "Secrets are created in the key manager.",
                      action: { label: "Go to Secrets", href: "/key-manager" },
                    }}
                  />
                ),
              },
            ],
          },
        ]}
        submit={{
          disabled: !addValid,
          disabledReason: !addName.trim()
            ? "Enter a reference name"
            : !addRef
              ? "Choose a secret"
              : undefined,
        }}
      />
    </div>
  );
}

/* --------------------------------- client ---------------------------------- */

export function SecretContainerDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";
  const { session, resolved } = useAuthenticatedSession();
  const { view, secrets, secretsLoading, secretsError, available, pageState, sectionStates, refetch } =
    useSecretContainerDetail(id);
  const { removeContainers } = useSecretContainerActions();
  const { addReference, removeReference, isPending: membershipPending } =
    useContainerMembership(id);
  const activeView = view ?? emptyContainerDetailView(id);

  // The Add dialog's picker offers every stored secret, from the SAME query the
  // references table joins against — the page reads the collection once.
  const pickerSecrets = React.useMemo<StoredSecretRef[]>(
    () =>
      secrets.map((r) => ({
        ref: r.ref,
        id: r.id,
        name: r.name || undefined,
        type: r.secretType ? (SECRET_TYPE_LABEL[r.secretType] ?? r.secretType) : undefined,
      })),
    [secrets],
  );

  const goToList = React.useCallback(() => router.push(LIST_HREF), [router]);

  if (!resolved || !session) return null;

  if (!available) {
    return (
      <ConsoleShell session={session} active="secret-containers">
        <div className={styles.container}>
          <DetailBackLink label={BACK_LABEL} onClick={goToList} />
          <DetailNotFound
            title={KEY_MANAGER_CATALOG_MISSING_TITLE}
            body={KEY_MANAGER_CATALOG_MISSING_MESSAGE}
            backLabel={BACK_LABEL}
            onBack={goToList}
          />
        </div>
      </ConsoleShell>
    );
  }

  return (
    <ConsoleShell session={session} active="secret-containers">
      <SecretContainerDetailScreen
        view={activeView}
        pageState={pageState}
        sectionStates={sectionStates}
        onRetry={refetch}
        onBack={goToList}
        pickerSecrets={pickerSecrets}
        pickerLoading={secretsLoading}
        pickerError={secretsError}
        onDelete={() => {
          void removeContainers([
            { id: activeView.id, label: containerLabel(activeView) },
          ]).then(goToList);
        }}
        addPending={membershipPending}
        onAdd={(refName, secretRef, done) => {
          void addReference({ name: refName, secret_ref: secretRef }, refName, {
            onSuccess: done.ok,
            onFault: done.fault,
          });
        }}
        onRemove={(row) => {
          void removeReference(
            { name: row.refName || null, secret_ref: row.secretRef },
            referenceLabel(row.refName, row.secretId),
          );
        }}
      />
    </ConsoleShell>
  );
}
