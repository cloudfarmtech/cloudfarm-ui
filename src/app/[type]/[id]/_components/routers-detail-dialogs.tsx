"use client";

/**
 * routers-detail-dialogs.tsx — dialog components for the Router detail
 * screen (Edit router, Set/Edit gateway, Add interface, Add static route,
 * Remove interface, Remove static route, Clear-gateway blocker, Clear
 * gateway confirm).
 *
 * Every root is a canonical dialog role: four `FormDialog` field schemas and
 * four `ConfirmDialog`s, one of them the pre-flight blocker.
 * Titles, submit/confirm labels and the type-to-confirm string are generated
 * — this file supplies the verb, the resource type and the targets.
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/components/ui/select";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { FormDialog, type FormDialogField } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";

import { Glyph, RouterGlyph } from "@/components/icons";
import {
  type RouterDetailView,
  type RouterInterface,
  type RouterStaticRoute,
} from "./routers-detail-view";
import {
  parseFixedIps,
  type GatewayValues,
} from "@/hooks/use-router-detail-actions";
import { useExternalNetworks, useAttachableSubnets } from "@/hooks/use-routers";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import {
  isDuplicateRoute,
  validateExtraRoute,
  validateExternalFixedIps,
} from "../../new/_lib/router-create-validate";
import {
  astralCharError,
  maxLengthError,
  requiredError,
} from "@/lib/validation/field-rules";

/** Neutron's name/description ceiling — same value CreateRouterDialog enforces,
 *  so the create and edit entry points cannot disagree about what is valid. */
const FIELD_MAX = 255;

/* ================================ dialogs ================================= */

export function EditRouterDialog(props: {
  view: RouterDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: { name: string; description: string; adminStateUp: boolean }) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <EditRouterDialogBody key={resetKey} {...props} />;
}

function EditRouterDialogBody({
  view, open, onClose, onSubmit,
}: {
  view: RouterDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: { name: string; description: string; adminStateUp: boolean }) => void;
}) {
  const [name, setName] = React.useState(view.name);
  const [desc, setDesc] = React.useState(view.description);
  const [adminUp, setAdminUp] = React.useState(view.adminStateUp);
  // Same rule as CreateRouterDialog: required, then the Neutron 255 ceiling,
  // then the astral-plane guard, so an over-long name disables Save instead of
  // failing at the API.
  const nameError =
    requiredError(name, "Name") ??
    maxLengthError(name, FIELD_MAX, "Name") ??
    astralCharError(name, "Name");
  const descError =
    maxLengthError(desc, FIELD_MAX, "Description") ?? astralCharError(desc, "Description");
  const canSubmit = !nameError && !descError;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="routers"
      size="standard"
      submit={{ disabled: !canSubmit }}
      onSubmit={() => onSubmit({ name: name.trim(), description: desc, adminStateUp: adminUp })}
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: "cf-rtr-name",
              label: "Name",
              required: true,
              error: nameError,
              control: (
                <Input
                  id="cf-rtr-name"
                  value={name}
                  aria-invalid={!!nameError || undefined}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              id: "cf-rtr-desc",
              label: "Description",
              error: descError,
              control: (
                <Textarea
                  id="cf-rtr-desc"
                  rows={3}
                  value={desc}
                  aria-invalid={!!descError || undefined}
                  onChange={(e) => setDesc(e.target.value)}
                />
              ),
            },
            {
              label: "Admin state",
              control: (
                <Switch
                  aria-label="Admin state"
                  checked={adminUp}
                  onChange={() => setAdminUp((s) => !s)}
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

export function SetGatewayDialog(props: {
  view: RouterDetailView;
  open: boolean;
  /** SNAT is admin-only (Neutron policy); the toggle shows only for admins. */
  admin: boolean;
  onClose: () => void;
  onSubmit: (v: GatewayValues) => void;
  onClearGateway: () => void;
}) {
  // useExternalNetworks is a read hook — stays in this wrapper so a reopen
  // does not flash the external-network list back to "loading".
  const extNets = useExternalNetworks();
  const resetKey = useDialogResetKey(props.open);
  return <SetGatewayDialogBody key={resetKey} {...props} extNets={extNets} />;
}

function SetGatewayDialogBody({
  view, open, admin, onClose, onSubmit, onClearGateway, extNets,
}: {
  view: RouterDetailView;
  open: boolean;
  admin: boolean;
  onClose: () => void;
  onSubmit: (v: GatewayValues) => void;
  onClearGateway: () => void;
  extNets: ReturnType<typeof useExternalNetworks>;
}) {
  const [extNet, setExtNet] = React.useState(view.gateway?.networkId ?? "");
  const [snat, setSnat] = React.useState(view.gateway?.snat ?? true);
  // Never pre-armed. `external_fixed_ips` is admin-only in Neutron (policy
  // `update_router:external_gateway_info:external_fixed_ips` = `rule:admin_only`, rejected with a
  // 403 for a member). Defaulting this to "on" whenever the router already has a gateway would
  // re-send the current IP on every save, so a member pressing Save — or merely changing the
  // external network — would be rejected by policy. Opt-in only, admin-only, exactly like the SNAT
  // toggle below.
  const [setFixed, setSetFixed] = React.useState(false);
  const [fixed, setFixed_] = React.useState(() => (view.gateway?.fixedIps ?? []).join(", "));
  const fixedActive = admin && setFixed;
  const fixedBad = fixedActive && fixed.trim() !== "" && !validateExternalFixedIps(fixed);
  const canSubmit = !!extNet && !fixedBad;

  // Revealed only once an external network is chosen — the rest of the form
  // describes THAT attachment.
  const detailFields: FormDialogField[] = [];
  if (admin) {
    detailFields.push({
      label: "SNAT",
      control: (
        <Switch
          aria-label="SNAT"
          checked={snat}
          onChange={() => setSnat((s) => !s)}
          label={snat ? "Enabled" : "Disabled"}
        />
      ),
    });
  }
  // The box carries its own text on one row, the shared FormDialog `check`
  // shape (label+control falls through to the generic label-above-control
  // layout). CreateRouterDialog draws the same field as a check, and the two
  // dialogs edit the same gateway.
  // Admin-only, like SNAT above — Neutron rejects `external_fixed_ips` from a
  // member with a policy 403, so offering the control to one is offering a
  // guaranteed failure.
  if (admin) {
    detailFields.push({
      check: {
        label: "Set external fixed IPs (advanced)",
        checked: setFixed,
        onChange: setSetFixed,
      },
    });
  }
  if (fixedActive) {
    detailFields.push({
      id: "cf-gw-fixed",
      label: "External fixed IPs",
      error: fixedBad ? "Enter valid IP addresses on the external subnet, comma-separated." : undefined,
      control: (
        <Input
          id="cf-gw-fixed"
          mono
          value={fixed}
          aria-invalid={fixedBad || undefined}
          placeholder="203.0.113.4, 2001:db8::4 — or leave blank to auto-assign"
          onChange={(e) => setFixed_(e.target.value)}
        />
      ),
    });
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={view.gateway ? VERBS.edit : VERBS.add}
      resourceType="External Gateway"
      size="standard"
      submit={{ disabled: !canSubmit }}
      secondary={
        view.gateway
          ? {
              label: "Delete gateway",
              icon: <Glyph name="trash" size={13} strokeWidth={1.8} />,
              onClick: () => { onClose(); onClearGateway(); },
            }
          : undefined
      }
      onSubmit={() =>
        onSubmit({
          networkId: extNet,
          enableSnat: admin ? snat : undefined,
          externalFixedIps: fixedActive ? parseFixedIps(fixed) : [],
        })
      }
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: "cf-gw-net",
              label: "External network",
              required: true,
              control: (
                <Select id="cf-gw-net" value={extNet} onChange={(e) => setExtNet(e.target.value)}>
                  <option value="">Select an external network…</option>
                  {extNets.options.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
                </Select>
              ),
            },
          ],
        },
        { columns: 1, hidden: !extNet, fields: detailFields },
      ]}
    />
  );
}

export function AddInterfaceDialog({
  open, onClose, onSubmit, attachedSubnetIds, submitError,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (subnet: string) => void;
  attachedSubnetIds: string[];
  /** Verbatim backend fault from a rejected submit; null hides the region. The
   *  parent closes the dialog on success (`keepOpenOnSubmit`). */
  submitError?: string | null;
}) {
  // useAttachableSubnets is a read hook — stays in this wrapper so a reopen
  // does not flash the subnet list back to "loading".
  const subnets = useAttachableSubnets(attachedSubnetIds);
  const resetKey = useDialogResetKey(open);
  return <AddInterfaceDialogBody key={resetKey} open={open} onClose={onClose} onSubmit={onSubmit} subnets={subnets} submitError={submitError ?? null} />;
}

function AddInterfaceDialogBody({
  open, onClose, onSubmit, subnets, submitError,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (subnet: string) => void;
  subnets: ReturnType<typeof useAttachableSubnets>;
  submitError: string | null;
}) {
  const [subnet, setSubnet] = React.useState("");
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="Interface"
      size="standard"
      submit={{ disabled: !subnet }}
      keepOpenOnSubmit
      error={submitError}
      onSubmit={() => onSubmit(subnet)}
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: "cf-iface-subnet",
              label: "Subnet",
              required: true,
              control: (
                <Select id="cf-iface-subnet" value={subnet} onChange={(e) => setSubnet(e.target.value)}>
                  <option value="">Select a subnet to connect…</option>
                  {subnets.options.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </Select>
              ),
            },
          ],
        },
      ]}
    />
  );
}

export function AddRouteDialog(props: {
  view: RouterDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (route: RouterStaticRoute) => void;
  /** Verbatim backend fault from a rejected submit; null hides the region. */
  submitError?: string | null;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <AddRouteDialogBody key={resetKey} {...props} submitError={props.submitError ?? null} />;
}

function AddRouteDialogBody({
  view, open, onClose, onSubmit, submitError,
}: {
  view: RouterDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (route: RouterStaticRoute) => void;
  submitError: string | null;
}) {
  const [destination, setDestination] = React.useState("");
  const [hopNet, setHopNet] = React.useState("");
  const [hopSubnet, setHopSubnet] = React.useState("");
  const [nextHop, setNextHop] = React.useState("");

  // Cascading pickers sourced from the router's connected interfaces.
  const hopNetworks = React.useMemo(
    () => Array.from(new Set(view.interfaces.map((i) => i.networkName))),
    [view.interfaces],
  );
  const hopSubnets = React.useMemo(
    () => view.interfaces.filter((i) => !hopNet || i.networkName === hopNet),
    [view.interfaces, hopNet],
  );
  // The CIDR of the chosen Hop Subnet — Neutron requires the next hop to be an
  // address that is directly reachable on a connected prefix, so the
  // next-hop validity check is scoped to this subnet (see the note below).
  const chosenCidr = React.useMemo(
    () => hopSubnets.find((s) => s.subnetName === hopSubnet)?.cidr ?? "",
    [hopSubnets, hopSubnet],
  );

  // Next hop is a validated free-text IP scoped to the chosen subnet, not an
  // enumerated select. Neutron exposes no list of "valid next-hop IPs"; a real
  // next hop (a gateway appliance / VRRP VIP / on-subnet host) need not own a
  // Neutron port, so a port-IP enumeration would both omit legitimate hops and
  // surface noise (the router's own interface + DHCP ports). The binding is: any
  // valid IP inside the chosen connected subnet's CIDR. `validateExtraRoute`
  // scopes its reachability check to that one prefix.
  const destTrimmed = destination.trim();
  const hopTrimmed = nextHop.trim();
  const v = validateExtraRoute(destTrimmed, hopTrimmed, chosenCidr ? [chosenCidr] : []);
  const destBad = destTrimmed !== "" && v.destinationBad;
  // A verbatim duplicate is a no-op in Neutron (add_extraroutes is idempotent),
  // so it is refused here rather than reported as a successful add.
  const duplicate = isDuplicateRoute(destTrimmed, hopTrimmed, view.routes);
  const hopBad =
    hopTrimmed !== "" &&
    (v.nextHopBad || v.nextHopFamilyMismatch || v.nextHopUnreachable || duplicate);
  const hopErr = duplicate
    ? `This router already routes ${destTrimmed} via ${hopTrimmed}.`
    : v.nextHopBad
      ? "Enter a valid next-hop IP address"
      : v.nextHopFamilyMismatch
        ? `Next hop must be an IPv${destTrimmed.includes(":") ? "6" : "4"} address to match the destination`
        : `Next hop must be an address inside ${chosenCidr || "the chosen subnet"}`;
  const canSubmit =
    destTrimmed !== "" &&
    hopTrimmed !== "" &&
    hopNet !== "" &&
    hopSubnet !== "" &&
    !v.invalid &&
    !duplicate;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="Static Route"
      size="standard"
      submit={{ disabled: !canSubmit }}
      keepOpenOnSubmit
      error={submitError}
      onSubmit={() =>
        onSubmit({
          destination: destTrimmed,
          nextHop: hopTrimmed,
          subnet: hopSubnet,
          net: hopNet ? { name: hopNet, id: hopNet } : undefined,
        })
      }
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: "cf-route-dest",
              label: "Destination CIDR",
              required: true,
              error: destBad ? "Enter a valid destination CIDR, e.g. 10.50.0.0/16" : undefined,
              control: (
                <Input
                  id="cf-route-dest"
                  mono
                  value={destination}
                  aria-invalid={destBad || undefined}
                  placeholder="10.50.0.0/16"
                  onChange={(e) => setDestination(e.target.value)}
                />
              ),
            },
            {
              id: "cf-route-hopnet",
              label: "Hop Network",
              required: true,
              control: (
                <Select
                  id="cf-route-hopnet"
                  value={hopNet}
                  onChange={(e) => { setHopNet(e.target.value); setHopSubnet(""); setNextHop(""); }}
                >
                  <option value="">Select a network…</option>
                  {hopNetworks.map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              ),
            },
            {
              id: "cf-route-hopsub",
              label: "Hop Subnet",
              required: true,
              control: (
                <Select
                  id="cf-route-hopsub"
                  value={hopSubnet}
                  disabled={!hopNet}
                  onChange={(e) => { setHopSubnet(e.target.value); setNextHop(""); }}
                >
                  <option value="">Select a subnet…</option>
                  {hopSubnets.map((s) => <option key={s.portId} value={s.subnetName}>{`${s.subnetName} · ${s.cidr}`}</option>)}
                </Select>
              ),
            },
            {
              id: "cf-route-hop",
              label: "Next hop",
              required: true,
              error: hopBad ? hopErr : undefined,
              control: (
                <Input
                  id="cf-route-hop"
                  mono
                  value={nextHop}
                  disabled={!hopSubnet}
                  aria-invalid={hopBad || undefined}
                  placeholder={chosenCidr ? `An address inside ${chosenCidr}` : "Select a hop subnet first…"}
                  onChange={(e) => setNextHop(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}

export function RemoveInterfaceDialog({
  row, open, onClose, onConfirm,
}: {
  row: RouterInterface | null;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      onConfirm={onConfirm}
      verb={VERBS.remove}
      resourceType="Interface"
      targets={row ? [{ id: row.portId, name: `${row.subnetName} · ${row.cidr}` }] : []}
      consequence="Instances on this subnet lose their gateway. Any floating IPs routed through this subnet must be released first, and any static route whose next hop sits on it must be removed first, or the removal is rejected. This action cannot be undone."
    />
  );
}

export function RemoveRouteDialog({
  row, open, onClose, onConfirm,
}: {
  row: RouterStaticRoute | null;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      onConfirm={onConfirm}
      verb={VERBS.remove}
      resourceType="Static Route"
      targets={row ? [{ id: row.destination, name: `${row.destination} → ${row.nextHop}` }] : []}
      consequence={`Traffic to ${row?.destination ?? "this destination"} falls back to the default route.`}
    />
  );
}

export function ClearGatewayBlockerDialog({
  view, open, onClose, onGoToFip,
}: {
  view: RouterDetailView;
  open: boolean;
  onClose: () => void;
  /** Remediation deep-link — closes the dialog and routes to Floating IPs. */
  onGoToFip?: (fipId: string) => void;
}) {
  const fips = view.floatingIps;
  const one = fips.length === 1;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      onConfirm={onClose}
      verb={VERBS.delete}
      resourceType="External Gateway"
      // No target: the blocker lede names the resource type ("external gateway
      // can't be deleted yet"), which is what the gateway IS — the router keeps
      // its own name for its own delete pre-flight.
      targets={[]}
      reason={`${fips.length} floating IP${one ? "" : "s"} route${one ? "s" : ""} through it`}
      teardownHint="Release or disassociate them first, then clear the gateway."
      preflight={[
        {
          icon: <RouterGlyph name="fip" />,
          title: "Floating IPs",
          count: `${fips.length} routed`,
          state: "blocked",
          items: fips.map((f) => ({
            name: f.floatingIp,
            sub: `${f.fixedIp} · ${f.instance}`,
            note: "Disassociate or release this floating IP first.",
            action: { label: "Go to Floating IP", onClick: () => onGoToFip?.(f.id) },
          })),
          emptyText: "No floating IPs route through this gateway.",
        },
      ]}
      confirmDisabled
      confirmDisabledReason="Release the floating IPs first."
    />
  );
}

export function ClearGatewayConfirmDialog({
  routerId, routerName, open, onClose, onConfirm,
}: {
  routerId: string;
  routerName: string;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      onConfirm={onConfirm}
      verb={VERBS.delete}
      resourceType="External Gateway"
      targets={[{ id: routerId, name: routerName }]}
      consequence="Instances behind this router lose their route to external networks and SNAT egress until a gateway is set again."
    />
  );
}
