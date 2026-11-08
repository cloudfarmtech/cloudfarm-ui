"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ChoiceList, FormDialog, type FormDialogField } from "@/components/patterns/FormDialog";
import { useCreateRouterLauncher } from "@/hooks/use-create-router";
import { useExternalNetworks } from "@/hooks/use-routers";
import { parseFixedIps } from "@/hooks/use-router-detail-actions";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { astralCharError, maxLengthError } from "@/lib/validation/field-rules";

import { validateRouterCreate } from "../new/_lib/router-create-validate";

/** Neutron's `routers.name` / `.description` columns are both String(255). */
const FIELD_MAX = 255;

const SCOPE_NOTE =
  "Routes and interfaces are not set here. Add interfaces from the router’s detail page once it exists.";

const FLAVOR_OPTIONS = [
  { value: "", label: "(default)" },
  { value: "ovn-router", label: "ovn-router" },
  { value: "l3-ha", label: "l3-ha" },
];

interface CreateRouterDialogProps {
  open: boolean;
  onClose: () => void;
  /** Admin session — reveals the DVR / HA / flavor group (hidden for project users). */
  admin?: boolean;
}

/**
 * Create Router — single-step Dialog · Medium modal, launched from the routers
 * list "Create Router" button (closes back to /routers). Submit fires the
 * tracked sonner lifecycle (Creating → Created / Failed, grammar from copy.ts)
 * via POST /v2.0/routers (with external_gateway_info when a gateway is picked);
 * the success toast offers an "Add an interface" deep-link to the new router's
 * detail Interfaces table. `routes` / interfaces are NOT settable at create.
 */
export function CreateRouterDialog({ open, onClose, admin = false }: CreateRouterDialogProps) {
  // useExternalNetworks is a read hook with its own loading state, so it stays
  // in this wrapper — the body below remounts on every open (see
  // useDialogResetKey's doc comment), and re-subscribing a live picker on every
  // second open would flash it back to "loading". useCreateRouterLauncher
  // carries no fetched data, only this attempt's local error/pending — exactly
  // the kind of resettable state the remount already covers, so it moves into
  // the body instead of needing its own clear-on-open call.
  const extNets = useExternalNetworks();
  const resetKey = useDialogResetKey(open);
  return (
    <CreateRouterDialogBody
      key={resetKey}
      open={open}
      onClose={onClose}
      admin={admin}
      extNets={extNets}
    />
  );
}

function CreateRouterDialogBody({
  open,
  onClose,
  admin,
  extNets,
}: Omit<CreateRouterDialogProps, "admin"> & {
  admin: boolean;
  extNets: ReturnType<typeof useExternalNetworks>;
}) {
  const { launch: launchCreate, createError, isPending } = useCreateRouterLauncher();

  const [name, setName] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  // DialogShell auto-focuses the first control in the body, so the blur that fires when the
  // user's FIRST click lands anywhere else is NOT a user signal. Treating it as
  // one scolds "Name is required." before a character is typed, and the error
  // line it inserts shifts the form under the pointer — swallowing the very
  // click that caused it. Only a field the user engaged (pressed or typed in) is
  // "touched" on blur; submit still marks it regardless.
  const [engaged, setEngaged] = React.useState(false);
  const [adminUp, setAdminUp] = React.useState(true);
  const [description, setDescription] = React.useState("");
  const [externalNetwork, setExternalNetwork] = React.useState("");
  const [enableSnat, setEnableSnat] = React.useState(true);
  const [setFixedIps, setSetFixedIps] = React.useState(false);
  const [fixedIps, setFixedIps_] = React.useState("");
  const [dvr, setDvr] = React.useState(false);
  const [ha, setHa] = React.useState(true);
  const [flavor, setFlavor] = React.useState("");

  const v = validateRouterCreate({ name, externalNetwork, setFixedIps, fixedIps });
  const gwPicked = !!externalNetwork;
  // The length and character rules the shared validator does not carry (it is
  // also the /routers/new screen's validator). Emptiness stays
  // `validateRouterCreate`'s message so the inline error and the CTA reason are
  // still the same string.
  const nameRule = maxLengthError(name, FIELD_MAX, "Name") ?? astralCharError(name, "Name");
  const descError =
    maxLengthError(description, FIELD_MAX, "Description") ??
    astralCharError(description, "Description");
  const formInvalid = v.formInvalid || !!nameRule || !!descError;
  const ctaReason = v.ctaReason || nameRule || descError || "";

  const launch = () => {
    if (formInvalid) { setTouched(true); return; }
    // POST /v2.0/routers via the tracked launcher (external_gateway_info only
    // when a gateway is picked). The launcher attaches the "Add an interface"
    // success deep-link to the new router's detail Interfaces table.
    launchCreate({
      name,
      adminStateUp: adminUp,
      description,
      externalNetwork,
      enableSnat,
      externalFixedIps: admin && setFixedIps ? parseFixedIps(fixedIps) : [],
      admin,
      distributed: dvr,
      ha,
      flavor,
    }, { onSuccess: onClose });
    // NOT closed here: the `submitting` and `submit-error` states render on the
    // OPEN dialog, and closing on submit would show neither — the spinner would
    // have nothing to appear on and a fault would land on a dialog that is gone.
  };

  const nameError = (v.nameBad && touched ? "Name is required" : undefined) ?? nameRule;

  // The gateway group grows as the operator picks a gateway: SNAT is admin-only,
  // the fixed-IP field appears only once its checkbox is on.
  const gatewayFields: FormDialogField[] = [
    {
      id: "cf-router-extnet",
      label: "External network",
      hint: "Optional. A router without a gateway still routes between its own subnets.",
      // ChoiceList, not a native <select>: a native select has no honest render
      // for a picker that is still loading or came back empty — ChoiceList
      // carries all three.
      control: (
        <ChoiceList
          id="cf-router-extnet"
          value={externalNetwork}
          onChange={(v) => { setExternalNetwork(v); setSetFixedIps(false); }}
          state={extNets.isLoading ? "loading" : extNets.isError ? "error" : extNets.options.length ? "ready" : "empty"}
          // The gateway is optional, so the field needs a way back to none —
          // typing filters the list, it never clears the value.
          clearable
          placeholder="Search networks…"
          emptyMessage="No external networks are available to this project."
          errorMessage="Couldn’t load external networks."
          options={extNets.options.map((n) => ({ value: n.id, title: n.label }))}
        />
      ),
    },
  ];
  if (gwPicked && admin) {
    gatewayFields.push({
      label: "SNAT",
      control: (
        <Switch
          aria-label="SNAT"
          checked={enableSnat}
          onChange={() => setEnableSnat((s) => !s)}
          label={enableSnat ? "Enabled" : "Disabled"}
        />
      ),
    });
  }
  // Admin-only: `external_fixed_ips` is `rule:admin_only` in Neutron policy,
  // so a member ticking this box would only earn a 403 on submit.
  if (gwPicked && admin) {
    // The checkbox and its label sit on one row (label beside the box), the
    // shared FormDialog `check` shape — not label+control, which falls through
    // to the generic label-above-control layout.
    gatewayFields.push({
      check: {
        label: "Set external fixed IPs (advanced)",
        checked: setFixedIps,
        onChange: setSetFixedIps,
      },
    });
  }
  if (gwPicked && admin && setFixedIps) {
    gatewayFields.push({
      id: "cf-router-fixed",
      label: "External fixed IPs",
      error: v.fixedIpsBad
        ? "Enter valid IP addresses on the external subnet, comma-separated"
        : undefined,
      control: (
        <Input
          id="cf-router-fixed"
          value={fixedIps}
          aria-invalid={v.fixedIpsBad || undefined}
          aria-describedby={v.fixedIpsBad ? "cf-router-fixed-error" : undefined}
          mono
          placeholder="203.0.113.4, 2001:db8::4 — or leave blank to auto-assign"
          onChange={(e) => setFixedIps_(e.target.value)}
        />
      ),
    });
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="routers"
      // Held closed, like every other create dialog: the pristine dialog carries
      // a hover reason alone, so Create is not pressable on an empty form.
      submit={{ disabled: formInvalid || isPending, disabledReason: ctaReason || undefined }}
      pending={isPending}
      keepOpenOnSubmit
      // The note carries a consequence, and a consequence is timed by the thing
      // it is a consequence of: naming the router is the
      // point at which creating one is the operator's stated intent, so that is
      // when what this dialog does NOT decide becomes worth saying. A pristine
      // dialog still shows nothing.
      note={name.trim() ? SCOPE_NOTE : undefined}
      noteTone="info"
      // Inline banner for a create fault: the dialog stays OPEN on failure so the
      // operator can fix and retry, and a toast that has auto-dismissed leaves
      // the open form saying nothing about what failed. The toast carries the
      // same message.
      error={createError}
      onSubmit={launch}
      groups={[
        {
          // Untitled by design: the first group opens the
          // dialog the dialog's own title already names, so a "ROUTER" heading
          // above it only repeats it. The later groups stay titled — they are
          // the ones a heading actually separates.
          fields: [
            {
              id: "cf-router-name",
              label: "Name",
              required: true,
              error: nameError,
              control: (
                <Input
                  id="cf-router-name"
                  value={name}
                  placeholder="prod-router"
                  aria-invalid={!!nameError || undefined}
                  aria-describedby={nameError ? "cf-router-name-error" : undefined}
                  onPointerDown={() => setEngaged(true)}
                  onChange={(e) => { setEngaged(true); setName(e.target.value); }}
                  onBlur={() => { if (engaged) setTouched(true); }}
                />
              ),
            },
            {
              id: "cf-router-desc",
              label: "Description",
              error: descError,
              control: (
                <Textarea
                  id="cf-router-desc"
                  rows={2}
                  value={description}
                  placeholder="What this router connects (optional)"
                  aria-invalid={!!descError || undefined}
                  aria-describedby={descError ? "cf-router-desc-error" : undefined}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ),
            },
          ],
        },
        { title: "External gateway", fields: gatewayFields },
        {
          title: "Admin only",
          hidden: !admin,
          columns: 2,
          fields: [
            {
              label: "Distributed (DVR)",
              control: (
                <Switch
                  aria-label="Distributed (DVR)"
                  checked={dvr}
                  onChange={() => setDvr((s) => !s)}
                  label={dvr ? "On" : "Off"}
                />
              ),
            },
            {
              label: "High availability",
              control: (
                <Switch
                  aria-label="High availability"
                  checked={ha}
                  onChange={() => setHa((s) => !s)}
                  label={ha ? "On" : "Off"}
                />
              ),
            },
            {
              id: "cf-router-flavor",
              label: "Router flavor",
              span: 2,
              control: (
                <Select id="cf-router-flavor" value={flavor} onChange={(e) => setFlavor(e.target.value)}>
                  {FLAVOR_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              ),
            },
          ],
        },
        {
          fields: [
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
