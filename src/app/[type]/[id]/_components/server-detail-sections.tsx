"use client";

/**
 * server-detail-sections.tsx — accordion section bodies for the Server
 * detail screen.
 *
 * Holds ConsoleSection, FaultPanel, OverviewSection, SecuritySection,
 * NetworksSection, VolumesSection, SnapshotsSection, ActionLogSection, plus
 * each section's single-consumer local helper (hasFloatingIp,
 * SnapshotStatusPill). `OverviewSection` is re-exported from
 * ServerDetailClient.tsx so `OverviewSection.tags.test.tsx` and any other
 * consumer of `./ServerDetailClient` resolve it from there.
 */

import * as React from "react";
import { useRouter } from "next/navigation";


import type { ConfirmConfig, DialogConfig } from "./server-detail-dialog-types";
import { dialogFor } from "./server-detail-dialogs";
import { actionGate } from "../_lib/action-gating";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { StatusIndicator } from "@/components/patterns/status-indicator";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import {
  compoundStatusMeta,
  type InstanceSnapshotRow,
} from "@/app/[type]/_components/instance-snapshot-config";
import { ViewInstanceSnapshotDialog } from "@/app/[type]/_components/ViewInstanceSnapshotDialog";
import {
  backingHasMissing,
  backingLabel,
  type CompoundStatusKey,
} from "@/lib/openstack/instance-snapshot";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { stripAnsi } from "@/lib/strip-ansi";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { KeyValueSection } from "@/components/patterns/KeyValueSection";
import { SecurityGroupDisclosure } from "@/components/patterns/SecurityGroupDisclosure";
import type { ColumnLike } from "@/lib/table-layout";
import { ResourceLink } from "@/components/patterns/cells";
import {
  MissDash,
  ValueAddress,
  ValueAZ,
  ValueDateTime,
  ValueLink,
  ValueLinkButton,
  ValueMono,
  ValueProject,
  ValueTags,
  ValueText,
} from "@/components/patterns/ValueCell";

import { Glyph } from "@/components/icons";
import { DialogSpinner } from "@/components/patterns/DialogShell";
import { DetailField } from "./detail-field";
import type { UseServerMetadataActionsResult } from "@/hooks/use-server-metadata-actions";
import type {
  ActionsMode,
  ServerDetailView,
  ServerNicRow,
  ServerVolumeRow,
  ServerSnapshotRow,
  ServerMetaPair,
  SecurityRule,
} from "./server-detail-view";
import styles from "../resource-detail.module.css";

/**
 * The reason text for the Overview Floating IP field's "couldn't confirm"
 * marker, shown only once the read has SETTLED and failed
 * (`floatingIpReadState === "error"`; loading gets a skeleton instead — see
 * `OverviewSection` below). Rendered through `AttributeMarker`, which surfaces
 * this as BOTH the tooltip and the marker's `aria-label` — a screen-reader or
 * keyboard operator gets the same information a mouse user does, unlike a
 * native `title=` (`docs/UI-CONVENTIONS.md`, "Tooltip": never the sole
 * carrier). No service name, matching `CONTRIBUTING.md`, "Required states" and
 * the `bucket-cells.tsx` precedent ("the object store hasn't reported this",
 * never "S3"). `AttributeMarker` prefixes the label, so the
 * accessible name reads "Unconfirmed — <reason>": the reason states its own
 * subject and does not repeat the label, the same explicit-subject pair every
 * other marker reason uses (`flavor-cells.tsx`, `security-group-cells.tsx`).
 */
const FLOATING_IP_UNCONFIRMED_REASON =
  "This instance’s floating IPs couldn’t be listed, so it may still have one.";

/* ------------------------------- console panel ---------------------------- */

/** Fetching-state shimmer bar widths — five bars of varying length. */
const CONSOLE_SKELETON_BAR_WIDTHS = ["62%", "88%", "44%", "76%", "31%"];

function ConsoleSection({
  output,
  isLoading,
  isError,
  onRefresh,
  vncEnabled,
  vncReason,
  onOpenVnc,
  vncFallbackUrl,
}: {
  /** Live os-getConsoleOutput tail, or null before the first fetch. */
  output: string | null;
  isLoading: boolean;
  isError: boolean;
  onRefresh: () => void;
  /** Graphical (noVNC) console availability — Running or Rescue, unlocked. */
  vncEnabled: boolean;
  /** Why the graphical console is unavailable, shown as the button's tooltip. */
  vncReason?: string;
  /** Mints a one-time noVNC session directly — no confirm step. */
  onOpenVnc: () => void;
  /**
   * Set when the synchronous pop-up was blocked but the console URL still
   * minted — surfaces a clickable-link fallback the user opens with a
   * fresh gesture (blockers never intercept a real anchor navigation).
   */
  vncFallbackUrl?: string | null;
}) {
  const preRef = React.useRef<HTMLPreElement>(null);
  const hasOutput = Boolean(output && output.length > 0);

  // Populated state opens scrolled to the LAST line — the newest output is
  // what's being read — and re-anchors on every fresh fetch. Runs only when
  // the block is actually showing content (not fetching/error/empty).
  React.useEffect(() => {
    if (!isLoading && !isError && hasOutput && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [isLoading, isError, hasOutput, output]);

  let consoleBlock: React.ReactNode;
  if (isLoading) {
    // Never a spinner over the previous fetch's output — a stale boot log
    // misread as current is the worst failure mode this panel can produce —
    // so the block clears entirely and shows shimmer bars instead.
    consoleBlock = (
      <div className={styles.consoleSkeleton}>
        {CONSOLE_SKELETON_BAR_WIDTHS.map((w, i) => (
          <span
            key={i}
            className={styles.skelOnAccent}
            style={{ width: w, height: 9 }}
          />
        ))}
      </div>
    );
  } else if (isError) {
    // Same failure vocabulary as this file's other sectionError-shaped
    // renders (FaultPanel, above): the danger token + alertState glyph. No
    // service name, no raw status code — fact, then recourse.
    consoleBlock = (
      <div className={styles.consoleStateSurface}>
        <span className={styles.consoleStateIconDanger}>
          <Glyph name="alertState" size={24} strokeWidth={1.7} />
        </span>
        <span className={styles.consoleStateTitle}>Couldn’t fetch console output</span>
        <span className={styles.consoleStateBody}>
          The compute service didn’t return the log. Refresh to try again.
        </span>
      </div>
    );
  } else if (!hasOutput) {
    // Deliberately ambiguous between "never booted" and "log rotated out" —
    // the API genuinely can't distinguish them.
    consoleBlock = (
      <div className={styles.consoleStateSurface}>
        <span className={styles.consoleStateIcon}>
          <Glyph name="console" size={24} strokeWidth={1.5} />
        </span>
        <span className={styles.consoleStateMuted}>No console output to show.</span>
      </div>
    );
  } else {
    // No client-side truncation — Nova already size-limits the response
    // server-side; truncating twice would hide the tail. No wrap — column
    // position is meaningful in console output, so long lines scroll
    // horizontally instead (white-space: pre, in CSS).
    consoleBlock = (
      <pre ref={preRef} className={styles.consolePre}>
        {stripAnsi(output as string)}
      </pre>
    );
  }

  return (
    <div className={styles.consolePanel}>
      <div className={styles.consoleHeader}>
        <span className={styles.consoleLabel}>Console Output</span>
        <span className={styles.consoleSpacer} />
        {/* In-flight treatment, as in dialogs, applied to a section action:
         *  the label stays "Refresh", the shared spinner goes in the
         *  icon slot, and the control disables — it never relabels. */}
        <Button
          variant="outline"
          size="sm"
          disabled={isLoading}
          onClick={onRefresh}
          iconLeft={
            isLoading ? (
              <DialogSpinner size={14} />
            ) : (
              <Glyph name="refresh" size={14} strokeWidth={1.7} />
            )
          }
        >
          Refresh
        </Button>
        <ReasonTooltip reason={vncEnabled ? undefined : vncReason}>
          <Button
            variant="outline"
            size="sm"
            disabled={!vncEnabled}
            onClick={onOpenVnc}
            iconLeft={<Glyph name="console" size={15} strokeWidth={1.7} />}
          >
            Open graphical (noVNC)
          </Button>
        </ReasonTooltip>
      </div>
      {vncFallbackUrl && (
        <div className={styles.consoleFallback} role="alert">
          <Glyph name="info" size={15} strokeWidth={1.7} />
          <span>Your browser blocked the pop-up. Allow pop-ups for this site, then try again.</span>
          <a
            className={styles.consoleFallbackLink}
            href={vncFallbackUrl}
            target="_blank"
            rel="noopener"
          >
            Open console
          </a>
        </div>
      )}
      {consoleBlock}
    </div>
  );
}

/* --------------------------------- fault panel ---------------------------- */

function FaultPanel({ fault }: { fault: NonNullable<ServerDetailView["fault"]> }) {
  return (
    <div className={styles.fault}>
      <div className={styles.faultHead}>
        <span className={styles.faultIcon}>
          <Glyph name="alertState" size={19} strokeWidth={1.8} />
        </span>
        <span className={styles.faultTitle}>Instance Fault</span>
        <span className={styles.faultCode}>code {fault.code}</span>
      </div>
      <div className={styles.faultMsg}>{fault.message}</div>
      <Collapsible className={styles.faultDetails}>
        <CollapsibleTrigger className={styles.faultSummary}>
          <CollapsibleChevron
            className={styles.faultSummaryChevron}
            closedAngle={0}
            openAngle={180}
          >
            <Glyph name="chevronDown" size={14} strokeWidth={1.8} />
          </CollapsibleChevron>
          Show traceback (details)
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre className={styles.faultPre}>{fault.details}</pre>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

export function OverviewSection({
  view,
  blocked,
  onEdit,
  admin,
  onViewFlavor,
  onViewKeyPair,
}: {
  view: ServerDetailView;
  blocked: boolean;
  onEdit: (key: string) => void;
  /** Role-gated: the Project field is admin-only. */
  admin: boolean;
  /** Opens the shared ViewFlavorDialog. Undefined when the flavor no longer
   *  resolves against the catalogue — the name then renders as plain text,
   *  never an affordance opening an empty dialog. */
  onViewFlavor?: () => void;
  /** Opens the shared ViewKeyPairDialog. Undefined when the key pair no longer
   *  resolves — key pairs are deleted while their instances keep running. */
  onViewKeyPair?: () => void;
}) {
  const ov = view.overview;
  // Every value renders through the ValueCell family: one rendering per API
  // data type, identical on every detail page. An absent value is <MissDash />
  // automatically — no local "—" sentinels live here.
  return (
    <div className={styles.overviewGrid}>
      <DetailField label="Image">
        <ValueLink
          href={ov.image.href}
          value={ov.image.name}
          title={`Open image ${ov.image.name}`}
        />
      </DetailField>

      <DetailField label="Flavor">
        {/* Flavors have no detail ROUTE — their detail surface is the shared
            ViewFlavorDialog. So this is the VALUE tier's link treatment
            (`ValueLinkButton`: Sans 14 / --fw-link / --text-link, exactly what
            Image above uses), NOT the Flavors list's own mono identity cell —
            a value slot on a detail page reads at the value tier, and the
            list's mono is a list-tier decision about a table column. The specs
            tooltip rides the title, so nothing readable on hover is lost. */}
        {onViewFlavor ? (
          <ValueLinkButton
            value={ov.flavor.name}
            onClick={onViewFlavor}
            title={
              ov.flavor.specs
                ? `View ${ov.flavor.name} — ${ov.flavor.specs}`
                : `View ${ov.flavor.name}`
            }
          />
        ) : ov.flavor.specs ? (
          <span title={ov.flavor.specs}>
            <ValueMono value={ov.flavor.name} />
          </span>
        ) : (
          <ValueMono value={ov.flavor.name} />
        )}
      </DetailField>

      <DetailField label="Key Pair">
        {/* Same shape as Flavor: no detail route, but a real detail surface —
            the shared ViewKeyPairDialog, filled by `GET /os-keypairs/{name}`
            (the only read carrying `created_at`). Its SLOT is beside Image and
            Flavor — the three answer "what was this built from".
            No `title` here, unlike Flavor beside it: `View <name>` would only
            repeat the label already on screen. Flavor's title earns its keep by
            carrying the specs. */}
        {ov.keyPair?.name && onViewKeyPair ? (
          <ValueLinkButton value={ov.keyPair.name} onClick={onViewKeyPair} />
        ) : (
          <ValueMono value={ov.keyPair?.name} />
        )}
      </DetailField>

      <DetailField label="Fixed IPs">
        {/* Addresses carry the copy affordance on EVERY screen; several stack
            at the 3px list gap. */}
        {ov.fixedIps.length > 0 ? (
          <div className={styles.ipList}>
            {ov.fixedIps.map((entry) => (
              <ValueAddress key={entry.ip} value={entry.ip} />
            ))}
          </div>
        ) : (
          <MissDash />
        )}
      </DetailField>

      <DetailField label="Floating IP">
        {/* An ADDRESS, not a cross-link: mono + copy, the same treatment Fixed
            IPs above get. A link to the `/floating-ips` collection would answer
            a question nobody asked — the operator reading this row wants the
            address, and the collection route can't scroll to or select the one
            they were looking at.

            Three DISTINCT renders, not one value with a hover-only caveat.
            "loading" is ordinary and self-correcting — a skeleton, the same
            treatment `ProfilePanel`'s `EmailValue` uses for its own
            dependent-read Email row, never the "couldn't confirm" marker (a
            signal that fired on every healthy load would teach the operator to
            ignore it). "error" is settled and failed — a persistently VISIBLE
            `AttributeMarker`, whose `reason` is BOTH the tooltip and the
            marker's accessible name, rather than relying on `MissDash`'s
            hover-only `title`. */}
        {ov.floatingIpReadState === "loading" ? (
          <InlineSkeleton
            className={cn(styles.skel, styles.skValue)}
            data-testid="floating-ip-loading"
          />
        ) : ov.floatingIpReadState === "error" ? (
          <AttributeMarker label="Unconfirmed" reason={FLOATING_IP_UNCONFIRMED_REASON} size="md" />
        ) : (
          <ValueAddress
            value={ov.floatingIp?.ip}
            copyLabel={ov.floatingIp?.ip ? `Copy ${ov.floatingIp.ip}` : undefined}
          />
        )}
      </DetailField>

      {/* The grid is 3 columns, and the ORDER is what makes each row answer one
          question:
            Image · Flavor · Key Pair               — what was this built from
            Fixed IPs · Floating IP · Availability Zone — where does it live
            Created · Updated · [Project]           — its provenance
            Description · Tags                      — what people wrote on it
          This is why Availability Zone sits with the addressing row rather than
          trailing Updated: it is a placement fact, not a timestamp. */}
      <DetailField label="Availability Zone">
        <ValueAZ zones={ov.availabilityZone} />
      </DetailField>

      <DetailField label="Created">
        <ValueDateTime value={ov.created} />
      </DetailField>
      <DetailField label="Updated">
        <ValueDateTime value={ov.updated} />
      </DetailField>

      {/* The owning project appears on every detail page, admin-only, closing
          the provenance row. Nova carries only the id
          (`view.ownerProjectId` — a plain top-level field, see its own
          doc-comment) — never a fabricated name. */}
      {admin ? (
        <DetailField label="Project">
          <ValueProject id={view.ownerProjectId} />
        </DetailField>
      ) : null}

      <DetailField
        label="Description"
        editLabel="description"
        blocked={blocked}
        onEdit={() => onEdit("description")}
      >
        <ValueText value={ov.description} />
      </DetailField>

      <DetailField label="Tags">
        <ValueTags tags={ov.tags} />
      </DetailField>
    </div>
  );
}

/* -------------------------------- metadata -------------------------------- */

/**
 * Metadata — the shared KeyValueSection: edits happen in the row, and a single
 * "+" at the end of the list adds a pair.
 */
export function MetadataSection({
  view,
  actionsMode,
  metadataActions,
  onRemove,
}: {
  view: ServerDetailView;
  actionsMode: ActionsMode;
  metadataActions: UseServerMetadataActionsResult;
  onRemove: (row: ServerMetaPair) => void;
}) {
  const blocked = actionsMode === "blocked";
  return (
    <KeyValueSection
      rows={view.overview.metadata}
      noun="metadata"
      addLabel="Add metadata"
      emptyText="No metadata added yet."
      canEdit
      canAdd
      canRemove
      gate={blocked ? { ok: false } : { ok: true }}
      onSaveValue={metadataActions.editMetadata}
      onAddPair={metadataActions.addMetadata}
      onRemove={(row) => onRemove(row as ServerMetaPair)}
    />
  );
}

/* -------------------------------- security -------------------------------- */

// Rule columns for the Server SecuritySection's per-group table.
// Direction/protocol/port-range/remote cell treatments mirror SecurityGroupsDetailClient's rules
// table (same visual language: a semibold direction chip colored by ingress/egress, mono values for
// protocol/port/remote) — but the Server rule shape only carries these 4 fields (already formatted
// upstream in server-detail-view.ts), so there is no Ether Type/Description/Actions column.
export const SECURITY_RULE_COLUMNS: SubColumn<SecurityRule>[] = [
  {
    key: "direction",
    header: "Direction",
    preset: "text",
    cell: (r) => (
      <span
        className={cn(
          styles.ruleDir,
          r.direction === "Ingress" ? styles.ruleDirIngress : styles.ruleDirEgress,
        )}
      >
        {r.direction}
      </span>
    ),
  },
  { key: "protocol", header: "Protocol", preset: "text", cell: (r) => <span className={styles.ruleCell}>{r.protocol}</span> },
  { key: "portrange", header: "Port Range", preset: "text", cell: (r) => <span className={styles.ruleCell}>{r.portRange}</span> },
  // Remote holds an unbounded value (a CIDR or peer-group name), so the
  // clip-prone cell carries a native title equal to its full value.
  //
  // A peer-group Remote is a cross-link to `/security-groups/{remoteGroupId}` (the shared
  // ResourceLink — same recipe as ports-detail's SG chip); CIDR and "Any" stay plain mono text. The
  // self marker rides as a separate muted sibling, never inside the anchor text (the anchor is the
  // bare resource name).
  {
    key: "remote",
    header: "Remote",
    preset: "text",
    isPrimary: true,
    cell: (r) =>
      r.remoteIsGroup ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          <ResourceLink href={r.remoteGroupId ? `/security-groups/${r.remoteGroupId}` : undefined} name={r.remote} />
          {r.remoteSelf ? <span className="text-[var(--text-muted)]">(self)</span> : null}
        </span>
      ) : (
        <span title={r.remote} className={styles.ruleCell}>{r.remote}</span>
      ),
  },
];

function SecuritySection({ view }: { view: ServerDetailView }) {
  return (
    <div className={styles.securityWrap}>
      <div>
        <div className={styles.subLabel}>Security Groups</div>
        <div className={styles.sgList}>
          {view.security.map((sg, i) => (
            <SecurityGroupDisclosure
              key={sg.name}
              name={sg.name}
              href={sg.id ? `/security-groups/${sg.id}` : undefined}
              ruleCount={sg.rules.length}
              first={i === 0}
              itemClassName={styles.sgItem}
            >
              <SubResourceTable
                columns={SECURITY_RULE_COLUMNS}
                rows={sg.rules}
                tableId="server:security-rules"
                empty="No rules in this security group."
              />
            </SecurityGroupDisclosure>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ inner tables ------------------------------ */

/** A floating-IP cell is "present" when it carries a real value (not the em-dash). */
function hasFloatingIp(value: string): boolean {
  return Boolean(value) && value !== "—";
}

function NetworksSection({
  view,
  onConfirm,
  onDialog,
  actionsMode,
}: {
  view: ServerDetailView;
  onConfirm: (cfg: ConfirmConfig) => void;
  /** Opens the "Attach interface" parameter dialog — the section's own create
   *  path (this section creates a child resource, so its empty state keeps an
   *  Add). Labelled "Attach interface", matching the same-page More-menu action
   *  for the identical dialog (server-detail-actions.tsx). */
  onDialog: (cfg: DialogConfig) => void;
  actionsMode: ActionsMode;
}) {
  const gate = actionGate({ status: view.status, locked: view.locked });
  const blocked = actionsMode === "blocked";
  const attachGate = gate.attachInterface;
  const attachDisabled = blocked || !attachGate.enabled;
  const columns: SubColumn<ServerNicRow>[] = [
    {
      key: "port",
      header: "Port",
      preset: "primaryName",
      // A port's name is short ("eth0") — the identity preset's 1.8 share is
      // more than this column can ever use, and the slack is better spent on
      // Floating IP below, which carries an address AND its Disassociate
      // control. Semantic override only (preset → share), never local CSS.
      share: 1.3,
      cell: (r) => <ResourceLink href={r.portHref} name={r.port} />,
    },
    {
      key: "fixed",
      header: "Fixed IP",
      preset: "ip",
      cell: (r) => (
        <div className={styles.stackList}>
          {r.fixed.map((f, i) => (
            <span key={i} className={styles.stackIp}>
              {f.ip}
            </span>
          ))}
        </div>
      ),
    },
    {
      key: "subnet",
      header: "Subnet",
      preset: "text",
      // Each stacked subnet name is an unbounded value, so each line is titled
      // + clipped; a long subnet name stays legible on hover.
      cell: (r) => (
        <div className={styles.stackList}>
          {r.fixed.map((f, i) => (
            <span key={i} className={styles.subnetName} title={f.subnet}>
              {f.subnet}
            </span>
          ))}
        </div>
      ),
    },
    {
      key: "cidr",
      header: "CIDR",
      font: "mono",
      preset: "cidr",
      cell: (r) => (
        <div className={styles.stackList}>
          {r.fixed.map((f, i) => (
            <span key={i} className={styles.subnetCidr}>
              {f.cidr}
            </span>
          ))}
        </div>
      ),
    },
    {
      key: "floatingIp",
      header: "Floating IP",
      preset: "ip",
      // Wider than a bare address column: this cell is an IPv4/IPv6 address
      // PLUS the Disassociate icon button, so both the floor and the share
      // account for the control sitting beside the value.
      minWidth: 150,
      share: 1.5,
      cell: (r) =>
        hasFloatingIp(r.floatingIp) ? (
          <span className={styles.fipCell}>
            {/* Plain mono, never a cross-link — the same call as the Overview
                row above. NO `title`: a title serves a value the cell CLIPS,
                and this column is sized to hold a full address, so a tooltip
                here would only repeat the text under the cursor. */}
            <span className={styles.stackIp}>{r.floatingIp}</span>
            <IconButton
              size="sm"
              variant="ghost"
              label={`Disassociate floating IP ${r.floatingIp}`}
              className={styles.fipDisassociate}
              onClick={() =>
                onConfirm({
                  kind: "detachfip",
                  targets: [{ id: r.floatingIpId ?? "", name: r.floatingIp }],
                  consequence: `It is detached from port ${r.port}. The instance keeps its fixed IP; the floating IP returns to the project pool.`,
                  fipId: r.floatingIpId,
                })
              }
            >
              <Glyph name="unplug" size={14} strokeWidth={1.7} />
            </IconButton>
          </span>
        ) : (
          // The shared em-dash renderer — never a locally constructed mono dash.
          <MissDash dense />
        ),
    },
    {
      key: "network",
      header: "Network",
      preset: "text",
      cell: (r) => <ResourceLink href={r.networkHref} name={r.network} />,
    },
    { key: "mac", header: "MAC", font: "mono", preset: "mac", cell: (r) => r.mac },
  ];
  return (
    /* No `align` override — this table takes the sub-table's own centre
       alignment. A port row's
       single-line cells (Port, Floating IP, Network, MAC) centre against the
       stacked Fixed IP / Subnet / CIDR lists beside them; the stacks align with
       each other regardless, since they always carry the same number of lines. */
    <SubResourceTable
      tableId="servers:interfaces"
      actionCount={1}
      rows={view.networks}
      empty="No network interfaces attached."
      emptyAction={
        <ReasonTooltip reason={attachDisabled ? (blocked ? undefined : attachGate.reason) : undefined}>
          <Button
            variant="outline"
            size="sm"
            disabled={attachDisabled}
            iconLeft={<Glyph name="plug" size={14} strokeWidth={1.7} />}
            onClick={() => {
              const cfg = dialogFor("attach-interface", view.name);
              if (cfg) onDialog(cfg);
            }}
          >
            Attach interface
          </Button>
        </ReasonTooltip>
      }
      columns={columns}
      rowActions={(r) => (
        <IconButton
          size="sm"
          variant="ghost"
          label={`Detach interface ${r.port}`}
          tone="danger"
          onClick={() =>
            onConfirm({
              kind: "detachiface",
              targets: [{ id: r.portId ?? "", name: r.port }],
              consequence: `Its ${r.fixed[0]?.ip ?? "—"} on ${r.network} is released from ${view.name}.${
                hasFloatingIp(r.floatingIp)
                  ? ` Its floating IP ${r.floatingIp} is disassociated and returned to the project pool.`
                  : ""
              }`,
              portId: r.portId,
            })
          }
        >
          <Glyph name="unplug" size={16} strokeWidth={1.7} />
        </IconButton>
      )}
    />
  );
}

/**
 * Can this attached volume be grown from here? Cinder's `os-extend` accepts a
 * volume that is `available` or `in-use` and nothing in transition, and the
 * dialog needs the CURRENT size as its floor — so a row whose volume read
 * failed has no honest Resize, since we would be asking "grow past what?".
 *
 * Pure — exported for testing.
 */
export function resizeVolumeGate(
  row: Pick<ServerVolumeRow, "sizeGb" | "status">,
  blocked: boolean,
): { ok: true } | { ok: false; reason?: string } {
  if (blocked) return { ok: false };
  if (row.sizeGb == null) return { ok: false, reason: "This volume’s size could not be read" };
  const status = row.status ?? "";
  if (status === "available" || status === "in-use") return { ok: true };
  return { ok: false, reason: "Resize is available only while the volume is In use" };
}

function VolumesSection({
  view,
  onConfirm,
  onDialog,
  onResize,
  actionsMode,
}: {
  view: ServerDetailView;
  onConfirm: (cfg: ConfirmConfig) => void;
  /** Opens the "Attach volume" parameter dialog — the section's own create
   *  path (see NetworksSection). */
  onDialog: (cfg: DialogConfig) => void;
  /** Opens the shared volume Resize (Cinder `os-extend`) dialog for one row. */
  onResize: (row: ServerVolumeRow) => void;
  actionsMode: ActionsMode;
}) {
  const gate = actionGate({ status: view.status, locked: view.locked });
  const blocked = actionsMode === "blocked";
  const attachGate = gate.attachVolume;
  const attachDisabled = blocked || !attachGate.enabled;
  const columns: SubColumn<ServerVolumeRow>[] = [
    {
      key: "name",
      header: "Volume",
      preset: "primaryName",
      cell: (r) => <ResourceLink href={r.nameHref} name={r.name} />,
    },
    { key: "size", header: "Size", font: "mono", preset: "numeric", cell: (r) => r.size },
    { key: "device", header: "Device", font: "mono", preset: "text", cell: (r) => r.device },
    { key: "role", header: "Type", font: "body", preset: "text", cell: (r) => r.role },
    { key: "volumeType", header: "Volume Type", font: "body", preset: "text", cell: (r) => r.volumeType },
    {
      key: "onDelete",
      header: "On Delete",
      preset: "text",
      cell: (r) => (
        <span
          className={cn(
            styles.innerCell,
            r.onDelete === "Delete" ? styles.onDeleteDanger : styles.onDeleteMuted,
          )}
        >
          {r.onDelete}
        </span>
      ),
    },
  ];
  return (
    <SubResourceTable
      tableId="servers:volumes"
      rows={view.volumes}
      empty="No volumes attached."
      emptyAction={
        <ReasonTooltip reason={attachDisabled ? (blocked ? undefined : attachGate.reason) : undefined}>
          <Button
            variant="outline"
            size="sm"
            disabled={attachDisabled}
            iconLeft={<Glyph name="vol" size={14} strokeWidth={1.7} />}
            onClick={() => {
              const cfg = dialogFor("attach-detach-volume", view.name);
              if (cfg) onDialog(cfg);
            }}
          >
            Attach volume
          </Button>
        </ReasonTooltip>
      }
      columns={columns}
      rowActions={(r) => (
        <div className={styles.volActionCluster}>
          {/* Resize = Cinder's grow-only `os-extend`, the SAME action and the
              same dialog the Volumes screens open — this row just reaches it.
              Withdrawn only when we cannot honestly configure it: no size read (the
              volume GET failed), or a status extend does not accept. */}
          {(() => {
            const gate = resizeVolumeGate(r, blocked);
            return (
              <ReasonTooltip reason={gate.ok ? undefined : gate.reason}>
                <IconButton
                  size="sm"
                  variant="ghost"
                  disabled={!gate.ok}
                  label={
                    gate.ok
                      ? `Resize volume ${r.name}`
                      : gate.reason
                        ? `Resize volume ${r.name} — ${gate.reason}`
                        : `Resize volume ${r.name}`
                  }
                  onClick={gate.ok ? () => onResize(r) : undefined}
                >
                  <Glyph name="resize" size={16} strokeWidth={1.7} />
                </IconButton>
              </ReasonTooltip>
            );
          })()}
          {r.role === "boot" ? (
            <ReasonTooltip reason="The boot volume can’t be detached">
              <IconButton
                size="sm"
                variant="ghost"
                disabled
                label="The boot volume can’t be detached"
              >
                <Glyph name="unplug" size={16} strokeWidth={1.7} />
              </IconButton>
            </ReasonTooltip>
          ) : (
            <IconButton
              size="sm"
              variant="ghost"
              label={`Detach ${r.name}`}
              tone="danger"
              onClick={() =>
                onConfirm({
                  kind: "detachvol",
                  targets: [{ id: r.volumeId ?? "", name: r.name }],
                  consequence: `It is released from ${view.name} at ${r.device}. The volume is kept and can be reattached later; in-flight writes should be flushed first.`,
                  volumeId: r.volumeId,
                })
              }
            >
              <Glyph name="unplug" size={16} strokeWidth={1.7} />
            </IconButton>
          )}
        </div>
      )}
    />
  );
}

function SnapshotStatusPill({ status, imageStatus }: { status: CompoundStatusKey; imageStatus?: string }) {
  // The snapshot section speaks the shared COMPOUND status vocabulary (same as
  // the Instance-Snapshots list) — `backing-missing` etc. have no volume-status
  // equivalent, so map through the shared `compoundStatusMeta`, not
  // volumeStatusLabel. The `unknown` bucket shows the raw Glance status
  // verbatim, never the synthesized word "Unknown" (same helper, same rule).
  const meta = compoundStatusMeta({ compoundStatus: status, imageStatus });
  return <StatusIndicator kind={meta.kind} label={meta.label} />;
}

function SnapshotsSection({
  view,
  onConfirm,
  onDialog,
  actionsMode,
}: {
  view: ServerDetailView;
  onConfirm: (cfg: ConfirmConfig) => void;
  /** Opens the "Create snapshot" parameter dialog — the section's own create
   *  path (see NetworksSection). Labelled "Create snapshot", matching the
   *  same-page More-menu action for the identical dialog
   *  (server-detail-actions.tsx): one noun per sub-resource. */
  onDialog: (cfg: DialogConfig) => void;
  actionsMode: ActionsMode;
}) {
  const router = useRouter();
  const gate = actionGate({ status: view.status, locked: view.locked });
  const blocked = actionsMode === "blocked";
  const snapshotGate = gate.snapshot;
  const snapshotDisabled = blocked || !snapshotGate.enabled;
  // The snapshot whose View dialog is open. An instance snapshot has no route
  // of its own — that dialog IS its detail surface — so the name opens the
  // SAME dialog the Instance Snapshots list opens.
  const [viewSnapshot, setViewSnapshot] = React.useState<InstanceSnapshotRow | null>(null);
  const columns: SubColumn<ServerSnapshotRow>[] = [
    {
      key: "name",
      header: "Snapshot",
      preset: "primaryName",
      cell: (r) =>
        r.detail ? (
          <ValueLinkButton value={r.name} onClick={() => setViewSnapshot(r.detail!)} />
        ) : (
          <ValueText value={r.name} />
        ),
    },
    // What the snapshot is backed by — a plain Glance image, or the Cinder
    // volume snapshot(s) a BFV instance's snapshot references. The row already
    // resolves `backing` to derive its compound size and status; the column
    // renders it through the same shared helpers the Instance-Snapshots list
    // uses, so the wording can't drift between the two screens.
    {
      key: "backing",
      header: "Backing",
      font: "body",
      preset: "text",
      cell: (r) =>
        backingHasMissing(r.backing) ? (
          <span
            className={styles.backingMissing}
            title="The referenced volume snapshot no longer exists"
          >
            <Glyph name="alert" size={14} strokeWidth={1.8} />
            {backingLabel(r.backing)}
          </span>
        ) : (
          backingLabel(r.backing)
        ),
    },
    { key: "size", header: "Size", font: "mono", preset: "numeric", cell: (r) => r.size },
    { key: "created", header: "Created", font: "body", preset: "date", cell: (r) => r.created },
    { key: "status", header: "Status", preset: "status", cell: (r) => <SnapshotStatusPill status={r.status} imageStatus={r.imageStatus} /> },
  ];
  return (
    <>
    <SubResourceTable
      tableId="servers:snapshots"
      actionCount={1}
      rows={view.snapshots}
      empty="No snapshots yet. Create one from the action bar."
      emptyAction={
        <ReasonTooltip reason={snapshotDisabled ? (blocked ? undefined : snapshotGate.reason) : undefined}>
          <Button
            variant="outline"
            size="sm"
            disabled={snapshotDisabled}
            iconLeft={<Glyph name="camera" size={14} strokeWidth={1.7} />}
            onClick={() => {
              const cfg = dialogFor("snapshot", view.name);
              if (cfg) onDialog(cfg);
            }}
          >
            Create snapshot
          </Button>
        </ReasonTooltip>
      }
      columns={columns}
      rowActions={(r) =>
        r.protected ? (
          <ReasonTooltip reason="This snapshot is protected and can’t be deleted">
            <IconButton
              size="sm"
              variant="ghost"
              disabled
              label="This snapshot is protected and can’t be deleted"
            >
              <Glyph name="trash" size={16} strokeWidth={2} />
            </IconButton>
          </ReasonTooltip>
        ) : (
          <IconButton
            size="sm"
            variant="ghost"
            label={`Delete snapshot ${r.name}`}
            tone="danger"
            onClick={() =>
              onConfirm({
                kind: "delsnap",
                targets: [{ id: r.imageId ?? "", name: r.name }],
                consequence: `Frees ${r.size}. This action cannot be undone.`,
                imageId: r.imageId,
              })
            }
          >
            <Glyph name="trash" size={16} strokeWidth={2} />
          </IconButton>
        )
      }
    />
    {/* The snapshot's read-only surface — the shared dialog, so a snapshot
        read from its instance and a snapshot read from the Instance Snapshots
        list say the same thing. Launch routes to the create form's image boot
        source, exactly as it does from that list. */}
    <ViewInstanceSnapshotDialog
      open={viewSnapshot != null}
      onClose={() => setViewSnapshot(null)}
      snapshot={viewSnapshot}
      onLaunch={(snap) => router.push(`/servers/new?image=${encodeURIComponent(snap.id)}`)}
    />
    </>
  );
}

function ActionLogSection({ view }: { view: ServerDetailView }) {
  return (
    <div className={styles.logList}>
      {view.actionLog.map((row, i) => (
        <div
          key={i}
          className={cn(styles.logRow, i === 0 && styles.logRowFirst)}
        >
          <span className={styles.logAction}>{row.action}</span>
          <span className={styles.logDetail}>{row.detail}</span>
          <span className={styles.logSpacer} />
          <span className={styles.logActor}>
            by <span className={styles.logActorName}>{row.actor}</span>
          </span>
          <span className={styles.logWhen}>{row.when}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Skeleton-only column geometry — key, preset and any sizing override (share,
 * floor), mirroring each section's REAL `SubColumn[]` (defined above, inside
 * each section function so its cells can close over section-local callbacks)
 * so ServerDetailClient's generic per-section `SectionState` wrapper can size a
 * table-shaped loading skeleton without duplicating any render logic. Any drift
 * between one of these and its section's real columns only affects the loading
 * placeholder's shape, never a rendered value.
 */
export const NETWORKS_SKELETON_COLUMNS: ColumnLike[] = [
  { key: "port", preset: "primaryName", share: 1.3 },
  { key: "fixed", preset: "ip" },
  { key: "subnet", preset: "text" },
  { key: "cidr", preset: "cidr" },
  { key: "floatingIp", preset: "ip", minWidth: 150, share: 1.5 },
  { key: "network", preset: "text" },
  { key: "mac", preset: "text" },
];
export const VOLUMES_SKELETON_COLUMNS: ColumnLike[] = [
  { key: "name", preset: "primaryName" },
  { key: "size", preset: "numeric" },
  { key: "device", preset: "text" },
  { key: "role", preset: "text" },
  { key: "volumeType", preset: "text" },
  { key: "onDelete", preset: "text" },
];
export const SNAPSHOTS_SKELETON_COLUMNS: ColumnLike[] = [
  { key: "name", preset: "primaryName" },
  { key: "backing", preset: "text" },
  { key: "size", preset: "numeric" },
  { key: "created", preset: "date" },
  { key: "status", preset: "status" },
];

export {
  ConsoleSection,
  FaultPanel,
  SecuritySection,
  NetworksSection,
  VolumesSection,
  SnapshotsSection,
  ActionLogSection,
};
