"use client";

/**
 * Forward port / Edit port forwarding — one FormDialog at `wide` (660), two
 * verbs. Create and edit show the SAME fields in the same order: the target, the
 * ports, the description. Re-pointing a rule happens in the picker, in place;
 * there is no separate "change target" step, because Neutron's update takes
 * `internal_port_id` like any other attribute.
 *
 * The dialog is deliberately dumb about the API. Every rule it enforces comes
 * from `port-forwarding-form.ts`, which is pure and tested; what this file owns
 * is the shape of the form, which field a rejection lands on, and the fact that
 * a rejection keeps the dialog open with everything the operator typed.
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  ChoiceList,
  FormDialog,
  type FormDialogField,
  type FormDialogGroup,
} from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import type { PanelState } from "@/lib/async-state";
import type { PortForwardingWrite } from "@/lib/openstack/neutron";

import { PF_TYPE } from "@/hooks/use-fip-port-forwarding-actions";
import type { FipPortForwardingRow } from "./floating-ips-detail-view";
import {
  PF_BLANK_VALUES,
  PF_PROTOCOLS,
  pfCandidateDescription,
  pfCandidateReason,
  pfCandidateTitle,
  pfFaultField,
  pfSides,
  pfSubmitBlocker,
  pfWithCurrentTarget,
  toPortForwardingWrite,
  validatePfPorts,
  type PfCandidate,
  type PfEligibilityContext,
  type PfFormValues,
} from "./port-forwarding-form";

const TARGET_ID = "pf-target";
const ADDRESS_ID = "pf-address";
const PROTOCOL_ID = "pf-protocol";
const SHAPE_ID = "pf-shape";
const EXTERNAL_ID = "pf-external";
const INTERNAL_ID = "pf-internal";
const DESCRIPTION_ID = "pf-description";

export interface PortForwardingDialogProps {
  open: boolean;
  onClose: () => void;
  /** The rule being edited; null opens the create form. */
  row: FipPortForwardingRow | null;
  candidates: PfCandidate[];
  candidatesState: PanelState;
  onRetryCandidates: () => void;
  eligibility: PfEligibilityContext;
  /** `floating-ip-port-forwarding-port-ranges` — without it there is no Mapping
   *  control and no range shape at all. */
  rangeSupported: boolean;
  /** `floating-ip-port-forwarding-description` — without it Neutron has no such
   *  attribute and answers 400 on a body carrying one. */
  descriptionSupported: boolean;
  /** Whether this address already forwards ports — the create form's note is
   *  about the consequence of the FIRST one only. */
  hasExistingForwardings: boolean;
  /** The verbatim Neutron fault from the last submit; null when clear. */
  submitError: string | null;
  /** Editing any field withdraws the current rejection. */
  onClearError: () => void;
  /** Resolves on success (the caller closes), rejects on failure (stay open). */
  onSubmit: (body: PortForwardingWrite) => Promise<void>;
}

export function PortForwardingDialog(props: PortForwardingDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <PortForwardingDialogBody key={resetKey} {...props} />;
}

/** The form's starting values: blank for a create, the rule itself for an edit. */
function initialValues(row: FipPortForwardingRow | null, rangeSupported: boolean): PfFormValues {
  if (!row) return PF_BLANK_VALUES;
  // A cloud without the ranges extension cannot be holding a range rule, and
  // must not be offered the shape that would submit one.
  const isRange = rangeSupported && row.shape === "range";
  return {
    portId: row.internalPortId,
    address: row.internalAddress,
    protocol: row.protocolValue || "tcp",
    shape: isRange ? "range" : "single",
    singleExternal: isRange ? "" : row.external,
    singleInternal: isRange ? "" : row.internalPorts,
    rangeExternal: isRange ? row.external : "",
    rangeInternal: isRange ? row.internalPorts : "",
    description: row.description,
  };
}

function PortForwardingDialogBody({
  open,
  onClose,
  row,
  candidates,
  candidatesState,
  onRetryCandidates,
  eligibility,
  rangeSupported,
  descriptionSupported,
  hasExistingForwardings,
  submitError,
  onClearError,
  onSubmit,
}: PortForwardingDialogProps) {
  const editing = row != null;
  const [values, setValues] = React.useState<PfFormValues>(() =>
    initialValues(row, rangeSupported),
  );
  const [pending, setPending] = React.useState(false);

  // One funnel for every value change, so withdrawing the current rejection is
  // not a thing each control has to remember to do.
  const set = (patch: Partial<PfFormValues>) => {
    setValues((v) => ({ ...v, ...patch }));
    onClearError();
  };

  const options = React.useMemo(
    () => pfWithCurrentTarget(candidates, row),
    [candidates, row],
  );
  const chosen = options.find((c) => c.portId === values.portId);
  const { external, internal } = pfSides(values);
  const shape = rangeSupported ? values.shape : "single";
  const errors = validatePfPorts(shape, external, internal);

  const faultField = submitError ? pfFaultField(submitError) : null;
  const fault = (field: NonNullable<typeof faultField>) =>
    submitError && faultField === field ? submitError : undefined;
  // A client error owns the field while it stands — it is about what is in the
  // box now, where the rejection is about what was sent.
  const externalError = errors.external ?? fault("external");
  const internalError = errors.internal ?? fault("internal");

  const blocker = pfSubmitBlocker({ ...values, shape }, errors, chosen);

  const addressField: FormDialogField =
    !chosen || candidatesState !== "ready"
      ? { id: ADDRESS_ID, label: "Internal address", hidden: true }
      : chosen.ipv4.length === 1
        ? {
            id: ADDRESS_ID,
            label: "Internal address",
            locked: true,
            mono: true,
            value: chosen.ipv4[0],
            hint: "The only IPv4 address on this interface.",
            error: fault("address"),
          }
        : {
            id: ADDRESS_ID,
            label: "Internal address",
            required: true,
            error: fault("address"),
            control: (
              <Select
                id={ADDRESS_ID}
                value={values.address}
                placeholder="Choose an address"
                aria-invalid={fault("address") ? true : undefined}
                aria-describedby={fault("address") ? `${ADDRESS_ID}-error` : undefined}
                onChange={(e) => set({ address: e.target.value })}
              >
                <option value="">Choose an address</option>
                {chosen.ipv4.map((ip) => (
                  <option key={ip} value={ip}>
                    {ip}
                  </option>
                ))}
              </Select>
            ),
          };

  const groups: FormDialogGroup[] = [
    {
      title: editing ? "Forwards to" : "Forward to",
      fields: [
        {
          id: TARGET_ID,
          label: "Instance interface",
          required: true,
          error: fault("port"),
          control: (
            <ChoiceList
              id={TARGET_ID}
              value={values.portId}
              state={candidatesState}
              placeholder="Search instances…"
              emptyMessage="No instance in this project has a network interface."
              errorMessage="Couldn’t load instance interfaces."
              onRetry={onRetryCandidates}
              aria-invalid={fault("port") ? true : undefined}
              aria-describedby={fault("port") ? `${TARGET_ID}-error` : undefined}
              options={options.map((c) => {
                const reason = pfCandidateReason(c, eligibility);
                return {
                  value: c.portId,
                  title: pfCandidateTitle(c),
                  description: pfCandidateDescription(c),
                  disabled: reason != null,
                  disabledReason: reason ?? undefined,
                };
              })}
              onChange={(portId) => {
                const next = options.find((c) => c.portId === portId);
                // One address needs no choosing, and choosing again is what the
                // Internal address field is for when there is more than one.
                set({
                  portId,
                  address: next && next.ipv4.length === 1 ? next.ipv4[0] : "",
                });
              }}
            />
          ),
        },
        addressField,
      ],
    },
    {
      title: "Ports",
      // The Mapping control takes a column of its own where it exists; without
      // the ranges extension the three remaining fields share the row.
      columns: rangeSupported ? 2 : 3,
      // True of both port fields at once, so it belongs to the group, not to
      // either field.
      hint:
        shape === "range"
          ? "The internal side is a range of the same width, or one port that receives every external port."
          : undefined,
      fields: [
        {
          id: PROTOCOL_ID,
          label: "Protocol",
          required: true,
          control: (
            <Select
              id={PROTOCOL_ID}
              value={values.protocol}
              onChange={(e) => set({ protocol: e.target.value })}
            >
              {PF_PROTOCOLS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          ),
        },
        {
          id: SHAPE_ID,
          label: "Mapping",
          hidden: !rangeSupported,
          control: (
            <SegmentedControl
              id={SHAPE_ID}
              aria-label="Mapping"
              value={shape}
              fullWidth
              options={[
                { value: "single", label: "Single port" },
                { value: "range", label: "Port range" },
              ]}
              // Each shape keeps its own pair of values, so switching back and
              // forth never discards what was typed in the other.
              onChange={(next) => set({ shape: next as PfFormValues["shape"] })}
            />
          ),
        },
        {
          id: EXTERNAL_ID,
          label: shape === "range" ? "External ports" : "External port",
          required: true,
          error: externalError,
          control: (
            <Input
              id={EXTERNAL_ID}
              mono
              inputMode="numeric"
              value={external}
              placeholder={shape === "range" ? "9000-9010" : "8080"}
              aria-invalid={externalError ? true : undefined}
              aria-describedby={externalError ? `${EXTERNAL_ID}-error` : undefined}
              onChange={(e) =>
                set(
                  shape === "range"
                    ? { rangeExternal: e.target.value }
                    : { singleExternal: e.target.value },
                )
              }
            />
          ),
        },
        {
          id: INTERNAL_ID,
          label: shape === "range" ? "Internal ports" : "Internal port",
          required: true,
          error: internalError,
          control: (
            <Input
              id={INTERNAL_ID}
              mono
              inputMode="numeric"
              value={internal}
              placeholder={shape === "range" ? "8000-8010" : "80"}
              aria-invalid={internalError ? true : undefined}
              aria-describedby={internalError ? `${INTERNAL_ID}-error` : undefined}
              onChange={(e) =>
                set(
                  shape === "range"
                    ? { rangeInternal: e.target.value }
                    : { singleInternal: e.target.value },
                )
              }
            />
          ),
        },
      ],
    },
    {
      hidden: !descriptionSupported,
      fields: [
        {
          id: DESCRIPTION_ID,
          label: "Description",
          control: (
            <Input
              id={DESCRIPTION_ID}
              value={values.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          ),
        },
      ],
    },
  ];

  // Said at the moment that causes it, not as a standing banner: the FIRST
  // forwarding is what attaches this address to a router and what starts
  // refusing Associate and Release.
  const note =
    !editing && !hasExistingForwardings
      ? `This address will route through ${chosen?.routerName ?? "the interface’s router"} and can’t be associated or released while it has port forwardings.`
      : undefined;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={editing ? VERBS.edit : VERBS.forward}
      // "Forward port" reads from the verb plus the thing being forwarded; the
      // edit form is about the rule as a whole, which is the resource itself.
      resourceType={editing ? PF_TYPE : "port"}
      groups={groups}
      error={faultField === null ? submitError : null}
      note={note}
      pending={pending}
      // The form is the failure surface: a rejection lands on a field and the
      // operator's input has to still be there to fix.
      keepOpenOnSubmit
      submit={{
        // A submit reads verb plus resource noun (docs/UI-CONVENTIONS.md); the shared
        // generator answers the bare verb ("Forward"), so create passes the full
        // label. Edit takes the generator's own "Save".
        ...(editing ? {} : { label: "Forward port" }),
        disabled: blocker != null,
        disabledReason: blocker ?? undefined,
      }}
      onSubmit={() => {
        setPending(true);
        void onSubmit(toPortForwardingWrite({ ...values, shape }, { descriptionSupported }))
          .catch(() => {
            // The fault is already on its field; the dialog stays as it is.
          })
          .finally(() => setPending(false));
      }}
    />
  );
}
