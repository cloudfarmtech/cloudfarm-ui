"use client";

/**
 * ImagesCreateClient.tsx — Image (Glance v2) create screen.
 *
 * Source tabs (From URL / Upload file) gate on the import methods the image service enables; a
 * collapsed Advanced group carries Protected / Tags / os_distro·os_version / a free-form
 * property key/value editor.
 *
 * `enabledMethods` comes from GET /v2/info/import (useImportMethods); submit runs the real
 * POST /v2/images → import (web-download) | stage+import (glance-direct) | PUT /file (legacy) →
 * poll-to-active as ONE detached tracked toast (useImageCreateLauncher), redirecting to the new
 * image's DETAIL /images/{id} the moment the record exists.
 *
 * The outer chrome (header, section cards, scroll-spy rail, sticky footer) is the shared
 * `CreateShell` pattern. Only the "Advanced" section collapses — Source and Image details are
 * always open (`collapsible: false`).
 *
 * Touched gating: every inline error is gated behind a SINGLE `touched` boolean (set true on
 * first blur of the name/URL field, or on a blocked submit attempt), not a per-field or
 * per-section flag. `source.error`/`details.error` both read the same `touched` value, so the
 * same fields light up together. As in ServersCreateClient.tsx (see its `ctaReason` comment),
 * `validateImageCreate()`'s internal check order (name → file → url → format) does not match
 * the `sections` array order (source → details → advanced), so every errored section is given
 * the SAME `reason` string (never its own per-field message) — with exactly one errored section
 * that is the exact `reason` text; with both source and details errored, `CreateShell` shows
 * "2 fields need attention" instead and `reason` itself is never read. The visible ctaReason
 * footer line and the CTA visually disabling once touched come from `CreateShell` itself
 * (`ctaDisabled` and the visible reason row are derived from `sections[].error`); this file
 * only gates `.error` on `touched`, which also keeps the click-to-reveal-errors sequence (the
 * CTA stays enabled and clickable before any interaction).
 */

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

import { Checkbox } from "@/components/ui/checkbox";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { Select } from "@/components/ui/select";
import { TagField } from "@/components/ui/tag-field";
import { Glyph } from "@/components/icons";
import { CreateShell, type CreateSection } from "@/components/patterns/CreateShell";
import { FormField } from "@/components/patterns/FormField";
import { KeyValueSection } from "@/components/patterns/KeyValueSection";
import { maxLengthError } from "@/lib/validation/field-rules";
import { GLANCE_TAG_MAX } from "@/lib/openstack/glance";

import {
  IMAGE_VISIBILITY_OPTIONS,
  type ImageVisibility,
} from "@/app/[type]/_components/image-config";
import { getSession, isAdminRoles } from "@/lib/auth";
// The ONE size formatter — binary math with BINARY labels (1024 bytes reads "1 KiB").
import { formatSize } from "@/lib/format";
import { nextRowId } from "@/lib/utils";
import { reconcileDraftRowIds } from "@/app/[type]/new/_lib/draft-row-ids";
import { validateImageCreate } from "@/app/[type]/new/_lib/image-create-validate";
import {
  CONTAINER_FORMATS,
  DISK_FORMATS,
  parseImageSeedParams,
} from "@/app/[type]/new/_lib/image-seed-params";
import {
  useImageCreateLauncher,
  useImportMethods,
  type ImageCreateSource,
} from "@/hooks/use-image-create";
import styles from "./images-create.module.css";

type SourceTab = "url" | "upload";
/** One user-entered custom property. `id` exists only as a React key: the key
 *  half is blank while being typed, so the row has no natural identity, and an
 *  array index would hand a removed row's DOM (and caret) to the next row. */
type PropRow = { id: string; key: string; value: string };

/** Glance's tag rule, the same one ImagesDetailClient hands the Edit-tags
 *  dialog: the image schema publishes `tags.items = { maxLength: 255 }` and
 *  constrains nothing else. It replaces the tag ruleset's CHARACTER rules
 *  here; the commit keys, the duplicate refusal and the cap stay shared. */
const glanceTagRule = (tag: string) => maxLengthError(tag, GLANCE_TAG_MAX, "Tag");

export function ImagesCreateClient() {
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    setAdmin(isAdminRoles(getSession()?.roles));
  }, []);

  // GET /v2/info/import — drives the source-tab gating (web-download / glance-
  // direct / legacy). Optimistic "both" while loading (see useImportMethods).
  const { enabledMethods } = useImportMethods();
  const launchCreate = useImageCreateLauncher();

  // Deep-link landing: parse the seed ONCE from the query string and use it only to initialise
  // the form. Later re-renders must never re-seed and clobber user edits, so the parse is
  // pinned to a ref.
  const searchParams = useSearchParams();
  const seedRef = useRef<ReturnType<typeof parseImageSeedParams> | null>(null);
  if (seedRef.current === null) seedRef.current = parseImageSeedParams(searchParams);
  const seed = seedRef.current;

  // The "From URL" tab is the default source; a seeded source_url lands on it too.
  const [source, setSource] = useState<SourceTab>("url");
  const [name, setName] = useState(() => seed.name ?? "");
  const [sourceUrl, setSourceUrl] = useState(() => seed.sourceUrl ?? "");
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  // The raw File for the upload PUT (the `file` state above is render-only meta).
  const fileRef = useRef<File | null>(null);
  const [diskFormat, setDiskFormat] = useState(() => seed.diskFormat ?? "");
  const [containerFormat, setContainerFormat] = useState(() => seed.containerFormat ?? "bare");
  const [visibility, setVisibility] = useState<ImageVisibility>("private");
  const [minDisk, setMinDisk] = useState("");
  const [minRam, setMinRam] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [protectedFlag, setProtectedFlag] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [osDistro, setOsDistro] = useState("");
  const [osVersion, setOsVersion] = useState("");
  const [props, setProps] = useState<PropRow[]>([]);
  const [touched, setTouched] = useState(false);
  // The upload progress bar animates ONLY while a submit is actually in flight —
  // not merely because a file is selected (a file sitting in the picker is not an
  // upload). Set true on a valid Create; the detached op then redirects to the
  // new image's detail, where the importing/saving status carries the rest.
  const [submitting, setSubmitting] = useState(false);

  /* ---- import-method gating --------------------------------------------- */
  const urlEnabled = enabledMethods === "both" || enabledMethods === "web-download";
  const uploadEnabled =
    enabledMethods === "both" || enabledMethods === "glance-direct" || enabledMethods === "none";
  const legacy = enabledMethods === "none";
  const bothTabs = urlEnabled && uploadEnabled;
  let effectiveSource = source;
  if (effectiveSource === "url" && !urlEnabled) effectiveSource = "upload";
  if (effectiveSource === "upload" && !uploadEnabled) effectiveSource = "url";
  const isUpload = effectiveSource === "upload";

  /* ---- validation ---------------------------------------------------------
   * Every message comes from `validateImageCreate` (which composes
   * `src/lib/validation/field-rules.ts`) and is rendered verbatim — the inline
   * message and the footer reason are the SAME string, never two wordings of
   * one rule (`docs/UI-CONVENTIONS.md`, "Field validation").
   *
   * `urlWarning` is the one non-blocking output: an internal/link-local source host can be a
   * legitimate internal mirror, so it renders as a caution under the field, sets no
   * aria-invalid, and leaves Create working (warn, don't block). */
  const {
    nameBad,
    urlBad,
    fileBad,
    fmtBad,
    nameError,
    urlError,
    fileError,
    fmtError,
    minDiskError,
    minRamError,
    urlWarning,
    formBad,
    reason,
    reasons,
  } = validateImageCreate({
    name,
    isUpload,
    sourceUrl,
    hasFile: !!file,
    diskFormat,
    minDisk,
    minRam,
  });

  /* ---- inline messages and the ids that link them -------------------------
   * Both fields render their message in a hand-rolled `.errRow` rather than FormField's
   * `error` slot (Source URL wraps its Input in `.urlWrap` for the leading glyph, so
   * FormField's auto-wiring would clone onto that wrapper div, not the control; Name is a
   * plain label + Input pair). The row owns a stable id and the control names it in
   * `aria-describedby`, so a screen reader hears the reason with "invalid", alongside the
   * internal-host hint id when both are present. */
  const nameErrorShown = nameError && touched ? nameError : undefined;
  const urlErrorShown = urlError && touched ? urlError : undefined;
  const urlDescribedBy =
    [urlWarning ? "ic-url-hint" : null, urlErrorShown ? "ic-url-error" : null]
      .filter((id): id is string => !!id)
      .join(" ") || undefined;

  /* ---- visibility options (public is admin-only) ------------------------- */
  const visOptions = [
    ...IMAGE_VISIBILITY_OPTIONS.filter((o) => o.value !== "public"),
    ...(admin ? IMAGE_VISIBILITY_OPTIONS.filter((o) => o.value === "public") : []),
  ].map((o) => ({ value: o.value, label: o.label }));

  /* ---- submit (create + import handoff → redirect to detail) ------------- */
  const launch = () => {
    if (formBad) {
      setTouched(true);
      return;
    }
    // Resolve the data step from the gated source. Upload uses glance-direct
    // staging when that import method is enabled (both/glance-direct), else the
    // legacy PUT /file (enabledMethods === "none").
    let resolved: ImageCreateSource;
    if (isUpload) {
      const f = fileRef.current;
      if (!f) {
        setTouched(true);
        return;
      }
      resolved =
        enabledMethods === "none"
          ? { kind: "legacy-file", file: f }
          : { kind: "glance-direct", file: f };
    } else {
      resolved = { kind: "web-download", uri: sourceUrl.trim() };
    }

    // A submit is in flight — let the upload bar animate until the detached op redirects to the
    // new image's detail.
    setSubmitting(true);
    // Detached create+import op (one tracked toast); it POSTs the record, then
    // redirects to /images/{id} and triggers the import/upload + active poll.
    launchCreate({
      name,
      diskFormat,
      containerFormat,
      visibility,
      minDisk: minDisk.trim() ? Number(minDisk) : undefined,
      minRam: minRam.trim() ? Number(minRam) : undefined,
      protectedFlag,
      tags,
      osDistro,
      osVersion,
      // The launcher's contract is `Array<[string, string]>`; `id` is a render
      // concern and stops here.
      props: props.map((row) => [row.key, row.value] as [string, string]),
      source: resolved,
    });
  };

  /* ---- section bodies ----------------------------------------------------- */
  const sourceBody = (
    <>
      {bothTabs ? (
                <div className={styles.tabStrip} role="tablist" aria-label="Image source">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!isUpload}
                    className={`${styles.tab} ${!isUpload ? styles.tabActive : ""}`}
                    onClick={() => setSource("url")}
                  >
                    <span className={styles.tabIcon}>
                      <Glyph name="plug" size={17} strokeWidth={1.8} />
                    </span>
                    From URL
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isUpload}
                    className={`${styles.tab} ${isUpload ? styles.tabActive : ""}`}
                    onClick={() => setSource("upload")}
                  >
                    <span className={styles.tabIcon}>
                      <Glyph name="upload" size={17} strokeWidth={1.8} />
                    </span>
                    Upload file
                  </button>
                </div>
              ) : (
                <div className={styles.singlePill}>
                  <span className={styles.singlePillIcon}>
                    {isUpload ? <Glyph name="upload" size={15} strokeWidth={1.8} /> : <Glyph name="plug" size={15} strokeWidth={1.8} />}
                  </span>
                  {isUpload ? "Upload file" : "From URL"}
                  <span className={styles.singlePillNote}>
                    {isUpload
                      ? legacy
                        ? "(legacy file upload, no import method enabled)"
                        : "(direct upload)"
                      : "(pull from URL)"}
                  </span>
                </div>
              )}

              {isUpload ? (
                <div>
                  <FormField label="Image file" htmlFor="ic-file" required>
                    <label
                      htmlFor="ic-file"
                      className={`${styles.dropzone} ${fileBad && touched ? styles.dropzoneInvalid : ""}`}
                    >
                      <span className={styles.dropzoneIcon}>
                        <Glyph name="upload" size={26} strokeWidth={1.6} />
                      </span>
                      <span className={styles.dropzoneTitle}>Drop an image file here, or browse</span>
                      <span className={styles.dropzoneSub}>
                        Disk formats: {DISK_FORMATS.join(", ")}. Streamed straight to the image store.
                      </span>
                      <input
                        id="ic-file"
                        type="file"
                        className={styles.fileInput}
                        onChange={(e) => {
                          const f = e.target.files && e.target.files[0];
                          if (f) {
                            fileRef.current = f;
                            setFile({ name: f.name, size: f.size });
                          }
                        }}
                      />
                    </label>
                  </FormField>
                  {fileError && touched ? (
                    <div className={styles.errRow}>
                      <span className={styles.errIcon}>
                        <Glyph name="alert" size={14} strokeWidth={1.8} />
                      </span>
                      {fileError}
                    </div>
                  ) : null}
                  {file ? (
                    <div className={styles.fileCard}>
                      <div className={styles.fileRow}>
                        <div className={styles.fileMeta}>
                          <div className={styles.fileName}>{file.name}</div>
                          <div className={styles.fileSize}>{formatSize(file.size) ?? "ready to stream"}</div>
                        </div>
                        <IconButton
                          size="sm"
                          variant="ghost"
                          title="Remove"
                          label="Remove file"
                          onClick={() => {
                            fileRef.current = null;
                            setFile(null);
                          }}
                        >
                          <Glyph name="trash" size={16} strokeWidth={1.7} />
                        </IconButton>
                      </div>
                      {submitting ? (
                        <div className={styles.progress}>
                          <span className={styles.progressBar} />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  <div className={styles.noResume}>
                    <span className={styles.noResumeIcon}>
                      <Glyph name="alert" size={15} strokeWidth={1.8} />
                    </span>
                    <span className={styles.noResumeText}>
                      Uploads can’t resume. The file streams on Create, and a dropped connection restarts the upload from
                      zero. Keep this tab open until it finishes.
                    </span>
                  </div>
                </div>
              ) : (
                <div>
                  {/* The caution rides FormField's `hint` slot — a warning-toned line under
                      the control, NOT the `error` prop: an internal host can be a legitimate
                      source, so it must not mark the field invalid or gate Create (warn,
                      don't block). FormField wires `aria-describedby` onto its direct child,
                      which is the icon wrapper rather than the control, so the input names
                      both ids itself. */}
                  <FormField
                    label="Source URL"
                    htmlFor="ic-url"
                    required
                    hint={urlWarning}
                    tone="warning"
                  >
                    <div className={styles.urlWrap}>
                      <span className={styles.urlIcon}>
                        <Glyph name="plug" size={16} strokeWidth={1.7} />
                      </span>
                      <Input
                        id="ic-url"
                        mono
                        value={sourceUrl}
                        placeholder="https://cloud-images.example.com/ubuntu-22.04.qcow2"
                        aria-invalid={urlBad && touched}
                        aria-describedby={urlDescribedBy}
                        onBlur={() => setTouched(true)}
                        onChange={(e) => setSourceUrl(e.target.value)}
                      />
                    </div>
                  </FormField>
                  {urlErrorShown ? (
                    <div id="ic-url-error" className={styles.errRow} role="alert">
                      <span className={styles.errIcon}>
                        <Glyph name="alert" size={14} strokeWidth={1.8} />
                      </span>
                      {urlErrorShown}
                    </div>
                  ) : null}
                </div>
              )}
    </>
  );

  const detailsBody = (
              <div className={styles.grid12}>
                <div className={styles.col12}>
                  <label className={styles.fieldLabel} htmlFor="ic-name">
                    Name<span className={styles.req}>*</span>
                  </label>
                  <Input
                    id="ic-name"
                    value={name}
                    placeholder="ubuntu-22.04-server"
                    aria-invalid={nameBad && touched}
                    aria-describedby={nameErrorShown ? "ic-name-error" : undefined}
                    onBlur={() => setTouched(true)}
                    onChange={(e) => setName(e.target.value)}
                  />
                  {nameErrorShown ? (
                    <div id="ic-name-error" className={styles.errRow} role="alert">
                      <span className={styles.errIcon}>
                        <Glyph name="alert" size={14} strokeWidth={1.8} />
                      </span>
                      {nameErrorShown}
                    </div>
                  ) : null}
                </div>

                <div className={styles.col3}>
                  <label className={styles.fieldLabel} htmlFor="ic-disk">
                    Disk format<span className={styles.req}>*</span>
                  </label>
                  <Select
                    id="ic-disk"
                    value={diskFormat}
                    aria-invalid={fmtBad && touched}
                    onChange={(e) => setDiskFormat(e.target.value)}
                  >
                    <option value="">Select a disk format…</option>
                    {DISK_FORMATS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </Select>
                  {fmtError && touched ? (
                    <div className={styles.errRow}>
                      <span className={styles.errIcon}>
                        <Glyph name="alert" size={14} strokeWidth={1.8} />
                      </span>
                      {fmtError}
                    </div>
                  ) : null}
                </div>

                <div className={styles.col3}>
                  <label className={styles.fieldLabel} htmlFor="ic-container">
                    Container format
                  </label>
                  <Select
                    id="ic-container"
                    value={containerFormat}
                    onChange={(e) => setContainerFormat(e.target.value)}
                  >
                    {CONTAINER_FORMATS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </Select>
                </div>

                {/* Both are OPTIONAL whole numbers ≥ 0 — blank and 0 are valid (Glance's own
                    default is 0), so neither is required and neither has a floor of 1. The
                    message is the shared rule's, routed through FormField so it carries
                    aria-invalid/aria-describedby/role="alert". The unit stays in the visible
                    label; the rule is given the bare field name.

                    Both are `numeric` (text + inputMode) rather than `type="number"`: the
                    native input drops `abc` before React sees it, so the field would read as
                    blank, the key would be omitted and Glance would apply its own minimum
                    with nothing marked. They sit side by side and are the same class of
                    optional whole number, so both use the same input. */}
                <div className={styles.col3}>
                  <FormField
                    label="Min disk (GiB)"
                    htmlFor="ic-mindisk"
                    error={minDiskError && touched ? minDiskError : undefined}
                  >
                    <Input
                      id="ic-mindisk"
                      numeric
                      value={minDisk}
                      placeholder="0"
                      onBlur={() => setTouched(true)}
                      onChange={(e) => setMinDisk(e.target.value)}
                    />
                  </FormField>
                </div>

                <div className={styles.col3}>
                  <FormField
                    label="Min RAM (MiB)"
                    htmlFor="ic-minram"
                    error={minRamError && touched ? minRamError : undefined}
                  >
                    <Input
                      id="ic-minram"
                      numeric
                      value={minRam}
                      placeholder="0"
                      onBlur={() => setTouched(true)}
                      onChange={(e) => setMinRam(e.target.value)}
                    />
                  </FormField>
                </div>

                <div className={styles.col12}>
                  <span className={styles.fieldLabel}>Visibility</span>
                  <RadioGroup
                    aria-label="Visibility"
                    orientation="horizontal"
                    value={visibility}
                    onChange={(v) => setVisibility(v as ImageVisibility)}
                    options={visOptions}
                  />
                </div>
              </div>
  );

  const advancedBody = (
                <div className={styles.advBody}>
                  <div className={styles.col12}>
                    <label className={styles.checkRow}>
                      <Checkbox
                        checked={protectedFlag}
                        onCheckedChange={() => setProtectedFlag((v) => !v)}
                        aria-label="Protected: block deletion until unprotected"
                      />
                      <span className={styles.checkRowLabel}>
                        Protected: block deletion until unprotected
                      </span>
                    </label>
                  </div>

                  <div className={styles.col6}>
                    <label className={styles.fieldLabel} htmlFor="ic-osdistro">
                      OS distro
                    </label>
                    <Input
                      id="ic-osdistro"
                      value={osDistro}
                      placeholder="ubuntu"
                      onChange={(e) => setOsDistro(e.target.value)}
                    />
                  </div>
                  <div className={styles.col6}>
                    <label className={styles.fieldLabel} htmlFor="ic-osversion">
                      OS version
                    </label>
                    <Input
                      id="ic-osversion"
                      value={osVersion}
                      placeholder="22.04"
                      onChange={(e) => setOsVersion(e.target.value)}
                    />
                  </div>

                  <div className={styles.col12}>
                    {/* A real <label htmlFor>, matching OS distro / OS version above; a bare
                        <span> would leave the editor unlabelled (an axe `label` violation). */}
                    <label className={styles.fieldLabel} htmlFor="ic-tags">
                      Tags
                    </label>
                    <TagField
                      id="ic-tags"
                      tags={tags}
                      rules="tag"
                      // Glance's rule, not the ruleset's default. The image schema caps a tag at
                      // 255 characters (maxLength 255) and constrains nothing else, so the
                      // default would refuse tags the schema allows.
                      validate={glanceTagRule}
                      placeholder="Add a tag…"
                      onAdd={(t) => setTags(tags.concat(t))}
                      onRemove={(t) => setTags(tags.filter((x) => x !== t))}
                    />
                  </div>

                  <div className={styles.col12}>
                    <span className={styles.fieldLabel}>Custom properties</span>
                    <KeyValueSection
                      draft
                      rows={props.map((r) => ({ rowKey: r.id, key: r.key, value: r.value }))}
                      noun="property"
                      addLabel="Add property"
                      keyPlaceholder="hw_disk_bus"
                      valuePlaceholder="virtio"
                      onChange={(pairs) =>
                        setProps((prev) => reconcileDraftRowIds(prev, pairs, nextRowId))
                      }
                    />
                  </div>
                </div>
  );

  /* ---- touched-gated per-section errors ----------------------------------
   * `touched` is a single flag (see the file-header comment); every errored section is given
   * the SAME `reason` string (as Servers does), since `validateImageCreate()`'s internal check
   * order (name → file → url → format) does not track the `sections` array order (source →
   * details → advanced). With one errored section this is the exact `reason` text; with both
   * errored, `CreateShell` aggregates to "2 fields need attention" and `reason` itself is
   * unused. */
  const sourceError = touched && (urlBad || fileBad) ? reason : undefined;
  const detailsError =
    touched && (nameBad || fmtBad || !!minDiskError || !!minRamError) ? reason : undefined;

  /* The footer's blocking reason counts FIELDS, not sections, and it is not touched-gated:
   * this page's CTA is enabled-with-reason (clicking it reveals the field errors), so the
   * reason has to be readable before the click that would explain it. The shell's own
   * per-section aggregate is the right granularity for what the shell knows; this page knows
   * each field, so it supplies its own. A hover title alone is unreachable by keyboard and
   * touch, which is the second reason it is a line and not only a tooltip. */
  const ctaReason =
    reasons.length > 1 ? `${reasons.length} fields need attention` : reasons[0];

  const sections: CreateSection[] = [
    {
      id: "source",
      label: "Source",
      // The section header carries a summary of what the section holds, so a scrolled-past
      // section still says what was chosen — the same treatment as every other section on this
      // page and on k8s-create.
      subtitle: isUpload ? (file?.name ?? "Upload file") : (sourceUrl.trim() || "From URL"),
      collapsible: false,
      error: sourceError,
      body: sourceBody,
    },
    {
      id: "details",
      label: "Image details",
      subtitle: `${name.trim() || "unnamed"}  ·  ${diskFormat || "no disk format"}`,
      collapsible: false,
      error: detailsError,
      body: detailsBody,
    },
    {
      id: "advanced",
      label: "Advanced",
      subtitle: "protected, tags, properties",
      collapsible: true,
      body: advancedBody,
    },
  ];

  return (
    <CreateShell
      backHref="/images"
      backLabel="Images"
      title="Create Image"
      ctaReason={ctaReason}
      sections={sections}
      open={{ advanced: advancedOpen }}
      onOpenChange={(id, isOpen) => {
        if (id === "advanced") setAdvancedOpen(isOpen);
      }}
      ctaLabel="Create image"
      onSubmit={launch}
    />
  );
}
