"use client";

/**
 * VolumesCreateClient.tsx — Volume (Cinder) create screen.
 *
 * A single-page accordion of General · Source · Advanced · Summary on a
 * scroll-spy rail, a sticky resource-footprint footer (the figures quota
 * counts), the source-type branch (Empty · From image · From snapshot · Clone
 * volume) revealing its picker + setting the size floor, and grow-from-source
 * size validation.
 *
 * There is no full-page provisioning view. On submit the form starts a
 * background tracked op ("Creating volume {name}" → poll available → "created")
 * and navigates straight to /volumes — the in-flight feedback lives entirely on
 * the global toast (see useVolumeCreateLauncher).
 *
 * The three source pickers are the async-picker contract — `ChoiceList` over
 * the live set with its real `PickerState`, not a native <select> holding a fake
 * "Loading…" / "None available" row that reads as a choosable source. The
 * source's two facts do not share one string (name → title, size →
 * description), so nothing parses a size back out of display copy; a
 * deep-linked source the project no longer has is LISTED and held closed with
 * its reason. Bootable is not a General field: it is derived, and Summary
 * carries it.
 *
 * Validation: every client-side rule on this screen is composed from the
 * product's one shared module, `src/lib/validation/field-rules.ts` — no local
 * regex, no local message. The rules apply as the user types rather than being
 * deferred behind a `touched` flag: a refused input marks its field, states the
 * rule under it through `FormField`'s `error` prop (which is what generates
 * `aria-invalid`, `aria-describedby` and `role="alert"` — a loose <span> beside
 * the field reaches nobody), and disables the CTA with the SAME string as its
 * reason via `sections[].error`. One rule, one string, two renderings that cannot drift.
 *
 * The outer chrome (header, section cards, scroll-spy rail, sticky footer) is
 * the shared `CreateShell` pattern — this file only supplies the 4 sections'
 * field content and business logic (SRC table, parseGiB, size/source
 * validation). The Summary section's "Edit" links keep their own
 * `useCreateScrollSpy` instance (independent of the one `CreateShell` uses
 * internally for its rail) since `CreateShell` doesn't expose its internal
 * `goTo` — both read/write the same `#grp-<id>` DOM ids, so they stay in sync
 * (see CreateShell.tsx's own doc comment and useCreateScrollSpy.ts's doc
 * comment for the rationale).
 */

import { useEffect, useId, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SelectableCard } from "@/components/ui/selectable-card";
import { Textarea } from "@/components/ui/textarea";
import { CreateShell, type CreateSection } from "@/components/patterns/CreateShell";
import { CreateFootprint, countMetric, gaugeMetric } from "@/components/patterns/CreateFootprint";
import { ChoiceList, type ChoiceListOption } from "@/components/patterns/FormDialog";
import { FormField } from "@/components/patterns/FormField";
import { KeyValueSection } from "@/components/patterns/KeyValueSection";
import { useCreateScrollSpy } from "@/hooks/use-create-scroll-spy";
import {
  astralCharError,
  maxLengthError,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";

import {
  type PickerOptions,
  type VolumeTypeOption,
  useVolumeImagePicker,
  useVolumeSnapshotPicker,
  useVolumeClonePicker,
  useVolumeTypesPicker,
  useVolumeAvailabilityZones,
} from "@/hooks/use-volume-pickers";
import { useVolumeCreateLauncher, type VolumeCreateForm } from "@/hooks/use-create-volume";
import { reconcileDraftRowIds } from "@/app/[type]/new/_lib/draft-row-ids";
import { nextRowId } from "@/lib/utils";

import { Glyph, ImageIcon, SnapshotIcon, VolumeGlyph } from "@/components/icons";
import styles from "./servers-create.module.css";

/** One user-entered metadata pair. `id` exists only as a React key. */
type MetaRow = { id: string; key: string; value: string };

const GROUP_ORDER = ["general", "source", "advanced", "summary"] as const;
type GroupId = (typeof GROUP_ORDER)[number];

type SourceKind = "empty" | "image" | "snapshot" | "clone";
type SourcedKind = Exclude<SourceKind, "empty">;

// Per-kind picker copy in one place: the field label, and the nouns the picker's
// own placeholder / empty / error / not-found sentences are built from.
const SRC_COPY: Record<SourcedKind, { label: string; plural: string; singular: string }> = {
  image: { label: "Source image", plural: "images", singular: "image" },
  snapshot: { label: "Source snapshot", plural: "snapshots", singular: "snapshot" },
  // Form-field labels are sentence case (docs/UI-CONVENTIONS.md, "Copy, casing and
  // terminology"), so "Source volume", like its two sibling labels.
  clone: { label: "Source volume", plural: "volumes", singular: "volume" },
};

// Volume-type catalog — extra_specs drive encrypted (display-only). Last-
// resort display only, for when NO live Cinder types exist at all (offline /
// mock — see useVolumeTypesPicker). Shaped exactly like the live
// VolumeTypeOption (id === name here, there being no separate real id) so the
// SAME resolve/display/submit code path handles both — never a distinct
// fallback identity.
const VTYPES: VolumeTypeOption[] = [
  { id: "SSD · general", name: "SSD · general", encrypted: false },
  { id: "SSD · high-IOPS", name: "SSD · high-IOPS", encrypted: false },
  { id: "NVMe · high-IOPS", name: "NVMe · high-IOPS", encrypted: false },
  { id: "HDD · capacity", name: "HDD · capacity", encrypted: false },
  { id: "Encrypted-LUKS · SSD", name: "Encrypted-LUKS · SSD", encrypted: true },
];

// A type name shaped like an API token (Cinder's un-renamed built-in default,
// e.g. `__DEFAULT__`, or any SCREAMING_SNAKE name) is rendered verbatim as its
// option label — never relabeled, never suffixed — but explained via an
// optgroup header rather than left to read as just another tier (a grouped
// picker, not a name suffix). One group only when there is nothing to separate
// (the operator renamed it away from the token shape).
const TOKEN_NAME = /^__.+__$|^[A-Z0-9]+(_[A-Z0-9]+)+$/;

// Cinder's own limits: name and description are each capped at 255 characters
// (upstream source; not observed).
const MAX_NAME = 255;
const MAX_DESCRIPTION = 255;

// The field's own visible label, reused verbatim as the validation label so the
// rule names the field the user is looking at — and so the CTA reason, which
// sits in the sticky footer a scroll away from the field, still says what the
// number is measured in ("Size (GiB) must be at least 200").
const SIZE_LABEL = "Size (GiB)";

// `__DEFAULT__` is Cinder's internal fallback type name, not a tier anyone
// chose, so it is hidden. Creating with no volume_type at all resolves to
// exactly what this type does, so hiding it costs no capability.
// Matched by the EXACT name, never by TOKEN_NAME's shape: an operator's own
// `HIGH_IOPS` is a real tier and must stay offerable.
const CINDER_INTERNAL_TYPE = "__DEFAULT__";

// Last-resort floor for a value the picker does not carry: a `?clone=` deep link
// whose volume is gone still names the size it was opened for. This is the ONLY
// place a size is read out of a string — every listed option carries `size` as a
// field.
function parseGiB(s: string): number {
  const m = String(s).match(/(\d+)\s*GiB/);
  return m ? parseInt(m[1], 10) : 1;
}

/** The selected source's size floor: the option's own `size` field, never its copy. */
function srcGiB(p: PickerOptions, value: string): number {
  return p.byLabel[value]?.size ?? parseGiB(value);
}

/* --------------------------------- helpers -------------------------------- */

function ReviewRow({ label, value, danger, grp, goTo, noTop }: { label: string; value: React.ReactNode; danger?: boolean; grp: GroupId; goTo: (id: GroupId) => void; noTop?: boolean }) {
  return (
    <div className={`${styles.reviewRow} ${noTop ? styles.reviewRowNoTop : ""}`}>
      <span className={styles.reviewKey}>{label}</span>
      <span className={`${styles.reviewVal} ${danger ? styles.reviewValDanger : ""}`}>{value}</span>
      <button type="button" className={styles.editBtn} onClick={() => goTo(grp)}>Edit</button>
    </div>
  );
}

/* -------------------------------- component ------------------------------- */

export function VolumesCreateClient() {
  const search = useSearchParams();
  const descId = useId();
  const nameId = useId();
  const sizeId = useId();
  const vtypeId = useId();
  const azId = useId();
  // One shared id for the source picker: the three variants (image/snapshot/
  // clone) are mutually exclusive — only one ever renders at a time — so a
  // single stable id is the same accessibility contract as three separate ones.
  const srcPickerId = useId();

  const [open, setOpen] = useState<Record<string, boolean>>({
    general: true,
    source: true,
    // Advanced (description/metadata, both optional) starts collapsed —
    // General/Source/Summary are the only sections open at rest.
    advanced: false,
    summary: true,
  });

  // Deep-link: "Clone volume" preselects the source (the value is the clone
  // picker's own label, "name · NN GiB"). Seeded as INITIAL STATE, not in a
  // mount effect: the picker-sync effects below fire in that same first commit
  // with their own pre-effect view of the state, so an effect-seeded source
  // would be overwritten by `clonePicker.labels[0]` — the source would silently
  // vanish from a picker the URL says it is in.
  const cloneParam = search.get("clone");
  // The deep link is the only place a size is read out of a string — it is the
  // URL parameter being split into the facts it carried, not an option's own
  // display copy being re-parsed.
  const cloneGiB = cloneParam?.match(/(\d+)\s*GiB/)?.[1];

  const [source, setSource] = useState<SourceKind>(cloneParam ? "clone" : "empty");
  // A clone deep link arrives as "<name> · <n> GiB"; its name half seeds a
  // default so the clone form opens named, the way the Snapshot and Backup
  // dialogs already do. Empty for every other source — there is nothing to
  // derive a name from.
  const [name, setName] = useState(() => {
    const src = cloneParam?.split(" · ")[0]?.trim();
    return src ? `${src}-clone` : "";
  });
  // Safe defaults: an Empty volume starts at 10 GiB. While the size is UNTOUCHED
  // it follows the selected source's minimum; the first explicit edit sets
  // `sizeTouched` and the size is never silently changed after.
  const [size, setSize] = useState(cloneGiB ?? "10");
  // The deep-linked size is an explicit choice — born touched, so a later source
  // switch never silently overwrites it.
  const [sizeTouched, setSizeTouched] = useState(!!cloneGiB);
  // Holds a Cinder type id — resolved defensively via `selectedVtype` below so
  // a stale/absent value here can never reach the select, the summary, or the
  // submit payload. Seeded empty: the very first render (before
  // any live/static list is known) falls through to `vtypeList[0]` anyway.
  const [vtype, setVtype] = useState("");
  /** Set on the first explicit type pick, so the clone-inherit rule never
   *  overwrites a choice the operator made themselves. */
  const [vtypeTouched, setVtypeTouched] = useState(false);
  const [az, setAz] = useState("fra1-a");
  const [imageRef, setImageRef] = useState("");
  const [snapshotId, setSnapshotId] = useState("");
  const [sourceVolid, setSourceVolid] = useState(cloneParam ?? "");
  const [desc, setDesc] = useState("");
  /** Metadata rows carry their own id so a row removed from the middle does not
   *  hand its DOM — and the caret sitting in it — to the row that follows. */
  const [metaRows, setMetaRows] = useState<MetaRow[]>([]);

  // ── live data ───────────────────────────────────────────────────────────────
  const imagePicker = useVolumeImagePicker();
  const snapPicker = useVolumeSnapshotPicker();
  const clonePicker = useVolumeClonePicker();
  const { types: liveTypes } = useVolumeTypesPicker();
  const { zones: liveZones } = useVolumeAvailabilityZones();
  // Submit → background tracked op + navigate to /volumes (no provisioning view).
  const startCreate = useVolumeCreateLauncher();

  // The clone source's own volume-type NAME (the picker carries it), resolved to
  // a real type id by the seeding effect below so a clone opens on its source's
  // tier. Undefined until the picker has loaded, or for a `?clone=` deep link
  // whose volume the picker does not carry — both fall through to the default.
  const cloneSourceType =
    source === "clone" ? clonePicker.byLabel[sourceVolid]?.volumeType : undefined;

  // Live volume types / AZs, falling back to the static lists only until the
  // live lists arrive (never shown alongside live data). Each entry keeps its
  // real Cinder type id (never remapped to its name).
  // Cinder's internal fallback type is filtered out of the offered list. The
  // guard matters: hiding it must never leave the required picker with nothing
  // live, because an empty live list falls through to the static types, whose
  // ids are not real Cinder ids and would break the create. When the ONLY live
  // type is `__DEFAULT__`, it is offered.
  const offeredTypes = liveTypes.filter((t) => t.name !== CINDER_INTERNAL_TYPE);
  const vtypeList: VolumeTypeOption[] =
    offeredTypes.length > 0 ? offeredTypes : liveTypes.length > 0 ? liveTypes : VTYPES;
  // Memoized so the sync effect below depends on a STABLE list: rebuilt every
  // render, it re-ran (and re-scanned the list) on every keystroke in the form.
  const azList = useMemo(
    () => (liveZones.length > 0 ? liveZones : ["fra1-a", "fra1-b", "fra1-c"]),
    [liveZones],
  );

  // Grouped picker options: "Tiers" (operator-named types) + "Deployment
  // built-in" (token-shaped types) — only when a token-shaped type is present.
  const tokenVtypes = useMemo(() => vtypeList.filter((t) => TOKEN_NAME.test(t.name)), [vtypeList]);
  const namedVtypes = useMemo(() => vtypeList.filter((t) => !TOKEN_NAME.test(t.name)), [vtypeList]);

  // Sync each selection to its live list once it loads (when the current value
  // is not a valid option). Clone only auto-fills when empty so a deep-link /
  // user pick is preserved.
  useEffect(() => {
    // Settle `vtype` to the derived selection (below) so it stays a real id
    // across renders. Not load-bearing for consistency: `selectedVtype` (not this
    // raw state) is what the select/summary/submit all read, so there is
    // never a render where they can disagree.
    // Seed the safe 'General' type by NAME when the current value isn't a valid
    // option: Cinder's `is_default` can be a high-performance tier, so the type
    // literally named "General" is preferred. Without a General type the seed
    // falls back to `is_default`, then the first entry. OpenStack carries no
    // semantic tier signal, so the name is the only key.
    // A CLONE inherits its source's type. Cloning is "duplicate this volume",
    // so falling through to the General/default seed below would silently move
    // the copy onto a different storage tier (and a different QoS) than the
    // volume it was copied from. Applies only while the operator has not picked
    // a type themselves — the `sizeTouched` idiom, so an explicit choice always
    // wins.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync selection to the live list once it loads
    if (vtypeList.length > 0 && !vtypeList.some((t) => t.id === vtype)) {
      const inherited =
        source === "clone" && !vtypeTouched && cloneSourceType
          ? vtypeList.find((t) => t.name === cloneSourceType)
          : undefined;
      setVtype(
        (inherited ??
          vtypeList.find((t) => /^general$/i.test(t.name)) ??
          vtypeList.find((t) => t.isDefault) ??
          vtypeList[0]).id,
      );
    }
  }, [vtypeList, vtype, source, vtypeTouched, cloneSourceType]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync selection to the live list once it loads
    if (azList.length > 0 && !azList.includes(az)) setAz(azList[0]);
  }, [azList, az]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync selection to the live list once it loads
    if (imagePicker.labels.length > 0 && !imagePicker.labels.includes(imageRef)) setImageRef(imagePicker.labels[0]);
  }, [imagePicker.labels, imageRef]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync selection to the live list once it loads
    if (snapPicker.labels.length > 0 && !snapPicker.labels.includes(snapshotId)) setSnapshotId(snapPicker.labels[0]);
  }, [snapPicker.labels, snapshotId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync selection to the live list once it loads
    if (clonePicker.labels.length > 0 && sourceVolid === "") setSourceVolid(clonePicker.labels[0]);
  }, [clonePicker.labels, sourceVolid]);

  // The ONE resolved type entry — derived synchronously from the CURRENT
  // vtypeList, in the SAME render that produces it. The select's rendered
  // `value`, the summary/subtitle/footprint text, and the submitted
  // `volume_type` all read this single value, so none of them can ever show
  // a type absent from vtypeList or disagree with each other: unlike a
  // post-render "reset effect", there is no intermediate render where a stale
  // `vtype` could reach the DOM or the payload.
  const selectedVtype = vtypeList.find((t) => t.id === vtype) ?? vtypeList[0] ?? VTYPES[0];
  const typeEncrypted = selectedVtype.encrypted;

  /** Resolve the selected source's live UUID for the create payload. */
  const selectedSourceId = (): string | undefined => {
    if (source === "image") return imagePicker.byLabel[imageRef]?.id;
    if (source === "snapshot") return snapPicker.byLabel[snapshotId]?.id;
    if (source === "clone") return clonePicker.byLabel[sourceVolid]?.id;
    return undefined;
  };

  // The picker (and its selected value) behind the CURRENT source kind — the one
  // the size floor, the picker field and the source's own validity all read.
  const activePicker: PickerOptions | null =
    source === "image" ? imagePicker : source === "snapshot" ? snapPicker : source === "clone" ? clonePicker : null;
  const activeValue = source === "image" ? imageRef : source === "snapshot" ? snapshotId : source === "clone" ? sourceVolid : "";

  // A source the picker LOADED but does not carry — a `?clone=` deep link whose
  // volume has been deleted since. Distinct from "still loading" and from "none
  // available at all": the list came back fine, the referenced source is gone.
  const srcMissing =
    !!activePicker && activePicker.state === "ready" && activeValue !== "" && !activePicker.byLabel[activeValue];
  // A missing source has no option to read its `name` off, so the name comes
  // back out of the `?clone=` PARAMETER — splitting the deep link into the fact
  // it carried, which is not the same thing as re-parsing an option's own
  // display copy.
  const missingName = activeValue.split(" · ")[0];

  // The accordion subtitle and the Summary row RECOMPOSE the picker's two facts
  // (name, then size) rather than reusing a display string that fused them.
  const srcLabel = (p: PickerOptions, value: string): string => {
    const e = p.byLabel[value];
    return e ? `${e.name} · ${e.sizeText}` : value;
  };

  const SRC: Record<SourceKind, { floor: number; bootable: boolean | "inherited"; label: string }> = {
    empty: { floor: 1, bootable: false, label: "Empty volume" },
    image: { floor: srcGiB(imagePicker, imageRef), bootable: true, label: srcLabel(imagePicker, imageRef) },
    snapshot: { floor: srcGiB(snapPicker, snapshotId), bootable: "inherited", label: srcLabel(snapPicker, snapshotId) },
    clone: { floor: srcGiB(clonePicker, sourceVolid), bootable: "inherited", label: srcLabel(clonePicker, sourceVolid) },
  };
  const sc = SRC[source];
  // A source that is gone claims no floor of its own — the URL's word for its
  // size is not evidence the volume still has one.
  const sizeFloor = srcMissing ? 1 : sc.floor;
  const sourceSummary = srcMissing ? `${missingName} · not found` : sc.label;
  // `Number`, not `parseInt`: `parseInt("1.5", 10)` is 1, which is exactly how
  // a 1.5 GiB request would silently become a 1 GiB volume. Nothing rounds
  // here — a fractional size is refused below and never reaches the payload at
  // all.
  const sizeNum = Number(size);
  // Booleans on the create wizard read Enabled / Disabled, not Yes / No. The
  // value and the hint are two pieces and BOTH vary by source: the value says
  // whether the volume will boot, and a muted hint says why (a static hint
  // would be wrong on the empty branch, where nothing is derived from any
  // source).
  //
  // The em-dash on the `inherited` branch is deliberate, not a placeholder:
  // bootability genuinely is not known until the source is resolved.
  const derivedBootable = sc.bootable === true ? "Enabled" : sc.bootable === "inherited" ? "—" : "Disabled";
  const bootableHint = sc.bootable === true ? "from the image" : sc.bootable === "inherited" ? "inherited from the source" : "empty volume";

  /* ---- field rules — src/lib/validation/field-rules.ts, and nowhere else --- */
  // One composed rule per field, chained with `??` so the user sees one message
  // at a time, and ONE string per rule: the value below feeds the field's own
  // `FormField.error` AND, through `sections[].error`, `CreateShell`'s CTA
  // reason — the two renderings cannot drift in wording or punctuation.
  // Applied as the user types, not deferred: a refused input marks its field,
  // states the rule under it and disables the CTA with the reason on screen,
  // rather than leaving an enabled button that swallows the click.
  const nameError = maxLengthError(name, MAX_NAME, "Name") ?? astralCharError(name, "Name");
  // Guarded on BOTH fields. Create volume snapshot and Create volume backup guard
  // their Cinder description columns, and Security Group guards Neutron's.
  // Leaving this one field unguarded would refuse the same character class on
  // one Cinder description and forward it on another. The backing store is the
  // same utf8mb3 one behind every such column (upstream source; not observed),
  // so the guard is consistent with backend behaviour rather than stricter than
  // it.
  const descError =
    maxLengthError(desc, MAX_DESCRIPTION, "Description") ?? astralCharError(desc, "Description");
  // Whole numbers only, at least the source's floor, and NO client-side ceiling:
  // the real ceiling is the project's dynamic Cinder quota, and its verbatim
  // fault is the right answer.
  const sizeError =
    requiredError(size, SIZE_LABEL) ??
    numberRangeError(size, { min: sizeFloor, integer: true }, SIZE_LABEL);

  // A non-empty source needs a resolvable live UUID before create is allowed.
  const sourceBlocked = source !== "empty" && !selectedSourceId();
  const srcCopy = source === "empty" ? null : SRC_COPY[source];
  const sourceError =
    !sourceBlocked || !srcCopy
      ? undefined
      : srcMissing
        ? `Choose a source ${srcCopy.singular} that exists`
        : activePicker?.state === "loading"
          ? `Wait for the ${srcCopy.plural} to load`
          : // A picker that FAILED has not told us the project has no sources —
            // the list never arrived. Saying "none is available" here would
            // contradict the picker's own `Couldn't load …` + Retry directly
            // above it, and this reason stays on screen rather than being
            // revealed by a click.
            activePicker?.state === "error"
            ? `Retry loading the ${srcCopy.plural}`
            : "No source is available yet";

  // The default size for a source: an Empty volume starts at 10 GiB; a sourced
  // type starts at its floor (image min_disk / snapshot / source-volume size).
  // Used to reset the size on a source switch while it's untouched.
  const srcDefault = (src: SourceKind): number =>
    src === "empty"
      ? 10
      : src === "image"
        ? srcGiB(imagePicker, imageRef)
        : src === "snapshot"
          ? srcGiB(snapPicker, snapshotId)
          : srcGiB(clonePicker, sourceVolid);

  // The first explicit edit marks the size touched — it is never silently
  // changed afterward.
  const editSize = (v: string) => {
    setSize(v);
    setSizeTouched(true);
  };

  // Source cards: switch the source, and while the size is untouched reset it
  // to the new source's minimum.
  const pickSource = (src: SourceKind) => {
    setSource(src);
    if (!sizeTouched) setSize(String(srcDefault(src)));
  };

  // A source-picker change: while the size is untouched and this picker is the
  // active source, the size follows the newly selected source's floor.
  const pickImage = (label: string) => {
    setImageRef(label);
    if (!sizeTouched && source === "image") setSize(String(srcGiB(imagePicker, label)));
  };
  const pickSnapshot = (label: string) => {
    setSnapshotId(label);
    if (!sizeTouched && source === "snapshot") setSize(String(srcGiB(snapPicker, label)));
  };
  const pickClone = (label: string) => {
    setSourceVolid(label);
    if (!sizeTouched && source === "clone") setSize(String(srcGiB(clonePicker, label)));
  };

  // Independent scroll-spy instance for the Summary section's "Edit" links —
  // CreateShell drives its own rail with its own internal instance; both read
  // the same DOM `#grp-<id>` ids so they stay in sync (see file-header comment).
  const { goTo: scrollGoTo } = useCreateScrollSpy([...GROUP_ORDER]);
  const goTo = (id: GroupId) => {
    setOpen((o) => (o[id] ? o : { ...o, [id]: true }));
    scrollGoTo(id);
  };

  const launch = () => {
    // The CTA is already disabled while any of these is set (CreateShell derives
    // that from `sections[].error`), so this is the belt-and-braces guard: an
    // invalid form NEVER reaches the write, whatever route the submit came by.
    if (nameError || sizeError || descError || sourceError) return;
    const form: VolumeCreateForm = {
      name,
      size: sizeNum,
      // The resolved type's real Cinder id — Cinder resolves it unambiguously
      // (never its display name, and never a different fallback entry than
      // what the select/summary showed).
      volumeType: selectedVtype.id,
      availabilityZone: az,
      description: desc,
      metadata: Object.fromEntries(
        metaRows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value]),
      ),
      imageRef: source === "image" ? selectedSourceId() : undefined,
      snapshotId: source === "snapshot" ? selectedSourceId() : undefined,
      sourceVolid: source === "clone" ? selectedSourceId() : undefined,
    };
    // Fire the background tracked op and leave for the list — the toast carries
    // the create from "Creating volume {name}" to its terminal state.
    startCreate(form);
  };

  /* ---- source picker ---- */
  // The async-picker contract — `ChoiceList` over the live set, with the three
  // picker states carried honestly instead of a native <select> holding a fake
  // "Loading…" / "None available" option that reads as a choosable source.
  const srcOptions = (p: PickerOptions, current: string, copy: { singular: string }): ChoiceListOption[] => {
    const rows: ChoiceListOption[] = p.labels.map((l) => ({
      value: l,
      title: p.byLabel[l].name,
      description: p.byLabel[l].sizeText,
    }));
    // A deep-linked source the project no longer has is LISTED and held closed
    // with its reason — rather than silently vanishing from a picker the URL
    // says it is in.
    if (srcMissing) {
      rows.unshift({
        value: current,
        title: missingName,
        description: "not found",
        disabled: true,
        disabledReason: `This ${copy.singular} no longer exists in this project. Choose another source.`,
      });
    }
    return rows;
  };
  const onPickSource =
    source === "image" ? pickImage : source === "snapshot" ? pickSnapshot : pickClone;
  const srcPicker =
    activePicker && srcCopy ? (
      // The blocking reason is the FormField's `error` — the same string the
      // section (and so the CTA) carries. A loose red <span> beside the field
      // would reach nobody: `role="alert"` and the control's
      // `aria-invalid`/`aria-describedby` are generated here and only here.
      <FormField
        legacyCreateSpacing
        label={srcCopy.label}
        htmlFor={srcPickerId}
        required
        error={sourceError}
      >
        <ChoiceList
          id={srcPickerId}
          value={activeValue}
          onChange={onPickSource}
          options={srcOptions(activePicker, activeValue, srcCopy)}
          state={activePicker.state}
          onRetry={activePicker.refetch}
          placeholder={`Search ${srcCopy.plural}…`}
          emptyMessage={`No ${srcCopy.plural} are available in this project yet.`}
          errorMessage={`Couldn’t load ${srcCopy.plural}.`}
        />
      </FormField>
    ) : null;

  const sections: CreateSection[] = [
    {
      id: "general",
      label: "General",
      subtitle: `${name || "unnamed"} · ${size} GiB · ${selectedVtype.name}`,
      collapsible: true,
      // The section carries the first errored field's own message, so the CTA
      // reason and the field's message are one string.
      error: nameError ?? sizeError,
      body: (
        // The General card spaces its rows 18px apart (`.stack18`), not the 20px of
        // `servers-create.module.css`'s `.stack20`, which belongs to servers-create's
        // own General/Source cards.
        <div className={styles.stack18}>
          <div className={styles.grid12}>
            <div className={styles.col7}>
              <FormField legacyCreateSpacing label="Name" htmlFor={nameId} error={nameError}>
                <Input id={nameId} value={name} placeholder="data-prod-02" onChange={(e) => setName(e.target.value)} />
              </FormField>
            </div>
            <div className={styles.col5}>
              {/* The message goes through `error`, never beside the field: that
                  is what wires the input's `aria-invalid`/`aria-describedby` and
                  the `role="alert"` on the message (a hand-rolled <div> would
                  reach no assistive technology at all). The rule owns the floor
                  and the whole-number check; NO ceiling — that is the project's
                  Cinder quota, whose verbatim fault is the right answer. `numeric`,
                  not `type="number"`: the native number input drops `abc` before
                  React sees it, so the rule would only ever see blank. */}
              <FormField legacyCreateSpacing label={SIZE_LABEL} htmlFor={sizeId} required error={sizeError}>
                <Input id={sizeId} value={size} numeric onChange={(e) => editSize(e.target.value)} />
              </FormField>
            </div>
          </div>
          {/* NOT `.divTop`: the Volume-type/AZ row has no border-top/padding-top
              of its own; `.divTop` would add a divider + 18px of padding. */}
          <div className={styles.grid12}>
            <div className={styles.col7}>
              <FormField legacyCreateSpacing
                label="Volume type"
                htmlFor={vtypeId}
                required
              >
                {/* Bound to the resolved entry's id — always one of the options
                    below, in every render, never the raw (possibly stale)
                    `vtype` state. */}
                <Select id={vtypeId} value={selectedVtype.id} onChange={(e) => { setVtypeTouched(true); setVtype(e.target.value); }}>
                  {/* The default type is MARKED ' (default)' in the list. With several
                      types and no marker the operator cannot tell which one is the
                      default.

                      The marker tracks `isDefault` (Cinder `is_default`), which is
                      deliberately NOT the same thing as which entry is PRE-SELECTED
                      above: the preselection prefers the type named "General",
                      because `is_default` can be a high-performance tier. Two
                      separate ideas — do not "fix" the marker to follow the
                      selection. */}
                  {tokenVtypes.length > 0 ? (
                    <>
                      <optgroup label="Tiers">
                        {namedVtypes.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}{t.isDefault ? " (default)" : ""}</option>
                        ))}
                      </optgroup>
                      <optgroup label="Deployment built-in">
                        {tokenVtypes.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}{t.isDefault ? " (default)" : ""}</option>
                        ))}
                      </optgroup>
                    </>
                  ) : (
                    vtypeList.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}{t.isDefault ? " (default)" : ""}</option>
                    ))
                  )}
                </Select>
              </FormField>
              {typeEncrypted ? (
                <div className={styles.fieldNote}>
                  {/* Set in the heading face at semibold, not the body face the
                      sibling hints use — it names the type's own property, not
                      advice about it. */}
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontFamily: "var(--font-heading)", fontWeight: "var(--fw-semibold)" as React.CSSProperties["fontWeight"], fontSize: "var(--fs-xs)", color: "var(--text-body)" }}>
                    <Glyph name="lock" size={13} strokeWidth={1.8} />
                    Encrypted (LUKS)
                  </span>
                </div>
              ) : null}
            </div>
            <div className={styles.col5}>
              <FormField legacyCreateSpacing label="Availability zone" htmlFor={azId}>
                <Select id={azId} value={az} onChange={(e) => setAz(e.target.value)}>
                  {azList.map((z) => (<option key={z} value={z}>{z}</option>))}
                </Select>
              </FormField>
              <div className={styles.hint}>Storage is single-zone. Match your instance’s availability zone to attach.</div>
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "source",
      label: "Source",
      subtitle: sourceSummary,
      collapsible: true,
      error: sourceError,
      body: (
        // Same 18px row spacing as General above (`.stack18`), not `.stack20`'s
        // 20px.
        <div className={styles.stack18}>
          <FormField legacyCreateSpacing label="Source type" required>
            <div className={styles.stack12} style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0,1fr))", gap: 12 }}>
              <SelectableCard multi={false} name="source" value="empty" selected={source === "empty"} onToggle={() => pickSource("empty")} icon={<Glyph name="folderOpen" size={18} />} title="Empty" description="A blank volume" aria-label="Empty" />
              <SelectableCard multi={false} name="source" value="image" selected={source === "image"} onToggle={() => pickSource("image")} icon={<ImageIcon size={18} strokeWidth={1.7} />} title="From image" description="Bootable, copy-on-write" aria-label="From image" />
              <SelectableCard multi={false} name="source" value="snapshot" selected={source === "snapshot"} onToggle={() => pickSource("snapshot")} icon={<SnapshotIcon size={18} strokeWidth={1.7} />} title="From snapshot" description="Restore a point-in-time copy" aria-label="From snapshot" />
              <SelectableCard multi={false} name="source" value="clone" selected={source === "clone"} onToggle={() => pickSource("clone")} icon={<VolumeGlyph icon="clone" size={18} />} title="Clone volume" description="Duplicate an existing volume" aria-label="Clone volume" />
            </div>
          </FormField>
          {srcPicker ? (
            <div className={styles.divTop} style={{ paddingTop: 18 }}>
              {srcPicker}
              <div className={`${styles.infoNote} ${styles.infoNoteSpaced}`}>
                <span className={styles.infoNoteIcon}><Glyph name="info" size={15} /></span>
                <span>
                  {source === "image"
                    ? `Copy-on-write from the image, so the new volume is bootable. Size must be at least the image’s minimum disk size (${sizeFloor} GiB).`
                    : `Size is locked to at least the source’s ${sizeFloor} GiB. You can grow it, not shrink it.`}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      ),
    },
    {
      id: "advanced",
      label: "Advanced",
      subtitle: "description, metadata",
      collapsible: true,
      error: descError,
      body: (
        <div className={styles.stack22}>
          <FormField legacyCreateSpacing label="Description" htmlFor={descId} error={descError}>
            <Textarea id={descId} rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </FormField>
          <div className={styles.divTop}>
            <FormField legacyCreateSpacing label="Metadata">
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
        </div>
      ),
    },
    {
      id: "summary",
      label: "Summary",
      subtitle: "review before create",
      collapsible: true,
      body: (
        <div>
          <ReviewRow label="Name" value={name || "— (unnamed)"} grp="general" goTo={goTo} noTop />
          <ReviewRow label="Source" value={sourceSummary} danger={srcMissing} grp="source" goTo={goTo} />
          <ReviewRow label="Size" value={`${size} GiB`} danger={!!sizeError} grp="general" goTo={goTo} />
          <ReviewRow label="Volume type" value={selectedVtype.name} grp="general" goTo={goTo} />
          {/* Enabled/Disabled, not Yes/No. The LUKS detail is already carried by
              the field note in the General section. */}
          <ReviewRow label="Encrypted" value={typeEncrypted ? "Enabled" : "Disabled"} grp="general" goTo={goTo} />
          {/* The value plus its muted hint, saying why the volume is or is not
              bootable. */}
          <ReviewRow
            label="Bootable"
            value={<span style={{ display: "inline-flex", alignItems: "baseline", gap: 7, flexWrap: "wrap" }}>{derivedBootable}<span style={{ fontSize: 12, color: "var(--text-muted)" }}>{bootableHint}</span></span>}
            grp="source"
            goTo={goTo}
          />
          <ReviewRow label="Availability zone" value={az} grp="general" goTo={goTo} />
        </div>
      ),
    },
  ];

  return (
    <CreateShell
      backHref="/volumes"
      backLabel="Volumes"
      title="Create Volume"
      sections={sections}
      open={open}
      onOpenChange={(id, isOpen) => setOpen((o) => ({ ...o, [id]: isOpen }))}
      footprint={
        /* The two figures Cinder quota actually counts. The volume TYPE is not a
           metric: it is configuration, not consumption, and a bare "ssd" is
           unreadable without the label row the shared footprint deliberately
           does not have — the Type select and the Summary state it. */
        <CreateFootprint
          metrics={[gaugeMetric(Number(size) || 0, "GiB"), countMetric(1, "volume")]}
        />
      }
      ctaLabel="Create Volume"
      onSubmit={launch}
    />
  );
}
