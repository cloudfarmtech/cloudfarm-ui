"use client";

/**
 * networks-detail-dialogs.tsx — dialog components for the Network detail
 * screen (Edit network, Add/Edit subnet, Delete confirm, Delete subnet
 * confirm, Delete blocker).
 *
 * Two `FormDialog` field schemas and three `ConfirmDialog`s, one of them the ports-in-use
 * pre-flight blocker. The repeatable pair rows use the shared `RepeatRows`.
 */

import * as React from "react";

import { type EditNetworkValues } from "@/hooks/use-network-detail-actions";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import {
  FormDialog,
  RepeatRows,
  type FormDialogField,
} from "@/components/patterns/FormDialog";
import { pluralize } from "@/lib/utils";
import { VERBS } from "@/lib/notifications";
import { Glyph, NetGlyph } from "@/components/icons";
import { type NetworkDetailView, type NetworkSubnetRow } from "./networks-detail-view";
import {
  type Pair,
  type SubnetFormValues,
} from "./networks-detail-dialog-types";
import {
  allocationPoolsError,
  cidrError,
  dnsNameserversError,
  gatewayInCidrError,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";
import { MTU_MIN, ipShapeError } from "../../new/_lib/network-create-validate";

const YES_NO = [
  { label: "No", value: "no" },
  { label: "Yes", value: "yes" },
];

/* ---- Edit network ---- */

export function EditNetworkDialog({
  view,
  admin,
  open,
  onClose,
  onSubmit,
}: {
  view: NetworkDetailView;
  admin: boolean;
  open: boolean;
  onClose: () => void;
  onSubmit?: (values: EditNetworkValues) => void;
}) {
  const [name, setName] = React.useState(view.name);
  const [desc, setDesc] = React.useState(view.description);
  const [adminUp, setAdminUp] = React.useState(view.adminStateUp);
  const [mtu, setMtu] = React.useState(String(view.mtu));
  const [portSec, setPortSec] = React.useState(view.portSecurity);
  const [shared, setShared] = React.useState(view.shared);
  const [external, setExternal] = React.useState(view.external);

  const mtuNum = parseInt(mtu, 10);
  // Floor only. A fixed range would invent a ceiling: Neutron's real maximum is the network's
  // own (it depends on the network type), so values above it would be offered and then
  // rejected. The client cannot know that number, and Neutron states it exactly in the 400 it
  // returns, which the dialog surfaces verbatim.
  const mtuError =
    requiredError(mtu, "MTU") ?? numberRangeError(mtu, { min: MTU_MIN, integer: true }, "MTU");
  const canSubmit = name.trim().length > 0 && !mtuError;

  const submit = () =>
    onSubmit?.({
      name: name.trim(),
      // The view carries an absent description as "" (the em-dash is drawn by
      // `MissDash` at render time, never carried as data), so it submits as-is.
      description: desc,
      admin_state_up: adminUp,
      mtu: mtuNum,
      port_security_enabled: portSec,
      ...(admin ? { shared, external } : {}),
    });

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="networks"
      size="standard"
      submit={{ disabled: !canSubmit }}
      onSubmit={submit}
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: "cf-net-name",
              label: "Name",
              required: true,
              control: <Input id="cf-net-name" value={name} onChange={(e) => setName(e.target.value)} />,
            },
            {
              id: "cf-net-desc",
              label: "Description",
              control: <Textarea id="cf-net-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />,
            },
            {
              id: "cf-net-mtu",
              label: "MTU",
              required: true,
              error: mtuError,
              // The ceiling is a property of the underlay, and nothing the browser can read tells
              // us what it is. Neutron does, precisely, in its rejection ("Requested MTU is too
              // big, maximum is <N>"), and that fault reaches the user verbatim. So the field
              // warns about the direction Neutron allows instead.
              hint: "Applies to every instance on this network. Lowering it below what the network was built for can break large packets.",
              control: (
                <Input
                  id="cf-net-mtu"
                  // `numeric`, not `type="number"`: the native number input drops
                  // `abc` before React sees it, so the field would read as blank.
                  numeric
                  value={mtu}
                  aria-invalid={!!mtuError || undefined}
                  onChange={(e) => setMtu(e.target.value)}
                />
              ),
            },
            // The box carries its own text on one row. A label+control field would fall through
            // to the generic label-above-control layout, which draws a boolean as though it
            // were a value you type.
            {
              // The same sentence Create network carries: this is the one control that
              // switches off anti-spoofing and security-group enforcement, on a network that
              // may already carry instances.
              check: { label: "Port security", checked: portSec, onChange: setPortSec },
              hint: "Applies security groups and anti-spoofing to every port on this network.",
            },
          ],
        },
        // An admin sees the group; everyone else never sees it at all — the uppercase heading is
        // what marks the fields as admin-only.
        {
          title: "Admin only",
          hidden: !admin,
          columns: 2,
          fields: [
            {
              label: "Shared",
              control: (
                <SegmentedControl
                  aria-label="Shared"
                  value={shared ? "yes" : "no"}
                  onChange={(v) => setShared(v === "yes")}
                  options={YES_NO}
                />
              ),
            },
            {
              label: "External",
              control: (
                <SegmentedControl
                  aria-label="External"
                  value={external ? "yes" : "no"}
                  onChange={(v) => setExternal(v === "yes")}
                  options={YES_NO}
                />
              ),
            },
          ],
        },
        {
          columns: 1,
          fields: [
            {
              label: "Admin state",
              control: (
                <Switch
                  aria-label="Admin state"
                  checked={adminUp}
                  onChange={() => setAdminUp((v) => !v)}
                  label={adminUp ? "Enabled" : "Disabled"}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}

/* ---- Add / Edit subnet ---- */

/** Repeatable pair rows on the shared control — allocation pools, host routes. */
function PairRepeatRows({
  label,
  field0,
  field1,
  rows,
  onChange,
  ph0,
  ph1,
  addLabel,
}: {
  label: string;
  /** What the first box of a row actually is ("start" for a pool, "destination" for a route),
   *  so a host route does not announce itself to a screen reader as "Host routes start" for a
   *  destination CIDR. Reversing a route's two halves produces a valid-looking, wrong route, so
   *  the name has to be right. */
  field0: string;
  /** What the second box of a row actually is. */
  field1: string;
  rows: Pair[];
  onChange: (rows: Pair[]) => void;
  ph0: string;
  ph1: string;
  addLabel: string;
}) {
  return (
    <RepeatRows
      columns={2}
      addLabel={addLabel}
      items={rows.map((pair, i) => ({
        key: i,
        cells: (
          <>
            <Input
              mono
              value={pair[0]}
              placeholder={ph0}
              aria-label={`${label} ${field0} ${i + 1}`}
              onChange={(e) => { const n = rows.slice() as Pair[]; n[i] = [e.target.value, pair[1]]; onChange(n); }}
            />
            <Input
              mono
              value={pair[1]}
              placeholder={ph1}
              aria-label={`${label} ${field1} ${i + 1}`}
              onChange={(e) => { const n = rows.slice() as Pair[]; n[i] = [pair[0], e.target.value]; onChange(n); }}
            />
          </>
        ),
      }))}
      onAdd={() => onChange([...rows, ["", ""]])}
      onRemove={(key) => onChange(rows.filter((_, j) => j !== Number(key)))}
    />
  );
}

export function SubnetDialog({
  mode,
  row,
  open,
  onClose,
  onSubmit,
}: {
  mode: "add" | "edit";
  row?: NetworkSubnetRow;
  open: boolean;
  onClose: () => void;
  onSubmit?: (values: SubnetFormValues) => void;
}) {
  const [name, setName] = React.useState(row?.name ?? "");
  const [ipVersion, setIpVersion] = React.useState(row?.ipVersion === "IPv6" ? "6" : "4");
  const [cidr, setCidr] = React.useState(row?.cidr ?? "");
  const [gateway, setGateway] = React.useState(row?.gateway ?? "");
  const [dhcp, setDhcp] = React.useState(row?.dhcp ?? true);
  const [dns, setDns] = React.useState(row && row.dns !== "—" ? row.dns : "");
  // Prefill from the subnet. Empty pools on an edit would look like "this subnet has no
  // pools", and saving any other field would replace the real ones. Add mode has no row, so
  // it starts empty.
  const [allocationPools, setAllocationPools] = React.useState<Pair[]>(
    () => row?.allocationPools.map((p) => [...p] as Pair) ?? [],
  );
  const [hostRoutes, setHostRoutes] = React.useState<Pair[]>(
    () => row?.hostRoutes.map((r) => [...r] as Pair) ?? [],
  );

  const isEdit = mode === "edit";
  const ip: "4" | "6" = ipVersion === "6" ? "6" : "4";

  const cidrMsg = cidrError(cidr, ip, "CIDR");
  const gwMsg =
    ipShapeError(gateway, ip, "Gateway IP") ?? (ip === "4" ? gatewayInCidrError(gateway, cidr, "Gateway IP") : undefined);
  // DNS nameservers and allocation pools are validated as they are typed, like CIDR and
  // gateway.
  const dnsMsg = dnsNameserversError(dns, ip, "DNS nameservers");
  const poolsMsg = allocationPoolsError(allocationPools, cidr, ip);
  const canSubmit = !!cidr && !cidrMsg && !gwMsg && !dnsMsg && !poolsMsg;

  const submit = () =>
    onSubmit?.({
      id: row?.id,
      name,
      ipVersion: ipVersion === "6" ? "6" : "4",
      cidr,
      gateway,
      dhcp,
      dns,
      allocationPools,
      hostRoutes,
    });

  const fields: FormDialogField[] = [
    {
      id: "cf-sub-name",
      label: "Name",
      control: <Input id="cf-sub-name" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    // Add offers IPv4 only. The dialog exposes no ipv6_address_mode or ipv6_ra_mode, so an
    // IPv6 subnet it created would have both null: Neutron then sends no router
    // advertisements and runs no DHCPv6, and instances get no address — while the subnets
    // table renders the row's DHCP as "Active". Edit still shows the family, disabled, so an
    // IPv6 subnet made elsewhere reads correctly and its other fields stay editable.
    ...(isEdit
      ? [
          {
            label: "IP version",
            // Fixed once the subnet exists — Neutron has no conversion.
            control: (
              <SegmentedControl
                aria-label="IP version"
                value={ipVersion}
                disabled
                onChange={setIpVersion}
                options={[{ label: "IPv4", value: "4" }, { label: "IPv6", value: "6" }]}
              />
            ),
          } satisfies FormDialogField,
        ]
      : []),
    {
      id: "cf-sub-cidr",
      label: "CIDR",
      required: !isEdit,
      error: !isEdit ? cidrMsg : undefined,
      control: (
        <Input
          id="cf-sub-cidr"
          mono
          value={cidr}
          readOnly={isEdit}
          disabled={isEdit}
          aria-invalid={(!isEdit && !!cidrMsg) || undefined}
          onChange={(e) => setCidr(e.target.value)}
        />
      ),
    },
    {
      id: "cf-sub-gw",
      label: "Gateway IP",
      error: gwMsg,
      control: (
        <Input
          id="cf-sub-gw"
          mono
          value={gateway}
          aria-invalid={!!gwMsg || undefined}
          onChange={(e) => setGateway(e.target.value)}
        />
      ),
    },
    // The box carries its own text, like the Port security field above.
    {
      check: { label: "Enable DHCP for this subnet", checked: dhcp, onChange: setDhcp },
    },
    {
      id: "cf-sub-dns",
      label: "DNS nameservers",
      error: dnsMsg,
      hint: dns.trim()
        ? undefined
        : "No DNS nameservers: instances on this subnet will boot but can’t resolve names. Recommended unless a resolver is provided another way.",
      control: (
        <Input
          id="cf-sub-dns"
          mono
          value={dns}
          placeholder="1.1.1.1, 9.9.9.9"
          aria-invalid={!!dnsMsg || undefined}
          onChange={(e) => setDns(e.target.value)}
        />
      ),
    },
    {
      label: "Allocation pools",
      error: poolsMsg,
      control: (
        <PairRepeatRows
          label="Allocation pools"
          field0="start"
          field1="end"
          rows={allocationPools}
          onChange={setAllocationPools}
          ph0="10.10.0.10"
          ph1="10.10.0.250"
          addLabel="Add pool"
        />
      ),
    },
  ];
  if (dhcp) {
    fields.push({
      label: "Host routes",
      control: (
        <PairRepeatRows
          label="Host routes"
          field0="destination"
          field1="next hop"
          rows={hostRoutes}
          onChange={setHostRoutes}
          ph0="0.0.0.0/0"
          ph1="10.10.0.1"
          addLabel="Add route"
        />
      ),
    });
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={isEdit ? VERBS.edit : VERBS.add}
      resourceType="subnet"
      size="standard"
      submit={{ disabled: !canSubmit }}
      onSubmit={submit}
      // The screen closes this on success and leaves it open, with everything typed still in
      // it, when Neutron rejects the write.
      keepOpenOnSubmit
      groups={[{ columns: 1, fields }]}
    />
  );
}

/* ---- Delete confirm (type-to-confirm) ---- */

export function DeleteConfirmDialog({
  view,
  open,
  onClose,
  onConfirm,
}: {
  view: NetworkDetailView;
  open: boolean;
  onClose: () => void;
  onConfirm?: () => void;
}) {
  // This dialog opens only when the pre-flight found no port Neutron would refuse to cascade,
  // so its consequence speaks about ports of every kind. Naming instances and routers alone
  // would read as a clean bill of health while an unattached user port could still answer 409.
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      onConfirm={() => onConfirm?.()}
      verb={VERBS.delete}
      resourceType="networks"
      targets={[{ id: view.id, name: view.name }]}
      gate
      consequence={`Cascades ${pluralize(view.subnetsCount, "subnet")} and the network’s own DHCP port. Nothing else is using this network. This action cannot be undone.`}
    />
  );
}

/* ---- Delete subnet confirm ---- */

export function DeleteSubnetDialog({
  row,
  open,
  onClose,
  onConfirm,
}: {
  row: NetworkSubnetRow | null;
  open: boolean;
  onClose: () => void;
  onConfirm?: () => void;
}) {
  // Gated, like deleting the network that would cascade this subnet and like deleting a
  // port. Removing a subnet takes the addressing away from every instance on it and cannot
  // be undone: the subnet id and its leases are gone.
  //
  // The gate expects the CIDR, not the name. A subnet's name is optional and
  // usually empty, in which case the row falls back to the subnet's UUID —
  // nobody is going to retype that, and a gate people route around teaches them
  // to route around every gate. The CIDR is short, meaningful, and unique on the
  // network; the name still leads the consequence line when there is one.
  const named = row && row.name !== row.id ? `“${row.name}” ` : "";
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      onConfirm={() => onConfirm?.()}
      verb={VERBS.delete}
      resourceType="subnet"
      targets={row ? [{ id: row.id, name: row.cidr }] : []}
      gate
      consequence={`This removes the subnet ${named}and its addressing. Any ports holding IPs from it must be released first or the delete fails. This action cannot be undone.`}
    />
  );
}

/* ---- Delete blocker (pre-flight, in-use ports) ---- */

export function DeleteBlockerDialog({
  view,
  open,
  onClose,
  onOpenDevice,
  onOpenRouter,
  onViewPorts,
}: {
  view: NetworkDetailView;
  open: boolean;
  onClose: () => void;
  /** Row remediation — opens the instance holding the blocking port. */
  onOpenDevice?: (deviceId: string) => void;
  /** Row remediation — opens the router holding the blocking interface. */
  onOpenRouter?: (routerId: string) => void;
  /** Footer secondary — the full ports list. */
  onViewPorts?: () => void;
}) {
  const ports = view.blockerPorts;
  // One section per class of dependent, so each keeps its own concept glyph.
  const section = (
    kind: "instance" | "router" | "port",
    title: string,
    icon: React.ReactNode,
    emptyText: string,
  ) => {
    const rows = ports.filter((p) => p.kind === kind);
    return {
      icon,
      title,
      count: rows.length ? `${rows.length} blocking` : undefined,
      state: (rows.length ? "blocked" : "clear") as "blocked" | "clear",
      items: rows.map((port) => {
        const target = port.kind === "instance" ? port.deviceId : port.routerId;
        return {
          name: port.name,
          sub: port.detail,
          note: port.remedy,
          // Without an `icon`, DialogSection draws the label with its own fixed forward
          // chevron, which marks a navigation.
          action: target
            ? {
                label: "Open",
                onClick: () =>
                  port.kind === "instance" ? onOpenDevice?.(target) : onOpenRouter?.(target),
              }
            : undefined,
          // No target exists for this row — an explicit muted fallback, never a silently
          // empty action slot.
          actionFallback: target ? undefined : "no detail page",
        };
      }),
      emptyText,
    };
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      onConfirm={onClose}
      verb={VERBS.delete}
      resourceType="networks"
      targets={[{ id: view.id, name: view.name }]}
      reason={`${pluralize(ports.length, "in-use port")} would block the delete`}
      teardownHint="The network’s own DHCP and metadata ports are removed automatically and don’t block."
      preflight={[
        section("instance", "Instances", <Glyph name="vm" />, "No instance ports on this network."),
        section("router", "Routers", <NetGlyph name="router" />, "No router ports on this network."),
        // Every blocker that is neither, most often a port created from /ports and never
        // attached. Without this section such a port would make the delete fail while the
        // dialog listed nothing at all.
        section("port", "Ports", <NetGlyph name="ports" />, "No other ports on this network."),
      ]}
      secondary={onViewPorts ? { label: "View all ports", onClick: onViewPorts } : undefined}
    />
  );
}
