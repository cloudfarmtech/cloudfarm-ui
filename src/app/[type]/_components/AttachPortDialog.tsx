"use client";

/**
 * AttachPortDialog — "Attach port" modal (FormDialog · `standard` 520px)
 * launched from the `/ports` list row menu on an UNATTACHED port: an "Attach to"
 * TYPE select + a TARGET picker + a verbatim info note.
 *
 * TWO valid targets ONLY — Instance and Router. There is no operation to attach an
 * existing port to an already-created load balancer, so that target is not offered.
 *
 *   Instance target → picker reads Nova `GET /servers/detail` (id + name).
 *   Router   target → picker reuses the existing `useRouterList` (Neutron routers).
 *
 * Each picker carries its own loading / empty / error via the dialog's canonical
 * PickerState control. Submit ("Attach") is disabled until a target is chosen (reason
 * in the button's title — plain-disabled, no lock glyph). On submit the dialog
 * closes optimistically and `onAttach` fires the tracked toast (usePortAttach).
 */

import * as React from "react";

import { Select } from "@/components/ui/select";
import { Glyph } from "@/components/icons";
import { FormDialog, PickerState } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import type { PickerState as PickerDataState } from "@/app/[type]/new/_components/create-stubs";

import { useRouterList } from "@/hooks/use-routers";
import { usePickerAttachInstances } from "@/hooks/use-server-pickers";
import type { AttachTargetType, AttachTarget } from "@/hooks/use-port-attach";
import type { PortRow } from "./_lib/port-model";

/** Map a query's flags + option count onto a picker data state. */
function pickerState(isError: boolean, isLoading: boolean, count: number): PickerDataState {
  if (isError) return "error";
  if (isLoading) return "loading";
  if (count === 0) return "empty";
  return "ready";
}

interface PickerOption {
  id: string;
  label: string;
}

interface PickerResult {
  options: PickerOption[];
  state: PickerDataState;
  refetch: () => void;
}

/** Attachable routers — reuses the existing Routers list hook. */
function useAttachRouters(): PickerResult {
  const { rows, isLoading, isError, refetch } = useRouterList();
  const options = React.useMemo<PickerOption[]>(
    () => rows.map((r) => ({ id: r.id, label: r.name?.trim() || r.id })),
    [rows],
  );
  return {
    options,
    state: pickerState(isError, isLoading, options.length),
    refetch,
  };
}

const TYPE_LABEL: Record<AttachTargetType, string> = {
  instance: "Instance",
  router: "Router",
};

interface AttachPortDialogProps {
  open: boolean;
  /** The unattached port being attached. */
  port: PortRow;
  onClose: () => void;
  /** Fires the tracked attach (usePortAttach); the dialog closes optimistically. */
  onAttach: (port: PortRow, target: AttachTarget) => void;
}

export function AttachPortDialog({ open, port, onClose, onAttach }: AttachPortDialogProps) {
  const [type, setType] = React.useState<AttachTargetType>("instance");
  const [targetId, setTargetId] = React.useState("");

  // Both pickers mount with the dialog (the controller renders it only while
  // attaching); each shows its own loading/empty/error via PickerState.
  const instances = usePickerAttachInstances();
  const routers = useAttachRouters();
  const picker = type === "instance" ? instances : routers;

  const label = TYPE_LABEL[type];
  const ready = targetId !== "";

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.attach}
      resourceType="ports"
      size="standard"
      groups={[
        {
          fields: [
            {
              id: "attach-type",
              label: "Attach to",
              required: true,
              control: (
                <Select
                  id="attach-type"
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as AttachTargetType);
                    setTargetId("");
                  }}
                >
                  {(Object.keys(TYPE_LABEL) as AttachTargetType[]).map((k) => (
                    <option key={k} value={k}>{TYPE_LABEL[k]}</option>
                  ))}
                </Select>
              ),
            },
            {
              id: "attach-target",
              label,
              required: true,
              control:
                picker.state === "ready" ? (
                  <Select
                    id="attach-target"
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                  >
                    <option value="">
                      Select a{type === "instance" ? "n" : ""} {label.toLowerCase()}…
                    </option>
                    {picker.options.map((o) => (
                      <option key={o.id} value={o.id}>{o.label}</option>
                    ))}
                  </Select>
                ) : (
                  <PickerState state={picker.state} onRetry={picker.refetch} />
                ),
            },
          ],
        },
      ]}
      note="The port keeps its fixed IP and MAC. The target must be in the same network."
      submit={{
        icon: <Glyph name="plug" size={16} strokeWidth={1.7} />,
        disabled: !ready,
        disabledReason: ready ? undefined : "Choose a target to attach to",
      }}
      onSubmit={() => {
        const targetName = picker.options.find((o) => o.id === targetId)?.label ?? targetId;
        onAttach(port, { type, targetId, targetName });
      }}
    />
  );
}
