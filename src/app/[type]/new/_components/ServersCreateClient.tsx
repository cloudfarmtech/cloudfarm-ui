"use client";

/**
 * ServersCreateClient.tsx — Instance (Nova server) create screen.
 *
 * A single-page accordion (General / Source / Networks / Security / Advanced /
 * Summary) on a 12-col grid, a right-side scroll-spy anchor rail, segmented tab
 * toggles for boot source / network attach-mode, a Summary group, and a sticky
 * footer carrying Cancel + the primary CTA.
 *
 * Behaviour:
 *  1. Key pair is SINGLE-select (Nova takes one key_name) with a "No key" option.
 *  2. Floating IP is a stated intent assigned after the instance is ACTIVE.
 *  3. Port attach-mode hides the security-group picker (the port owns its SGs).
 *  4. Batch (min/max count) lands on the reservation-filtered Instances list.
 *
 * There is no full-page provisioning / stepper-progress view. On submit the form
 * fires background tracked op(s) and navigates away immediately (single →
 * /servers; batch → the reservation list); the floating-IP step is a CHAINED
 * second toast. All in-flight feedback — including the kept-instance FIP
 * partial-failure — lives on the global toast. See useServerCreateLauncher.
 *
 * The outer chrome (header, section cards, scroll-spy rail, sticky footer) is the
 * shared `CreateShell` pattern, as on VolumesCreateClient.tsx — this file only
 * supplies the 6 sections' field content and business logic (flavor undersizing
 * math, network classification, port fixed-IP resolution, boot-mode floor
 * validation). The Summary section's "Edit" links keep their own
 * `useCreateScrollSpy` instance (independent of the one `CreateShell` uses
 * internally for its rail) since `CreateShell` doesn't expose its internal
 * `goTo` — both read/write the same `#grp-<id>` DOM ids, so they stay in sync.
 *
 * Validation. Every message is attributed to a FIELD by `validate.ts`, not
 * guessed from its wording, and reaches that field through `FormField`'s `error`
 * prop — which is what generates `aria-invalid`, `aria-describedby` and
 * `role="alert"`. The same string feeds the section, and so `CreateShell`'s CTA
 * reason, so the two renderings cannot drift. Rules are composed from
 * `src/lib/validation/field-rules.ts`; no regex lives on this screen.
 *
 * Two treatments, by what kind of problem it is (`FormError.live`):
 *  - a REFUSED value, and an option list that is loading or failed to load,
 *    mark the field and disable the CTA immediately;
 *  - an unmade required choice, or a two-choice conflict, is revealed by the
 *    first blocked submit — the click-to-reveal sequence `CreateShell` is built
 *    around and all three create clients share.
 *
 * Each section card carries ITS OWN first message. `CreateShell` reads that as
 * the footer's `ctaReason` when exactly one section is errored, and shows
 * "N fields need attention" when more than one is.
 */

import { useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOptionGroup } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectableCard } from "@/components/ui/selectable-card";
import { TagList } from "@/components/ui/tag";
import { TagField } from "@/components/ui/tag-field";
import { Textarea } from "@/components/ui/textarea";
import { TransferList } from "@/components/ui/transfer-list";
import { CreateShell, type CreateSection } from "@/components/patterns/CreateShell";
import { CreateFootprint, countMetric, gaugeMetric } from "@/components/patterns/CreateFootprint";
import { FormField } from "@/components/patterns/FormField";
import { KeyValueSection } from "@/components/patterns/KeyValueSection";
import { useCreateScrollSpy } from "@/hooks/use-create-scroll-spy";

import { PickerSurface } from "./PickerSurface";
import { mbToGb, qState, CheckRow, DestructiveRow, ReviewRow } from "./servers-create-fields";
import {
  FirewallIcon,
  Glyph,
  ImageIcon,
  PortIcon,
  SnapshotIcon,
  VolumeIcon,
} from "@/components/icons";
import { classifyNetworks } from "@/app/[type]/new/_lib/network-classify";
import { reconcileDraftRowIds } from "@/app/[type]/new/_lib/draft-row-ids";
import { fixedIpText, portDisplayName, portRowDescription } from "@/app/[type]/new/_lib/port-row";
import {
  type PickerState,
} from "./create-stubs";
import { useBootSnapshotOptions, useBootVolumeOptions } from "@/hooks/use-boot-sources";
import {
  useAvailabilityZones,
  useFlavorFamilies,
  useFlavors,
  useImages,
  useKeyPairs,
  useNetworks,
  usePorts,
  useSecurityGroups,
  useServerGroups,
  useSubnets,
  useVolumeTypes,
} from "@/hooks/use-create-pickers";
import { groupFlavors } from "@/app/[type]/new/_lib/flavor-groups";
import { parseFlavorSeed } from "@/app/[type]/new/_lib/flavor-seed-params";
import { parseBootImageSeed } from "@/app/[type]/new/_lib/boot-image-seed-params";
import { parseBackingBdm } from "@/lib/openstack/instance-snapshot";
import { nextRowId } from "@/lib/utils";
import { numberRangeError, requiredError } from "@/lib/validation/field-rules";
import { useServerCreateLauncher, type CreateServerOpts } from "@/hooks/use-create-server";
import {
  instanceCountError,
  validateCreateFields,
  type ServerFieldId,
  type ValidateContext,
} from "@/app/[type]/new/_lib/validate";
import {
  bootModeFor,
  isFlavorUndersized,
  pickDefaultFlavor,
} from "@/app/[type]/new/_lib/flavor-floor";
import {
  DEFAULT_BOOT_VOLUME_GB,
  defaultBootVolumeSizeGb,
} from "@/app/[type]/new/_lib/boot-volume-default";
import { fipEnabledFor } from "@/app/[type]/new/_lib/fip";
import type {
  NetworkAssignment,
  ServerCreateForm,
} from "@/app/[type]/new/_lib/server-payload";
import styles from "./servers-create.module.css";

/** "No server group" sentinel — no affinity/anti-affinity scheduler hint. */
const SG_NONE = "None";

/** One user-entered metadata pair. `id` exists only as a React key: the key
 *  half is blank while being typed, so the row has no natural identity, and an
 *  array index would hand a removed row's DOM (and caret) to the next row. */
type MetaRow = { id: string; key: string; value: string };

const GROUP_ORDER = ["general", "source", "networks", "security", "advanced", "summary"] as const;
export type GroupId = (typeof GROUP_ORDER)[number];

/**
 * Every field a validation message can belong to: `validate.ts`'s own set plus
 * the three this screen owns on its own (the key pair, the per-network fixed
 * IP, the floating-IP external network).
 */
type FieldId = ServerFieldId | "keypair" | "fixedIp" | "fipNetwork" | "dataVolumeSize";

/**
 * Which section card owns each field. A field knows its own home: ownership is
 * keyed on the field id, never on substrings of the message text, which would
 * mis-file anything whose wording changed.
 */
const GROUP_FOR_FIELD: Record<FieldId, GroupId> = {
  name: "general",
  count: "general",
  flavor: "general",
  image: "source",
  bootVolume: "source",
  bootVolumeSize: "source",
  snapshot: "source",
  networks: "networks",
  fixedIp: "networks",
  fipNetwork: "networks",
  keypair: "security",
  dataVolumeSize: "advanced",
};

/** The two size fields' visible labels, so a message names what the user sees. */
const BOOT_VOL_SIZE_LABEL = "Boot volume size (GB)";
const DATA_VOL_SIZE_LABEL = "Volume size (GB)";
/** Cinder's 1 GB floor. No ceiling: that is the project's quota, whose verbatim
 *  fault is the right answer. */
const VOLUME_SIZE_RULE = { min: 1, integer: true } as const;

interface FormError {
  field: FieldId;
  msg: string;
  /**
   * Shown immediately, rather than waiting for the first blocked submit.
   *
   * True for a REFUSED value — one the user supplied that cannot be accepted —
   * and for an option list that is still loading or failed to load, since
   * neither is something the user can be waiting to get around to. False for an
   * unmade required choice or a two-choice conflict, which are revealed on the
   * first blocked submit (the click-to-reveal sequence `CreateShell` is built
   * around and all three create clients share).
   */
  live: boolean;
}

/**
 * The CTA gate for an option list that has not arrived. A picker that fails to
 * load degrades to `Couldn't load these options.` + Retry; Create is blocked
 * rather than left live over a half-loaded Summary (`FLAVOR · 0 vCPU · 0 GB`).
 * Wording mirrors the Volumes create screen so the two read the same.
 *
 * The two states are NOT treated alike, and the difference is the one the
 * `live` flag draws everywhere else on this screen:
 *
 *  - `loading` is "not yet". Every query is pending on first paint, so making
 *    it live would open the screen with four red section cards, four rail error
 *    dots and "4 fields need attention" over a disabled button, for the length
 *    of the fetches, on a page nobody has touched. It is revealed like any
 *    other not-yet — by a blocked submit, where it is exactly the right answer.
 *  - `error` means the list could not be loaded, and the primary action blocks
 *    at once.
 *
 * `empty` is not gated at all — an empty list is already reported by the
 * field's own "… is required".
 */
function pickerBlock(
  state: PickerState,
  plural: string,
): { msg: string; live: boolean } | undefined {
  if (state === "loading") return { msg: `Wait for the ${plural} to load`, live: false };
  if (state === "error") return { msg: `Retry loading the ${plural}`, live: true };
  return undefined;
}

/* -------------------------------- component ------------------------------- */

export function ServersCreateClient() {
  // Launch deep-link landing (`/servers/new?flavor=<id>`): the seeded flavor id,
  // parsed from the query string. It only PRESELECTS the matching flavor once the
  // live flavor list has loaded (see the effect below), and is one-way — guarded
  // on an empty selection — so re-parsing each render never fights the user. A
  // stale/unknown id is ignored silently. `flavorSeedId` is a primitive string,
  // so it's a stable effect dependency across renders.
  const searchParams = useSearchParams();
  const flavorSeedId = parseFlavorSeed(searchParams).flavorId;
  // The same landing contract for `/servers/new?image=<id>` — the Instance
  // Snapshots "Launch instance" action's deep link. An instance snapshot IS a
  // Glance image (Nova reads its own block_device_mapping at boot, so the
  // boot-from-volume variety launches through this identical image source), so
  // the seed preselects it in the image picker rather than needing a boot
  // source of its own.
  const bootImageSeedId = parseBootImageSeed(searchParams).imageId;

  const [open, setOpen] = useState<Record<string, boolean>>({
    general: true,
    source: true,
    networks: true,
    security: true,
    advanced: false,
    summary: true,
  });

  // Single `touched` flag (Images' precedent) — errors stay hidden and the CTA
  // stays enabled until the first blocked submit attempt sets it. Gating the
  // sections' `.error` on it also frees the CTA, since `CreateShell` derives
  // `ctaDisabled` from the first errored section.
  const [touched, setTouched] = useState(false);

  // Field ids — generated once per field-usage site with `useId()`, so each
  // label, hint and error is wired to its control at the call site.
  const imageFieldId = useId();
  const bootVolTypeFieldId = useId();
  const bootVolSizeFieldId = useId();
  const bootVolFieldId = useId();
  const snapshotFieldId = useId();
  const fipNetFieldId = useId();
  const nameFieldId = useId();
  const countFieldId = useId();
  const flavorFieldId = useId();
  const azFieldId = useId();
  const serverGroupFieldId = useId();
  const tagsFieldId = useId();
  const volSizeFieldId = useId();

  const [name, setName] = useState("web-prod-08");
  const [count, setCount] = useState("1");
  const [az, setAz] = useState("");
  const [flavor, setFlavor] = useState("");

  const [source, setSource] = useState<"image" | "volume" | "snapshot">("image");
  const [image, setImage] = useState("");
  const [bootVolType, setBootVolType] = useState("");
  const [bootVolSize, setBootVolSize] = useState(String(DEFAULT_BOOT_VOLUME_GB));
  // Sticky once the user types a size: an intentional value is never re-defaulted
  // by a later image swap (K8sCreateClient's `<field>Touched` precedent).
  const [bootVolSizeTouched, setBootVolSizeTouched] = useState(false);
  const [bootVol, setBootVol] = useState("");
  const [snapshot, setSnapshot] = useState("");
  const [bootDelOnTerm, setBootDelOnTerm] = useState(false);

  const [attachMode, setAttachMode] = useState<"network" | "port" | "none">("network");
  const [nets, setNets] = useState<Record<string, boolean>>({});
  const [ipModes, setIpModes] = useState<Record<string, string>>({});
  const [fixedIps, setFixedIps] = useState<Record<string, string>>({});
  const [port, setPort] = useState("");

  // Floating IP is a single stated intent (not per-network). Opt-in: default OFF
  // so attaching a network only ENABLES the option — it never auto-checks it. No
  // floating IP is allocated unless the user explicitly opts in.
  const [wantFip, setWantFip] = useState(false);
  const [fipNet, setFipNet] = useState("");

  // Single key_name. Key pair is the only auth mode; a real key pair must be
  // selected (root-password injection is not offered: Nova's change-password
  // action answers 501 when the hypervisor driver cannot set a password; upstream
  // source; not observed — see server-payload.ts).
  const [keypair, setKeypair] = useState<string>("");
  const [secgroups, setSecgroups] = useState<Record<string, boolean>>({});

  const [serverGroup, setServerGroup] = useState(SG_NONE);
  const [attachVol, setAttachVol] = useState(false);
  const [volSize, setVolSize] = useState("100");
  const [volDelOnTerm, setVolDelOnTerm] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [userData, setUserData] = useState("");
  /** Advanced · Metadata — repeatable pairs. */
  const [metaRows, setMetaRows] = useState<MetaRow[]>([]);

  // ─── picker data (each picker derives its own loading/empty/error) ────────
  const bootVolumes = useBootVolumeOptions();
  const bootSnapshots = useBootSnapshotOptions();
  const flavorsQ = useFlavors();
  const flavorFamiliesQ = useFlavorFamilies();
  const imagesQ = useImages();
  const networksQ = useNetworks();
  const sgQ = useSecurityGroups();
  const keypairsQ = useKeyPairs();
  const azQ = useAvailabilityZones();
  const serverGroupsQ = useServerGroups();
  const portsQ = usePorts();
  const subnetsQ = useSubnets();
  const volumeTypesQ = useVolumeTypes();

  // ─── submit launcher ─────────────────────────────────────────────────────
  // Submit → background tracked op(s) + navigate (no provisioning view): single
  // → /servers, batch → reservation list, FIP → a chained second toast.
  const launchCreate = useServerCreateLauncher();

  /* ---- boot source selections ------------------------------------ */
  const bootVolSel = bootVolumes.labels.includes(bootVol) ? bootVol : (bootVolumes.labels[0] ?? "");
  const snapshotSel = bootSnapshots.labels.includes(snapshot) ? snapshot : (bootSnapshots.labels[0] ?? "");
  const snapSelObj = bootSnapshots.byLabel[snapshotSel];

  /* ---- flavors --------------------------------------------------- */
  const flavors = useMemo(() => flavorsQ.data?.flavors ?? [], [flavorsQ.data]);

  // Launch deep-link preselect: once the live list has loaded, seed the selection
  // from `?flavor=<id>` — but ONLY when nothing is selected yet, the param is a
  // non-empty id, and that id matches a present flavor. One-way: once the user
  // picks a flavor (`flavor !== ""`) the param no longer overrides.
  useEffect(() => {
    if (flavor !== "" || !flavorSeedId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-way seed from external URL state; guarded on an empty selection so it runs at most once and never clobbers a user pick
    if (flavors.some((f) => f.id === flavorSeedId)) setFlavor(flavorSeedId);
  }, [flavor, flavorSeedId, flavors]);

  const flavorState = qState(flavorsQ, flavors.length);

  /* ---- images ---------------------------------------------------- */
  // Memoised for the same reason `flavors` is: it is a seed effect dependency,
  // and a fresh array identity each render would re-run that effect forever.
  const images = useMemo(() => imagesQ.data?.images ?? [], [imagesQ.data]);
  const imageLabels = images.map((i) => i.name);
  const imageSel = imageLabels.includes(image) ? image : (imageLabels[0] ?? "");
  const imgSel = images.find((i) => i.name === imageSel);
  const imageId = imgSel?.id ?? "";
  /**
   * The chosen image is a boot-from-volume INSTANCE SNAPSHOT: its own Glance
   * `block_device_mapping` property defines the disks, so Nova creates one
   * volume per backing Cinder snapshot and this screen has nothing to decide
   * about the boot disk.
   *
   * Keyed on the SAME predicate that puts the row on the Instance Snapshots
   * surface (`parseBackingBdm` over that property), so the two can never drift.
   * Nova's own switch is `get_root_bdm(image_defined_bdms) is not None` — a
   * `boot_index: 0` entry — which is why this looks for the root entry rather
   * than for any backing entry at all.
   */
  // Left to the React Compiler rather than hand-memoised: the selected image is
  // rebuilt by `images.find` on every render, so a manual `useMemo` over it (or
  // over its bdm string) is one the compiler cannot preserve, and it bails out
  // of optimising the whole component rather than keeping it.
  const imageBackingDisks = parseBackingBdm(
    (imgSel as { block_device_mapping?: string } | undefined)
      ?.block_device_mapping,
  );
  const imageDefinesItsOwnRoot = imageBackingDisks.some(
    (e) => e.boot_index === 0,
  );
  // Not a fourth tab: the user still picks "Image". Only the wire shape and the
  // fields this screen may honestly ask about change.
  const effectiveBootSource = source === "image" && imageDefinesItsOwnRoot
    ? ("snapshot-image" as const)
    : source;
  const imageState = qState(imagesQ, images.length);

  // Boot volume size defaults to the selected image's Glance `min_disk` — the
  // smallest root disk that image can boot from — and re-defaults whenever the
  // selection changes, so the operator never has to discover the requirement
  // through the flavor-floor error. `min_disk` 0/absent means "no minimum" and
  // keeps DEFAULT_BOOT_VOLUME_GB. Keyed on the primitive `min_disk` (like the
  // `flavorSeedId` seed above) so an identical refetched image doesn't retrigger.
  // Non-image boot sources fall back to the flat default: `bootVolSizeNum` also
  // backs the snapshot payload's size, which must not inherit an image's minimum.
  // Launch deep-link preselect, the image half. Same one-way shape as the
  // flavor seed: it applies only while nothing is selected, only once the live
  // list has loaded, and only when the id matches a present image — a stale id
  // (the snapshot was deleted, or it is not bootable) is ignored in silence and
  // the picker keeps its own first-option default. The picker's selection is
  // keyed by NAME, so the seed resolves the id to that image's name.
  useEffect(() => {
    if (image !== "" || !bootImageSeedId) return;
    const match = images.find((i) => i.id === bootImageSeedId);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-way seed from external URL state; guarded on an empty selection so it runs at most once and never clobbers a user pick
    if (match) setImage(match.name);
  }, [image, bootImageSeedId, images]);

  const imgMinDisk = imgSel?.min_disk;
  useEffect(() => {
    if (bootVolSizeTouched) return;
    const next = source === "image" ? defaultBootVolumeSizeGb(imgMinDisk) : DEFAULT_BOOT_VOLUME_GB;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- image-driven default for a field the user hasn't edited
    setBootVolSize(String(next));
  }, [bootVolSizeTouched, source, imgMinDisk]);

  /* ---- networks — project nets, external nets, lookups ----------- */
  const allNetworks = networksQ.data?.networks ?? [];
  const netById: Record<string, string> = {};
  for (const n of allNetworks) netById[n.id] = n.name;
  // Split the attach picker into Project (own nets) and Public (shared)
  // groups; pure-external nets stay out of attach (FIP step only).
  const { projectNets, publicNets } = classifyNetworks(allNetworks);
  const attachNets = [...projectNets, ...publicNets];
  const extNets = allNetworks.filter((n) => n["router:external"]);
  const netSel = attachNets.filter((n) => nets[n.id]).map((n) => n.id);
  const netSelNames = netSel.map((id) => netById[id] ?? id);
  const networkState = qState(networksQ, attachNets.length);
  const fipLabels = extNets.map((n) => n.name);
  // Don't silently default the external network to a service net:
  // auto-pick only when there is exactly ONE external network. With more than
  // one, leave the selection empty so the user must choose after opting in — no
  // reliable "public pool" flag exists to pick the right one automatically.
  const fipSel = fipLabels.includes(fipNet)
    ? fipNet
    : (fipLabels.length === 1 ? fipLabels[0] : "");
  const fipNetId = extNets.find((n) => n.name === fipSel)?.id;
  const fipNetState = qState(networksQ, extNets.length);

  /* ---- security groups ------------------------------------------- */
  const sgs = sgQ.data?.security_groups ?? [];
  const sgById: Record<string, string> = {};
  for (const g of sgs) sgById[g.id] = g.name;
  const selectedSgNames = sgs.filter((g) => secgroups[g.name]).map((g) => g.name);
  const sgState = qState(sgQ, sgs.length);

  /* ---- key pairs — SSH mode requires selecting a real key pair ----- */
  // Memoized so the auto-select effect below depends on a STABLE list — see
  // the same note in `VolumesCreateClient`.
  const keypairs = useMemo(() => keypairsQ.data?.keypairs ?? [], [keypairsQ.data]);
  const KEY_ROWS: { value: string; sub: string; mono: boolean }[] = keypairs.map(
    (k) => ({ value: k.name, sub: k.fingerprint, mono: true }),
  );
  // Loading, empty and error each map to their own picker state.
  const keypairState: PickerState = qState(keypairsQ, keypairs.length);

  /* ---- availability zones — default to first available AZ --------- */
  const azZones = (azQ.data?.availabilityZones ?? []).map((z) => z.zoneName);
  // azSel: whichever AZ the user last chose (or the first available after load).
  const azSel = azZones.includes(az) ? az : (azZones[0] ?? "");
  const azState: PickerState = azQ.isPending ? "loading" : "ready";

  /* ---- server groups — optional, "None" sentinel always present -- */
  const serverGroups = serverGroupsQ.data?.server_groups ?? [];
  const serverGroupLabelOf = (g: (typeof serverGroups)[number]) => {
    const policy = g.policy;
    return policy ? `${g.name} (${policy})` : g.name;
  };
  const serverGroupLabels = [SG_NONE, ...serverGroups.map(serverGroupLabelOf)];
  const serverGroupSel = serverGroupLabels.includes(serverGroup) ? serverGroup : SG_NONE;
  const serverGroupId =
    serverGroupSel === SG_NONE
      ? undefined
      : serverGroups.find((g) => serverGroupLabelOf(g) === serverGroupSel)?.id;
  const serverGroupState: PickerState = serverGroupsQ.isPending ? "loading" : "ready";

  /* ---- ports — port attach-mode ---------------------------------- */
  // Only unbound ports (no device_id) are offered — a bound port is already in use.
  const ports = (portsQ.data?.ports ?? []).filter((p) => !p.device_id);
  // Name, or the short id when the port has none — a Neutron port is unnamed
  // far more often than not, and a bare UUID is neither a name a heading may
  // carry (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology") nor something
  // an operator reads off a card.
  const portNameOf = (p: (typeof ports)[number]) => portDisplayName(p).text;
  const portIds = ports.map((p) => p.id);
  const portSelId = portIds.includes(port) ? port : (portIds[0] ?? "");
  const pObj = ports.find((p) => p.id === portSelId);
  const portDisplay = pObj ? portNameOf(pObj) : (port || "—");
  const pIps = pObj?.fixed_ips.map((f) => f.ip_address) ?? [];
  // Resolve fixed_ips[].subnet_id → subnet name + cidr (neutron GET /subnets,
  // keyed by id). On error/empty this map is empty and the port rows degrade to
  // the fixed-IP text only (portRowDescription omits the subnet prefix).
  const subnetById: Record<string, { name: string; cidr: string }> = {};
  for (const s of subnetsQ.data?.subnets ?? []) {
    subnetById[s.id] = { name: s.name?.trim() ? s.name : s.id, cidr: s.cidr };
  }
  // No `net` / `subnet` readout below the picker: the card already prints subnet
  // and CIDR, and nothing else on the page asks for the port's network by name.
  const pInfo = {
    id: pObj?.id ?? "",
    ip: fixedIpText(pIps),
    sg:
      pObj && pObj.security_groups.length
        ? pObj.security_groups.map((id) => sgById[id] ?? id).join(", ")
        : "—",
  };

  /* ---- volume types — boot-volume type picker (image boot path) -- */
  const volumeTypes = volumeTypesQ.data?.volume_types ?? [];
  const volumeTypeNames = volumeTypes.map((t) => t.name);
  // volTypeSel: the user's chosen type name, or the first available on load.
  const volTypeSel = volumeTypeNames.includes(bootVolType)
    ? bootVolType
    : (volumeTypes[0]?.name ?? "");
  const volumeTypeState = qState(volumeTypesQ, volumeTypes.length);

  /* ---- derived scalars -------------------------------------------------- */
  // Count. The typed value is never coerced: coercing `0`, `-1`, `1.5`, `abc` or
  // empty to 1 on the client would create a real machine while the field still
  // displayed what the user typed, and the backend could not refuse a value it
  // never saw.
  //
  // The raw string is validated (`instanceCountError`), an invalid one blocks
  // the submit outright, and `cnt` — which only feeds the footprint estimate,
  // the floating-IP gate and the CTA label — is pinned to 1 purely so those
  // displays stay finite while the CTA is disabled. The Summary's Count row
  // shows what was TYPED, flagged.
  const countError = instanceCountError(count);
  const cnt = countError ? 1 : Number(count);
  const bootVolSizeNum = parseInt(bootVolSize, 10) || 0;
  // A floating IP must associate to a fixed IP, so it is meaningless
  // with 0 NICs — enabled only with ≥1 network OR a selected port; hard-disabled
  // in attach-mode None, and hard-disabled for a batch create (Count > 1) since
  // Nova's batch response carries only a reservation id, never per-instance ids
  // to assign against. The effective want is gated by fipEnabled downstream.
  const fipEnabled = fipEnabledFor(attachMode, netSel.length, cnt);
  const wantFipR = wantFip && fipEnabled;

  // Flavor floor only applies to image boot (the image's min_ram/min_disk gate).
  // RAM is compared in MB on both sides (Nova flavor.ram + Glance min_ram).
  const floorImage =
    (source === "image" || effectiveBootSource === "snapshot-image") && imgSel
      ? { min_ram: imgSel.min_ram, min_disk: imgSel.min_disk }
      : null;
  const bootMode = bootModeFor(effectiveBootSource);
  const flavorUndersized = (ramMb: number, disk: number) =>
    floorImage ? isFlavorUndersized({ ram: ramMb, disk }, floorImage, bootMode, bootVolSizeNum) : false;

  // Default to the smallest flavor that clears the selected image's floor, so the
  // screen does not open in a state the user must repair over a pairing the
  // product chose. Derived, not state: it re-derives when the image changes and
  // a real user pick (`flavor !== ""`, including the `?flavor=` deep-link seed)
  // always wins, so it can never fight the user. When NOTHING qualifies we fall
  // back to the first flavor rather than picking an invalid one — and the floor
  // error on the Flavor field then states exactly why.
  const defaultFlavor = pickDefaultFlavor(flavors, floorImage, bootMode) ?? flavors[0];
  const fObj = flavors.find((f) => f.id === flavor) ?? defaultFlavor;
  const fSel = {
    id: fObj?.name ?? "",
    ref: fObj?.id ?? "",
    cpu: fObj?.vcpus ?? 0,
    ram: fObj ? mbToGb(fObj.ram) : 0,
    disk: fObj?.disk ?? 0,
  };
  const flBad = fObj ? flavorUndersized(fObj.ram, fObj.disk) : false;

  const extraDisk = attachVol ? parseInt(volSize, 10) || 100 : 0;
  // The snapshot-image path's root size is the backing snapshots' own, summed —
  // this screen never chose it, so the footprint reads it off the image bdm
  // rather than off a field the form did not show.
  const snapshotImageDisk = imageBackingDisks.reduce(
    (a, e) => a + (e.volume_size ?? 0),
    0,
  );
  const bootDisk =
    effectiveBootSource === "snapshot-image"
      ? snapshotImageDisk || fSel.disk
      : source === "image"
        ? bootVolSizeNum || fSel.disk
        : fSel.disk;
  const foot = { vcpu: fSel.cpu * cnt, ram: fSel.ram * cnt, disk: (bootDisk + extraDisk) * cnt };

  /* ---- form → ServerCreateForm (drop-in for buildServerCreatePayload) --- */
  const networksAssignment: NetworkAssignment =
    attachMode === "none"
      ? "none"
      : attachMode === "port"
        ? pInfo.id
          ? [{ port: pInfo.id }]
          : []
        : netSel.map((id) => {
            const mode = ipModes[id] || "auto";
            const fixed = mode === "manual" ? (fixedIps[id] || "").trim() : "";
            return fixed ? { uuid: id, fixedIp: fixed } : { uuid: id };
          });

  const form: ServerCreateForm = {
    name: name.trim(),
    flavorRef: fSel.ref,
    bootSource: effectiveBootSource,
    imageRef: source === "image" ? imageId : undefined,
    bootVolumeId: source === "volume" ? bootVolumes.byLabel[bootVolSel]?.id : undefined,
    snapshotId: source === "snapshot" ? snapSelObj?.id : undefined,
    // No boot-volume size and no delete-on-termination on the snapshot-image
    // path: both are recorded in the snapshot's own bdm and Nova overrides
    // whatever the request says. Sending them would state a decision this
    // screen does not get to make.
    bootVolumeSize:
      effectiveBootSource === "snapshot-image"
        ? undefined
        : source === "image"
          ? bootVolSizeNum
          : source === "snapshot"
            ? (snapSelObj?.size ?? bootVolSizeNum)
            : undefined,
    bootDeleteOnTermination:
      effectiveBootSource === "snapshot-image" ? undefined : bootDelOnTerm,
    networks: networksAssignment,
    // Single key_name (omit when empty — blocked below before submit is reachable).
    keyName: keypair || undefined,
    // Port attach-mode → omit security groups entirely (the port owns its SGs;
    // Nova rejects security_groups sent alongside a port).
    securityGroups: attachMode === "port" ? undefined : selectedSgNames,
    // Always send the AZ when selected (no "any" sentinel; empty string = no AZ).
    availabilityZone: azSel || undefined,
    userData: userData.trim() ? userData : undefined,
    // Only pairs with a key survive: a value typed against a blank key is an
    // incomplete row, not an empty-keyed property Nova should be asked to store.
    metadata: (() => {
      const entries = metaRows
        .map((r) => [r.key.trim(), r.value] as const)
        .filter(([k]) => k !== "");
      return entries.length ? Object.fromEntries(entries) : undefined;
    })(),
    // Single Count field → the wire payload sends min_count = max_count = count.
    count: cnt,
    // The editor hands over a real array — no comma string to re-split.
    // server-payload.ts still trims and drops empties on the way out.
    tags,
    serverGroupId,
    dataVolumes: attachVol
      ? [{ size: parseInt(volSize, 10) || 100, deleteOnTermination: volDelOnTerm }]
      : undefined,
  };

  const ctx: ValidateContext = {
    image:
      source === "image" && imgSel
        ? { min_disk: imgSel.min_disk, min_ram: imgSel.min_ram, status: imgSel.status }
        : null,
    flavor: fObj ? { ram: fObj.ram, disk: fObj.disk } : null,
    snapshot: source === "snapshot" && snapSelObj ? { size: snapSelObj.size } : null,
  };

  const submitOpts: CreateServerOpts = {
    wantFip: wantFipR,
    ...(fipNetId ? { fipExternalNetworkId: fipNetId } : {}),
    ...(attachMode === "port" && pInfo.id ? { fipPortId: pInfo.id } : {}),
  };

  /* ---- validation (authoritative gate), attributed to fields ------------- */
  // One list, three sources, in priority order. The FIRST entry for a field is
  // the one that field shows, and the first entry for a section is the one that
  // section (and so, when it is the only errored section, the footer's CTA
  // reason) shows — so an option list that has not arrived outranks the "… is
  // required" it would otherwise produce.
  const errors: FormError[] = [];
  const block = (field: FieldId, msg: string | undefined, live: boolean) => {
    if (msg) errors.push({ field, msg, live });
  };

  const gate = (field: FieldId, state: PickerState, plural: string) => {
    const g = pickerBlock(state, plural);
    if (g) errors.push({ field, msg: g.msg, live: g.live });
  };

  // 1. Option lists that are still loading or failed to load.
  gate("flavor", flavorState, "flavors");
  if (source === "image") gate("image", imageState, "images");
  if (source === "volume") gate("bootVolume", bootVolumes.state, "boot volumes");
  if (source === "snapshot") gate("snapshot", bootSnapshots.state, "snapshots");
  if (attachMode === "network") gate("networks", networkState, "networks");
  if (attachMode === "port")
    gate("networks", portsQ.isError ? "error" : portsQ.isPending ? "loading" : "ready", "ports");
  gate("keypair", keypairState, "key pairs");

  // The two volume sizes, on the RAW string for the same reason as Count:
  // `parseInt` reads `abc` as 0 (or the data volume's 100 GB fallback) and `1.5`
  // as 1, so no rule over the coerced number can see what was typed. Ahead of
  // the boot-volume floor, so `abc` reads as not a whole number rather than as
  // too small. Blank waits for a blocked submit; any other refusal is live.
  if (effectiveBootSource === "image") {
    block("bootVolumeSize", requiredError(bootVolSize, BOOT_VOL_SIZE_LABEL), false);
    block("bootVolumeSize", numberRangeError(bootVolSize, VOLUME_SIZE_RULE, BOOT_VOL_SIZE_LABEL), true);
  }
  if (attachVol) {
    block("dataVolumeSize", requiredError(volSize, DATA_VOL_SIZE_LABEL), false);
    block("dataVolumeSize", numberRangeError(volSize, VOLUME_SIZE_RULE, DATA_VOL_SIZE_LABEL), true);
  }

  // 2. The pure form rules. A `refused` value is shown at once; an unmade
  //    required choice and a two-choice conflict wait for the first blocked
  //    submit (see `FormError.live`).
  for (const e of validateCreateFields(form, ctx)) {
    errors.push({ field: e.field, msg: e.msg, live: e.kind === "refused" });
  }
  // The Count rule runs on the RAW string, which `ServerCreateForm` cannot
  // carry — `count: number` has no way to represent `1.5` or `abc`. This is the
  // gate that stops a coerced count; `validateCreateFields`' own numeric check
  // is the belt-and-braces one behind it.
  block("count", countError, true);

  // 3. Rules this screen owns, over state that never reaches `ServerCreateForm`.
  if (
    attachMode === "network" &&
    netSel.some((id) => (ipModes[id] || "auto") === "manual" && !(fixedIps[id] || "").trim())
  )
    block("fixedIp", "Enter a fixed IP for each network set to Manual", false);
  // Opting into a floating IP with more than one external network requires an
  // explicit choice — we do not auto-pick one. This also aligns
  // the native select's display with the submitted value (an empty value can
  // otherwise render the first option without it being the chosen one).
  if (wantFipR && fipLabels.length > 1 && !fipSel)
    block("fipNetwork", "Choose an external network for the floating IP", false);
  // Key pair is required — no "no key" sentinel and no password fallback.
  // Suppress while keypairs are still loading to avoid a flash validation state.
  if (!keypair && !keypairsQ.isPending)
    block("keypair", "Select an SSH key pair", false);

  // What is on screen right now. `live` entries always; the rest once a blocked
  // submit has touched the form.
  const shown = errors.filter((e) => e.live || touched);
  /** The message this field shows — through `FormField`'s `error` prop, which
   *  is what generates `aria-invalid`, `aria-describedby` and `role="alert"`. */
  const fieldError = (field: FieldId) => shown.find((e) => e.field === field)?.msg;
  /** The message a section card shows — ITS OWN first message, not the page's,
   *  so an errored section never names a problem belonging somewhere else. */
  const groupError = (grp: GroupId) =>
    shown.find((e) => GROUP_FOR_FIELD[e.field] === grp)?.msg;

  /* ---- flavor combobox options (skyline-grouped) ------------------------- */
  // Group flavors into the skyline flavor-family categories when the cluster is
  // configured (membership derived from each flavor's extra_specs); a single
  // "Flavors" group when it isn't. groupFlavors is
  // a pure transform — option rendering (descriptions, undersized/disabled)
  // stays here so the helper stays presentation-free and unit-testable.
  const flavorGroups = groupFlavors(flavors, flavorFamiliesQ.data ?? []);
  const flavorOpts: ComboboxOptionGroup[] = flavorGroups
    .map((group) => ({
      label: group.label,
      options: group.flavors.map((f) => {
        const undersized = flavorUndersized(f.ram, f.disk);
        // Omit the disk segment entirely when disk === 0 (boot-from-volume
        // flavors do not carry local disk; showing "0 GB" misleads users).
        const diskPart = f.disk ? ` · ${f.disk} GB` : "";
        return {
          value: f.id,
          label: f.name,
          description: `${f.vcpus} vCPU · ${mbToGb(f.ram)} GB${diskPart}${undersized ? " · undersized" : ""}`,
          disabled: undersized,
        };
      }),
    }))
    .filter((g) => g.options.length);
  const flavorDisplay = fObj
    ? `${fSel.id}  —  ${fSel.cpu} vCPU · ${fSel.ram} GB${fSel.disk ? ` · ${fSel.disk} GB` : ""}`
    : "";

  /* ---- summary labels ---------------------------------------------------- */
  // Source summary — name + boot-volume size only.
  //
  // On the snapshot-image path the size is not a decision this screen made: it
  // is the sum of the backing snapshots' own sizes, read off the image's bdm.
  // It is still the size that will exist, so it reads the same as the others —
  // but it is dropped entirely when the bdm carries no `volume_size`, rather
  // than stating a 0 the form did not choose and Nova will not honour.
  const srcLabel =
    effectiveBootSource === "snapshot-image"
      ? snapshotImageDisk > 0
        ? `${imageSel || "—"} · ${snapshotImageDisk} GB`
        : `${imageSel || "—"}`
      : source === "image"
      ? `${imageSel || "—"} · ${bootVolSize} GB`
      : source === "volume"
        ? `${bootVolSel.split(" · ")[0] || "—"} · ${bootVolumes.byLabel[bootVolSel]?.size ?? 0} GB`
        : `${snapshotSel.split(" · ")[0] || "—"} · ${snapSelObj?.size ?? 0} GB`;
  const netLabel =
    attachMode === "none"
      ? "None (no NIC)"
      : attachMode === "port"
        ? `Port · ${portDisplay} (${pInfo.ip})`
        : netSelNames
            .map((displayName, i) => {
              const id = netSel[i];
              const m = ipModes[id] || "auto";
              return `${displayName}${m === "manual" ? ` (${fixedIps[id] || "manual"})` : " (auto)"}`;
            })
            .join(", ") || "—";
  const authLabel = keypair || "—";
  const sgLabel =
    attachMode === "port"
      ? `From selected port (${pInfo.sg})`
      : selectedSgNames.join(", ") || "default";

  const warnings: string[] = [];
  if (bootDelOnTerm || volDelOnTerm)
    warnings.push("A volume is set to delete on termination, so its data is destroyed with the instance.");
  if (attachMode === "none") warnings.push("No network attached, so the instance will have no connectivity.");

  // Auto-select first available AZ when data loads (no "Any" sentinel).
  useEffect(() => {
    if (az === "" && azZones.length > 0) {
      setAz(azZones[0]);
    }
  }, [az, azZones]);

  // Auto-select first key pair when keypairs load.
  // Avoids a momentary validation error between query resolve and user action.
  useEffect(() => {
    if (keypair === "" && keypairs.length > 0) {
      setKeypair(keypairs[0].name);
    }
  }, [keypair, keypairs]);

  // Independent scroll-spy instance for the Summary section's "Edit" links —
  // CreateShell drives its own rail with its own internal instance; both read
  // the same DOM `#grp-<id>` ids so they stay in sync (see file-header comment).
  const { goTo: scrollGoTo } = useCreateScrollSpy([...GROUP_ORDER]);
  const goTo = (id: GroupId) => {
    setOpen((o) => (o[id] ? o : { ...o, [id]: true }));
    scrollGoTo(id);
  };

  /* ---- submit ------------------------------------------------------------ */
  // Fire the background tracked op(s) and leave the form — the toast(s) carry
  // the create (and any chained floating-IP step) to a terminal state. A
  // blocked submit (still-invalid form) touches the form to reveal errors
  // instead of launching (Images' click-to-reveal sequence).
  const launch = () => {
    // Guards on EVERY error, live or deferred — an invalid form never reaches
    // the write by any route: no coerced request goes out. A blocked click reveals
    // the deferred errors (Images' click-to-reveal sequence); the live ones
    // have the CTA disabled before it can be clicked at all.
    if (errors.length > 0) {
      setTouched(true);
      return;
    }
    launchCreate(form, submitOpts);
  };

  /* ---- boot source picker ------------------------------------------------ */
  const bootPicker =
    source === "image" ? (
      <div className={styles.stack16}>
        <div className={styles.grid12}>
          <div className={styles.col12}>
            <FormField
              legacyCreateSpacing
              label="Distribution image"
              htmlFor={imageFieldId}
              required
              // The boot disks of an instance snapshot are recorded in the
              // snapshot itself; Nova recreates them from it and overrides
              // anything this form sends about them, so the screen says that
              // instead of collecting a size and a delete rule it cannot honour.
              hint={
                imageDefinesItsOwnRoot
                  ? "This snapshot carries its own disks. They are recreated at their recorded size, so there is no boot volume to configure here."
                  : undefined
              }
              error={fieldError("image")}
            >
              <PickerSurface state={imageState} onRetry={() => void imagesQ.refetch()}>
                <Select id={imageFieldId} value={imageSel} onChange={(e) => setImage(e.target.value)}>
                  {imageLabels.map((o) => (<option key={o} value={o}>{o}</option>))}
                </Select>
              </PickerSurface>
            </FormField>
          </div>
          {imageDefinesItsOwnRoot ? null : (
          <>
          <div className={styles.col7}>
            <FormField legacyCreateSpacing
              label="Boot volume type"
              htmlFor={bootVolTypeFieldId}
              required
            >
              <PickerSurface state={volumeTypeState} onRetry={() => void volumeTypesQ.refetch()}>
                <Select id={bootVolTypeFieldId} value={volTypeSel} onChange={(e) => setBootVolType(e.target.value)}>
                  {volumeTypeNames.map((o) => (<option key={o} value={o}>{o}</option>))}
                </Select>
              </PickerSurface>
            </FormField>
          </div>
          <div className={styles.col5}>
            <FormField
              legacyCreateSpacing
              label="Boot volume size (GB)"
              htmlFor={bootVolSizeFieldId}
              required
              error={fieldError("bootVolumeSize")}
            >
              <Input
                id={bootVolSizeFieldId}
                value={bootVolSize}
                // `numeric`, not `type="number"`: the native number input drops
                // `abc` before React sees it. Every numeric field on this screen
                // is `numeric` for the same reason.
                numeric
                onChange={(e) => { setBootVolSize(e.target.value); setBootVolSizeTouched(true); }}
              />
            </FormField>
          </div>
          </>
          )}
        </div>
        {imageDefinesItsOwnRoot ? null : (
          <DestructiveRow
            label="Delete this boot volume when the instance is terminated"
            on={bootDelOnTerm}
            toggle={() => setBootDelOnTerm((v) => !v)}
          />
        )}
      </div>
    ) : source === "volume" ? (
      <div className={styles.grid12}>
        <div className={styles.col12}>
          <FormField
            legacyCreateSpacing
            label="Boot volume"
            htmlFor={bootVolFieldId}
            required
            error={fieldError("bootVolume")}
          >
            <PickerSurface state={bootVolumes.state} onRetry={bootVolumes.refetch}>
              <Select id={bootVolFieldId} value={bootVolSel} onChange={(e) => setBootVol(e.target.value)}>
                {bootVolumes.labels.map((o) => (<option key={o} value={o}>{o}</option>))}
              </Select>
            </PickerSurface>
          </FormField>
        </div>
      </div>
    ) : (
      <div className={styles.grid12}>
        <div className={styles.col12}>
          <FormField
            legacyCreateSpacing
            label="Volume snapshot"
            htmlFor={snapshotFieldId}
            required
            error={fieldError("snapshot")}
          >
            <PickerSurface state={bootSnapshots.state} onRetry={bootSnapshots.refetch}>
              <Select id={snapshotFieldId} value={snapshotSel} onChange={(e) => setSnapshot(e.target.value)}>
                {bootSnapshots.labels.map((o) => (<option key={o} value={o}>{o}</option>))}
              </Select>
            </PickerSurface>
          </FormField>
        </div>
      </div>
    );

  /* ---- networks body ----------------------------------------------------- */
  const renderNetCard = (net: (typeof attachNets)[number]) => {
    const id = net.id;
    const on = !!nets[id];
    const mode = ipModes[id] || "auto";
    return (
      <div key={id}>
        <SelectableCard
          selected={on}
          onToggle={() => setNets((s) => ({ ...s, [id]: !on }))}
          icon={<Glyph name="net" size={16} />}
          title={net.name}
          description={net.shared ? "Shared network" : "Project network"}
        />
        {on ? (
          <div className={styles.ipBlock}>
            <div>
              <span className={styles.ipLabel}>IP address</span>
              <div className={styles.tabsBelow16}>
                <SegmentedControl
                  value={mode}
                  onChange={(v) => setIpModes((s) => ({ ...s, [id]: v }))}
                  options={[
                    { value: "auto", label: "Auto-assign" },
                    { value: "manual", label: "Manual" },
                  ]}
                />
              </div>
            </div>
            {mode === "manual" ? (
              <div className={styles.grid12}>
                <div className={styles.col6}>
                  {/* `renderNetCard` is a plain helper invoked from `.map()`, not a
                      component — `useId()` can't be called here (Rules of Hooks:
                      it would run a variable number of times as the network
                      list loads). A per-network id derived from the network's own
                      (stable, unique) id gives the same accessibility contract
                      without a hook. */}
                  <FormField
                    legacyCreateSpacing
                    label="Fixed IP address"
                    htmlFor={`fixed-ip-${id}`}
                    required
                    error={(fixedIps[id] || "").trim() ? undefined : fieldError("fixedIp")}
                  >
                    <Input
                      id={`fixed-ip-${id}`}
                      value={fixedIps[id] || ""}
                      placeholder="10.0.4.50"
                      onChange={(e) => setFixedIps((s) => ({ ...s, [id]: e.target.value }))}
                    />
                  </FormField>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const networksBody = (
    <div className={styles.stack20}>
      <FormField legacyCreateSpacing label="Attach via" required>
        {/* A single plain wrapper carries the control + conditional hint
            together as FormField's one `children` node, so the hint's own
            `margin-top: 6px` (servers-create.module.css `.hint`) collapses
            against the SegmentedControl's own margin (none); only the
            label→wrapper boundary runs on FormField's flex-gap. */}
        <div>
          <SegmentedControl
            value={attachMode}
            onChange={(v) => setAttachMode(v as typeof attachMode)}
            options={[
              { value: "network", label: "Network", icon: <Glyph name="net" size={15} /> },
              { value: "port", label: "Port", icon: <PortIcon size={15} strokeWidth={1.7} /> },
              { value: "none", label: "None" },
            ]}
          />
          {attachMode === "network" ? null : (
            <div className={styles.hint}>
              {attachMode === "port"
                ? "Attach an existing Neutron port. Its fixed IP, network and security groups are defined on the port."
                : "No NIC is attached, so the instance has no connectivity until you add one."}
            </div>
          )}
        </div>
      </FormField>

      {attachMode === "network" ? (
        // FormField OUTSIDE the surface, not inside it: the "Networks" label and
        // its required mark stay on screen while Neutron answers, instead of the
        // whole field appearing from nothing once the ready branch renders.
        // Nothing a11y-wise moves: with no `htmlFor` (the fieldset case below)
        // FormField clones nothing onto its child, so the surface sitting in
        // the control slot changes no wiring.
        //
        // ONE group, not two. Each card already carries
        // its own category — "Project network" / "Shared network" — so a
        // "Project networks" / "Public networks (shared)" heading pair
        // states the same fact a second time. Project networks still sort
        // first; `attachNets` is that order.
        //
        // No `htmlFor`: a list of cards has no single focusable control to
        // point a `<label for>` at (FormField's documented fieldset case).
        // The message still renders through `error`, so it carries
        // `role="alert"` and is announced when it appears.
        <FormField legacyCreateSpacing label="Networks" required error={fieldError("networks")}>
          <PickerSurface shape="cards" state={networkState} onRetry={() => void networksQ.refetch()}>
            <div className={styles.stack12}>{attachNets.map(renderNetCard)}</div>
          </PickerSurface>
        </FormField>
      ) : null}

      {attachMode === "port" ? (
        <div className={styles.stack16}>
          {/* "Neutron port": this is the field where the operator picks a real
              Neutron object, and the hint above it already names it that way. */}
          <FormField
            legacyCreateSpacing
            label="Neutron port"
            required
            error={fieldError("networks")}
          >
            <PickerSurface
              shape="cards"
              state={portsQ.isError ? "error" : portsQ.isPending ? "loading" : "ready"}
              onRetry={() => void portsQ.refetch()}
            >
              {ports.length ? (
                <div className={styles.stack10} role="radiogroup" aria-label="Port">
                  {ports.map((p) => {
                    const ips = p.fixed_ips.map((f) => f.ip_address);
                    const sub = subnetById[p.fixed_ips?.[0]?.subnet_id ?? ""];
                    const name = portDisplayName(p);
                    return (
                      <SelectableCard
                        key={p.id}
                        multi={false}
                        name="port"
                        value={p.id}
                        selected={portSelId === p.id}
                        onToggle={() => setPort(p.id)}
                        icon={<PortIcon size={16} strokeWidth={1.7} />}
                        // Sans for a name the operator gave the port, mono for
                        // the short id that stands in when they gave it none —
                        // monospace follows content, and a named port should
                        // read like the network cards one segment away.
                        title={
                          name.named ? (
                            name.text
                          ) : (
                            <span className={styles.monoTitle}>{name.text}</span>
                          )
                        }
                        aria-label={name.text}
                        description={portRowDescription({ subnet: sub?.name, cidr: sub?.cidr, ips })}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className={styles.portEmpty}>No available ports</div>
              )}
            </PickerSurface>
          </FormField>
          {/* No Network / Subnet / Security groups readout under the picker:
              subnet and its CIDR sit on the selected card, the security groups
              are stated in the Security step's note, and the review step names
              the port and its fixed IP. */}
        </div>
      ) : null}

      <div className={`${styles.stack12} ${styles.fipSection}`}>
        <CheckRow
          checked={fipEnabled && wantFip}
          onToggle={() => setWantFip((v) => !v)}
          label="Assign a floating IP"
          disabled={!fipEnabled}
        />
        {!fipEnabled && cnt === 1 ? (
          <div className={styles.hint}>
            Attach a network or port first. A floating IP must associate to a fixed IP.
          </div>
        ) : null}
        {fipEnabled && wantFip ? (
          <div className={styles.grid12}>
            <div className={styles.col6}>
              <FormField
                legacyCreateSpacing
                label="External network"
                htmlFor={fipNetFieldId}
                required
                error={fieldError("fipNetwork")}
              >
                <PickerSurface state={fipNetState} onRetry={() => void networksQ.refetch()}>
                  <Select id={fipNetFieldId} value={fipSel} onChange={(e) => setFipNet(e.target.value)}>
                    {fipLabels.map((o) => (<option key={o} value={o}>{o}</option>))}
                  </Select>
                </PickerSurface>
              </FormField>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );

  /* ---- security body ----------------------------------------------------- */
  const securityBody = (
    <div className={styles.stack22}>
      <div>
        {/* Key pair is the only auth mode: root-password injection is not
            offered (see server-payload.ts). The empty state below is a
            project's only route forward when it has no key pair yet — it must
            never strand submit with no way out. */}
        <FormField legacyCreateSpacing label="Key pair" error={fieldError("keypair")}>
          <PickerSurface
            shape="cards"
            state={keypairState}
            onRetry={() => void keypairsQ.refetch()}
            emptyMessage="No key pairs yet. Create one to authenticate into this instance."
            emptyAction={
              <Link href="/key-pairs">
                <Button variant="secondary" size="sm">
                  Go to Key Pairs
                </Button>
              </Link>
            }
          >
            <div className={styles.stack10} role="radiogroup" aria-label="Key pair">
              {KEY_ROWS.map((row) => (
                <SelectableCard
                  key={row.value}
                  multi={false}
                  name="keypair"
                  value={row.value}
                  selected={keypair === row.value}
                  onToggle={() => setKeypair(row.value)}
                  icon={<Glyph name="key" size={16} />}
                  title={row.mono ? <span className={styles.monoTitle}>{row.value}</span> : row.value}
                  aria-label={row.value}
                  description={row.sub}
                />
              ))}
            </div>
          </PickerSurface>
        </FormField>
      </div>

      <div className={styles.divTop}>
        {attachMode === "port" ? (
          <FormField legacyCreateSpacing label="Security groups">
            <div className={styles.infoNote}>
              <span className={styles.infoNoteIcon}>
                <Glyph name="info" size={16} />
              </span>
              <span>
                Security groups come from the selected port (
                <span className={styles.portInline}>{pInfo.sg}</span>).
              </span>
            </div>
          </FormField>
        ) : (
          <FormField legacyCreateSpacing label="Security groups">
            {/* `panel`, not a bar stack: the ready branch is a two-column
                transfer tray standing on --transfer-column-min-h, and a pair of
                field-height bars would reserve only a third of it. */}
            <PickerSurface shape="panel" state={sgState} onRetry={() => void sgQ.refetch()}>
              <TransferList
                options={sgs.map((sg) => ({
                  value: sg.name,
                  label: sg.name,
                  description: sg.description || "Security group",
                }))}
                value={secgroups}
                onChange={setSecgroups}
                icon={<FirewallIcon size={16} strokeWidth={1.7} />}
                attachedLabel="Attached to this instance"
                availableEmpty="All groups attached"
                attachedEmpty="No groups — default applied"
                helper="Click a group to move it between columns. The default group is applied if none are chosen."
              />
            </PickerSurface>
          </FormField>
        )}
      </div>
    </div>
  );

  /* ---- general body -------------------------------------------------------- */
  const generalBody = (
    <div className={styles.stack20}>
      <div className={styles.grid12}>
        <div className={styles.col6}>
          {/* The name rules (emptiness, length, no 4-byte characters) live in
              validate.ts — see its header. The value is trimmed before the
              write (see `form.name` above), as on every other surface.

              No `maxLength` either: it would silently truncate a pasted name to
              255 characters, which is the same silent-coercion class as coercing
              the Count. The user gets what they typed, plus a message. */}
          <FormField
            legacyCreateSpacing
            label="Instance name"
            htmlFor={nameFieldId}
            required
            error={fieldError("name")}
          >
            <Input
              id={nameFieldId}
              value={name}
              placeholder="web-prod-08"
              onChange={(e) => setName(e.target.value)}
            />
          </FormField>
        </div>
        <div className={styles.col2}>
          {/* `instanceCountError` owns the floor, the ceiling and the
              whole-number rule; the message under the field states it. */}
          <FormField
            legacyCreateSpacing
            label="Count"
            htmlFor={countFieldId}
            error={fieldError("count")}
          >
            <Input
              id={countFieldId}
              value={count}
              numeric
              onChange={(e) => setCount(e.target.value)}
            />
          </FormField>
        </div>
        <div className={styles.col4}>
          <FormField legacyCreateSpacing label="Availability zone" htmlFor={azFieldId}>
            <PickerSurface state={azState}>
              <Select id={azFieldId} value={azSel} onChange={(e) => setAz(e.target.value)}>
                {azZones.map((o) => (<option key={o} value={o}>{o}</option>))}
              </Select>
            </PickerSurface>
          </FormField>
        </div>
      </div>

      <div className={styles.stack16}>
        {/* The label moves onto `FormField` so the floor message can reach the
            control: `FormField` wires `aria-invalid`/`aria-describedby` from
            `error` + `htmlFor`, and `Combobox` forwards both onto its input.
            Rendering the message beside the field instead would reach nobody. */}
        <FormField
          legacyCreateSpacing
          label="Flavor"
          htmlFor={flavorFieldId}
          required
          error={fieldError("flavor")}
        >
          <PickerSurface state={flavorState} onRetry={() => void flavorsQ.refetch()}>
            <Combobox
              id={flavorFieldId}
              aria-label="Flavor"
              value={flavor}
              displayValue={flavorDisplay}
              placeholder="Search flavors by name…"
              options={flavorOpts}
              onChange={setFlavor}
            />
          </PickerSurface>
        </FormField>
        {/* The picked flavor's name and specs are already the Combobox's own
            display value, so only the marker the control cannot carry — the
            image floor this flavor misses — stands under the field. */}
        {flBad ? (
          <span className={styles.undersized}>
            <Glyph name="alert" size={14} strokeWidth={1.8} />
            Undersized for this image.
          </span>
        ) : null}
      </div>
    </div>
  );

  /* ---- source body ---------------------------------------------------------- */
  const sourceBody = (
    <div className={styles.stack20}>
      <div>
        <FormField legacyCreateSpacing label="Boot source" required>
          <SegmentedControl
            value={source}
            onChange={(v) => setSource(v as typeof source)}
            options={[
              { value: "image", label: "Image", icon: <ImageIcon size={15} strokeWidth={1.7} /> },
              { value: "volume", label: "Volume", icon: <VolumeIcon size={15} strokeWidth={1.7} /> },
              { value: "snapshot", label: "Snapshot", icon: <SnapshotIcon size={15} strokeWidth={1.7} /> },
            ]}
          />
        </FormField>
        <div className={styles.tabsBelow}>{bootPicker}</div>
      </div>
    </div>
  );

  /* ---- advanced body ---------------------------------------------------------- */
  const advancedBody = (
    <div className={styles.stack24}>
      <div className={styles.stack14}>
        <span className={styles.advSub}>Placement</span>
        <div className={styles.grid12}>
          <div className={styles.col12}>
            <FormField legacyCreateSpacing label="Server group (affinity)" htmlFor={serverGroupFieldId}>
              <PickerSurface state={serverGroupState}>
                <Select id={serverGroupFieldId} value={serverGroupSel} onChange={(e) => setServerGroup(e.target.value)}>
                  {serverGroupLabels.map((o) => (<option key={o} value={o}>{o}</option>))}
                </Select>
              </PickerSurface>
            </FormField>
          </div>
        </div>
      </div>

      <div className={styles.advSection}>
        <span className={styles.advSub}>Bootstrap</span>
        <div className={styles.stack14}>
          <FormField legacyCreateSpacing label="Cloud-init user data">
            <Textarea
              rows={4}
              className="font-[family-name:var(--font-mono)]"
              placeholder={"#cloud-config\npackages:\n  - nginx"}
              value={userData}
              onChange={(e) => setUserData(e.target.value)}
            />
          </FormField>
        </div>
      </div>

      <div className={styles.advSection}>
        <span className={styles.advSub}>Metadata &amp; tags</span>
        {/* Four of twelve columns is one chip wide, so the two blocks are STACKED,
            each full width, in the subtitle's order — metadata first, then
            tags. */}
        <div className={styles.grid12}>
          <div className={styles.col12}>
            <FormField legacyCreateSpacing label="Metadata">
              {/* A placeholder is not an accessible name: axe reports it as an
                  unlabelled form element. The visible "Metadata" label belongs
                  to the PAIR, so `KeyValueSection` generates each row's own
                  per-row `aria-label`s itself. */}
              <KeyValueSection
                draft
                rows={metaRows.map((r) => ({ rowKey: r.id, key: r.key, value: r.value }))}
                noun="metadata"
                addLabel="Add metadata"
                onChange={(pairs) =>
                  setMetaRows((prev) => reconcileDraftRowIds(prev, pairs, nextRowId))
                }
              />
            </FormField>
          </div>
          <div className={styles.col12}>
            <FormField legacyCreateSpacing label="Tags" htmlFor={tagsFieldId}>
              <TagField
                id={tagsFieldId}
                tags={tags}
                rules="tag"
                placeholder="Add a tag…"
                onAdd={(t) => setTags(tags.concat(t))}
                onRemove={(t) => setTags(tags.filter((x) => x !== t))}
              />
            </FormField>
          </div>
        </div>
      </div>

      <div className={styles.advSection}>
        <span className={styles.advSub}>Data volume</span>
        <div className={styles.stack14}>
          <CheckRow
            checked={attachVol}
            onToggle={() => setAttachVol((v) => !v)}
            label="Attach a new data volume"
          />
          {attachVol ? (
            <div className={styles.stack16}>
              <div className={styles.grid12}>
                <div className={styles.col4}>
                  <FormField
                    legacyCreateSpacing
                    label={DATA_VOL_SIZE_LABEL}
                    htmlFor={volSizeFieldId}
                    required
                    error={fieldError("dataVolumeSize")}
                  >
                    <Input id={volSizeFieldId} value={volSize} numeric onChange={(e) => setVolSize(e.target.value)} />
                  </FormField>
                </div>
              </div>
              <DestructiveRow
                label="Delete this data volume when the instance is terminated"
                on={volDelOnTerm}
                toggle={() => setVolDelOnTerm((v) => !v)}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );

  /* ---- summary body ---------------------------------------------------------- */
  const summaryBody = (
    <>
      <div>
        <ReviewRow label="Name" value={name.trim() || "— (unnamed)"} danger={!name.trim()} grp="general" goTo={goTo} noTop />
        <ReviewRow label="Source" value={srcLabel} grp="source" goTo={goTo} />
        <ReviewRow
          label="Flavor"
          value={[fSel.id, `${fSel.cpu} vCPU`, `${fSel.ram} GB`, ...(fSel.disk ? [`${fSel.disk} GB`] : [])].join(" · ")}
          danger={flBad}
          grp="general"
          goTo={goTo}
        />
        <ReviewRow
          label="Networks"
          value={netLabel}
          danger={attachMode === "none"}
          grp="networks"
          goTo={goTo}
        />
        {attachMode !== "none" ? (
          <ReviewRow
            label="Floating IP"
            value={fipEnabled && wantFip ? `After create · ${fipSel || "—"}` : "No"}
            grp="networks"
            goTo={goTo}
          />
        ) : null}
        <ReviewRow
          label="Key pair"
          value={authLabel}
          grp="security"
          goTo={goTo}
        />
        <ReviewRow label="Security groups" value={sgLabel} grp="security" goTo={goTo} />
        {/* Absent on the snapshot-image path, as the control is: the rule is
            recorded in the snapshot's own bdm and the request does not carry
            one, so the Summary must not state a choice either. */}
        {effectiveBootSource === "image" ? (
          <ReviewRow
            label="Boot vol on delete"
            value={bootDelOnTerm ? "Delete (destructive)" : "Keep"}
            danger={bootDelOnTerm}
            grp="source"
            goTo={goTo}
          />
        ) : null}
        {/* An invalid Count shows what was TYPED, flagged — never a silently
            substituted 1 while the field still displays `0`. */}
        <ReviewRow
          label="Count"
          value={countError ? count.trim() || "— (empty)" : cnt > 1 ? `${cnt} (batch)` : String(cnt)}
          danger={!!countError}
          grp="general"
          goTo={goTo}
        />
        {/* A tag set typed in Advanced appears in the review step. It prints
            CHIPS, not a joined string: joining re-encodes what the editor just
            decoded, and a tag may contain a space. Omitted when there are no
            tags. */}
        {tags.length ? (
          <ReviewRow label="Tags" value={<TagList tags={tags} />} grp="advanced" goTo={goTo} />
        ) : null}
      </div>

      {warnings.length ? (
        <div className={styles.warnBox}>
          {warnings.map((w, i) => (
            <div key={i} className={styles.warnBoxRow}>
              <Glyph name="alert" size={15} strokeWidth={1.8} />
              {w}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );

  /* ---- footer cta -------------------------------------------------------- */
  // A submit error (quota 403, networks 400, image-not-active, name
  // collision, …) surfaces here; the form is editable so the user can resubmit.
  //
  // The label follows the batch count, which is worth knowing when automating
  // this screen: at Count > 1 the primary button renames itself, so a locator
  // pinned to the exact string "Create Instance" stops matching. An INVALID
  // count keeps the singular label rather than announcing a batch the form
  // will not submit.
  const ctaLabel = cnt > 1 ? `Create ${cnt} instances` : "Create Instance";

  /* ---- section headers' inline subtitle ----------------------------------- */
  // `CreateShell`'s blank-name treatment, which every create screen is an
  // instance of: a card subtitle says `unnamed`, a summary review row says
  // `— (unnamed)`. An empty string here would drop a leading separator into the
  // subtitle.
  const namedOrFallback = name.trim() || "unnamed";
  const generalSubtitle = `${namedOrFallback} · ${fSel.id || "—"}${azSel ? ` · ${azSel}` : ""}${cnt > 1 ? ` · ×${cnt}` : ""}`;
  const sourceSubtitle = `${namedOrFallback} · ${source}`;
  const networksSubtitle =
    attachMode === "network"
      ? (netSelNames.join(", ") || "none selected") + (fipEnabled && wantFip ? " · floating" : "")
      : attachMode === "port"
        ? "Port · " + portDisplay
        : "None";
  const securitySubtitle = `${keypair || "—"} · ${attachMode === "port" ? "SGs from port" : sgLabel}`;

  // Each section carries ITS OWN first message. `CreateShell` reads that
  // verbatim as the footer's CTA reason when exactly one section is errored,
  // and shows "N fields need attention" when more than one is — its deliberate
  // aggregate, which this screen does not override.
  const sections: CreateSection[] = [
    {
      id: "general",
      label: "General",
      subtitle: generalSubtitle,
      collapsible: true,
      error: groupError("general"),
      body: generalBody,
    },
    {
      id: "source",
      label: "Source",
      subtitle: sourceSubtitle,
      collapsible: true,
      error: groupError("source"),
      body: sourceBody,
    },
    {
      id: "networks",
      label: "Networks",
      subtitle: networksSubtitle,
      collapsible: true,
      error: groupError("networks"),
      body: networksBody,
    },
    {
      id: "security",
      label: "Security",
      subtitle: securitySubtitle,
      collapsible: true,
      error: groupError("security"),
      body: securityBody,
    },
    {
      id: "advanced",
      label: "Advanced",
      subtitle: "placement, bootstrap, batch",
      collapsible: true,
      error: groupError("advanced"),
      body: advancedBody,
    },
    {
      id: "summary",
      label: "Summary",
      subtitle: "review before launch",
      collapsible: true,
      error: groupError("summary"),
      body: summaryBody,
    },
  ];

  return (
    <CreateShell
      backHref="/servers"
      backLabel="Instances"
      title="Create Instance"
      sections={sections}
      open={open}
      onOpenChange={(id, isOpen) => setOpen((o) => ({ ...o, [id]: isOpen }))}
      footprint={
        /* The ONE place the instance footprint is stated: the sticky footer is
           visible the whole way down the form, whereas a grid inside the
           Summary section would only show while that section is open and
           scrolled into view. Units say "GB RAM" and "GB disk", not "GB": the
           footprint has no label row, so two bare "GB" figures side by side would
           be unreadable. */
        <CreateFootprint
          metrics={[
            countMetric(cnt, "instance"),
            gaugeMetric(foot.vcpu, "vCPU"),
            gaugeMetric(foot.ram, "GB RAM"),
            gaugeMetric(foot.disk, "GB disk"),
          ]}
        />
      }
      ctaLabel={ctaLabel}
      onSubmit={launch}
    />
  );
}
