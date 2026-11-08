"use client";

/**
 * EditPortDialog — edits a user-manageable port's name, description, admin state,
 * port security and security groups. Composes the shared FormDialog field schema;
 * the submit hands the values to the caller's tracked PUT /ports/{id} mutation.
 * Local form state re-seeds from the view every time the dialog opens (mirrors
 * EditRouterDialog / EditTagsDialog semantics).
 *
 * Security-group membership uses the same `TransferList` treatment as
 * CreatePortDialog (`useSecurityGroups` — TanStack, no raw fetch). Security
 * groups and Port security are mutually exclusive at Neutron: OFF replaces the
 * picker with one muted line instead of failing at submit.
 *
 * Two rules this dialog keeps:
 *
 *  - The submitted set comes from the SELECTION, seeded from the port's own
 *    `securityGroups` — never from filtering the separately fetched project
 *    list. A group the list does not contain (it failed, it paged, or the group
 *    belongs to a service project) must survive an edit to an unrelated field.
 *    When the list has not resolved at all, membership is `undefined` and the
 *    PUT omits the key.
 *  - Toggling Port security OFF hides the picker but KEEPS the pending
 *    selection, so OFF → ON inside one dialog session restores the groups
 *    instead of silently saving an empty set. Saving while OFF still sends
 *    `[]`, which is what Neutron requires; the picker never shows a state that
 *    disagrees with what is saved, because while OFF there is no picker on
 *    screen at all.
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { TransferList } from "@/components/ui/transfer-list";
import { FormDialog, PickerState } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useSecurityGroups } from "@/hooks/use-create-pickers";
import { FirewallIcon } from "@/components/icons";
import type { PortDetailView } from "@/app/[type]/_components/_lib/port-model";
import type { EditPortValues } from "@/hooks/use-port-detail-actions";

export function EditPortDialog({
  view,
  open,
  onClose,
  onSubmit,
}: {
  view: PortDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (values: EditPortValues) => void;
}) {
  const [name, setName] = React.useState(view.name);
  const [desc, setDesc] = React.useState(view.description ?? "");
  const [adminUp, setAdminUp] = React.useState(view.adminStateUp);
  const [portSecurity, setPortSecurity] = React.useState(view.portSecurityEnabled);
  const [sgSel, setSgSel] = React.useState<Record<string, boolean>>(() =>
    Object.fromEntries(view.securityGroups.map((id) => [id, true])),
  );

  React.useEffect(() => {
    if (open) {
      setName(view.name);
      setDesc(view.description ?? "");
      setAdminUp(view.adminStateUp);
      setPortSecurity(view.portSecurityEnabled);
      setSgSel(Object.fromEntries(view.securityGroups.map((id) => [id, true])));
    }
  }, [open, view]);

  const fid = React.useId();
  const { data: sgData, isLoading: sgLoading, isError: sgError } = useSecurityGroups();
  const groups = sgData?.security_groups ?? [];
  /** True once the project's group list is known — the only state in which the
   *  dialog may state a membership. Strictly "we have A list": the query is
   *  cached with a `staleTime`, so this can be satisfied by a cached list while
   *  a refetch is in flight. That is harmless here — what gets submitted comes
   *  from `sgSel`, which is seeded from the port itself, so a stale or partial
   *  list can never drop a group the port already has. */
  const sgResolved = sgData != null;
  /** The selection, as ids. Includes ids the fetched list never carried (they
   *  were seeded from the port), which is exactly what preserves them. */
  const selectedSgIds = React.useMemo(
    () => Object.entries(sgSel).filter(([, on]) => on).map(([id]) => id),
    [sgSel],
  );
  // NOTE: this form has no blocking rule. A port name is optional at Neutron
  // and optional on Create, so it is optional here too — blanking it is the
  // only way back to an unnamed port, and a required-name rule would both make
  // that impossible and disable Save with no reason on screen.

  const securityGroupsControl = !portSecurity ? (
    // Same shape as CreatePortDialog / resource-create's "groups come from the
    // port" line: the label holds its slot, the control becomes one muted line.
    <p className="flex items-start gap-[var(--space-2)] text-[length:var(--fs-sm)] leading-[1.45] text-[var(--text-muted)]">
      <FirewallIcon size={15} strokeWidth={1.7} className="mt-px shrink-0" />
      Not applied while port security is off.
    </p>
  ) : sgLoading ? (
    <PickerState state="loading" message="Loading security groups…" />
  ) : sgError ? (
    <PickerState state="error" message="Couldn’t load security groups." />
  ) : (
    <TransferList
      options={groups.map((g) => ({
        value: g.id,
        label: g.name,
        description: g.description || "Security group",
      }))}
      value={sgSel}
      onChange={setSgSel}
      icon={<FirewallIcon size={16} strokeWidth={1.7} />}
      attachedLabel="Attached to this port"
      availableEmpty="All groups attached"
      // On CREATE, an empty set means Neutron applies `default`. On an EXISTING
      // port it means exactly what it says — no group, so no rule allows
      // anything through while port security is on.
      attachedEmpty="No groups: nothing is allowed in or out while port security is on"
    />
  );

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="ports"
      onSubmit={() =>
        onSubmit({
          name: name.trim(),
          description: desc,
          admin_state_up: adminUp,
          port_security_enabled: portSecurity,
          // Port security OFF → groups can't apply; Neutron requires an empty set.
          // ON → the selection itself (which carries ids the fetched list may not
          // have), or `undefined` while that list is unknown, so the PUT omits
          // the key instead of clearing membership.
          security_groups: !portSecurity ? [] : sgResolved ? selectedSgIds : undefined,
        })
      }
      groups={[
        {
          fields: [
            {
              id: `${fid}-name`,
              label: "Name",
              control: <Input id={`${fid}-name`} value={name} onChange={(e) => setName(e.target.value)} />,
            },
            {
              id: `${fid}-desc`,
              label: "Description",
              control: <Textarea id={`${fid}-desc`} rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />,
            },
            {
              id: `${fid}-admin`,
              label: "Admin state",
              control: (
                <span>
                  <Switch id={`${fid}-admin`} aria-label="Admin state" checked={adminUp} onChange={() => setAdminUp((s) => !s)} label={adminUp ? "Enabled" : "Disabled"} />
                </span>
              ),
            },
            {
              id: `${fid}-portsec`,
              label: "Port security",
              control: (
                <span>
                  <Switch
                    id={`${fid}-portsec`}
                    aria-label="Port security"
                    checked={portSecurity}
                    // The selection SURVIVES the gate: turning security off
                    // hides the picker (nothing on screen can disagree with what
                    // is saved) but keeps the pending groups, so turning it back
                    // on in the same session restores them instead of quietly
                    // saving an empty set.
                    onChange={(checked) => setPortSecurity(checked)}
                    label={portSecurity ? "On" : "Off"}
                  />
                </span>
              ),
            },
            { label: "Security groups", control: securityGroupsControl },
          ],
        },
      ]}
    />
  );
}
