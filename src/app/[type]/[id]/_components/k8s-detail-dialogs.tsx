"use client";

/**
 * k8s-detail-dialogs.tsx — dialog components for the Kubernetes (Magnum) cluster
 * detail screen: Get kubeconfig (ViewDialog, Download + CLI command), Resize workers,
 * Resize control plane, Upgrade cluster, Add node group, Resize node group
 * (FormDialog). Delete cluster / delete node group are plain ConfirmDialogs,
 * wired inline in K8sDetailClient.
 *
 * Presentational: every dialog receives its data (current counts, upgrade
 * candidates, flavor list) + an onSubmit from the client. Client validation runs
 * through the pure validators in _lib/k8s-detail-validate.ts; the tracked sonner
 * toast owns the async result (optimistic close, like every other detail dialog).
 */

import * as React from "react";

import { FormDialog, PickerState } from "@/components/patterns/FormDialog";
import { ViewDialog } from "@/components/patterns/ViewDialog";
import { Glyph } from "@/components/icons";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { VERBS, type Verb } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { integerError } from "@/lib/validation/field-rules";
import {
  nodeCountHint,
  resizeFloor,
  validateNodeCountInRange,
  ngOptionLabel,
  validateAddNodegroup,
  type AddNodegroupInput,
} from "@/app/[type]/[id]/_lib/k8s-detail-validate";
import {
  eligibleK8sFlavors,
  k8sFlavorName,
  resolveK8sFlavorId,
} from "@/app/[type]/new/_lib/k8s-flavors";
import type { K8sUpgradeCandidate } from "./k8s-detail-view";
import type { AddNodegroupValues } from "@/hooks/use-k8s-detail-actions";

/** The node-group resource label. `typeLabel` Title-Cases it, so this resolves to
 *  the same "Node Group" the tracked toasts use (`NG_TYPE` in
 *  use-k8s-detail-actions) — one word for the dialog title and the toast. */
const NG_TYPE = "node group";

/** "Upgrade" is not in the shared VERBS lexicon; the k8s action hook carries the
 *  same local conjugation for its tracked toast. */
const UPGRADE: Verb = { base: "upgrade", gerund: "Upgrading", past: "Upgraded" };

/* ---------- flavor option shape (from use-flavors' FlavorRow subset) -------- */
export interface FlavorOption {
  id: string;
  name: string;
  vcpus: number;
  ram: number;
}
function flavorLabel(f: FlavorOption): string {
  return `${f.name}  ·  ${f.vcpus} vCPU · ${Math.round(f.ram / 1024)} GB`;
}

/* ============================ Get kubeconfig ============================== */

/** Two ways out of the same dialog: Download builds a kubeconfig in the browser
 *  (Magnum signs an admin client certificate — `lib/openstack/kubeconfig.ts`)
 *  for the operator who only has the console; the command block stays for the
 *  operator who already has the CLI. `pending` disables the action while the
 *  download runs; without it a second click signs a second certificate. */
export function KubeconfigDialog({
  name,
  open,
  pending,
  onDownload,
  onClose,
}: {
  name: string;
  open: boolean;
  pending: boolean;
  onDownload: () => void;
  onClose: () => void;
}) {
  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="kubeconfig"
      subject={name}
      notice="Anyone with this kubeconfig has cluster-admin access. Treat it like a credential and store it in a secret manager, not in source control."
      noticeTone="warning"
      size="standard"
      commands={[
        {
          label:
            "Run this from a shell with the OpenStack CLI authenticated to this project. It writes a config file and prints the export KUBECONFIG line to use it.",
          value: `openstack coe cluster config ${name}`,
          copyLabel: "command",
        },
      ]}
      pending={pending}
      secondary={{
        label: "Download",
        onClick: onDownload,
        icon: <Glyph name="download" size={15} strokeWidth={1.7} />,
      }}
    />
  );
}

/* ======================= shared node-count form =========================== */

/** One selectable resize target. `nodeCount` repoints the prefilled count when
 *  the selection changes, so the dialog always opens on the chosen group's own
 *  current size. Identified by `uuid`, never by name: Magnum resolves a resize's
 *  `nodegroup` by the string's SHAPE, so an integer-like group name would be
 *  looked up as a database id and hit the wrong group or 404. The name is display
 *  only. */
export interface ResizeTarget {
  uuid: string;
  name: string;
  nodeCount: number;
  /** The count field's min/max bind to the SELECTED group's own bounds, not a
   *  static floor. `maxNodes: null` is a real unbounded ceiling
   *  (some groups carry no `max_node_count`), never "unknown". */
  minNodes: number;
  maxNodes: number | null;
  /** "Ready" renders the option's plain name; any other value suffixes it
   *  ("gpu-pool — Failed") so a non-Ready group is never picked blind. */
  statusLabel: string;
}

function NodeCountDialog({
  open,
  onClose,
  resourceType,
  target,
  targetMin,
  targetMax,
  targets,
  initialTarget,
  current,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  /** Resource label the generated title is built from ("Resize <label>"). */
  resourceType: string;
  /** A fixed target — renders the readonly "Node group" row. Used when a
   *  specific node-group row was clicked, so the target is not in question. */
  target?: string;
  /** `target` mode only — the named group's own bounds. */
  targetMin?: number | null;
  targetMax?: number | null;
  /** Selectable targets — renders the "Node group" picker instead. Used by the
   *  header action, which otherwise would not say which group it resizes. */
  targets?: readonly ResizeTarget[];
  /** UUID of the group that opens selected — the default worker group, so
   *  the header Resize stays one click. Falls back to the first offered. */
  initialTarget?: string;
  /** Initial count. With `targets`, the selected group's own count wins. */
  current: number;
  onSubmit: (count: number, targetUuid?: string) => void;
}) {
  const fid = React.useId();
  const picking = targets != null;
  // Holds the selected group's UUID, not its name — see ResizeTarget.
  const [selected, setSelected] = React.useState("");
  const [count, setCount] = React.useState(String(current));
  // The selected group's own CURRENT node count — a fact for the helper
  // line's "It has N now.", pinned at selection time so it never tracks the
  // operator's still-typing `count` value.
  const [groupNow, setGroupNow] = React.useState(current);

  // Seeds the form when the dialog OPENS, and only then. `targets` is rebuilt
  // by the parent on every render, so depending on it would re-seed mid-dialog
  // — silently reverting the operator's picked group and typed count back to
  // the default worker group, i.e. resizing a target they did not choose.
  // Deliberately primitive deps; the latest `targets` is read inside.
  const targetsRef = React.useRef(targets);
  React.useEffect(() => {
    targetsRef.current = targets;
  }, [targets]);
  React.useEffect(() => {
    if (!open) return;
    const list = targetsRef.current;
    if (!list) {
      setCount(String(current));
      setGroupNow(current);
      return;
    }
    const start = list.find((t) => t.uuid === initialTarget) ?? list[0];
    setSelected(start?.uuid ?? "");
    setCount(String(start ? start.nodeCount : current));
    setGroupNow(start ? start.nodeCount : current);
  }, [open, initialTarget, current]);

  // Selecting a group repoints the count — and the bounds it is checked
  // against — at that group's own current size (never a stale or out-of-range
  // prefill).
  const selectTarget = (uuid: string) => {
    setSelected(uuid);
    const t = targets?.find((g) => g.uuid === uuid);
    if (t) {
      setCount(String(t.nodeCount));
      setGroupNow(t.nodeCount);
    }
  };

  const selNg = picking ? targets?.find((t) => t.uuid === selected) : undefined;
  const hasGroup = picking ? selNg != null : !!target;
  const groupName = picking ? (selNg?.name ?? "") : (target ?? "");
  // resizeFloor, not the group's raw min_node_count: a worker group can advertise
  // 0 (upstream source; not observed), but the pinned microversion rejects a
  // resize to 0 outright — offering it would invite a request that always 400s.
  const min = resizeFloor(picking ? selNg?.minNodes : targetMin);
  const max = picking ? (selNg?.maxNodes ?? null) : (targetMax ?? null);

  const err = hasGroup ? validateNodeCountInRange(count, groupName, min, max) : null;
  const hint = hasGroup && !err ? nodeCountHint(groupName, min, max, groupNow) : undefined;
  // Node groups load independently of the cluster and can fail on their own, so
  // the header case can open with nothing to pick.
  const noTargets = picking && targets.length === 0;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.resize}
      resourceType={resourceType}
      // `standard` (520px), not FormDialog's `wide` default. `wide` is for create/edit forms with
      // sections; these three carry one to a handful of short fields, and 660px would leave
      // most of the panel empty around a single node-count spinner. The other two mutation
      // dialogs on this screen use `standard` too, so a cluster's own actions do not each open
      // at a different width. This is deliberately `standard`, not the `narrow` tier that
      // docs/UI-CONVENTIONS.md, "Dialogs and destructive actions" assigns to short
      // single-column forms.
      size="standard"
      groups={[
        {
          fields: [
            // ONE "Node group" row in both modes, in the same slot above the
            // count: a read-only Input when the row that was clicked already
            // fixed the target, the picker when the menu action did not.
            //
            // A row, not a `readonly` GROUP: a group is the muted card treatment and would put
            // the answer to "which group am I resizing" in a different kind of box from every
            // other row in the dialog. Read-only, not disabled: the value stays focusable and
            // is read out, and `readOnly` is what repaints the fill to say it is not yours to
            // type in.
            ...(picking
              ? [
                  {
                    id: `${fid}-ng`,
                    label: "Node group",
                    required: true,
                    control: noTargets ? (
                      <PickerState state="empty" message="No node group available to resize." />
                    ) : (
                      <Select
                        id={`${fid}-ng`}
                        value={selected}
                        onChange={(e) => selectTarget(e.target.value)}
                      >
                        {targets.map((t) => (
                          <option key={t.uuid} value={t.uuid}>{ngOptionLabel(t.name, t.statusLabel)}</option>
                        ))}
                      </Select>
                    ),
                  },
                ]
              : target
                ? [
                    {
                      id: `${fid}-ng`,
                      label: "Node group",
                      // Plain, not `mono`: the picker beside it renders the same
                      // names as plain text, and one dialog must not spell one
                      // value two ways depending on how it was opened.
                      control: <Input id={`${fid}-ng`} value={target} readOnly />,
                    },
                  ]
                : []),
            {
              id: `${fid}-count`,
              label: "Desired node count",
              required: true,
              hint,
              error: err ?? undefined,
              control: (
                <Input
                  id={`${fid}-count`}
                  // `numeric`, not `type="number"`: the native number input drops
                  // `abc` before React sees it. `validateNodeCountInRange` owns
                  // the whole-number rule and both bounds.
                  numeric
                  disabled={noTargets}
                  value={count}
                  aria-invalid={err != null || undefined}
                  onChange={(e) => setCount(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      submit={{ disabled: err != null || noTargets }}
      onSubmit={() => onSubmit(Number.parseInt(count, 10), picking ? selected : undefined)}
    />
  );
}

/** The one node-group resize surface. Opened from a node-group row it names the
 *  group as a readonly fact; opened from the header it offers the picker, since
 *  nothing else on that path says which group receives the count. Both submit
 *  the same explicit-`nodegroup` mutation — there is no implicit-target resize.
 *  Pass exactly one of `ngName` (row) or `targets` (header). */
export function ResizeNodegroupDialog({
  open, onClose, ngName, ngMin, ngMax, targets, initialTarget, current, onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  ngName?: string;
  /** Row mode only (`ngName` set) — the named group's own bounds. */
  ngMin?: number | null;
  ngMax?: number | null;
  targets?: readonly ResizeTarget[];
  initialTarget?: string;
  current: number;
  onSubmit: (count: number, targetUuid?: string) => void;
}) {
  return (
    <NodeCountDialog
      open={open}
      onClose={onClose}
      resourceType={NG_TYPE}
      target={ngName}
      targetMin={ngMin}
      targetMax={ngMax}
      targets={targets}
      initialTarget={initialTarget}
      current={current}
      onSubmit={onSubmit}
    />
  );
}

/* ========================= Resize control plane =========================== */

export function ResizeControlPlaneDialog(props: {
  open: boolean;
  onClose: () => void;
  current: number;
  onSubmit: (size: number) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <ResizeControlPlaneDialogBody key={resetKey} {...props} />;
}

function ResizeControlPlaneDialogBody({
  open, onClose, current, onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  current: number;
  onSubmit: (size: number) => void;
}) {
  const [size, setSize] = React.useState(current === 1 ? "1" : "3");

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.resize}
      resourceType="control plane"
      size="standard"
      groups={[
        {
          fields: [
            {
              label: "Control plane size",
              hint: "The control plane runs as a dedicated node group. capi-helm supports 1 or 3 nodes only; nodes are added or removed one at a time in a rolling reconfiguration.",
              control: (
                <SegmentedControl
                  aria-label="Control plane size"
                  value={size}
                  onChange={setSize}
                  options={[{ value: "1", label: "1 node" }, { value: "3", label: "3 nodes" }]}
                />
              ),
            },
          ],
        },
      ]}
      note={
        size === "1"
          ? "Single control plane, not highly available. The Kubernetes API becomes unavailable if this node fails. Choose 3 nodes for production."
          : "Highly available: three control-plane nodes tolerate the loss of one with no API downtime. Promoting from 1 to 3 is a live HA reconfiguration."
      }
      noteTone={size === "1" ? "warning" : "info"}
      onSubmit={() => onSubmit(Number.parseInt(size, 10))}
    />
  );
}

/* ============================ Upgrade cluster ============================= */

export function UpgradeDialog(props: {
  open: boolean;
  onClose: () => void;
  candidates: K8sUpgradeCandidate[];
  onSubmit: (templateId: string) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <UpgradeDialogBody key={resetKey} {...props} />;
}

function UpgradeDialogBody({
  open, onClose, candidates, onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  candidates: K8sUpgradeCandidate[];
  onSubmit: (templateId: string) => void;
}) {
  const fid = React.useId();
  const empty = candidates.length === 0;
  const [templateId, setTemplateId] = React.useState(candidates[0]?.id ?? "");

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={UPGRADE}
      resourceType="k8s"
      groups={[
        {
          fields: [
            {
              id: empty ? undefined : `${fid}-target`,
              label: "Target version",
              required: true,
              control: empty ? (
                <PickerState state="empty" message="No newer template available" />
              ) : (
                <Select
                  id={`${fid}-target`}
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                >
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id}>Kubernetes {c.version}</option>
                  ))}
                </Select>
              ),
            },
          ],
        },
      ]}
      // With no candidates the field slot already says "No newer template
      // available"; repeating it verbatim in the note would print one sentence
      // twice in one dialog. The field keeps it — that is where the missing
      // control is — and the note drops out rather than restating it.
      note={
        empty
          ? undefined
          : "Upgrades to a newer cluster template. Nodes are replaced in a rolling fashion; workloads with a PodDisruptionBudget are respected."
      }
      noteTone="info"
      submit={{ disabled: empty || !templateId }}
      onSubmit={() => onSubmit(templateId)}
    />
  );
}

/* ============================ Add node group ============================== */

export function AddNodegroupDialog(props: {
  open: boolean;
  onClose: () => void;
  /** Every project flavor; sub-2-vCPU ones are filtered out here (Magnum's
   *  floor — `k8s-flavors.ts`), so an operator cannot pick a flavor that would
   *  fail the node group and drag the cluster to UPDATE_FAILED. */
  flavors: FlavorOption[];
  /** Ordered seeds for the initial selection, each an id OR a name: the
   *  cluster's own worker flavor first, then its template's default. */
  seedFlavors?: (string | undefined)[];
  onSubmit: (values: AddNodegroupValues) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <AddNodegroupDialogBody key={resetKey} {...props} />;
}

function AddNodegroupDialogBody({
  open, onClose, flavors, seedFlavors = [], onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  flavors: FlavorOption[];
  seedFlavors?: (string | undefined)[];
  onSubmit: (values: AddNodegroupValues) => void;
}) {
  const fid = React.useId();
  const options = React.useMemo(() => eligibleK8sFlavors(flavors), [flavors]);

  const [name, setName] = React.useState("");
  // The seed is DERIVED, not stored. A `useState` initializer runs once at mount and would
  // decide the flavor against whatever had arrived by then — but the flavor list is its own
  // query. Opened before it settles, the seed would resolve against an empty option list to
  // "", after which a native <select> whose value matches no option DISPLAYS AND REPORTS its
  // first one. That first eligible flavor can be the control-plane one, so pressing Add would
  // put a worker node group on a control-plane-sized flavor nobody chose.
  //
  // Deriving costs no effect and needs no re-seed: an untouched dialog follows the seed as
  // the list lands, and `chosen` wins the moment the operator picks anything.
  // `useDialogResetKey` remounts per open, so `chosen` starts empty on every open.
  const [chosen, setChosen] = React.useState("");
  const flavorId =
    chosen || resolveK8sFlavorId(options, ...seedFlavors.filter((s): s is string => !!s));
  const setFlavorId = setChosen;
  const [nodeCount, setNodeCount] = React.useState("1");
  const [autoscale, setAutoscale] = React.useState(false);
  const [minNodes, setMinNodes] = React.useState("1");
  const [maxNodes, setMaxNodes] = React.useState("3");

  const input: AddNodegroupInput = {
    name,
    flavor: options.find((f) => f.id === flavorId),
    nodeCount: Number.parseInt(nodeCount, 10),
    autoscale,
    minNodes: Number.parseInt(minNodes, 10),
    maxNodes: Number.parseInt(maxNodes, 10),
  };
  const counts = validateAddNodegroup({
    ...input,
    nodeCount: Number.isNaN(input.nodeCount) ? -1 : input.nodeCount,
    minNodes: Number.isNaN(input.minNodes) ? -1 : input.minNodes,
    maxNodes: Number.isNaN(input.maxNodes) ? -1 : input.maxNodes,
  });
  // `parseInt` reads `3abc` as 3 and `1.5` as 1, so the shared whole-number
  // rule judges the raw strings first and its message wins over the bound.
  const shape = {
    nodeCount: integerError(nodeCount, "Node count"),
    minNodes: autoscale ? integerError(minNodes, "Minimum nodes") : undefined,
    maxNodes: autoscale ? integerError(maxNodes, "Maximum nodes") : undefined,
  };
  const v = {
    ...counts,
    nodeCount: shape.nodeCount ?? counts.nodeCount,
    minNodes: shape.minNodes ?? counts.minNodes,
    maxNodes: shape.maxNodes ?? counts.maxNodes,
    ok: counts.ok && !shape.nodeCount && !shape.minNodes && !shape.maxNodes,
  };

  const submit = () => {
    onSubmit({
      name: name.trim(),
      // The NAME, never the picker's UUID — see `k8sFlavorName`.
      flavor: flavorId ? k8sFlavorName(options, flavorId) : undefined,
      nodeCount: input.nodeCount,
      autoscale,
      minNodes: autoscale ? input.minNodes : undefined,
      maxNodes: autoscale ? input.maxNodes : undefined,
    });
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType={NG_TYPE}
      size="standard"
      groups={[
        {
          fields: [
            {
              id: `${fid}-name`,
              label: "Name",
              required: true,
              error: v.name,
              control: (
                <Input
                  id={`${fid}-name`}
                  value={name}
                  placeholder="gpu-pool"
                  aria-invalid={v.name != null || undefined}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              id: options.length === 0 ? undefined : `${fid}-flavor`,
              label: "Worker flavor",
              error: v.flavor,
              control:
                options.length === 0 ? (
                  <PickerState state="empty" />
                ) : (
                  <Select
                    id={`${fid}-flavor`}
                    value={flavorId}
                    aria-invalid={v.flavor != null || undefined}
                    onChange={(e) => setFlavorId(e.target.value)}
                  >
                    {options.map((f) => <option key={f.id} value={f.id}>{flavorLabel(f)}</option>)}
                  </Select>
                ),
            },
            {
              id: `${fid}-count`,
              label: "Desired node count",
              required: true,
              error: v.nodeCount,
              control: (
                <Input
                  id={`${fid}-count`}
                  numeric
                  value={nodeCount}
                  aria-invalid={v.nodeCount != null || undefined}
                  onChange={(e) => setNodeCount(e.target.value)}
                />
              ),
            },
            {
              label: "Autoscaling",
              control: (
                <Switch
                  checked={autoscale}
                  onChange={setAutoscale}
                  label="Autoscale this node group"
                  aria-label="Autoscale this node group"
                />
              ),
            },
          ],
        },
        {
          hidden: !autoscale,
          fields: [
            {
              id: `${fid}-min`,
              label: "Minimum nodes",
              error: v.minNodes,
              control: (
                <Input
                  id={`${fid}-min`}
                  numeric
                  value={minNodes}
                  aria-invalid={v.minNodes != null || undefined}
                  onChange={(e) => setMinNodes(e.target.value)}
                />
              ),
            },
            {
              id: `${fid}-max`,
              label: "Maximum nodes",
              error: v.maxNodes,
              control: (
                <Input
                  id={`${fid}-max`}
                  numeric
                  value={maxNodes}
                  aria-invalid={v.maxNodes != null || undefined}
                  onChange={(e) => setMaxNodes(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      submit={{ disabled: !v.ok }}
      onSubmit={submit}
    />
  );
}
