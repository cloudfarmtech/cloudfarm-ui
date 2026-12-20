"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TransferList } from "@/components/ui/transfer-list";
import {
  FormDialog,
  PickerState,
  RepeatRows,
  type FormDialogField,
} from "@/components/patterns/FormDialog";
import {
  azHintsForCreate,
  useNetworkCreateLauncher,
  type UseNetworkCreateResult,
} from "@/hooks/use-create-network";
import { useNetworkAzHints, type NetworkAzHints } from "@/hooks/use-network-az-hints";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { astralCharError, maxLengthError } from "@/lib/validation/field-rules";

import {
  SUBNET_NAME_MAX,
  validateNetworkCreate,
  type IpVersion,
} from "../new/_lib/network-create-validate";

/* --------------------------------- pieces --------------------------------- */

/** Neutron's `networks.name` column is String(255), like every other resource. */
const NAME_MAX = 255;

/**
 * `networks.description` is the SAME String(255) column type as `networks.name`
 * — so the 260-character 400 and the astral-character 500 that apply to Name apply
 * verbatim here. Kept as its own constant rather than reusing `NAME_MAX` so a
 * future column change to one field cannot silently move the other's cap.
 */
const DESC_MAX = 255;

const PROVIDER_TYPES = ["vxlan", "vlan", "flat", "geneve"];
const IPV6_MODES = ["slaac", "dhcpv6-stateful", "dhcpv6-stateless", "(none)"];
const YES_NO = [
  { label: "No", value: "no" },
  { label: "Yes", value: "yes" },
];
const IP_VERSIONS = [
  { label: "IPv4", value: "4" },
  { label: "IPv6", value: "6" },
];

type Pair = [string, string];

/** Allocation pools / host routes — the canonical repeatable-row control. */
function PairRepeatRows({
  rows,
  onChange,
  ph0,
  ph1,
  addLabel,
}: {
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
              value={pair[0]}
              placeholder={ph0}
              aria-label={`From ${i + 1}`}
              mono
              onChange={(e) => { const n = rows.slice() as Pair[]; n[i] = [e.target.value, pair[1]]; onChange(n); }}
            />
            <Input
              value={pair[1]}
              placeholder={ph1}
              aria-label={`To ${i + 1}`}
              mono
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

/* --------------------------------- props ---------------------------------- */

interface CreateNetworkDialogProps {
  open: boolean;
  onClose: () => void;
  /** Admin session — reveals the Shared / External / Provider group (hidden for project users). */
  admin?: boolean;
}

/**
 * Create Network — single-step Dialog · Medium modal (scrolling body), launched
 * from the networks list "Create Network" button (closes back to /networks).
 * The network + its first subnet are
 * created together (a subnet-less network can't give instances IPs); unchecking
 * "Create subnet" drops the SUBNET group and surfaces the operator-trap warning.
 * Submit runs the sequential POST networks → POST subnets through
 * useNetworkCreateLauncher (tracked sonner toast + subnet-error deep-link).
 */
export function CreateNetworkDialog({ open, onClose, admin = false }: CreateNetworkDialogProps) {
  // Data hooks live in this wrapper, not the keyed body below — the body
  // remounts on every open (see useDialogResetKey's doc comment), and a data
  // hook remounting with it would re-subscribe/re-fetch on every second open.
  const network = useNetworkCreateLauncher();
  const az = useNetworkAzHints(open);
  const resetKey = useDialogResetKey(open);
  return (
    <CreateNetworkDialogBody
      key={resetKey}
      open={open}
      onClose={onClose}
      admin={admin}
      network={network}
      az={az}
    />
  );
}

function CreateNetworkDialogBody({
  open,
  onClose,
  admin,
  network,
  az,
}: CreateNetworkDialogProps & { network: UseNetworkCreateResult; az: NetworkAzHints }) {
  const { launch: launchCreate, isPending } = network;
  const { azSource, options: azOptions } = az;

  // network
  const [name, setName] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  // Only a field the user ENGAGED (pressed or typed in) counts as touched on
  // blur — DialogShell auto-focuses the first body control, so the blur from the
  // user's first click elsewhere is not a user signal. See CreateRouterDialog
  // for the full rationale (the inserted error line also shifts the form under
  // the pointer and swallows that click).
  const [engaged, setEngaged] = React.useState(false);
  // Set by the first KEYSTROKE in any field — the point from which validation
  // messages are shown (see `showErrors`). Distinct from `engaged`, which a bare
  // pointer-down also sets: clicking into Name is not a reason to light up the
  // whole form.
  const [dirty, setDirty] = React.useState(false);
  const markEdited = () => { setEngaged(true); setDirty(true); };
  // Empty by default (not "1500"): there is no API to learn the cloud's real
  // max MTU, so an untouched field must OMIT `mtu` from the create body and
  // let Neutron apply its own default.
  const [mtu, setMtu] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [portSecurity, setPortSecurity] = React.useState(true);
  const [skipSubnet, setSkipSubnet] = React.useState(false);
  const [adminState, setAdminState] = React.useState<"up" | "down">("up");
  const [azHints, setAzHints] = React.useState<string[]>([]);

  // admin-only
  const [shared, setShared] = React.useState(false);
  const [external, setExternal] = React.useState(false);
  const [provider, setProvider] = React.useState("vxlan");

  // subnet
  const [subnetName, setSubnetName] = React.useState("");
  const [ipVersion, setIpVersion] = React.useState<IpVersion>("4");
  const [cidr, setCidr] = React.useState("");
  const [gateway, setGateway] = React.useState("");
  const [dns, setDns] = React.useState("");
  const [enableDhcp, setEnableDhcp] = React.useState(true);
  const [allocPools, setAllocPools] = React.useState<Pair[]>([]);
  const [hostRoutes, setHostRoutes] = React.useState<Pair[]>([]);
  const [ipv6Addr, setIpv6Addr] = React.useState("slaac");
  const [ipv6Ra, setIpv6Ra] = React.useState("slaac");

  // Verbatim Neutron fault from a total network-create failure (nothing was
  // created) — set on error, cleared on the next submit attempt. Only this
  // outcome keeps the dialog open (see `launch` below), so this is the only
  // case that needs an inline error region.
  const [createError, setCreateError] = React.useState<string | null>(null);

  const v = validateNetworkCreate({ name, mtu, skipSubnet, subnetName, ipVersion, cidr, gateway, dns });
  // The two rules the shared validator carries for Subnet name but never
  // carried for the NETWORK's own name, composed here the way every other
  // FormDialog-tier create surface composes them (CreateRouterDialog is the
  // same service and the same tier). Emptiness stays `validateNetworkCreate`'s
  // message, so the inline error and the CTA reason are still one string.
  //
  // `astralCharError`, NOT a charset allow-list: Neutron takes `тест-ру`,
  // `日本語` and injection-shaped names literally and only a 4-byte character
  // reaches the utf8mb3 column and returns an opaque 500. Refusing anything
  // else here would be a defect.
  const nameRule = maxLengthError(name, NAME_MAX, "Name") ?? astralCharError(name, "Name");
  // Description carries the same pair for the same reason — same Neutron table,
  // same String(255) column, same utf8mb3 store behind it. Length first, so a
  // 260-character description with an emoji in it is told about the cap it is
  // actually over rather than the character it happens to contain. Both rules
  // are blank-tolerant (field-rules.ts § Blank policy), so this OPTIONAL field
  // stays silent and submittable while empty — there is no `requiredError` here.
  const descRule =
    maxLengthError(desc, DESC_MAX, "Description") ?? astralCharError(desc, "Description");
  // `nameRule` FIRST: Name is the topmost field, so a CTA that says "CIDR is
  // required" while Name is the field carrying the red message would name one
  // thing and mark another. Description sits directly under Name and above
  // everything `v.ctaReason` covers, so its slot in the chain is between the
  // Name messages and the rest — `v.messages.name` is pulled out ahead of it
  // because `v.ctaReason` leads with that same string.
  const formInvalid = v.formInvalid || !!nameRule || !!descRule;
  const ctaReason = nameRule || v.messages.name || descRule || v.ctaReason || "";
  const isV6 = ipVersion === "6";
  const cidrPlaceholder = isV6 ? "fd00:10:10::/64" : "10.10.0.0/24";
  const gwPlaceholder = isV6 ? "fd00:10:10::1" : "10.10.0.1";
  const dnsPlaceholder = isV6 ? "2606:4700:4700::1111" : "1.1.1.1, 9.9.9.9";

  /**
   * A message is shown once the operator has typed ANYTHING into the form, and
   * never on a pristine dialog — a form that opens red is noise, and a form that
   * stays silent is worse (`CIDR` empty, Create clicked, nothing said anywhere).
   * Reveal has to be independent of the field the message belongs to: the CTA is
   * disabled while the form is invalid, so there is no submit press to reveal
   * on, and a required field the operator never reached would otherwise never
   * explain itself.
   */
  const showErrors = touched || dirty;
  const msg = (m: string | undefined) => (showErrors ? m : undefined);

  /**
   * The a11y half of a stated rule. `FormDialog` renders the message with
   * `role="alert"` and the `<id>-error` id, but cannot clone the control to
   * complete the link (several fields pass a Fragment), so the control points
   * at the message itself. Without this, a screen-reader user tabbing back into
   * a marked field hears "invalid" and no reason.
   */
  const errorWiring = (id: string, message: string | undefined) =>
    message
      ? { "aria-invalid": true as const, "aria-describedby": `${id}-error` }
      : {};

  // ONE expression for the Name message, read by both the rendered error and the
  // aria wiring below — computing it twice is how a field ends up marked
  // invalid while describing nothing, or described while unmarked.
  const nameError = msg(v.messages.name) ?? nameRule;

  /* ---- submit ----
   * Sequential create: POST network first, then — unless skipped — its subnet,
   * driven through the tracked sonner lifecycle in useNetworkCreateLauncher.
   * Admin-only network fields (shared / router:external / provider:network_type)
   * are sent ONLY when the role exposes the block (project users 403 on them).
   *
   * The dialog only closes once the outcome is known: "success" and
   * "subnet-error" both mean the network now exists (subnet-error keeps its
   * own toast + "Open network" deep-link — resubmitting here would create a
   * DUPLICATE network), so both close the dialog. A total "network-error"
   * created nothing, so the dialog stays open with every entered value intact
   * and Neutron's fault shown verbatim (CONTRIBUTING.md, "Required states" —
   * mutations surface backend faults verbatim). */
  const launch = async () => {
    // Defence in depth — the CTA is disabled while the form is invalid, so this
    // is only reachable through a form-level Enter. Revealing the messages here
    // keeps that path from failing silently.
    if (formInvalid) { setTouched(true); return; }
    setCreateError(null);
    const result = await launchCreate({
      network: {
        name: name.trim(),
        admin_state_up: adminState === "up",
        port_security_enabled: portSecurity,
        description: desc.trim() || undefined,
        mtu: mtu.trim() ? parseInt(mtu, 10) : undefined,
        availability_zone_hints: azHintsForCreate(azHints),
        shared: admin ? shared : undefined,
        "router:external": admin ? external : undefined,
        "provider:network_type": admin ? provider : undefined,
      },
      subnet: skipSubnet
        ? null
        : {
            name: subnetName.trim() || undefined,
            ip_version: Number(ipVersion),
            cidr: cidr.trim(),
            gateway_ip: gateway.trim() || undefined,
            enable_dhcp: enableDhcp,
            dns_nameservers: dns.split(",").map((s) => s.trim()).filter(Boolean),
            allocation_pools: allocPools.filter(([a, b]) => a.trim() && b.trim()).map(([start, end]) => ({ start, end })),
            host_routes: hostRoutes.filter(([a, b]) => a.trim() && b.trim()).map(([destination, nexthop]) => ({ destination, nexthop })),
            ipv6_address_mode: isV6 ? ipv6Addr : undefined,
            ipv6_ra_mode: isV6 ? ipv6Ra : undefined,
          },
    });
    if (result.outcome === "network-error") {
      setCreateError(result.fault ?? null);
      return;
    }
    onClose();
  };

  /* --- ADVANCED — MTU + availability-zone hints (extension-gated, create-only) */
  const advancedFields: FormDialogField[] = [
    {
      id: "cf-net-mtu",
      label: "MTU",
      error: msg(v.messages.mtu),
      control: (
        <Input
          id="cf-net-mtu"
          // `numeric`, not `type="number"`: the native number input drops `abc`
          // before React sees it, so the field would read as blank and the
          // network would be created on Neutron's default MTU with nothing marked.
          numeric
          value={mtu}
          placeholder="default"
          {...errorWiring("cf-net-mtu", msg(v.messages.mtu))}
          onChange={(e) => { markEdited(); setMtu(e.target.value); }}
        />
      ),
    },
  ];
  if (azSource !== "unavailable") {
    advancedFields.push({
      label: "Availability-zone hints",
      span: 2,
      control:
        azSource === "loading" ? (
          <PickerState state="loading" message="Loading availability zones…" />
        ) : (
          <TransferList
            options={azOptions.map((az) => ({ value: az, label: az }))}
            value={Object.fromEntries(azHints.map((az) => [az, true]))}
            onChange={(next) =>
              setAzHints(Object.keys(next).filter((az) => next[az]))
            }
            attachedLabel="Hinted zones"
            availableEmpty="All zones hinted."
            attachedEmpty="No hint: Neutron picks the zone."
          />
        ),
    });
  }

  /* --- SUBNET — the network's first subnet, created in the same submit ------ */
  const subnetFields: FormDialogField[] = [
    {
      id: "cf-net-subname",
      label: "Subnet name",
      // The cap is stated and refused instead of applied behind the operator's
      // back — and deliberately NOT a `maxLength` attribute, which would
      // silently swallow the keystrokes (a shortened name stored, nothing said).
      hint: `${SUBNET_NAME_MAX} characters or fewer.`,
      error: msg(v.messages.subnetName),
      control: (
        <Input
          id="cf-net-subname"
          value={subnetName}
          {...errorWiring("cf-net-subname", msg(v.messages.subnetName))}
          placeholder={name ? `${name}-v${ipVersion}` : "prod-vpc-v4"}
          onChange={(e) => { markEdited(); setSubnetName(e.target.value); }}
        />
      ),
    },
    {
      label: "IP version",
      control: (
        <SegmentedControl
          value={ipVersion}
          onChange={(val) => setIpVersion(val as IpVersion)}
          options={IP_VERSIONS}
          aria-label="IP version"
        />
      ),
    },
    {
      id: "cf-net-cidr",
      label: "CIDR",
      required: true,
      // An EMPTY CIDR renders its required message like every other field, and
      // the CTA is disabled below, so no click is swallowed.
      error: msg(v.messages.cidr),
      control: (
        <Input
          id="cf-net-cidr"
          value={cidr}
          mono
          {...errorWiring("cf-net-cidr", msg(v.messages.cidr))}
          placeholder={cidrPlaceholder}
          onChange={(e) => { markEdited(); setCidr(e.target.value); }}
        />
      ),
    },
    {
      id: "cf-net-gateway",
      label: "Gateway IP",
      hint: isV6
        ? "Blank for no gateway, otherwise an IPv6 address."
        : "Blank for no gateway, otherwise an address inside the CIDR.",
      // Shape and containment are checked separately: `10.99.99.99` against
      // `10.77.0.0/24` would create a subnet with an unreachable gateway. Neutron
      // accepts it, so this client is the only guard — and containment is
      // IPv4-only, which is why the v6 hint and message never claim it.
      error: msg(v.messages.gateway),
      control: (
        <Input
          id="cf-net-gateway"
          value={gateway}
          mono
          {...errorWiring("cf-net-gateway", msg(v.messages.gateway))}
          placeholder={gwPlaceholder}
          onChange={(e) => { markEdited(); setGateway(e.target.value); }}
        />
      ),
    },
    {
      id: "cf-net-dns",
      label: "DNS nameservers",
      span: 2,
      hint: `Comma-separated ${isV6 ? "IPv6" : "IPv4"} addresses. Without DNS, instances boot but can’t resolve names.`,
      // An unvalidated `not-an-ip` would reach Neutron after the network was
      // created, and the subnet 400 would come back as a CIDR-overlap or quota
      // problem. The entry is checked here, and the message names the offending
      // one because the field holds a list.
      error: msg(v.messages.dns),
      control: (
        <Input
          id="cf-net-dns"
          value={dns}
          mono
          {...errorWiring("cf-net-dns", msg(v.messages.dns))}
          placeholder={dnsPlaceholder}
          onChange={(e) => { markEdited(); setDns(e.target.value); }}
        />
      ),
    },
  ];
  if (isV6) {
    subnetFields.push(
      {
        id: "cf-net-ipv6addr",
        label: "IPv6 address mode",
        control: (
          <Select id="cf-net-ipv6addr" value={ipv6Addr} onChange={(e) => setIpv6Addr(e.target.value)}>
            {IPV6_MODES.map((o) => <option key={o} value={o}>{o}</option>)}
          </Select>
        ),
      },
      {
        id: "cf-net-ipv6ra",
        label: "IPv6 RA mode",
        control: (
          <Select id="cf-net-ipv6ra" value={ipv6Ra} onChange={(e) => setIpv6Ra(e.target.value)}>
            {IPV6_MODES.map((o) => <option key={o} value={o}>{o}</option>)}
          </Select>
        ),
      },
    );
  }
  subnetFields.push(
    {
      label: "Allocation pools",
      span: 2,
      control: (
        <PairRepeatRows
          rows={allocPools}
          onChange={setAllocPools}
          ph0={isV6 ? "fd00:10:10::2" : "10.10.0.10"}
          ph1={isV6 ? "fd00:10:10::ffff" : "10.10.0.250"}
          addLabel="Add pool"
        />
      ),
    },
    {
      span: 2,
      check: { label: "Enable DHCP", checked: enableDhcp, onChange: setEnableDhcp },
    },
  );
  if (enableDhcp) {
    subnetFields.push({
      label: "Host routes",
      span: 2,
      control: (
        <PairRepeatRows
          rows={hostRoutes}
          onChange={setHostRoutes}
          ph0={isV6 ? "::/0" : "0.0.0.0/0"}
          ph1={isV6 ? "fd00:10:10::1" : "10.10.0.1"}
          addLabel="Add route"
        />
      ),
    });
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="networks"
      // The one refused-input idiom the rest of the product uses (Bucket, Key
      // Pair, Router, Server Group, Configuration Group): the field is marked,
      // the rule is stated under it, and the CTA is disabled carrying the same
      // string as its reason.
      submit={{ disabled: formInvalid || isPending, disabledReason: ctaReason || undefined }}
      keepOpenOnSubmit
      error={createError}
      note={
        skipSubnet
          ? "No subnet: instances on this network won’t receive IP addresses. You can add one later from the network’s detail page."
          : showErrors && formInvalid
            ? "The network and its subnet are created in sequence. If the subnet fails, the network still exists."
            : undefined
      }
      noteTone={skipSubnet ? "warning" : "info"}
      onSubmit={launch}
      groups={[
        {
          fields: [
            {
              id: "cf-net-name",
              label: "Name",
              required: true,
              error: nameError,
              control: (
                <Input
                  id="cf-net-name"
                  value={name}
                  placeholder="prod-vpc"
                  {...errorWiring("cf-net-name", nameError)}
                  onPointerDown={() => setEngaged(true)}
                  onChange={(e) => { markEdited(); setName(e.target.value); }}
                  onBlur={() => { if (engaged) setTouched(true); }}
                />
              ),
            },
            {
              id: "cf-net-desc",
              label: "Description",
              // Ungated by `showErrors`, exactly like `nameRule` above: these two
              // rules fire on a value the operator actually typed, so there is no
              // pristine-form noise to hold back — unlike the required-field
              // messages, which have to wait for a signal.
              error: descRule,
              control: (
                <Textarea
                  id="cf-net-desc"
                  rows={2}
                  value={desc}
                  placeholder="What this network is for (optional)"
                  {...errorWiring("cf-net-desc", descRule)}
                  onChange={(e) => { markEdited(); setDesc(e.target.value); }}
                />
              ),
            },
            {
              hint: "Applies security groups and anti-spoofing to every port on this network.",
              check: { label: "Port security", checked: portSecurity, onChange: setPortSecurity },
            },
          ],
        },
        { title: "Advanced", columns: 3, collapsible: true, fields: advancedFields },
        {
          fields: [
            {
              check: { label: "Create subnet", checked: !skipSubnet, onChange: (c) => setSkipSubnet(!c) },
            },
          ],
        },
        {
          title: "Admin only",
          hidden: !admin,
          columns: 2,
          fields: [
            {
              label: "Shared",
              control: (
                <SegmentedControl
                  value={shared ? "yes" : "no"}
                  onChange={(val) => setShared(val === "yes")}
                  options={YES_NO}
                  aria-label="Shared"
                />
              ),
            },
            {
              label: "External",
              control: (
                <SegmentedControl
                  value={external ? "yes" : "no"}
                  onChange={(val) => setExternal(val === "yes")}
                  options={YES_NO}
                  aria-label="External"
                />
              ),
            },
            {
              id: "cf-net-provider",
              label: "Provider type",
              span: 2,
              control: (
                <Select id="cf-net-provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
                  {PROVIDER_TYPES.map((o) => <option key={o} value={o}>{o}</option>)}
                </Select>
              ),
            },
          ],
        },
        { title: "Subnet", hidden: skipSubnet, columns: 2, fields: subnetFields },
        {
          fields: [
            {
              label: "Admin state",
              control: (
                <Switch
                  aria-label="Admin state"
                  checked={adminState === "up"}
                  onChange={() => setAdminState((s) => (s === "up" ? "down" : "up"))}
                  label={adminState === "up" ? "Enabled" : "Disabled"}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
