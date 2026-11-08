"use client";

/**
 * CreatePortDialog — Create Port (Neutron) as a single-step FormDialog
 * (660px), launched from the Ports list "Create Port" button (Esc / backdrop
 * / Cancel return to the list; a successful create closes it and refetches
 * the list). Composed onto the canonical `patterns/FormDialog` shell with a
 * tracked-toast submit.
 *
 * A hand-made port is an advanced/rare path (the dominant way a port is born is
 * implicitly — launching an instance, adding a router interface, allocating a
 * floating IP), so this is deliberately minimal: NETWORK (required, immutable)
 * + Name + an optional single Fixed IP {subnet, IP} + Security groups +
 * Description, with the three defaulted knobs (vNIC type, Port security, Admin
 * state) behind a collapsed ADVANCED disclosure. Multiple fixed IPs and allowed
 * address pairs are NOT here — they are managed post-create on the detail page.
 *
 * The CTA is gated by `validatePortCreate` (disabled until a network is chosen
 * and any specific IP parses — no lock glyph) plus the shared rules from
 * `src/lib/validation/field-rules.ts` (255 characters, no astral/emoji
 * characters) carried by BOTH free-text fields, Name and Description — they are
 * the same String(255) column type in the same store, so the length 400 and the
 * emoji 500 are reachable through either. Every refused field states its own
 * rule under itself through `FormField`'s `error` prop, not only on the CTA.
 * Reads (networks / subnets / security groups) each carry their own
 * loading/empty/error via the dialog's PickerState; the create fires through
 * useCreatePortLauncher, which surfaces any Neutron fault verbatim on the
 * tracked toast and keeps the dialog open on error so the operator can retry.
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TransferList } from "@/components/ui/transfer-list";
import { FormDialog, PickerState } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { astralCharError, maxLengthError } from "@/lib/validation/field-rules";

import {
  validatePortCreate,
  type PortCreateForm as PortCreateValues,
} from "@/app/[type]/new/_lib/port-create-validate";
import {
  useCreatePortLauncher,
  useCreatePortPickers,
  type PortCreateForm,
} from "@/hooks/use-create-port";
import type { PickerState as PickerDataState } from "@/app/[type]/new/_components/create-stubs";
import { FirewallIcon } from "@/components/icons";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";

/** Neutron's `ports.name` column is String(255) — a 260-character name is a 400. */
const NAME_MAX = 255;

/**
 * `ports.description` is the SAME String(255) column type as `ports.name`, and
 * sits in the same utf8mb3 store — so both the 400 and the opaque 500 that apply to
 * Name are reachable through this field too. Its own constant rather than a
 * reused `NAME_MAX` so a change to one field's cap cannot silently move the
 * other's.
 */
const DESC_MAX = 255;

/** vNIC binding types a project member may set; `normal` is the usual one. */
const VNIC_TYPES = ["normal", "direct", "macvtap", "direct-physical", "baremetal"];

/** Map a query status + result count onto a picker data state. */
function qState(q: { isError: boolean; isPending: boolean }, count: number): PickerDataState {
  if (q.isError) return "error";
  if (q.isPending) return "loading";
  if (count === 0) return "empty";
  return "ready";
}

/**
 * Security groups to submit. Neutron rejects a create carrying any
 * `security_groups` when `port_security_enabled=false` (HTTP 400), so the set is
 * forced empty in that state; otherwise it is the operator's selected groups.
 */
export function submittedSecurityGroups(
  portSecurityEnabled: boolean,
  sgs: ReadonlyArray<{ id: string }>,
  sgSel: Record<string, boolean>,
): string[] {
  return portSecurityEnabled ? sgs.filter((g) => sgSel[g.id]).map((g) => g.id) : [];
}

interface CreatePortDialogProps {
  open: boolean;
  onClose: () => void;
}

export function CreatePortDialog({ open, onClose }: CreatePortDialogProps) {
  // useCreatePortPickers is a set of read hooks with their own loading state —
  // it stays in this wrapper so reopening the dialog does not flash any of
  // them back to "loading". useCreatePortLauncher carries no fetched data,
  // only this attempt's local error/pending, so it moves into the body below
  // (see the identical note in CreateRouterDialog).
  const pickers = useCreatePortPickers(open);
  const resetKey = useDialogResetKey(open);
  return <CreatePortDialogBody key={resetKey} open={open} onClose={onClose} pickers={pickers} />;
}

function CreatePortDialogBody({
  open,
  onClose,
  pickers,
}: CreatePortDialogProps & { pickers: ReturnType<typeof useCreatePortPickers> }) {
  const { launch, isPending, createError } = useCreatePortLauncher();

  const [networkId, setNetworkId] = React.useState("");
  const [name, setName] = React.useState("");
  const [subnetId, setSubnetId] = React.useState("");
  const [fixedIp, setFixedIp] = React.useState("");
  const [sgSel, setSgSel] = React.useState<Record<string, boolean>>({});
  const [description, setDescription] = React.useState("");
  const [adminStateUp, setAdminStateUp] = React.useState(true);
  // The operator's own choice. The EFFECTIVE value is derived below: a network
  // with port security off overrides it.
  const [portSecurityChoice, setPortSecurityChoice] = React.useState(true);
  const [vnicType, setVnicType] = React.useState("normal");

  /* ---- reads (each derives its own loading/empty/error) ------------------ */
  // Use the create-picker key (full `{ networks }` shape), NOT `qk.ports.networks`
  // — that key is the LIST's id→name join map (use-ports.ts), a different shape.
  const { networksQ, subnetsQ, sgQ } = pickers;

  const networks = networksQ.data?.networks ?? [];
  const networkState = qState(networksQ, networks.length);

  // A network with port security off gives every port on it the same, and
  // Neutron rejects a create that carries security groups in that state. A
  // toggle defaulting to on regardless of the network would offer the full group
  // picker and promise "the default security group is applied" for a port that
  // would come back with none. The network decides; the toggle follows it and
  // says so.
  const networkPortSecurityOff =
    networks.find((n) => n.id === networkId)?.port_security_enabled === false;
  const portSecurityEnabled = networkPortSecurityOff ? false : portSecurityChoice;

  // Subnets of the chosen network — the optional fixed-IP subnet. Drop a stale
  // subnet id when the network changes (it belongs to another net).
  const subnetsForNet = (subnetsQ.data?.subnets ?? []).filter((s) => s.network_id === networkId);
  const subnetSel = subnetsForNet.some((s) => s.id === subnetId) ? subnetId : "";

  const sgs = sgQ.data?.security_groups ?? [];
  const securityGroups = submittedSecurityGroups(portSecurityEnabled, sgs, sgSel);
  const sgPickerState = qState(sgQ, sgs.length);

  /* ---- validation (authoritative CTA gate) ------------------------------- */
  const validation = validatePortCreate({
    networkId,
    fixedIp,
  } satisfies PortCreateValues);

  // The two rules `validatePortCreate` does not carry, both reachable on this
  // field: a 260-character name is a Neutron 400 ("exceeds maximum length of
  // 255") and `vt-🚀-emoji` is an opaque Neutron 500 (a `utf8mb3` column in the
  // backing store). Composed length-then-character, the same order as
  // CreateRouterDialog — same service, same String(255) column.
  //
  // Deliberately NOT a character allow-list: <>&"'`;|\/ , `<script>alert(1)</script>`,
  // Cyrillic and CJK all create ports, and refusing them would be a defect.
  // Both rules are blank-tolerant (field-rules.ts § Blank
  // policy), so this OPTIONAL field stays silent and submittable while empty.
  const nameError = maxLengthError(name, NAME_MAX, "Name") ?? astralCharError(name, "Name");

  // Description carries the identical pair, for the identical reason — same
  // Neutron table, same String(255) column, same utf8mb3 store. Length first so
  // an over-long description containing an emoji is told about the cap it is
  // actually over. Blank-tolerant like Name's, so this OPTIONAL field stays
  // silent and submittable while empty, and equally NOT an allow-list: Cyrillic,
  // CJK and injection-shaped text all create ports.
  const descriptionError =
    maxLengthError(description, DESC_MAX, "Description") ??
    astralCharError(description, "Description");

  const ctaBlocked = validation.formInvalid || !!nameError || !!descriptionError || isPending;

  const form: PortCreateForm = {
    networkId,
    name,
    description,
    fixedSubnetId: subnetSel,
    fixedIp,
    securityGroups,
    adminStateUp,
    portSecurityEnabled,
    vnicType,
  };

  // A pristine dialog carries no note. The note carries a CONSEQUENCE the
  // hover reason cannot, and a consequence is timed by the thing it is a
  // consequence of — a chosen network is what makes that
  // network's permanence true, so that is when the note appears. It is not
  // tied to a submit press: submit is held closed here, so there is no press.
  const NETWORK_NOTE = "A port is created on one network, and that network can’t be changed afterwards.";

  const submit = () => {
    // Guarded here as well as on `disabled`: the gate must hold for any path
    // that reaches submit, not only for a pointer press on a disabled button.
    if (validation.formInvalid || nameError || descriptionError) return;
    launch(form, { onSuccess: onClose });
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="ports"
      keepOpenOnSubmit
      submit={{
        disabled: ctaBlocked,
        // Reading order down the form: Network/IP (the validator's), then Name,
        // then Description last — it is the bottom-most of the three.
        disabledReason: validation.ctaReason || nameError || descriptionError || undefined,
      }}
      note={networkId ? NETWORK_NOTE : undefined}
      // Inline banner for a create fault: the dialog stays OPEN on failure so the
      // operator can fix and retry, and a toast that has auto-dismissed leaves
      // the open form saying nothing about what failed. The toast carries the
      // same message.
      error={createError}
      // Info, not warning: the note is neutral guidance riding four ordinary
      // states, and on `submit-error` amber would sit beside the red dialog
      // error and give one dialog two alarm colours.
      noteTone="info"
      onSubmit={submit}
      groups={[
        {
          columns: 2,
          fields: [
            {
              id: "port-name",
              label: "Name",
              // Wired exactly as the IP field below: `FormField`'s `error` slot
              // renders the message with `role="alert"` under the control and
              // owns the `<id>-error` id, and the input points at that id
              // itself, because `FormDialog` cannot clone the control to
              // complete the link. Per-FIELD, never read off `ctaReason` — that
              // is the first blocking message and would print the network's
              // rule under Name.
              //
              // No `touched` gate: unlike the router's REQUIRED name there is no
              // emptiness message here to hold back, so the rule states itself
              // on the offending keystroke, like the IP field's does.
              error: nameError,
              control: (
                <Input
                  id="port-name"
                  value={name}
                  placeholder="reserved-db-vip"
                  aria-invalid={!!nameError || undefined}
                  aria-describedby={nameError ? "port-name-error" : undefined}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              id: "port-network",
              label: "Network",
              required: true,
              hint: "Unattached until an instance or service uses it.",
              control:
                networkState === "ready" ? (
                  <Select
                    id="port-network"
                    value={networkId}
                    onChange={(e) => setNetworkId(e.target.value)}
                  >
                    <option value="" disabled>Select a network…</option>
                    {networks.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name?.trim() ? n.name : n.id}
                        {n.shared ? " (shared)" : ""}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <PickerState state={networkState} onRetry={() => void networksQ.refetch()} />
                ),
            },
          ],
        },
        {
          // Subnet + IP address are their own titled group ("Fixed IP"), not
          // folded into the untitled Name/Network group above.
          title: "Fixed IP",
          columns: 2,
          fields: [
            {
              id: "port-subnet",
              label: "Subnet",
              control: (
                <Select
                  id="port-subnet"
                  value={subnetSel}
                  onChange={(e) => setSubnetId(e.target.value)}
                >
                  <option value="">Auto-assign</option>
                  {subnetsForNet.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name?.trim() ? s.name : s.id} · {s.cidr}
                    </option>
                  ))}
                </Select>
              ),
            },
            {
              id: "port-ip",
              label: "IP address",
              // A field marked `aria-invalid` that gates the CTA must state why:
              // `FormDialog` puts `disabledReason` in the submit button's `title`
              // attribute only (FormDialog.tsx), which is not on screen and
              // reaches no screen reader announcing the failure.
              //
              // The message therefore goes through the field's `error` slot,
              // which renders it with `role="alert"` under the control and
              // gives it the `<id>-error` id. `FormDialog` cannot clone the
              // control to complete the link, so the input points at that id
              // itself — a marked field whose reason is not `aria-describedby`
              // is still silent to anyone tabbing back into it.
              //
              // One string: the same message is the CTA's reason, so the rule
              // never reads two ways.
              //
              // `fixedIpBad` is false while the field is empty, so an untouched
              // optional field never reads as invalid.
              error: validation.messages.fixedIp,
              control: (
                <Input
                  id="port-ip"
                  value={fixedIp}
                  placeholder="10.0.4.50"
                  mono
                  aria-invalid={validation.fixedIpBad || undefined}
                  aria-describedby={validation.messages.fixedIp ? "port-ip-error" : undefined}
                  onChange={(e) => setFixedIp(e.target.value)}
                />
              ),
            },
          ],
        },
        {
          columns: 1,
          fields: [
            {
              label: "Security groups",
              control: portSecurityEnabled ? (
                sgPickerState === "ready" ? (
                  <TransferList
                    options={sgs.map((g) => ({
                      value: g.id,
                      label: g.name,
                      description: g.description || "Security group",
                    }))}
                    value={sgSel}
                    onChange={setSgSel}
                    icon={<FirewallIcon size={16} strokeWidth={1.7} />}
                    attachedLabel="Attached to this port"
                    availableEmpty="All groups attached."
                    attachedEmpty="No groups: the default security group is applied."
                  />
                ) : (
                  <PickerState state={sgPickerState} onRetry={() => void sgQ.refetch()} />
                )
              ) : (
                // Same shape as resource-create's "groups come from the port"
                // line: the label holds its slot, the control becomes one
                // muted line — Security groups and Port security are mutually
                // exclusive at Neutron, so the field states the consequence
                // where it lands instead of failing at submit.
                <p className="flex items-start gap-[var(--space-2)] text-[length:var(--fs-sm)] leading-[1.45] text-[var(--text-muted)]">
                  <FirewallIcon size={15} strokeWidth={1.7} className="mt-px shrink-0" />
                  Not applied while port security is off.
                </p>
              ),
            },
            {
              id: "port-description",
              label: "Description",
              // Wired exactly as Name and the IP field above — per-FIELD, never
              // read off `ctaReason`, so Description never prints the network's
              // or the name's rule under itself. `FormDialog` owns the
              // `<id>-error` message with `role="alert"` but cannot clone the
              // control, so the textarea points at that id itself.
              error: descriptionError,
              control: (
                <Textarea
                  id="port-description"
                  rows={3}
                  value={description}
                  aria-invalid={!!descriptionError || undefined}
                  aria-describedby={descriptionError ? "port-description-error" : undefined}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ),
            },
          ],
        },
        {
          // The three defaulted knobs — Admin state · Port security · vNIC
          // type, in that order.
          //
          // Each spans the full width: a switch's
          // label sits BESIDE it, so two half-width switch rows side by side
          // read as four competing labels. Stacked, the group is three rows
          // with one decision each, and Port security's hint has room to be a
          // sentence instead of a wrap.
          title: "ADVANCED",
          collapsible: true,
          fields: [
            {
              label: "Admin state",
              span: 2,
              control: (
                <Switch
                  aria-label="Admin state"
                  checked={adminStateUp}
                  onChange={setAdminStateUp}
                  label={adminStateUp ? "Enabled" : "Disabled"}
                />
              ),
            },
            {
              label: "Port security",
              span: 2,
              // When the network has it off the port cannot have it on, so the
              // switch is locked rather than offering a choice Neutron would
              // ignore.
              hint: networkPortSecurityOff
                ? "This network has port security off, so ports on it cannot use security groups or anti-spoofing."
                : undefined,
              control: (
                <Switch
                  aria-label="Port security"
                  checked={portSecurityEnabled}
                  disabled={networkPortSecurityOff}
                  // Selection is not remembered behind the gate:
                  // the dialog always shows the port it will create, so
                  // turning security back on returns an empty picker rather
                  // than resurrecting a hidden prior selection.
                  onChange={(checked) => {
                    setPortSecurityChoice(checked);
                    if (!checked) setSgSel({});
                  }}
                  label={portSecurityEnabled ? "On" : "Off"}
                />
              ),
            },
            {
              id: "port-vnic",
              label: "vNIC type",
              span: 2,
              control: (
                <Select id="port-vnic" value={vnicType} onChange={(e) => setVnicType(e.target.value)}>
                  {VNIC_TYPES.map((o) => <option key={o} value={o}>{o}</option>)}
                </Select>
              ),
            },
          ],
        },
      ]}
    />
  );
}
