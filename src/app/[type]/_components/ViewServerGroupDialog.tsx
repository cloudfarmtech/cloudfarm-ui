"use client";

import * as React from "react";

import { policyLabel } from "./server-group-cells";
import type { ServerGroupRow } from "./server-group-config";
import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";
import { ValueLink } from "@/components/patterns/ValueCell";
import { ServerGroupIcon } from "@/components/icons";
import styles from "./ViewServerGroupDialog.module.css";

interface ViewServerGroupDialogProps {
  open: boolean;
  onClose: () => void;
  group: ServerGroupRow | null;
  /** Instance directory for the member name-join (listServers()); a miss falls
   *  back to the raw UUID — never a fabricated name. */
  servers: Record<string, string>;
}

// The "detail" surface — there is no detail page for server groups. Read-only,
// no edit affordance (the resource is immutable: change a policy = delete +
// recreate).
//
// Members render as one `rows` entry: instance names joined by ", ", each
// name a real `/servers/{id}` link, the separators plain text outside the
// anchors — NOT a titled `DialogSection` sub-list.
// A member whose UUID the join could not resolve renders the raw UUID as the
// link text — never a fabricated name, and there is no room in a comma list
// for an "unresolved" marker chip.
export function ViewServerGroupDialog({
  open,
  onClose,
  group,
  servers,
}: ViewServerGroupDialogProps) {
  const r = group;
  const members = r?.members ?? [];
  const isAnti = r?.policy === "anti-affinity";

  const membersValue: React.ReactNode = members.length
    ? members.map((uuid, i) => {
        const label = servers[uuid] ?? uuid;
        return (
          <React.Fragment key={uuid}>
            {i > 0 ? ", " : null}
            <ValueLink href={`/servers/${uuid}`} value={label} title={`Open instance ${label}`} />
          </React.Fragment>
        );
      })
    : <span className={styles.empty}>No instances in this group yet.</span>;

  const rows: ViewDialogRow[] = r
    ? [
        { label: "Policy", value: policyLabel(r.policy) },
        ...(isAnti
          ? [{ label: "Max Instances per Host", value: r.max, type: "numeric" as const }]
          : []),
        { label: "Members", value: membersValue },
      ]
    : [];

  // id/project/user are Nova's identifier-ish fields: the group ID plus the
  // owning project/user, machine-facing and returned unconditionally by
  // GET /os-server-groups/{id}, so they always sit behind the Details
  // disclosure (no `admin`-only gate — Nova hands them back regardless of
  // session).
  const technical: ViewDialogRow[] = r
    ? [
        { label: "ID", value: r.id, type: "id", copyLabel: "Copy server group ID" },
        { label: "Project", value: r.project, type: "mono", copyable: true, copyLabel: "Copy project ID" },
        { label: "User", value: r.user, type: "mono", copyable: true, copyLabel: "Copy user ID" },
      ]
    : [];

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="server-groups"
      subject={r ? (r.name || r.id) : undefined}
      icon={<ServerGroupIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      size="standard"
      rows={rows}
      technical={technical}
    />
  );
}
