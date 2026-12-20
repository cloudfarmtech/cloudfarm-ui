"use client";

/**
 * DatabasesDetailClient.tsx — Managed Database (Trove) detail screen,
 * `/databases/[id]`. API semantics: see the file header and per-call doc
 * comments in `src/lib/openstack/trove.ts`.
 *
 * Every "Back to Databases" affordance — the header link and the
 * not-found/load-error CTAs — routes to `/databases`. The header back is a
 * `<button>` on the shared `.backButton` class in `resource-detail.module.css`.
 *
 * Two-function split (mirrors LoadBalancersDetailClient.tsx): the screen is
 * fed a plain view-model, so render tests can mount it without the two data
 * hooks; the client wrapper owns routing, session and the hooks. The one read
 * the screen makes itself is the datastore list the Upgrade targets come from,
 * which render tests supply through the scope and trove mocks.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { isAdminRoles } from "@/lib/auth";
import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useDatabaseDetail } from "@/hooks/use-database-detail";
import { useDatabaseDetailActions } from "@/hooks/use-database-detail-actions";
import { useFlavorList } from "@/hooks/use-flavors";
import { useScope } from "@/hooks/use-overview";
import * as trove from "@/lib/openstack/trove";
import { qk } from "@/lib/query-keys";
import { isPostgres } from "@/app/[type]/new/_lib/databases-create-form";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Badge } from "@/components/ui/badge";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { ResourceLink } from "@/components/patterns/cells";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { PickerState } from "@/components/patterns/PickerState";
import { SectionState } from "@/components/patterns/SectionState";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { ValueCell, ValueLink, ValueLinkButton, MissDash } from "@/components/patterns/ValueCell";
// Flavors have no detail route anywhere in the product — the shared dialog IS
// their detail surface, and a Trove flavor is a Nova flavor (see the Flavor
// slot below), so this is the very dialog the Flavors list opens.
import { ViewFlavorDialog } from "@/app/[type]/_components/ViewFlavorDialog";
import { canLaunchFlavor } from "@/app/[type]/_components/_lib/flavor-format";
import { type FlavorRow } from "@/app/[type]/_components/flavor-config";
import { Glyph, DatabaseIcon, BackupIcon, BK_PATH, BkGlyph } from "@/components/icons";
import { deleteConsequence } from "@/app/[type]/_components/_lib/database-backup-rules";
import { DetailField } from "./detail-field";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections, type DetailSection } from "./detail-chrome";
import { DatabaseStatusPair, InstanceStatusCell, BackupStatusCell, isTroveTransitional } from "@/app/[type]/_components/database-config";
import { VERBS } from "@/lib/notifications";
import { readyMeta } from "@/lib/async-state";
import { formatDateTime } from "@/lib/format";
import type { SectionStateMap } from "@/lib/async-state";
import type { PageState } from "@/lib/async-state";
import {
  BACKUPS_CHECK_FAILED_NOTICE,
  datastoreFor,
  emptyDatabaseDetailView,
  upgradeBlock,
  upgradeRefusal,
  upgradeTargets,
  type DatabaseDetailView,
  type DatabaseSchemaRow,
  type DatabaseUserRow,
  type DatabaseBackupRow,
  type DatabaseReplicaRow,
} from "./databases-detail-view";
import type { OpenDialog } from "./databases-detail-dialog-types";
import {
  ResizeDialog, EditNameDialog, EditAccessDialog,
  AttachConfigDialog, BackupNowDialog, AddSchemaDialog, AddUserDialog,
  CreateReplicaDialog, EditUserDialog, ManageAccessDialog, UpgradeDialog,
} from "./databases-detail-dialogs";
import type { UseDatabaseDetailActionsResult } from "@/hooks/use-database-detail-actions";
import styles from "../resource-detail.module.css";
import dbStyles from "./databases-detail.module.css";

/**
 * Public access is PARKED: the Edit access action, its dialog and the Public
 * Address field are all hidden behind this one flag.
 *
 * Not because the UI is wrong, but because the operation does nothing:
 * `PUT {access:{is_public:true}}` returns 202 and applies nothing, with no fault
 * and the instance still reporting ACTIVE, because the floating-IP half raises
 * and `trove/taskmanager/manager.py` swallows it by calling an `update_db` that
 * `Manager` does not define (upstream source; not observed). See `updateInstance`
 * in `src/lib/openstack/trove.ts` for the 202-means-requested contract.
 *
 * Everything behind the flag stays BUILT and tested — the dialog, the confirm,
 * the mutation — so once the deployment sets `network.public_network_id` to a
 * shared external network, this flips to `true` and nothing has to be rebuilt.
 * The IP Address field is unaffected: it is read from the same instance and
 * does not depend on any of this.
 *
 * WHEN THIS FLIPS BACK ON, restore the screen-level tests that went with it:
 * the expose-to-public confirm appearing rather than the dialog closing
 * silently, the confirm actually sending one write carrying the instance's
 * current ranges, and a narrowing change going straight through. They drove
 * the action through the More menu, which omits it while access is parked.
 */
const PUBLIC_ACCESS_SUPPORTED = false;

/**
 * Locality in one line an operator can act on. "anti-affinity" is the value
 * that earns the field: it is the difference between a database and its replica
 * surviving one compute host failing, and both going down with it.
 *
 * Deliberately says "and its replicas": on a standalone instance the setting
 * governs nothing observable, which is also why it is usually absent there.
 */
const LOCALITY_HINT =
  "Controls placement of the database and its replicas. Anti-affinity uses separate compute hosts so a single host failure can’t take down both. Set at database creation.";

/* -------------------------------- screen ----------------------------------- */

/** A lowercase delete-block fragment as the sentence a confirm shows. */
function blockSentence(fragment: string): string {
  const text = fragment.charAt(0).toUpperCase() + fragment.slice(1);
  return /[.…]$/.test(text) ? text : `${text}.`;
}

/** What the upgrade confirm says is about to happen. It states the downtime and
 *  that there is no way back, and names the attached configuration group, which
 *  keeps its old version and cannot be attached again once it is detached. */
function upgradeConsequence(view: DatabaseDetailView, versionName: string): string {
  const base =
    `${view.name} restarts on ${view.datastoreType} ${versionName} and is unavailable until the upgrade finishes. ` +
    `Its data is converted, so it cannot return to ${view.datastoreVersion}; if the upgrade fails the database stops in Error. ` +
    "This action cannot be undone.";
  return view.configuration
    ? `${base} Configuration group ${view.configuration.name} stays registered for ${view.datastoreVersion} and cannot be attached again once detached.`
    : base;
}

/**
 * A backup row's Delete. When Trove would refuse (a running backup, or a
 * running incremental built on it) the control stays focusable and says why
 * through its tooltip and its description, and its activation is a no-op — a
 * native `disabled` button drops out of the tab order and hides the reason from
 * keyboard and screen-reader users.
 */
function DeleteBackupButton({ row, onDelete }: { row: DatabaseBackupRow; onDelete: () => void }) {
  return (
    <IconButton
      size="sm"
      variant="ghost"
      label={`Delete ${row.name}`}
      tone="danger"
      reason={row.deleteBlock ?? undefined}
      onClick={onDelete}
    >
      <Glyph name="trash" size={16} strokeWidth={1.8} />
    </IconButton>
  );
}

export function DatabasesDetailScreen({
  view,
  admin,
  pageState,
  sectionStates,
  onRetry,
  backupsCheck,
  onBack,
  actions,
  flavorRow,
  flavorTaxonomyAbsent,
  onLaunchFlavor,
  onRestoreBackup,
}: {
  view: DatabaseDetailView;
  admin: boolean;
  pageState: PageState;
  sectionStates: SectionStateMap;
  onRetry: () => void;
  /** Retry for the Backups section's incremental-backups check. */
  backupsCheck: { retry: () => void; retrying: boolean };
  onBack: () => void;
  actions: UseDatabaseDetailActionsResult;
  /** The instance's flavor, resolved against the Nova catalogue. Null when it
   *  no longer resolves — a flavor is deletable while instances built from it
   *  keep running, so that is ORDINARY and the name stays plain text. */
  flavorRow: FlavorRow | null;
  flavorTaxonomyAbsent: boolean;
  /** The shared dialog's own footer action, identical to the Flavors list's. */
  onLaunchFlavor: (flavor: FlavorRow) => void;
  /** Opens Create database pre-filled from the backup with this id. */
  onRestoreBackup: (id: string) => void;
}) {
  const [openSections, setOpenSections] = React.useState<string[]>(["overview", "databases", "users", "replicas", "backups"]);
  const [viewFlavorOpen, setViewFlavorOpen] = React.useState(false);
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  // Read live off `view`, so a poll that lands while the confirm is open
  // updates both the cascade count and whether the delete may go ahead.
  const backupRow = (id: string) => view.backups.find((b) => b.id === id);
  const delRow = dialog?.kind === "delBackup" ? backupRow(dialog.id) : undefined;
  const delCascade = delRow?.cascadeCount ?? 0;
  const delBlock = delRow?.deleteBlock ?? null;

  // The datastore list the Upgrade targets come from: the same read, under the
  // same key, as the create form's engine picker. A PostgreSQL database has no
  // upgrade, so it never asks.
  const { projectId, region } = useScope();
  const datastoresQuery = useQuery({
    queryKey: qk.databases.datastores(projectId, region),
    enabled: pageState === "ready" && projectId != null && !isPostgres(view.datastoreType),
    queryFn: async () => (await trove.listDatastores()).datastores ?? [],
  });

  // A bare button on the shared `.backButton` class, as in
  // `LoadBalancersDetailClient` and `K8sDetailClient`. Glyph-free: plain text
  // with no leading mark.
  const backLink = (
    <DetailBackLink label="Back to Databases" onClick={onBack} />
  );

  if (pageState === "loading") {
    // Four skeleton lines per section card (title + 100% + 92% + 70%). Dropping
    // the narrow line would make every skeleton card 12px shorter than a loaded
    // one.
    return <div className={styles.container}>{backLink}<DetailSkeleton specRows={9} columns={3} sections={3} /></div>;
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backLink}
        <DetailNotFound
          title="Database not found"
          body="No database with this ID exists in the current project. It may have been deleted, or you may be in the wrong project or region."
          backLabel="Back to Databases"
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
          title="Couldn’t load this database"
          body="The database service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Databases"
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  const transitional = isTroveTransitional(view.status);
  const configLocked = view.status === "RESTART_REQUIRED";
  /** Copy for a section whose read Trove refuses while the instance is
   *  transitional and which has nothing cached to fall back on — a replica
   *  spends its whole build here. It says what is being waited on;
   *  it is not an error, and there is nothing to retry. */
  const pendingNote = (noun: string) => `${noun} appear once ${view.name} finishes starting up.`;
  const lockReason = `A database operation is in progress. Actions unlock when ${view.name} settles.`;

  const upgradeBlocked = upgradeBlock(view, datastoresQuery.data);
  // Read live off `view`, like a backup's delete block: a poll or a refetch that
  // lands while the picker or the confirm is open can close the gate under it.
  const upgradeHold = dialog?.kind === "confirmUpgrade" ? upgradeRefusal(view, datastoresQuery.data, dialog.versionId) : null;
  const upgradeReason = (fragment: string | null) =>
    fragment === null ? undefined : fragment === "locked" ? lockReason : `Can’t upgrade ${view.name}: ${fragment}.`;
  const upgradeVersions = upgradeTargets(datastoreFor(datastoresQuery.data, view), view);

  const menu: DropdownItemSpec[] = [
    { label: "Add database", icon: <Glyph name="dbDown" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "addSchema" }) },
    { label: "Add user", icon: <Glyph name="users" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "addUser" }) },
    { label: "Resize", icon: <Glyph name="resize" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "resize" }) },
    // Trove runs an upgrade without checking the status, the direction or the
    // replicas, so every refusal is made here (`upgradeBlock`).
    {
      label: "Upgrade", icon: <Glyph name="upload" />,
      disabled: upgradeBlocked !== null,
      hint: upgradeBlocked ?? undefined,
      reason: upgradeReason(upgradeBlocked),
      onClick: () => setDialog({ kind: "upgrade" }),
    },
    { label: "Edit name", icon: <Glyph name="pencil" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "name" }) },
    ...(PUBLIC_ACCESS_SUPPORTED
      ? [{ label: "Edit access", icon: <Glyph name="shield" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "access" }) }]
      : []),
    // Trove refuses a replica of a replica ("Cannot create a replica of a
    // replica"), so the action exists on a standalone or a primary and nowhere
    // else — unlike promote/eject below, which are role-specific rather than
    // role-excluded, so this one stays in the base list with a guard.
    ...(view.role !== "replica"
      ? [{ label: "Create replica", icon: <Glyph name="replace" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "createReplica" }) }]
      : []),
    // Configuration writes are the ONE pair of actions RESTART_REQUIRED does
    // lock. The universal action gate (see `instanceAction` in
    // src/lib/openstack/trove.ts) treats RESTART_REQUIRED as actionable, and
    // that holds for the action endpoint — but
    // `PUT {"instance":{"configuration":…}}` is refused in that state with
    // `400 "…the instance status is currently: RESTART_REQUIRED"`, which is
    // exactly the state a detach leaves behind.
    view.configuration
      ? { label: "Detach configuration", icon: <Glyph name="sliders" />, disabled: transitional || configLocked, hint: transitional ? "locked" : configLocked ? "restart first" : undefined, onClick: () => setDialog({ kind: "detachConfig" }) }
      : { label: "Attach configuration", icon: <Glyph name="sliders" />, disabled: transitional || configLocked, hint: transitional ? "locked" : configLocked ? "restart first" : undefined, onClick: () => setDialog({ kind: "attachConfig" }) },
  ];
  if (view.role === "replica") {
    menu.push(
      { label: "Promote to primary", icon: <Glyph name="replace" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "promote" }) },
      { label: "Detach from primary", icon: <Glyph name="link" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "detachReplica" }) },
    );
  }
  if (view.role === "primary") {
    menu.push({ label: "Eject replica source", icon: <Glyph name="replace" />, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "eject" }) });
  }
  menu.push({ divider: true });
  menu.push({ label: "Delete", icon: <Glyph name="trash" />, danger: true, disabled: transitional, hint: transitional ? "locked" : undefined, onClick: () => setDialog({ kind: "delete" }) });

  // Unlocked has nothing to explain that "Back up now"/"Restart" don't
  // already say as their own visible label — only the standing lock reason
  // is a genuine reason.
  const actionReason = transitional ? lockReason : undefined;

  const actionBar = (
    <div className={styles.actionBar}>
      <div className={styles.actionRow}>
        <Button
          variant="primary" size="sm"
          reason={actionReason}
          iconLeft={<BackupIcon size={16} strokeWidth={1.7} />}
          iconRight={transitional ? <Glyph name="clock" size={13} strokeWidth={1.7} /> : undefined}
          onClick={transitional ? undefined : () => setDialog({ kind: "backup" })}
        >
          Back up now
        </Button>
        <Button
          variant="outline" size="sm"
          reason={actionReason}
          iconLeft={<Glyph name="reboot" size={16} strokeWidth={1.7} />}
          iconRight={transitional ? <Glyph name="clock" size={13} strokeWidth={1.7} /> : undefined}
          onClick={transitional ? undefined : () => setDialog({ kind: "restart" })}
        >
          Restart
        </Button>
        <Dropdown items={menu} align="right" width={226} label="More actions" trigger={<Button variant="outline" size="sm" iconLeft={<Glyph name="more" size={18} strokeWidth={1.9} />} iconRight={<Glyph name="chevronDown" size={15} strokeWidth={2} />}>More</Button>} />
      </div>
      {view.status === "RESTART_REQUIRED" ? (
        <div className={styles.alertNote}>
          <Glyph name="info" size={13} strokeWidth={1.7} /> Configuration changes apply on the next restart, and no group can be attached or detached until it restarts.
        </div>
      ) : null}
    </div>
  );

  const faultPanel = view.status === "ERROR" && view.fault ? (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}><Glyph name="alertState" size={19} strokeWidth={1.8} /></span>
        <span className={styles.faultTitle}>This database failed</span>
      </div>
      <div className={styles.faultMsg}>{view.fault.message}</div>
      {view.fault.details ? <pre className={styles.faultPre}>{view.fault.details}</pre> : null}
      <div style={{ marginTop: 12 }}>
        <Button variant="outline" size="sm" iconLeft={<Glyph name="reboot" size={15} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "restart" })}>Restart</Button>
      </div>
    </div>
  ) : null;


  // Overview/Access ride the primary instance read — by this point pageState
  // is narrowed to "ready" (every other branch returned above), so these two
  // sections have no independent error state of their own.
  const overview = (
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Datastore"><ValueCell value={view.datastoreLabel} /></DetailField>
        <DetailField label="Version Number"><ValueCell type="mono" value={view.versionNumber} /></DetailField>
        {/* Trove flavors ARE Nova flavors — `trove/flavor/models.py` fetches
            them through the Nova client and `str_id` is the Nova id — so this
            opens the SAME ViewFlavorDialog the Flavors list opens, resolved out
            of the Nova catalogue. Flavors have no detail route anywhere in the
            product; the dialog is their detail surface.
            A flavor can be deleted while instances built from it keep running,
            so an unresolved one stays plain text rather than an affordance that
            would open an empty dialog. The specs ride the title rather than the
            label. */}
        <DetailField label="Flavor">
          {flavorRow ? (
            <ValueLinkButton
              value={view.flavorName}
              onClick={() => setViewFlavorOpen(true)}
              title={view.flavorSpecs ? `View ${view.flavorName} — ${view.flavorSpecs}` : undefined}
            />
          ) : (
            <ValueCell value={view.flavorName} />
          )}
        </DetailField>
        <DetailField label="Volume">
          {view.volumeSize != null ? <ValueCell type="text" value={`${view.volumeUsed ?? 0} / ${view.volumeSize} GB used`} /> : <MissDash />}
        </DetailField>
        {/* Where it lives, between what it is built from and how it relates to
            other instances — the grouping ServerDetailClient's Overview uses.
            Both addresses are selected by `type`, never by index: Trove appends
            every private fixed IP before the public one
            (trove/instance/models.py:165-178), so `addresses[0]` is always the
            one an outside client cannot reach. The public half is parked with
            the rest of public access; the private address is unaffected. */}
        {PUBLIC_ACCESS_SUPPORTED ? (
          <DetailField label="Public Address">
            {view.publicAddress ? <ValueCell type="ip" value={view.publicAddress} copyable /> : <MissDash />}
          </DetailField>
        ) : null}
        {/* "IP Address", not "Private Address": with the public half parked
            there is no second address to contrast it with, and a lone value
            qualified against something invisible reads as a limitation rather
            than as the address. */}
        {/* The network the instance sits on. The instance read carries only the
            Neutron id (`addresses[].network`), so the name is resolved by a
            separate read and the field degrades to the id when that has not
            landed — the id is still a legal link target, so the link works
            either way. */}
        <DetailField label="Network">
          {view.networkId ? (
            <ValueLink
              href={`/networks/${view.networkId}`}
              value={view.networkName ?? view.networkId}
              title={`Open network ${view.networkName ?? view.networkId}`}
            />
          ) : (
            <MissDash />
          )}
        </DetailField>
        <DetailField label="IP Address">
          {view.privateAddresses.length ? (
            <div className={styles.ipList}>
              {view.privateAddresses.map((ip) => <ValueCell key={ip} type="ip" value={ip} copyable />)}
            </div>
          ) : (
            <MissDash />
          )}
        </DetailField>
        <DetailField label="Replication">
          {view.role === "primary" ? (
            <ValueCell value={`Primary · ${view.replicas.length} replica${view.replicas.length === 1 ? "" : "s"}`} />
          ) : view.role === "replica" ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <ValueCell value="Replica of" />
              {view.replicaOfId ? (
                <ValueLink
                  href={`/databases/${view.replicaOfId}`}
                  value={view.replicaOfName ?? view.replicaOfId}
                  title={`Open database ${view.replicaOfName ?? view.replicaOfId}`}
                />
              ) : <MissDash />}
            </span>
          ) : (
            <ValueCell value="Standalone" />
          )}
        </DetailField>
        <DetailField label="Configuration Group">
          {view.configuration ? (
            // A value slot takes the ValueCell tier's `ValueLink`, not the
            // sub-table tier's `ResourceLink`: the latter carries the cell
            // truncation contract (block + nowrap + ellipsis), which is right
            // inside a table track and wrong here — a long configuration-group
            // name wraps onto a second line.
            <ValueLink
              href={`/database-configurations/${view.configuration.id}`}
              value={view.configuration.name}
              title={`Open configuration group ${view.configuration.name}`}
            />
          ) : <MissDash />}
        </DetailField>
        {/* The name is Trove's, not ours, and it explains nothing on its own —
            so it carries its explanation, the same affordance the k8s cluster
            toggles use. What it IS: a Nova server-group policy. Trove creates a
            group `locality_<instance id>` with `policies=[locality]`
            (trove/common/server_group.py:46-56) and passes its id as the
            `group` scheduler hint when booting each server, so it governs
            placement of an instance AND its replicas relative to one another —
            `load_server_group_info` loads the group by the PRIMARY's id
            (trove/instance/models.py:663-667), which is why a replica reports
            its primary's value. Set at create, one of affinity / soft-affinity
            / anti-affinity / soft-anti-affinity
            (trove/instance/service.py:476-478), and settable nowhere else: it
            is absent from the update schema. */}
        <DetailField label="Locality" hint={LOCALITY_HINT}>
          {view.locality ? <ValueCell value={view.locality} /> : <MissDash />}
        </DetailField>
        <DetailField label="Created"><ValueCell type="datetime" value={view.createdAt} /></DetailField>
        <DetailField label="Updated"><ValueCell type="datetime" value={view.updatedAt} /></DetailField>
        <DetailField label="Service Status Updated"><ValueCell type="datetime" value={view.serviceStatusUpdatedAt} /></DetailField>
      </div>
    </SectionState>
  );

  // A primary name cell is the SubResourceTable card's STRONG value (heading 600,
  // 14px, --text-heading), which `ResourceLink` renders through `.unlinkedStrong`
  // when the row has no detail route. A bare <span> inherits the cell default
  // (regular 400) and reads as an ordinary value.
  const schemaColumns: SubColumn<DatabaseSchemaRow>[] = [
    { key: "name", header: "Name", preset: "primaryName", cell: (r) => <ResourceLink name={r.name} /> },
  ];
  const databasesBody = (
    <SectionState state={sectionStates.databases ?? "ready"} label="databases" onRetry={onRetry} columns={schemaColumns} actionCount={1} pendingNote={pendingNote("Schemas")}>
      <SubResourceTable
        tableId="databases:schemas"
        actionCount={1}
        columns={schemaColumns}
        rows={view.databases}
        empty="No schemas yet: the instance is running but holds no database."
        emptyAction={<Button variant="outline" size="sm" iconLeft={<Glyph name="plus" size={14} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "addSchema" })}>Add database</Button>}
        rowActions={(r) => (
          <IconButton size="sm" variant="ghost" label={`Delete ${r.name}`} title={`Delete ${r.name}`} tone="danger" onClick={() => setDialog({ kind: "delSchema", name: r.name })}>
            <Glyph name="trash" size={16} strokeWidth={1.8} />
          </IconButton>
        )}
      />
    </SectionState>
  );

  // The flexible track goes to Databases, not Name: the grants
  // column holds a wrapping tag list and is the one that needs the free width.
  // Name keeps `primaryName`'s truncation and tooltip but hugs its content, or
  // it takes the slack and forces the tags onto an extra line.
  const userColumns: SubColumn<DatabaseUserRow>[] = [
    { key: "name", header: "Name", preset: "primaryName", cell: (r) => <ResourceLink name={r.name} /> },
    { key: "host", header: "Host", preset: "ip", font: "mono", cell: (r) => r.host },
    {
      key: "databases", header: "Databases", preset: "text", font: "mono",
      // Comma-separated text, NOT Tag boxes — the truncation contract for every
      // multi-value cell: boxes in a truncating track lose data silently, with
      // no ellipsis and no "+N". The cell's own ellipsis handles text, and the
      // full list rides the title.
      cell: (r) => (r.databases.length ? (
        <span title={r.databases.join(", ")}>{r.databases.join(", ")}</span>
      ) : "—"),
    },
  ];
  const usersBody = (
    <SectionState state={sectionStates.users ?? "ready"} label="users" onRetry={onRetry} columns={userColumns} actionCount={2} pendingNote={pendingNote("Users")}>
      <SubResourceTable
        tableId="databases:users"
        actionCount={2}
        columns={userColumns}
        rows={view.users}
        empty="No users yet: nothing can connect to this database."
        emptyAction={<Button variant="outline" size="sm" iconLeft={<Glyph name="users" />} onClick={() => setDialog({ kind: "addUser" })}>Add user</Button>}
        // A user is identified by (name, host), and one instance really can
        // carry two rows of the same name — for example `healthcheck@127.0.0.1`
        // and `healthcheck@::1`. The accessible name and the confirmation
        // therefore both address the pair; a label of just the name would name
        // two different rows identically and act on whichever one the URL
        // happened to resolve.
        // Edit stays inline; Manage access and Delete sit in the row menu so the
        // track stays at two actions. Every one is a guest-agent operation
        // Trove refuses while the instance is transitional, so each stays
        // focusable and says why.
        rowActions={(r) => {
          const ref = `${r.name}@${r.host}`;
          const lock = transitional ? { disabled: true, hint: "locked", reason: lockReason } : {};
          const items: DropdownItemSpec[] = [
            { label: "Manage access", icon: <Glyph name="lock" size={16} strokeWidth={1.8} />, ...lock, onClick: () => setDialog({ kind: "userAccess", name: r.name, host: r.host }) },
            { divider: true },
            { label: "Delete", icon: <Glyph name="trash" size={16} strokeWidth={1.8} />, danger: true, ...lock, onClick: () => setDialog({ kind: "delUser", name: r.name, host: r.host }) },
          ];
          return (
            <>
              <IconButton
                size="sm" variant="ghost"
                label={`Edit ${ref}`} title={`Edit ${ref}`}
                reason={transitional ? lockReason : undefined}
                onClick={() => setDialog({ kind: "editUser", name: r.name, host: r.host })}
              >
                <Glyph name="pencil" size={16} strokeWidth={1.8} />
              </IconButton>
              <Dropdown align="right" width={226} label={`Actions for ${ref}`} items={items} />
            </>
          );
        }}
      />
    </SectionState>
  );

  const backupColumns: SubColumn<DatabaseBackupRow>[] = [
    { key: "name", header: "Name", preset: "primaryName", cell: (r) => <ResourceLink name={r.name} /> },
    { key: "status", header: "Status", preset: "status", cell: (r) => <BackupStatusCell status={r.status} /> },
    { key: "size", header: "Size", preset: "numeric", font: "mono", cell: (r) => (r.size != null ? `${r.size.toFixed(1)} GB` : "—") },
    // `font: "body"` is the card's DEFAULT cell (body 13 / --text-muted). It is
    // declared per column rather than defaulted in `fontClass`, because that class
    // also truncates and the cell box must not clip — a status pill's dot halo
    // gets cut when it does (SubResourceTable.module.css).
    { key: "created", header: "Created", preset: "date", font: "body", cell: (r) => formatDateTime(r.created) },
  ];
  const backupsBody = (
    <SectionState state={sectionStates.backups ?? "ready"} label="backups" onRetry={onRetry} columns={backupColumns} actionCount={2} pendingNote={pendingNote("Backups")}>
      {view.backupsCheckFailed ? (
        <div className="mb-3">
          <PickerState state="error" message={BACKUPS_CHECK_FAILED_NOTICE} onRetry={backupsCheck.retry} retrying={backupsCheck.retrying} />
        </div>
      ) : null}
      <SubResourceTable
        tableId="databases:backups"
        actionCount={2}
        columns={backupColumns}
        rows={view.backups}
        empty="No backups yet."
        emptyAction={<Button variant="outline" size="sm" iconLeft={<BackupIcon size={14} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "backup" })}>Back up now</Button>}
        rowActions={(r) => (
          <>
            <IconButton
              size="sm"
              variant="ghost"
              label={`Restore ${r.name}`}
              reason={r.restoreBlock ?? undefined}
              onClick={() => onRestoreBackup(r.id)}
            >
              <BkGlyph d={BK_PATH.restore} size={16} sw={1.8} />
            </IconButton>
            <DeleteBackupButton row={r} onDelete={() => setDialog({ kind: "delBackup", id: r.id, name: r.name })} />
          </>
        )}
      />
    </SectionState>
  );

  const replicaColumns: SubColumn<DatabaseReplicaRow>[] = [
    { key: "name", header: "Name", preset: "primaryName", cell: (r) => <ResourceLink href={`/databases/${r.id}`} name={r.name} /> },
    { key: "status", header: "Status", preset: "status", cell: (r) => <InstanceStatusCell status={r.status} /> },
  ];
  const replicasBody = (
    <SectionState state={sectionStates.replicas ?? "ready"} label="replicas" onRetry={onRetry} columns={replicaColumns} pendingNote={pendingNote("Replicas")}>
      <SubResourceTable tableId="databases:replicas" columns={replicaColumns} rows={view.replicas} empty="No replicas yet." />
    </SectionState>
  );

  const sections: DetailSection[] = [
    { id: "overview", label: "Overview", icon: <Glyph name="grid" size={18} strokeWidth={1.6} />, meta: view.datastoreLabel, body: overview },
    // There is no Access section: the two addresses sit in Overview beside the
    // rest of "what and where this instance is", and a section holding only
    // those two would be a disclosure around nothing. The Edit access action
    // belongs in the More menu (parked with `PUBLIC_ACCESS_SUPPORTED`): it is a
    // real capability (it attaches or detaches the floating IP), and its effect
    // is legible where it lands, as Public Address appearing or disappearing.
    { id: "databases", label: "Databases", icon: <Glyph name="dbDown" size={18} strokeWidth={1.6} />, meta: readyMeta(sectionStates.databases, view.databases.length), body: databasesBody },
    { id: "users", label: "Users", icon: <Glyph name="users" size={18} strokeWidth={1.6} />, meta: readyMeta(sectionStates.users, view.users.length), body: usersBody },
  ];
  if (view.role !== "standalone") {
    sections.push({
      id: "replicas", label: "Replicas", icon: <Glyph name="replace" size={18} strokeWidth={1.6} />,
      meta: view.role === "primary" ? readyMeta(sectionStates.replicas, view.replicas.length) : "replica", body: replicasBody,
    });
  }
  sections.push({ id: "backups", label: "Backups", icon: <BackupIcon size={18} strokeWidth={1.6} />, meta: readyMeta(sectionStates.backups, view.backups.length), body: backupsBody });

  const adminCard = admin ? (
    <div className={dbStyles.adminCard}>
      <div className={dbStyles.adminCardHead}>
        <span className={dbStyles.adminCardIcon}><Glyph name="shield" size={18} strokeWidth={1.7} /></span>
        <span className={dbStyles.adminCardTitle}>Administration</span>
        <AttributeMarker
          label="Admin only"
          reason="These actions require a project-admin role."
        />
      </div>
      <p className={dbStyles.adminCardBody}>
        Resetting the status only clears the recorded state. It does not repair the instance. Use it when a database is stuck in a transition that has already finished or failed silently.
      </p>
      <Button variant="danger" size="sm" iconLeft={<Glyph name="alert" size={16} strokeWidth={1.7} />} onClick={() => setDialog({ kind: "reset" })}>Reset status</Button>
    </div>
  ) : null;

  const target = [{ id: view.id, name: view.name }];

  return (
    <div className={styles.container}>
      {backLink}
      <DetailHeader
        icon={<DatabaseIcon size={26} strokeWidth={1.6} />}
        title={view.name}
        statusSlot={<DatabaseStatusPair status={view.status} operatingStatus={view.operatingStatus} />}
        id={view.id}
        idNoun="database"
        badges={<Badge tone="neutral" size="sm" mono>{view.datastoreLabel}</Badge>}
        actions={actionBar}
      />
      {faultPanel}
      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />
      {adminCard}

      {/* ---- confirms ---- */}
      <ConfirmDialog
        open={dialog?.kind === "restart"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="neutral" verb={VERBS.restart} resourceType="databases" targets={target}
        consequence="Connections drop and the database is unavailable for about a minute while it restarts."
        consequenceTone="warning"
        onConfirm={() => { setDialog(null); actions.restart(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "delete"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.delete} resourceType="databases" targets={target} gate
        consequence="Every schema, user and replica on it is destroyed. Existing backups are kept and can be restored onto a new database."
        onConfirm={() => { setDialog(null); void actions.deleteDatabase(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "detachConfig"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.detach} resourceType="configuration group"
        targets={view.configuration ? [{ id: view.configuration.id, name: view.configuration.name }] : []}
        consequence="The database reverts to datastore defaults and needs a restart before the change takes effect — and before any group can be attached again. A group registered for a different datastore version than this database runs cannot be attached back."
        consequenceTone="warning"
        onConfirm={() => { setDialog(null); actions.detachConfiguration(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "promote"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.promote} resourceType="databases" targets={target}
        consequence="This database becomes writable and its former primary starts replicating from it. Writes sent to the old primary in the meantime are lost."
        onConfirm={() => { setDialog(null); actions.promote(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "detachReplica"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.detach} resourceType="databases" targets={target}
        consequence="Replication stops permanently and this database becomes an independent, writable instance. It cannot be re-attached."
        onConfirm={() => { setDialog(null); actions.detachReplica(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "eject"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.eject} resourceType="replica source" targets={target}
        consequence="Use this only when the primary is unreachable: the replicas elect a new source and this database stops being a primary."
        consequenceTone="warning"
        onConfirm={() => { setDialog(null); actions.ejectReplicaSource(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "reset"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.reset} resourceType="status" targets={target} gate
        consequence="Only the recorded status is cleared. A database that is genuinely broken stays broken, and a running operation is not cancelled."
        onConfirm={() => { setDialog(null); actions.resetStatus(); }}
      />
      <ConfirmDialog
        open={dialog?.kind === "exposePublic"} onOpenChange={(o) => { if (!o) setDialog(null); }}
        tone="destructive" verb={VERBS.edit} resourceType="databases" targets={target}
        consequence="The database becomes reachable from every address on the public internet. Anyone with valid credentials can connect."
        onConfirm={() => {
          if (dialog?.kind === "exposePublic") actions.editAccess(dialog.values);
          setDialog(null);
        }}
      />
      {dialog?.kind === "confirmUpgrade" ? (
        <ConfirmDialog
          open onOpenChange={(o) => { if (!o) setDialog(null); }}
          tone="destructive" verb={VERBS.upgrade} resourceType="databases" targets={target} gate
          consequence={upgradeConsequence(view, dialog.versionName)}
          confirmDisabled={upgradeHold !== null}
          confirmDisabledReason={upgradeReason(upgradeHold)}
          pending={actions.pending.upgrade}
          keepOpenOnConfirm
          onConfirm={() => {
            // The gate may have closed since the confirm rendered; it then stays
            // open on the reason instead of sending an upgrade Trove would run.
            if (upgradeHold !== null) return;
            // Closes whatever the outcome: a failed or withheld write is reported
            // by the toast, and going again means reopening the flow.
            actions.upgrade(dialog.versionId, { onSettled: () => setDialog((d) => (d?.kind === "confirmUpgrade" ? null : d)) });
          }}
        />
      ) : null}
      {dialog?.kind === "delSchema" ? (
        <ConfirmDialog
          open onOpenChange={(o) => { if (!o) setDialog(null); }}
          tone="destructive" verb={VERBS.delete} resourceType="database" targets={[{ id: dialog.name, name: dialog.name }]}
          consequence="Every table in it is dropped. Users keep their grants to a schema that no longer exists."
          onConfirm={() => { actions.deleteSchema(dialog.name); setDialog(null); }}
        />
      ) : null}
      {dialog?.kind === "delUser" ? (
        <ConfirmDialog
          open onOpenChange={(o) => { if (!o) setDialog(null); }}
          tone="destructive" verb={VERBS.delete} resourceType="user"
          targets={[{ id: `${dialog.name}@${dialog.host}`, name: `${dialog.name}@${dialog.host}` }]}
          consequence="Any application still connecting with these credentials starts failing immediately. This action cannot be undone."
          onConfirm={() => { actions.deleteUser({ name: dialog.name, host: dialog.host }); setDialog(null); }}
        />
      ) : null}
      {dialog?.kind === "delBackup" ? (
        <ConfirmDialog
          open onOpenChange={(o) => { if (!o) setDialog(null); }}
          tone="destructive" verb={VERBS.delete} resourceType="database-backup"
          targets={[{ id: dialog.id, name: dialog.name || dialog.id }]} gate
          consequence={deleteConsequence(delCascade)}
          consequenceTone={delCascade > 0 ? "warning" : undefined}
          confirmDisabled={delBlock !== null}
          confirmDisabledReason={delBlock ? blockSentence(delBlock) : undefined}
          keepOpenOnConfirm
          onConfirm={() => {
            // The row may have turned blocked since the confirm rendered; the
            // dialog then stays open on the reason instead of sending a
            // DELETE that Trove refuses.
            if (backupRow(dialog.id)?.deleteBlock) return;
            actions.deleteBackup(dialog.id, dialog.name);
            setDialog(null);
          }}
        />
      ) : null}

      {/* ---- forms ---- */}
      {/* The shared flavor surface, unchanged — this screen supplies the row
          and the same Launch deep-link the Flavors list uses. */}
      <ViewFlavorDialog
        open={viewFlavorOpen && flavorRow != null}
        onClose={() => setViewFlavorOpen(false)}
        flavor={flavorRow}
        taxonomyAbsent={flavorTaxonomyAbsent}
        onLaunch={onLaunchFlavor}
      />
      <ResizeDialog view={view} open={dialog?.kind === "resize"} onClose={() => setDialog(null)} onSubmit={(v) => { actions.resize(v); setDialog(null); }} />
      {/* Hands off to the confirm, like the access dialog below: the close is
          conditional so it cannot wipe the confirm `onSubmit` just queued. */}
      <UpgradeDialog
        view={view}
        targets={upgradeVersions}
        blocked={upgradeBlocked !== null}
        blockedReason={upgradeReason(upgradeBlocked)}
        state={datastoresQuery.isError ? "error" : datastoresQuery.data ? "ready" : "loading"}
        onRetry={() => void datastoresQuery.refetch()}
        open={dialog?.kind === "upgrade"}
        onClose={() => setDialog((d) => (d?.kind === "upgrade" ? null : d))}
        onSubmit={(v) => setDialog({ kind: "confirmUpgrade", versionId: v.id, versionName: v.name })}
      />
      <EditNameDialog view={view} open={dialog?.kind === "name"} onClose={() => setDialog(null)} onSubmit={(n) => { actions.editName(n); setDialog(null); }} />
      {/* The ONE dialog that hands off to another. Widening to public asks for a
          confirmation first, and that handoff has to survive FormDialog closing
          itself: `handleSubmit` calls `onSubmit()` and then `onOpenChange(false)`
          on the next line, so a plain `onClose={() => setDialog(null)}` would run
          AFTER the confirm was queued and wipe it. The dialog would shut,
          nothing would be sent, and nothing would say so.
          So the close is conditional: it clears this dialog only while this
          dialog is still the open one. A close that arrives after the screen has
          moved on leaves the successor alone. */}
      {/* Parked with `PUBLIC_ACCESS_SUPPORTED`: nothing sets `dialog` to
          "access" or "exposePublic" while the flag is off, so these stay
          mounted and unreachable rather than being deleted and rebuilt. */}
      <EditAccessDialog
        view={view}
        open={dialog?.kind === "access"}
        onClose={() => setDialog((d) => (d?.kind === "access" ? null : d))}
        onSubmit={(v) => {
          if (v.isPublic && !view.isPublic) {
            setDialog({ kind: "exposePublic", values: v });
            return;
          }
          setDialog(null);
          actions.editAccess(v);
        }}
      />
      <AttachConfigDialog view={view} open={dialog?.kind === "attachConfig"} onClose={() => setDialog(null)} onSubmit={(v) => { actions.attachConfiguration(v); setDialog(null); }} />
      <CreateReplicaDialog view={view} open={dialog?.kind === "createReplica"} onClose={() => setDialog(null)} onSubmit={(v) => { actions.createReplica(v); setDialog(null); }} />
      <BackupNowDialog view={view} open={dialog?.kind === "backup"} onClose={() => setDialog(null)} onSubmit={(n) => { actions.backupNow(n); setDialog(null); }} />
      <AddSchemaDialog datastoreType={view.datastoreType} open={dialog?.kind === "addSchema"} onClose={() => setDialog(null)} onSubmit={(n) => { actions.addSchema(n); setDialog(null); }} />
      <AddUserDialog
        datastoreType={view.datastoreType}
        availableDatabases={view.databases.map((d) => d.name)}
        open={dialog?.kind === "addUser"} onClose={() => setDialog(null)}
        onSubmit={(v) => { actions.addUser(v); setDialog(null); }}
      />
      {/* These two close from the write's own success rather than on submit, so
          a rejection lands on the form the operator filled in. The close is
          conditional for the same reason `EditAccessDialog`'s is. */}
      <EditUserDialog
        user={dialog?.kind === "editUser" ? { name: dialog.name, host: dialog.host } : null}
        datastoreType={view.datastoreType}
        open={dialog?.kind === "editUser"}
        pending={actions.pending.editUser}
        onClose={() => setDialog((d) => (d?.kind === "editUser" ? null : d))}
        onSubmit={(changes) => {
          if (dialog?.kind !== "editUser") return;
          actions.editUser(
            { user: { name: dialog.name, host: dialog.host }, changes },
            { onSuccess: () => setDialog((d) => (d?.kind === "editUser" ? null : d)) },
          );
        }}
      />
      <ManageAccessDialog
        instanceId={view.id}
        user={dialog?.kind === "userAccess" ? { name: dialog.name, host: dialog.host } : null}
        availableDatabases={view.databases.map((d) => d.name)}
        datastoreType={view.datastoreType}
        open={dialog?.kind === "userAccess"}
        pending={actions.pending.manageAccess}
        onClose={() => setDialog((d) => (d?.kind === "userAccess" ? null : d))}
        onSubmit={({ grant, revoke }) => {
          if (dialog?.kind !== "userAccess") return;
          actions.manageAccess(
            { user: { name: dialog.name, host: dialog.host }, grant, revoke },
            { onSuccess: () => setDialog((d) => (d?.kind === "userAccess" ? null : d)) },
          );
        }}
      />
    </div>
  );
}

/* ---------------------------------- client ---------------------------------- */

export function DatabasesDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";
  const { session, resolved } = useAuthenticatedSession();
  const admin = isAdminRoles(session?.roles);
  // Backups whose delete Trove accepted, kept until their rows disappear.
  const [pendingBackupDeletes, setPendingBackupDeletes] = React.useState<ReadonlySet<string>>(() => new Set());
  const { view, pageState, sectionStates, refetch, backupsCheck } = useDatabaseDetail(id, pendingBackupDeletes);
  const activeView = view ?? emptyDatabaseDetailView(id);
  const actions = useDatabaseDetailActions(activeView, (backupId) =>
    setPendingBackupDeletes((prev) => new Set(prev).add(backupId)),
  );

  // A Trove flavor IS a Nova flavor — `trove/flavor/models.py` fetches it
  // through the Nova client and serializes the Nova id as `str_id` — so the
  // instance's flavor resolves in the Nova catalogue and opens the same dialog
  // the Flavors list does. Matched on the id first: a name collision is
  // possible in principle, an id collision is not.
  const flavorList = useFlavorList();
  const flavorRow = React.useMemo(() => {
    const byId = activeView.flavorStrId
      ? flavorList.rows.find((f) => f.id === activeView.flavorStrId)
      : undefined;
    return byId ?? flavorList.rows.find((f) => f.name === activeView.flavorName) ?? null;
  }, [flavorList.rows, activeView.flavorStrId, activeView.flavorName]);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session} active="databases">
      <DatabasesDetailScreen
        view={activeView}
        admin={admin}
        pageState={pageState}
        sectionStates={sectionStates}
        onRetry={refetch}
        backupsCheck={backupsCheck}
        onBack={() => router.push("/databases")}
        actions={actions}
        flavorRow={flavorRow}
        flavorTaxonomyAbsent={flavorList.taxonomyAbsent}
        onLaunchFlavor={(f) => {
          if (!canLaunchFlavor(f)) return;
          router.push(`/servers/new?flavor=${encodeURIComponent(f.id)}`);
        }}
        onRestoreBackup={(backupId) => router.push(`/databases/new?backup=${encodeURIComponent(backupId)}`)}
      />
    </ConsoleShell>
  );
}
