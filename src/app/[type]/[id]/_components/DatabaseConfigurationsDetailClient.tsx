"use client";

/**
 * DatabaseConfigurationsDetailClient.tsx — Trove configuration-group detail,
 * `/database-configurations/[id]`.
 *
 * COMPOSABLE surface: every element is an approved pattern (`DetailHeader`,
 * `SectionState`, `SubResourceTable`, `ValueCell`/`MissDash`, `DetailField`,
 * `ConfirmDialog`, `FormDialog`) laid out on the shared
 * `resource-detail.module.css` shell, in the section idiom
 * `DatabasesDetailClient` and `LoadBalancersDetailClient` established.
 *
 * API semantics: see the file header and the configuration-group calls in
 * `src/lib/openstack/trove.ts`.
 *
 * NO STATUS CHIP, deliberately. A configuration group has no lifecycle state,
 * no task state and no fault — `ConfigurationView` serializes none — so
 * `DetailHeader` is given no `statusKind`/`statusSlot`, and there is no poll.
 * The absence is load-bearing, not an omission.
 *
 * Two-function split: a pure presentational screen fed a plain view-model, plus
 * a client wrapper owning routing, session and hooks.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useDatabaseConfigurationDetail } from "@/hooks/use-database-configuration-detail";
import {
  useDatabaseConfigurationActions,
  type UseDatabaseConfigurationActionsResult,
} from "@/hooks/use-database-configuration-actions";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Badge } from "@/components/ui/badge";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { ResourceLink } from "@/components/patterns/cells";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { SectionState } from "@/components/patterns/SectionState";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { ValueCell, MissDash } from "@/components/patterns/ValueCell";
import { Glyph, DbConfigIcon, DatabaseIcon } from "@/components/icons";
import { VERBS } from "@/lib/notifications";
import { readyMeta } from "@/lib/async-state";
import type { SectionStateMap, PageState } from "@/lib/async-state";
import type { TroveVersionParameter } from "@/lib/openstack/trove";

import { DetailField } from "./detail-field";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections } from "./detail-chrome";
import {
  EditConfigurationDetailsDialog,
  SetParameterDialog,
  reapplyNote,
  reapplyTone,
  willNeedRestart,
} from "./database-configuration-detail-dialogs";
import {
  emptyDatabaseConfigurationDetailView,
  type DatabaseConfigurationDetailView,
  type ConfigurationParameterRow,
  type ConfigurationInstanceRow,
} from "./database-configuration-detail-view";
import styles from "../resource-detail.module.css";

type OpenDialog =
  | { kind: "editDetails" }
  | { kind: "setParam"; editing: string | null }
  | { kind: "removeParam"; name: string }
  | { kind: "delete" }
  | null;

/* -------------------------------- screen ----------------------------------- */

function DatabaseConfigurationsDetailScreen({
  view,
  catalogue,
  catalogueLoading,
  appliedCount,
  pageState,
  sectionStates,
  onRetry,
  onBack,
  actions,
}: {
  view: DatabaseConfigurationDetailView;
  catalogue: TroveVersionParameter[];
  catalogueLoading: boolean;
  /** Attached-database count, or null when not yet known. Never derived from a
   *  section state — see `use-database-configuration-detail.ts`. */
  appliedCount: number | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  onRetry: () => void;
  onBack: () => void;
  actions: UseDatabaseConfigurationActionsResult;
}) {
  const [openSections, setOpenSections] = React.useState<string[]>([
    "overview", "parameters", "instances",
  ]);
  const [dialog, setDialog] = React.useState<OpenDialog>(null);

  const backLink = (
    <DetailBackLink label="Back to Configuration Groups" onClick={onBack} />
  );

  if (pageState === "loading") {
    // 6 spec fields over 3 tracks and TWO section cards, not one card per real
    // section.
    return <div className={styles.container}>{backLink}<DetailSkeleton specRows={6} columns={3} sections={2} /></div>;
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backLink}
        <DetailNotFound
          title="Configuration group not found"
          body="No configuration group with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Configuration Groups"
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
          title="Couldn’t load this configuration group"
          body="The database service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Configuration Groups"
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  const { canReplace, replaceBlockedReason, replaceBlockedDetail, replaceBlockedHint } = actions;


  const menu: DropdownItemSpec[] = [
    {
      label: "Edit details",
      icon: <Glyph name="pencil" />,
      disabled: !canReplace,
      // The full reason is carried by the action bar's alert note below; a
      // dropdown hint is a short muted tail, not a paragraph. It names WHICH
      // cause — there is more than one — rather than always saying "hidden".
      hint: canReplace ? undefined : replaceBlockedHint,
      onClick: () => setDialog({ kind: "editDetails" }),
    },
    { divider: true },
    {
      label: "Delete",
      icon: <Glyph name="trash" />,
      danger: true,
      onClick: () => setDialog({ kind: "delete" }),
    },
  ];

  const actionBar = (
    <div className={styles.actionBar}>
      <div className={styles.actionRow}>
        <Button
          variant="primary"
          size="sm"
          iconLeft={<Glyph name="plus" size={16} strokeWidth={1.8} />}
          onClick={() => setDialog({ kind: "setParam", editing: null })}
        >
          Set parameter
        </Button>
        <Dropdown
          items={menu}
          align="right"
          width={210}
          label="More actions"
          trigger={<Button variant="outline" size="sm" iconRight={<Glyph name="chevronDown" size={15} strokeWidth={2} />}>More</Button>}
        />
      </div>
      {!canReplace ? (
        <ReasonTooltip reason={replaceBlockedDetail}>
          <div className={styles.alertNote}>
            <Glyph name="lock" size={13} strokeWidth={1.7} /> {replaceBlockedReason}
          </div>
        </ReasonTooltip>
      ) : null}
    </div>
  );

  /* -------------------------------- overview ------------------------------- */
  // Rides the primary read; pageState is narrowed to "ready" by this point, so
  // it has no independent error state.
  const overview = (
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Description">
          {view.description ? <ValueCell value={view.description} /> : <MissDash />}
        </DetailField>
        <DetailField label="Datastore"><ValueCell value={view.datastoreName} /></DetailField>
        <DetailField label="Version Number">
          {/* BOTH, because they answer different questions and the label alone
              is ambiguous: the same label on a database's own page means the
              point release. The binding (11.4) decides which parameter
              catalogue applies; the point release (11.4.10) is what the
              databases actually run and moves under the binding. */}
          <ValueCell
            type="mono"
            value={
              view.datastoreVersionNumber
                ? `${view.datastoreVersion} · ${view.datastoreVersionNumber}`
                : view.datastoreVersion
            }
          />
        </DetailField>
        <DetailField label="Applied To">
          {/* The "Applied To" SECTION's own read is the authority — its query is
              the one Trove's delete guard uses, and it applies no clustered
              exclusion. `instance_count` off the primary read is the fallback
              while that section is still loading. NEVER "0" from an absent
              count: a fabricated zero would imply the group is safe to delete
              when the API will 400. */}
          {appliedCount == null ? (
            <MissDash />
          ) : appliedCount === 0 ? (
            <ValueCell value="No databases" />
          ) : (
            <ValueCell value={`${appliedCount} database${appliedCount === 1 ? "" : "s"}`} />
          )}
        </DetailField>
        <DetailField label="Created"><ValueCell type="datetime" value={view.createdAt} /></DetailField>
        <DetailField label="Updated"><ValueCell type="datetime" value={view.updatedAt} /></DetailField>
      </div>
    </SectionState>
  );

  /* ------------------------------- parameters ------------------------------ */
  const paramColumns: SubColumn<ConfigurationParameterRow>[] = [
    { key: "name", header: "Parameter", preset: "primaryName", font: "mono-strong", cell: (r) => <span title={r.name}>{r.name}</span> },
    {
      key: "value", header: "Value", preset: "text", font: "mono",
      // A masked value is Trove's own output, not a placeholder this screen
      // chose, so it is shown as returned and labelled rather than blanked.
      cell: (r) => (r.masked ? <span title="Hidden by the database service">{r.value}</span> : r.value),
    },
    {
      key: "type", header: "Type", preset: "text", maxWidth: 140,
      cell: (r) => (r.type ?? "—"),
    },
    {
      key: "restart", header: "Restart", preset: "text", maxWidth: 140,
      // `null` = not in this version's catalogue, which is not the same as "no
      // restart needed" — it is unknown, and renders as the miss dash.
      cell: (r) => (r.restartRequired == null ? "—" : r.restartRequired ? "Required" : "No"),
    },
  ];

  const parameters = (
    <SectionState state="ready" label="parameters" onRetry={onRetry} columns={paramColumns} actionCount={2}>
      <SubResourceTable
        tableId="database-configurations:parameters"
        columns={paramColumns}
        rows={view.parameters}
        actionCount={2}
        empty="No parameters set: this group changes nothing on the databases it is applied to."
        emptyAction={
          <Button
            variant="outline" size="sm"
            iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />}
            onClick={() => setDialog({ kind: "setParam", editing: null })}
          >
            Set parameter
          </Button>
        }
        rowActions={(r) => (
          <>
            <IconButton
              size="sm" variant="ghost"
              label={`Edit ${r.name}`} title={`Edit ${r.name}`}
              onClick={() => setDialog({ kind: "setParam", editing: r.name })}
            >
              <Glyph name="pencil" size={16} strokeWidth={1.8} />
            </IconButton>
            <ReasonTooltip reason={canReplace ? `Remove ${r.name}` : replaceBlockedDetail}>
              <IconButton
                size="sm" variant="ghost"
                label={`Remove ${r.name}`}
                disabled={!canReplace}
                tone="danger"
                onClick={canReplace ? () => setDialog({ kind: "removeParam", name: r.name }) : undefined}
              >
                <Glyph name="trash" size={16} strokeWidth={1.8} />
              </IconButton>
            </ReasonTooltip>
          </>
        )}
      />
    </SectionState>
  );

  /* -------------------------------- applied to ----------------------------- */
  const instanceColumns: SubColumn<ConfigurationInstanceRow>[] = [
    {
      key: "name", header: "Database Instance", preset: "primaryName",
      cell: (r) => <ResourceLink href={`/databases/${r.id}`} name={r.name} />,
    },
  ];

  const instances = (
    <SectionState state={sectionStates.instances ?? "ready"} label="applied to" onRetry={onRetry} columns={instanceColumns}>
      <SubResourceTable
        tableId="database-configurations:instances"
        columns={instanceColumns}
        rows={view.instances}
        empty="Not applied to any database. Attach it from a database’s own page."
      />
    </SectionState>
  );

  const sections = [
    {
      id: "overview", label: "Overview",
      icon: <Glyph name="grid" size={18} strokeWidth={1.6} />,
      body: overview,
      // The datastore binding, which is the one fact the whole page hangs on.
      meta: view.datastoreLabel,
    },
    {
      id: "parameters", label: "Parameters",
      icon: <DbConfigIcon size={18} strokeWidth={1.6} />,
      body: parameters,
      meta: readyMeta("ready", view.parameters.length),
    },
    {
      id: "instances", label: "Applied To",
      icon: <DatabaseIcon size={18} strokeWidth={1.6} />,
      body: instances,
      // Absent, not "0", while the attachment read has not settled.
      meta: appliedCount == null ? undefined : String(appliedCount),
    },
  ];

  const target = [{ id: view.id, name: view.name }];

  return (
    <div className={styles.container}>
      {backLink}
      <DetailHeader
        icon={<DbConfigIcon size={26} strokeWidth={1.6} />}
        title={view.name}
        id={view.id}
        idNoun="configuration group"
        badges={<Badge tone="neutral" size="sm" mono>{view.datastoreLabel}</Badge>}
        actions={actionBar}
      />
      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      {/* ---- confirms ---- */}
      {dialog?.kind === "removeParam" ? (
        <ConfirmDialog
          open onOpenChange={(o) => { if (!o) setDialog(null); }}
          tone="destructive" verb={VERBS.remove} resourceType="parameter"
          targets={[{ id: dialog.name, name: dialog.name }]}
          // The restart predicate runs over the set that REMAINS, since that is
          // what Trove will evaluate after the write.
          consequence={`The parameter reverts to the datastore default. ${reapplyNote(
            appliedCount,
            willNeedRestart(view.parameters.filter((p) => p.name !== dialog.name)),
          )}`}
          consequenceTone={reapplyTone(
            appliedCount,
            willNeedRestart(view.parameters.filter((p) => p.name !== dialog.name)),
          )}
          pending={actions.pending.removeParameter}
          keepOpenOnConfirm
          onConfirm={() =>
            actions.removeParameter(dialog.name, { onSuccess: () => setDialog(null) })
          }
        />
      ) : null}
      <ConfirmDialog
        open={dialog?.kind === "delete"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.delete} resourceType="database-configurations" targets={target} gate
        // Deliberately NOT gated on `view.instanceCount`: that count is get-one
        // only and can be stale, and Trove's own 400 is the authority. The
        // consequence names the outcome either way.
        consequence="A group that is still applied to a database can’t be deleted. Detach it there first. Databases already using it keep their current settings."
        pending={actions.pending.deleteGroup}
        // Trove refuses a delete while the group is attached. Closing on the
        // click would discard the typed confirmation gate on every such rejection;
        // success navigates away, so nothing needs to close it there.
        keepOpenOnConfirm
        onConfirm={() => actions.deleteGroup()}
      />

      {/* ---- forms ---- */}
      <EditConfigurationDetailsDialog
        view={view}
        open={dialog?.kind === "editDetails"}
        pending={actions.pending.editDetails}
        onClose={() => setDialog(null)}
        onSubmit={(v) => actions.editDetails(v, { onSuccess: () => setDialog(null) })}
      />
      <SetParameterDialog
        view={view}
        catalogue={catalogue}
        catalogueLoading={catalogueLoading}
        editing={dialog?.kind === "setParam" ? dialog.editing : null}
        open={dialog?.kind === "setParam"}
        pending={actions.pending.setParameter}
        appliedCount={appliedCount}
        onClose={() => setDialog(null)}
        onSubmit={(v) =>
          actions.setParameter(v.name, v.value, {
            isNew: dialog?.kind === "setParam" && dialog.editing == null,
            onSuccess: () => setDialog(null),
          })
        }
      />
    </div>
  );
}

/* ---------------------------------- client ---------------------------------- */

export function DatabaseConfigurationsDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";
  const { session, resolved } = useAuthenticatedSession();
  const { view, catalogue, catalogueLoading, appliedCount, pageState, sectionStates, refetch } =
    useDatabaseConfigurationDetail(id);
  const activeView = view ?? emptyDatabaseConfigurationDetailView(id);
  const actions = useDatabaseConfigurationActions(activeView, catalogue);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="database-configurations">
      <DatabaseConfigurationsDetailScreen
        view={activeView}
        catalogue={catalogue}
        catalogueLoading={catalogueLoading}
        appliedCount={appliedCount}
        pageState={pageState}
        sectionStates={sectionStates}
        onRetry={refetch}
        onBack={() => router.push("/database-configurations")}
        actions={actions}
      />
    </ConsoleShell>
  );
}
