"use client";

/**
 * K8sCreateClient.tsx — Managed Kubernetes (Magnum, CAPI Helm driver) cluster create screen.
 *
 * A COMPOSABLE full-page create on the shared `CreateShell` (accordion sections + sticky
 * vertical Stepper rail + sticky footer with a live cluster-footprint readout). Six sections —
 * Cluster · Control plane · Workers · Networking · Storage · Summary — assemble a SINGLE
 * `POST {magnum}/clusters` (see k8s-create-body.ts).
 *
 * Deliberately not offered: a Cluster Description textarea (no Magnum API home), a Default
 * StorageClass "Volume type" select (conf-only in the driver) and `csiExpand` (never
 * rendered). The LB-provider select is always shown and the Advanced storage disclosure is
 * always present.
 *
 * On submit: build K8sCreateInput and call `useClusterCreateLauncher` — which fires a detached
 * tracked op (POST → poll) and navigates to /k8s. Field and section `error` props both come
 * from `validateK8sCreate` and are the SAME string; the section ones drive
 * `ctaDisabled`/`ctaReason` inside CreateShell. This file is the thin renderer.
 */

import { useEffect, useId, useMemo, useState } from "react";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Tag } from "@/components/ui/tag";
import { Glyph, PlusIcon } from "@/components/icons";
import { CreateShell, type CreateSection } from "@/components/patterns/CreateShell";
import { CreateFootprint, countMetric, gaugeMetric } from "@/components/patterns/CreateFootprint";
import { FormField } from "@/components/patterns/FormField";
import { useCreateScrollSpy } from "@/hooks/use-create-scroll-spy";
import { formatCount } from "@/lib/format";

import { PickerSurface } from "./PickerSurface";
import type { PickerState } from "./create-stubs";
import { pickerStateOf, Note, LabeledSelect } from "./k8s-create-fields";
import styles from "./servers-create.module.css";

import { templateKubeVersion } from "@/lib/openstack/magnum";
import {
  useClusterTemplatePicker,
  useK8sNetworkPicker,
} from "@/hooks/use-k8s-pickers";
import { useFlavorList } from "@/hooks/use-flavors";
import {
  eligibleK8sFlavors,
  k8sFlavorName,
  resolveK8sFlavorId,
} from "@/app/[type]/new/_lib/k8s-flavors";
import { useKeypairList } from "@/hooks/use-keypairs";
import { useVolumeTypesPicker, useStorageCapacity } from "@/hooks/use-volume-pickers";
import { useClusterCreateLauncher } from "@/hooks/use-create-k8s";
import { isValidCidr } from "@/lib/validation/field-rules";
import {
  validateK8sCreate,
  CLUSTER_NAME_HINT,
} from "@/app/[type]/new/_lib/k8s-create-validate";
import type { K8sCreateInput } from "@/app/[type]/new/_lib/k8s-create-body";

/** Section ids, in page order. */
const GROUP_ORDER = ["cluster", "controlplane", "workers", "networking", "storage", "summary"] as const;
type GroupId = (typeof GROUP_ORDER)[number];

/* -------------------------------- component ------------------------------- */

export function K8sCreateClient() {
  const [open, setOpen] = useState<Record<string, boolean>>({
    cluster: true,
    controlplane: true,
    workers: true,
    networking: true,
    storage: true,
    summary: true,
  });
  const [advOpen, setAdvOpen] = useState(false);
  const subnetCidrId = useId();
  const nameFieldId = useId();
  const keypairFieldId = useId();
  const nodeCountFieldId = useId();
  const minNodesFieldId = useId();
  const maxNodesFieldId = useId();
  const bootSizeFieldId = useId();
  const etcdSizeFieldId = useId();
  const csiReclaimFieldId = useId();
  const csiFstypeFieldId = useId();
  // Global EMPTINESS reveal: "… is required" / "Select a …" waits for the
  // first blocked submit, so a pristine form shows nothing. Every other rule —
  // format, range, whole-number, character — marks its field the moment it is
  // typed, because a refused input must never leave a live CTA to swallow the
  // click (`docs/UI-CONVENTIONS.md`, "Field validation"). The split lives in
  // `validateK8sCreate`, which takes this flag.
  const [touched, setTouched] = useState(false);

  // ── data lookups ──────────────────────────────────────────────────────────
  const templatePicker = useClusterTemplatePicker();
  const flavorList = useFlavorList();
  const keypairList = useKeypairList();
  const netPicker = useK8sNetworkPicker();
  const volTypes = useVolumeTypesPicker();
  const storageCapacity = useStorageCapacity();
  const launchCreate = useClusterCreateLauncher();
  // Cinder ships a volume type literally named `__DEFAULT__`. Rendering it verbatim would put
  // a raw API token in a user-facing select (`docs/UI-CONVENTIONS.md`, "Copy, casing and
  // terminology") and in the create payload — and it would be redundant, since the "Default"
  // option already means "let the driver choose". Dropped by name, not by `is_default`: an
  // operator may mark a real, well-named type as the default and that one must still be
  // listed. The SAME filtered list backs both the select's options and its auto-default seed
  // below, so the two can never disagree (a seed picked from the unfiltered list could resolve
  // to __DEFAULT__, a value with no matching <option>).
  const listedVolTypes = useMemo(
    () => volTypes.types.filter((t) => t.name !== "__DEFAULT__"),
    [volTypes.types],
  );

  // ── cluster state ─────────────────────────────────────────────────────────
  const [name, setName] = useState("");
  const [version, setVersion] = useState(""); // selected cluster-template uuid
  const [keypair, setKeypair] = useState("");
  const [keypairTouched, setKeypairTouched] = useState(false);

  // ── control-plane state ───────────────────────────────────────────────────
  const [masterCount, setMasterCount] = useState<1 | 3>(1);
  const [masterFlavor, setMasterFlavor] = useState(""); // flavor id
  const [masterFlavorTouched, setMasterFlavorTouched] = useState(false);

  // ── workers state ─────────────────────────────────────────────────────────
  const [workerFlavor, setWorkerFlavor] = useState(""); // flavor id
  const [workerFlavorTouched, setWorkerFlavorTouched] = useState(false);
  const [nodeCount, setNodeCount] = useState("3");
  const [autoscale, setAutoscale] = useState(false);
  const [minNodes, setMinNodes] = useState("3");
  const [maxNodes, setMaxNodes] = useState("6");
  const [autoheal, setAutoheal] = useState(true);

  // ── networking state ──────────────────────────────────────────────────────
  const [netMode, setNetMode] = useState<"auto" | "existing">("auto");
  const [subnetCidr, setSubnetCidr] = useState("10.0.0.0/24");
  const [networkId, setNetworkId] = useState("");
  const [subnetId, setSubnetId] = useState("");
  const [extraNetwork, setExtraNetwork] = useState(""); // network name (extra_network_name)
  const [octavia, setOctavia] = useState("amphora");
  const [cidrs, setCidrs] = useState<string[]>([]);
  const [newCidr, setNewCidr] = useState("");

  // ── storage state ─────────────────────────────────────────────────────────
  const [bootSize, setBootSize] = useState("30");
  const [bootSizeTouched, setBootSizeTouched] = useState(false);
  const [bootType, setBootType] = useState("");
  const [bootTypeTouched, setBootTypeTouched] = useState(false);
  const [etcdDedicated, setEtcdDedicated] = useState(false);
  const [etcdSize, setEtcdSize] = useState("20");
  const [etcdType, setEtcdType] = useState("");
  const [csiReclaim, setCsiReclaim] = useState<"Delete" | "Retain">("Delete");
  const [csiFstype, setCsiFstype] = useState<"ext4" | "xfs">("ext4");

  // ── derived lookups ───────────────────────────────────────────────────────
  const templates = templatePicker.templates;
  const template = useMemo(
    () => templates.find((t) => t.uuid === version) ?? templates[0],
    [templates, version],
  );

  // Only flavors Magnum will accept for a Kubernetes node are offered — a sub-2-vCPU one is
  // rejected in pre-flight and the cluster never builds (`k8s-flavors.ts`), so offering it
  // would make a guaranteed failure a possible default.
  const flavorRows = eligibleK8sFlavors(flavorList.rows);
  const flavorState = pickerStateOf(flavorList.isLoading, flavorList.isError, flavorRows.length);
  // Resolve the picker selection by id OR name against the ELIGIBLE rows: the
  // picker's own value is a flavor id, but a cluster template stores its default
  // flavor by NAME (the CAPI/Helm driver resolves flavors by name), so
  // template-init must match on name too — and a template default that is
  // itself ineligible must fall through to a flavor the select actually renders,
  // never sit in state with no matching option.
  const masterFlavorSel = resolveK8sFlavorId(flavorRows, masterFlavor);
  const workerFlavorSel = resolveK8sFlavorId(flavorRows, workerFlavor);
  const mf = flavorRows.find((f) => f.id === masterFlavorSel);
  const wf = flavorRows.find((f) => f.id === workerFlavorSel);
  const masterFlavorName = k8sFlavorName(flavorRows, masterFlavorSel);
  const workerFlavorName = k8sFlavorName(flavorRows, workerFlavorSel);

  const keypairNames = keypairList.rows.map((r) => r.name);
  const keypairState = pickerStateOf(keypairList.isLoading, keypairList.isError, keypairNames.length);
  const keypairSel = keypairNames.includes(keypair) ? keypair : (keypairNames[0] ?? "");

  const allNets = netPicker.networks;
  // Existing-network mode offers ONLY subnets that reach an external gateway,
  // and therefore only networks holding at least one such subnet. A cluster on
  // an isolated subnet cannot finish: Neutron refuses the kube-apiserver VIP's
  // floating IP with ExternalGatewayForFloatingIPNotFound and CAPI retries it
  // forever. `subnetsByNetwork` (unfiltered) still backs the Extra network
  // select, which carries no such requirement.
  const netsWithSubnets = allNets.filter(
    (n) => (netPicker.routedSubnetsByNetwork[n.id]?.length ?? 0) > 0,
  );
  // Memoized so the sync effect below depends on a STABLE list — see the same
  // note in `VolumesCreateClient`.
  const subnetOpts = useMemo(
    () => (networkId ? (netPicker.routedSubnetsByNetwork[networkId] ?? []) : []),
    [netPicker.routedSubnetsByNetwork, networkId],
  );
  // A loaded, non-erroring picker that still has no routed network is the
  // blocked case: the project has networks, but none of them can reach out.
  const noRoutedNetwork = netPicker.state === "ready" && netsWithSubnets.length === 0;
  // Loading is pushed DOWN onto the two selects; empty and error stay on the group, which is
  // where their single message and its "Go to Routers" action belong. Wrapping the whole group
  // in the loading branch would take the "Network" and "Subnet" labels with it and replace a
  // 2-up row of half-width selects with a full-width stack of bars — a different layout, for
  // the length of the wait.
  const netGroupState: PickerState = noRoutedNetwork
    ? "empty"
    : netPicker.state === "loading"
      ? "ready"
      : netPicker.state;
  const netFieldState: PickerState = netPicker.state === "loading" ? "loading" : "ready";

  const flavorLabel = (id: string) => {
    const f = flavorRows.find((r) => r.id === id);
    if (!f) return id;
    return `${f.name}  ·  ${f.vcpus} vCPU · ${Math.round(f.ram / 1024)} GB`;
  };

  // ── seed selections from the picker data once it arrives ──────────────────
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- newest template preselected once the list loads
    if (templates.length > 0 && !templates.some((t) => t.uuid === version)) setVersion(templates[0].uuid);
  }, [templates, version]);

  // Re-default flavors / boot size / key pair from the selected template — but
  // only fields the user hasn't touched.
  const templateId = template?.uuid;
  useEffect(() => {
    if (!template) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- template-driven defaults for untouched fields
    if (!masterFlavorTouched && template.master_flavor_id) setMasterFlavor(template.master_flavor_id);
    if (!workerFlavorTouched && template.flavor_id) setWorkerFlavor(template.flavor_id);
    if (!bootSizeTouched && template.labels?.boot_volume_size) setBootSize(template.labels.boot_volume_size);
    if (!keypairTouched && template.keypair_id) setKeypair(template.keypair_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when the selected template changes
  }, [templateId]);

  // Auto-select the first key pair if the template carries none and the user
  // hasn't chosen one (avoids a nameless required select once keys load).
  //
  // The same idiom DatabasesCreateClient's datastore/AZ seeding uses: fills a still-empty
  // field once async data (the key pair list) arrives, guarded by `keypairTouched` so it never
  // overwrites an operator choice. It is neither "reset on open" (no dialog) nor "correct an
  // out-of-range choice" (an empty selection was never a choice to correct). Kept as an effect
  // — a key-remount would need something to key on besides the async list itself, and would
  // also throw away `keypairTouched`, reseeding after every remount.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default to the first live key pair
    if (!keypairTouched && keypair === "" && keypairNames.length > 0) setKeypair(keypairNames[0]);
  }, [keypair, keypairTouched, keypairNames]);

  // Default Storage → Boot volume type to the safe 'General' type once volume types load (an
  // operator-set is_default can be a high-performance tier, so name wins) rather than leaving
  // the field on the unset "Default" option. Falls back to is_default, then the first entry, so
  // a cloud without a General type still gets an explicit pick — always from `listedVolTypes`,
  // the SAME __DEFAULT__-filtered list the select's own options are built from, so the seed can
  // never resolve to a value with no matching <option>. Gated on bootTypeTouched, not on
  // `bootType === ""` alone: the empty value is itself the real "Default" option (let the
  // driver choose, per `k8s-create-body.ts`, which omits the label entirely when bootType is
  // ""), so only an untouched field should be auto-defaulted, never a deliberate return to
  // "Default".
  useEffect(() => {
    if (!bootTypeTouched && bootType === "" && listedVolTypes.length > 0) {
      const general = listedVolTypes.find((t) => /^general$/i.test(t.name));
      const fallback = listedVolTypes.find((t) => t.isDefault) ?? listedVolTypes[0];
      setBootType((general ?? fallback).name);
    }
  }, [bootType, bootTypeTouched, listedVolTypes]);

  // Seed the existing-network selections from the picker.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default to the first network that has a subnet
    if (netMode === "existing" && netsWithSubnets.length > 0 && !netsWithSubnets.some((n) => n.id === networkId)) setNetworkId(netsWithSubnets[0].id);
  }, [netMode, netsWithSubnets, networkId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keep the subnet valid within its network
    if (subnetOpts.length > 0 && !subnetOpts.some((s) => s.id === subnetId)) setSubnetId(subnetOpts[0].id);
  }, [subnetOpts, subnetId]);

  // ── CIDR chip list (allowed API source ranges) ────────────────────────────
  const addCidr = () => {
    const t = newCidr.trim();
    if (!t) return;
    setCidrs((prev) => [...prev, t]);
    setNewCidr("");
  };
  const removeCidr = (i: number) => setCidrs((prev) => prev.filter((_, j) => j !== i));

  // ── validation ────────────────────────────────────────────────────────────
  const validation = useMemo(
    () =>
      // The RAW field text goes to the validator. Rounding in the client
      // (`parseInt(x, 10) || 0`) would turn `1.5` into 1 before the validator, and then
      // Magnum, saw it, and the cluster would come out a different shape from the one that was
      // typed. Only `buildInput` converts, and only once `validation.ok` has passed.
      validateK8sCreate({
        name,
        templateId: version,
        masterCount,
        nodeCount,
        autoscale,
        minNodes,
        maxNodes,
        cidrs,
        netMode,
        networkId,
        subnetId,
        subnetCidr,
        octaviaProvider: octavia,
        bootSize,
        etcdDedicated,
        etcdSize,
        touched,
      }),
    [name, version, masterCount, nodeCount, autoscale, minNodes, maxNodes, cidrs, netMode, networkId, subnetId, subnetCidr, octavia, bootSize, etcdDedicated, etcdSize, touched],
  );

  // Independent scroll-spy instance for the Summary "Edit" links (CreateShell
  // drives its own rail internally; both read the same #grp-<id> ids).
  const { goTo: scrollGoTo } = useCreateScrollSpy([...GROUP_ORDER]);
  const goTo = (id: GroupId) => {
    setOpen((o) => (o[id] ? o : { ...o, [id]: true }));
    scrollGoTo(id);
  };

  const buildInput = (): K8sCreateInput | null => {
    if (!template) return null;
    return {
      name,
      template,
      masterCount,
      nodeCount: parseInt(nodeCount, 10) || 0,
      // Submit the flavor NAME, not the UUID: under the CAPI/Helm Magnum driver
      // the value is forwarded verbatim to CAPO's machineFlavor, which resolves
      // flavors BY NAME — a UUID never matches ("no flavors were found") and the
      // control-plane instance is never created. The picker keeps the id as its
      // value/dedup key; only the submitted body carries the name.
      masterFlavor: masterFlavorName,
      workerFlavor: workerFlavorName,
      keypair: keypairSel,
      autoscale,
      minNodes: parseInt(minNodes, 10) || 0,
      maxNodes: parseInt(maxNodes, 10) || 0,
      autoheal,
      cidrs,
      netMode,
      networkId,
      subnetId,
      subnetCidr,
      extraNetwork,
      octaviaProvider: octavia,
      bootSize: parseInt(bootSize, 10) || 0,
      bootType,
      etcdDedicated,
      etcdSize: parseInt(etcdSize, 10) || 0,
      etcdType,
      csiReclaim,
      csiFstype,
    };
  };

  const launch = () => {
    const input = buildInput();
    if (!validation.ok || !input) {
      setTouched(true);
      return;
    }
    launchCreate(input);
  };

  // The reveal gate lives INSIDE the validator (it takes `touched`), so a section error is
  // already the gated string — and it is the same string, verbatim, as the inline message on
  // the field it came from.
  const err = (id: GroupId): string | undefined =>
    ({
      cluster: validation.cluster,
      controlplane: validation.controlplane,
      workers: validation.workers,
      networking: validation.networking,
      storage: validation.storage,
      summary: undefined,
    })[id];

  /** Inline message for one field — already reveal-gated by the validator. */
  const fieldErr = (key: keyof typeof validation.shown) => validation.shown[key];

  const ha = masterCount === 3;

  /* ------------------------------ Cluster ---------------------------------- */
  const clusterBody = (
    <div className={styles.stack20}>
      <div className={styles.grid12}>
        <div className={styles.col6}>
          {/* The message belongs ON the field, not only in the footer aggregate: with one
              open field the aggregate IS this sentence, printed where the operator is not
              looking. It covers every refusal, not only the EMPTY case, so a 260-character
              or `Bad_Name` value is marked on the field itself. `aria-invalid` is
              deliberately NOT set here — FormField derives it from `error`, and passing it
              explicitly (even as `false`) suppresses that wiring. The rule itself is stated
              under the input it governs. */}
          <FormField
            legacyCreateSpacing
            label="Cluster name"
            htmlFor={nameFieldId}
            required
            hint={CLUSTER_NAME_HINT}
            error={fieldErr("name")}
          >
            <Input
              id={nameFieldId}
              value={name}
              placeholder="k8s-prod-eu"
              onChange={(e) => setName(e.target.value)}
            />
          </FormField>
        </div>
        <div className={styles.col6}>
          <LabeledSelect
            label="Kubernetes version"
            value={version}
            onChange={setVersion}
            required
            pickerState={templatePicker.state}
            onRetry={templatePicker.refetch}
            ariaLabel="Kubernetes version"
            error={fieldErr("templateId")}
          >
            {templates.map((t) => (
              <option key={t.uuid} value={t.uuid}>
                {`Kubernetes ${templateKubeVersion(t)}`}
              </option>
            ))}
          </LabeledSelect>
        </div>
      </div>
      <FormField legacyCreateSpacing label="SSH key pair" htmlFor={keypairFieldId} required>
        <PickerSurface state={keypairState} onRetry={keypairList.refetch}>
          <Select
            id={keypairFieldId}
            value={keypairSel}
            onChange={(e) => {
              setKeypair(e.target.value);
              setKeypairTouched(true);
            }}
          >
            {keypairNames.map((o) => (<option key={o} value={o}>{o}</option>))}
          </Select>
        </PickerSurface>
      </FormField>
    </div>
  );

  /* --------------------------- Control plane ------------------------------- */
  const controlBody = (
    <div className={styles.stack20}>
      <div className={styles.grid12}>
        <div className={styles.col6}>
          <LabeledSelect
            label="Control plane flavor"
            value={masterFlavorSel}
            onChange={(v) => {
              setMasterFlavor(v);
              setMasterFlavorTouched(true);
            }}
            required
            pickerState={flavorState}
            onRetry={flavorList.refetch}
            ariaLabel="Control plane flavor"
          >
            {flavorRows.map((f) => (
              <option key={f.id} value={f.id}>
                {flavorLabel(f.id)}
              </option>
            ))}
          </LabeledSelect>
        </div>
        <div className={styles.col6}>
          <FormField legacyCreateSpacing label="Control plane size" required>
            <div style={{ display: "inline-flex" }}>
              <SegmentedControl
                value={String(masterCount)}
                onChange={(v) => setMasterCount(v === "3" ? 3 : 1)}
                aria-label="Control plane size"
                options={[
                  { value: "1", label: "1 node" },
                  { value: "3", label: "3 nodes" },
                ]}
              />
            </div>
          </FormField>
        </div>
      </div>
      {ha ? (
        <Note tone="info">
          <strong style={{ fontWeight: 600 }}>Highly available.</strong> Three control-plane nodes tolerate the loss of
          one node with no API downtime.
        </Note>
      ) : (
        <Note tone="warn">
          <strong style={{ fontWeight: 600 }}>Single control plane, not highly available.</strong> The API becomes
          unavailable if this node fails. Choose 3 nodes for production.
        </Note>
      )}
    </div>
  );

  /* ------------------------------ Workers ---------------------------------- */
  const workersBody = (
    <div className={styles.stack20}>
      <div className={styles.grid12}>
        <div className={styles.col6}>
          <LabeledSelect
            label="Worker flavor"
            value={workerFlavorSel}
            onChange={(v) => {
              setWorkerFlavor(v);
              setWorkerFlavorTouched(true);
            }}
            required
            pickerState={flavorState}
            onRetry={flavorList.refetch}
            ariaLabel="Worker flavor"
          >
            {flavorRows.map((f) => (
              <option key={f.id} value={f.id}>
                {flavorLabel(f.id)}
              </option>
            ))}
          </LabeledSelect>
        </div>
        <div className={styles.col6}>
          {/* The rule enforces a floor and a ceiling, and `error` drives both the message
              and `aria-invalid` on the input. Every count and size on this screen is
              `numeric` (text + inputMode), not `type="number"`: the native number input
              drops `abc` before React sees it, so the rule would only ever see blank. */}
          <FormField
            legacyCreateSpacing
            label={autoscale ? "Desired count" : "Worker count"}
            htmlFor={nodeCountFieldId}
            required
            error={fieldErr("nodeCount")}
          >
            <Input id={nodeCountFieldId} value={nodeCount} numeric onChange={(e) => setNodeCount(e.target.value)} />
          </FormField>
        </div>
      </div>
      <div className={styles.divTop}>
        <Switch
          checked={autoscale}
          label="Autoscaling"
          hint="Adds or removes worker nodes automatically when workloads need more or less capacity, staying within the Min–Max range."
          onChange={() => setAutoscale((v) => !v)}
        />
        {autoscale ? (
          <div className={styles.grid12} style={{ marginTop: 16 }}>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Minimum nodes" htmlFor={minNodesFieldId} error={fieldErr("minNodes")}>
                <Input id={minNodesFieldId} value={minNodes} numeric onChange={(e) => setMinNodes(e.target.value)} />
              </FormField>
            </div>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Maximum nodes" htmlFor={maxNodesFieldId} error={fieldErr("maxNodes")}>
                <Input id={maxNodesFieldId} value={maxNodes} numeric onChange={(e) => setMaxNodes(e.target.value)} />
              </FormField>
            </div>
          </div>
        ) : null}
      </div>
      <div className={styles.divTop}>
        <Switch
          checked={autoheal}
          label="Auto-healing"
          hint="Monitors node health and automatically replaces nodes that stop responding."
          onChange={() => setAutoheal((v) => !v)}
        />
      </div>
    </div>
  );

  /* ----------------------------- Networking -------------------------------- */
  const cidrChips = cidrs.length ? (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
      {cidrs.map((c, i) => {
        const bad = !isValidCidr(c, "4");
        return (
          <Tag
            key={i}
            onRemove={() => removeCidr(i)}
            removeLabel={`Remove ${c}`}
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "var(--fs-cell-meta)",
              borderColor: bad ? "var(--color-danger)" : undefined,
              color: bad ? "var(--color-danger-fg)" : undefined,
            }}
          >
            {c}
          </Tag>
        );
      })}
    </div>
  ) : null;

  // The API endpoint is always public. The management CAPI cluster reaches a workload
  // cluster's API only over that address (upstream source; not observed), so disabling the
  // floating IP is not offered. Access is narrowed by source range instead.
  const apiAccessBlock = (
    <div className={styles.divTop}>
      {/* No `htmlFor`: the field is a chip row plus an add-control, not one
          control, so it keeps the aria-label-only treatment FormField reserves
          for that case. The hint reads as copy under the field. */}
      <FormField
        legacyCreateSpacing
        label="Allowed API source ranges"
        hint="The Kubernetes API is always reachable over a public address. Restrict who can reach it by listing source ranges here, in IPv4 CIDR form such as 10.0.0.0/8."
      >
        <div>
          {cidrChips}
          <div style={{ display: "flex", gap: 8 }}>
            <div style={{ flex: 1 }}>
              <Input
                value={newCidr}
                placeholder="10.0.0.0/8"
                aria-label="Add an allowed source range"
                onChange={(e) => setNewCidr(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCidr();
                  }
                }}
                mono
              />
            </div>
            <Button
              variant="outline"
              iconLeft={<PlusIcon size={15} strokeWidth={1.8} />}
              disabled={!newCidr.trim()}
              onClick={addCidr}
            >
              Add
            </Button>
          </div>
        </div>
      </FormField>
      {cidrs.length ? null : (
        <div style={{ marginTop: 12 }}>
          <Note tone="warn">
            <strong style={{ fontWeight: 600 }}>Unrestricted.</strong> With no source ranges, the API server accepts
            connections from any address.
          </Note>
        </div>
      )}
    </div>
  );

  const networkingBody = (
    <div className={styles.stack20}>
      <FormField legacyCreateSpacing label="Cluster network" required>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "inline-flex", alignSelf: "flex-start" }}>
            <SegmentedControl
              value={netMode}
              onChange={(v) => setNetMode(v as "auto" | "existing")}
              aria-label="Cluster network"
              options={[
                { value: "auto", label: "Create a new network" },
                { value: "existing", label: "Use an existing network" },
              ]}
            />
          </div>
          {netMode === "auto" ? (
            <div style={{ maxWidth: "calc(50% - 0.625rem)" }}>
              {/* `error` drives both the message link (`aria-describedby`) and
                  `aria-invalid`, so the rule reaches assistive technology. */}
              <FormField
                legacyCreateSpacing
                label="Node subnet CIDR"
                htmlFor={subnetCidrId}
                required
                error={fieldErr("subnetCidr")}
              >
                <Input
                  id={subnetCidrId}
                  value={subnetCidr}
                  placeholder="10.0.0.0/24"
                  onChange={(e) => setSubnetCidr(e.target.value)}
                  mono
                />
              </FormField>
            </div>
          ) : (
            <PickerSurface
              state={netGroupState}
              onRetry={netPicker.refetch}
              emptyMessage={
                noRoutedNetwork
                  ? "No network reaches the internet. A cluster’s network must be attached to a router with an external gateway."
                  : "No networks are available. Create a network and subnet first, or create a new network above."
              }
              emptyAction={
                noRoutedNetwork ? (
                  <Link href="/routers">
                    <Button variant="secondary" size="sm">
                      Go to Routers
                    </Button>
                  </Link>
                ) : undefined
              }
            >
              <div className={styles.grid12}>
                <div className={styles.col6}>
                  <LabeledSelect
                    label="Network"
                    value={networkId}
                    onChange={setNetworkId}
                    required
                    ariaLabel="Network"
                    pickerState={netFieldState}
                  >
                    {netsWithSubnets.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                      </option>
                    ))}
                  </LabeledSelect>
                </div>
                <div className={styles.col6}>
                  <LabeledSelect
                    label="Subnet"
                    value={subnetId}
                    onChange={setSubnetId}
                    required
                    ariaLabel="Subnet"
                    pickerState={netFieldState}
                  >
                    {subnetOpts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </LabeledSelect>
                </div>
              </div>
            </PickerSurface>
          )}
        </div>
      </FormField>
      <div className={styles.grid12}>
        <div className={styles.col6}>
          <LabeledSelect label="Extra network" value={extraNetwork} onChange={setExtraNetwork} ariaLabel="Extra network">
            <option value="">None</option>
            {allNets.map((n) => (
              <option key={n.id} value={n.name}>
                {n.name}
              </option>
            ))}
          </LabeledSelect>
        </div>
        <div className={styles.col6}>
          <LabeledSelect label="Load balancer provider" value={octavia} onChange={setOctavia} ariaLabel="Load balancer provider">
            <option value="amphora">Amphora — full L4/L7 load balancing</option>
            <option value="ovn">OVN — lightweight L4, faster to provision</option>
          </LabeledSelect>
        </div>
      </div>
      {apiAccessBlock}
    </div>
  );

  /* ------------------------------ Storage ---------------------------------- */
  // The name Cinder supplies is rendered VERBATIM — never re-cased, never rewritten — and
  // ` (default)` is appended as a STATE marker bound to `is_default`, the same contract
  // `volumes-create` follows and every screen that offers a volume type shares. Display only:
  // the option's `value`, and therefore `bootType`, the Storage subtitle, the Summary row and
  // the create payload, all stay the raw name.
  const bootTypeOptions = (
    <>
      <option value="">Default</option>
      {listedVolTypes.map((t) => (
        <option key={t.id} value={t.name}>
          {t.name}{t.isDefault ? " (default)" : ""}
        </option>
      ))}
    </>
  );

  const storageAdvanced = (
    <div style={{ marginTop: 4, borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: "var(--border-subtle)", paddingTop: 16 }}>
      <button
        type="button"
        onClick={() => setAdvOpen((v) => !v)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 7,
          background: "none",
          border: "none",
          padding: 0,
          cursor: "pointer",
          color: "var(--text-heading)",
          fontFamily: "var(--font-heading)",
          fontWeight: 600,
          fontSize: 13,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            color: "var(--text-muted)",
            transform: advOpen ? "none" : "rotate(-90deg)",
            transition: "transform var(--dur-base) var(--ease-standard)",
          }}
        >
          <Glyph name="chevronDown" size={14} strokeWidth={2} />
        </span>
        Advanced storage
      </button>
      {advOpen ? (
        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 16 }}>
          <div>
            <Switch
              checked={etcdDedicated}
              label="Dedicated etcd volume"
              hint="Place etcd on its own Cinder volume, isolated from the root disk."
              onChange={() => setEtcdDedicated((v) => !v)}
            />
            {etcdDedicated ? (
              <div className={styles.grid12} style={{ marginTop: 16 }}>
                <div className={styles.col6}>
                  <FormField legacyCreateSpacing label="etcd volume size (GB)" htmlFor={etcdSizeFieldId} error={fieldErr("etcdSize")}>
                    <Input id={etcdSizeFieldId} value={etcdSize} numeric onChange={(e) => setEtcdSize(e.target.value)} />
                  </FormField>
                </div>
                <div className={styles.col6}>
                  <LabeledSelect label="etcd volume type" value={etcdType} onChange={setEtcdType} ariaLabel="etcd volume type">
                    {bootTypeOptions}
                  </LabeledSelect>
                </div>
              </div>
            ) : null}
          </div>
          <div style={{ borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: "var(--border-subtle)", paddingTop: 16 }}>
            <div
              style={{
                marginBottom: 14,
                fontFamily: "var(--font-heading)",
                fontWeight: 600,
                fontSize: 13,
                color: "var(--text-heading)",
              }}
            >
              Default volume settings
            </div>
            <div className={styles.grid12}>
              <div className={styles.col6}>
                <FormField legacyCreateSpacing label="Reclaim policy" htmlFor={csiReclaimFieldId}>
                  <Select id={csiReclaimFieldId} value={csiReclaim} onChange={(e) => setCsiReclaim(e.target.value as "Delete" | "Retain")}>
                    {["Delete", "Retain"].map((o) => (<option key={o} value={o}>{o}</option>))}
                  </Select>
                </FormField>
              </div>
              <div className={styles.col6}>
                <FormField legacyCreateSpacing label="Filesystem" htmlFor={csiFstypeFieldId}>
                  <Select id={csiFstypeFieldId} value={csiFstype} onChange={(e) => setCsiFstype(e.target.value as "ext4" | "xfs")}>
                    {["ext4", "xfs"].map((o) => (<option key={o} value={o}>{o}</option>))}
                  </Select>
                </FormField>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  /* ---------------------- the capacity advisory ---------------------------- *
   * `boot_volume_size` is a Magnum LABEL — untyped, and validated by neither
   * the API nor the capi-helm driver — and Cinder documents no maximum volume
   * size. There is therefore no ceiling to add to `sizeRule`; `{min: 1,
   * integer: true}` is already the complete DOCUMENTED constraint, and
   * inventing a bound here would refuse clusters that a bigger project can
   * build. What is real is the project's own remaining capacity, which the API
   * reports — so this warns with that number and nothing else: `aria-invalid`
   * stays false, the CTA stays enabled, and a user who knows their quota is
   * about to grow can still submit.
   *
   * Every node gets a boot volume, so the count is control plane + workers; on
   * an autoscaling cluster the worker figure is the MAXIMUM, because that is
   * the size the cluster is allowed to reach. A dedicated etcd volume
   * (`etcd_blockdevice_size`) is a control-plane block device — one per master.
   * ------------------------------------------------------------------------ */
  const storageWorkerNodes = Math.max(0, parseInt(autoscale ? maxNodes : nodeCount, 10) || 0);
  const clusterStorageGb =
    (Math.max(0, parseInt(bootSize, 10) || 0) * (masterCount + storageWorkerNodes)) +
    (etcdDedicated ? Math.max(0, parseInt(etcdSize, 10) || 0) * masterCount : 0);
  // `remainingGb` is null whenever there is nothing to compare against — no
  // limit set on the project, or the capacity read has not answered — and the
  // advisory then says nothing at all.
  const overCapacity =
    storageCapacity.remainingGb !== null && clusterStorageGb > storageCapacity.remainingGb;

  const storageBody = (
    <div className={styles.stack20}>
      <div className={styles.grid12}>
        <div className={styles.col6}>
          <FormField
            legacyCreateSpacing
            label="Boot volume size (GB)"
            htmlFor={bootSizeFieldId}
            required
            error={fieldErr("bootSize")}
          >
            <Input
              id={bootSizeFieldId}
              value={bootSize}
              numeric
              onChange={(e) => { setBootSize(e.target.value); setBootSizeTouched(true); }}
            />
          </FormField>
        </div>
        <div className={styles.col6}>
          <LabeledSelect
            label="Boot volume type"
            value={bootType}
            onChange={(v) => { setBootType(v); setBootTypeTouched(true); }}
            required
            ariaLabel="Boot volume type"
          >
            {bootTypeOptions}
          </LabeledSelect>
        </div>
      </div>
      {overCapacity ? (
        <Note tone="warn">
          This cluster needs {formatCount(clusterStorageGb)} GB of storage and only{" "}
          {formatCount(storageCapacity.remainingGb)} GB is available in this project.
        </Note>
      ) : null}
      {storageAdvanced}
    </div>
  );

  /* ------------------------------ Summary ---------------------------------- */
  const versionLabel = template ? `Kubernetes ${templateKubeVersion(template)}` : "—";
  const workersVal = autoscale
    ? `${minNodes}–${maxNodes} × ${workerFlavorName} (autoscaling)`
    : `${nodeCount} × ${workerFlavorName}`;
  const apiVal = `Public API · ${cidrs.length ? cidrs.join(", ") : "unrestricted"}`;
  const netVal = netMode === "auto"
    ? `New network · ${subnetCidr}`
    : `${allNets.find((n) => n.id === networkId)?.name ?? "—"} / ${subnetOpts.find((s) => s.id === subnetId)?.label ?? "—"}`;

  const reviewRow = (label: string, value: string, grp: GroupId, danger?: boolean, noTop?: boolean) => (
    <div className={`${styles.reviewRow} ${noTop ? styles.reviewRowNoTop : ""}`}>
      <span className={styles.reviewKey}>{label}</span>
      <span className={`${styles.reviewVal} ${danger ? styles.reviewValDanger : ""}`}>{value}</span>
      <button type="button" className={styles.editBtn} onClick={() => goTo(grp)}>
        Edit
      </button>
    </div>
  );

  const summaryBody = (
    <div>
      <div>
        {reviewRow("Name", name || "— (unnamed)", "cluster", !!validation.cluster, true)}
        {reviewRow("Version", versionLabel, "cluster")}
        {reviewRow("Key pair", keypairSel || "—", "cluster")}
        {reviewRow(
          "Control plane",
          `${masterCount} ${masterCount === 1 ? "node" : "nodes"} · ${masterFlavorName}${ha ? " · HA" : ""}`,
          "controlplane",
        )}
        {reviewRow("Workers", workersVal, "workers")}
        {reviewRow("Auto-healing", autoheal ? "Enabled" : "Disabled", "workers")}
        {reviewRow("Networking", netVal, "networking")}
        {reviewRow("LB provider", octavia === "ovn" ? "OVN" : "Amphora", "networking")}
        {reviewRow("API endpoint", apiVal, "networking")}
        {reviewRow(
          "Storage",
          `${bootSize} GB${bootType ? ` ${bootType}` : ""}${etcdDedicated ? ` · dedicated etcd ${etcdSize} GB` : ""}`,
          "storage",
        )}
      </div>
    </div>
  );

  /* ------------------------------ sections --------------------------------- */
  const sections: CreateSection[] = [
    {
      id: "cluster",
      label: "Cluster",
      subtitle: `${name || "unnamed"}  ·  ${template ? `v${templateKubeVersion(template)}` : "—"}`,
      railDescription: template ? `v${templateKubeVersion(template)}` : undefined,
      collapsible: true,
      error: err("cluster"),
      body: clusterBody,
    },
    {
      id: "controlplane",
      label: "Control plane",
      subtitle: `${masterCount} ${masterCount === 1 ? "node" : "nodes"}  ·  ${ha ? "HA" : "single"}`,
      railDescription: `${masterCount}${ha ? " · HA" : ""}`,
      collapsible: true,
      error: err("controlplane"),
      body: controlBody,
    },
    {
      id: "workers",
      label: "Workers",
      subtitle: autoscale ? `${workerFlavorName}  ·  ${minNodes}–${maxNodes} nodes` : `${nodeCount} × ${workerFlavorName}`,
      railDescription: `${nodeCount}${autoscale ? " · Auto-scaling" : ""}`,
      collapsible: true,
      error: err("workers"),
      body: workersBody,
    },
    {
      id: "networking",
      label: "Networking",
      subtitle: netMode === "auto" ? `new · ${subnetCidr}` : netVal,
      railDescription: netMode === "auto" ? "new" : allNets.find((n) => n.id === networkId)?.name,
      collapsible: true,
      error: err("networking"),
      body: networkingBody,
    },
    {
      id: "storage",
      label: "Storage",
      subtitle: `${bootSize} GB${bootType ? ` ${bootType}` : ""}${etcdDedicated ? "  ·  dedicated etcd" : ""}`,
      railDescription: `${bootSize} GB`,
      collapsible: true,
      error: err("storage"),
      body: storageBody,
    },
    {
      id: "summary",
      label: "Summary",
      subtitle: "review before create",
      collapsible: true,
      body: summaryBody,
    },
  ];

  /* ----------------------------- footprint --------------------------------- */
  // Control plane + workers, as the cluster will actually land in quota.
  const nc = Math.max(0, parseInt(nodeCount, 10) || 0);
  const totalNodes = masterCount + nc;
  const vcpu = masterCount * (mf?.vcpus ?? 0) + nc * (wf?.vcpus ?? 0);
  const gb = Math.round((masterCount * (mf?.ram ?? 0) + nc * (wf?.ram ?? 0)) / 1024);
  const footprint = (
    <CreateFootprint
      metrics={[countMetric(totalNodes, "node"), gaugeMetric(vcpu, "vCPU"), gaugeMetric(gb, "GB RAM")]}
    />
  );

  return (
    <CreateShell
      backHref="/k8s"
      backLabel="Kubernetes"
      title="Create Kubernetes cluster"
      sections={sections}
      open={open}
      onOpenChange={(id, isOpen) => setOpen((o) => ({ ...o, [id]: isOpen }))}
      footprint={footprint}
      ctaLabel="Create cluster"
      onSubmit={launch}
    />
  );
}
