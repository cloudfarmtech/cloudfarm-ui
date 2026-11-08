/**
 * validate.ts — pure client-side validation for the Instance create form.
 *
 * `validateCreateFields(form, ctx)` is the primary entry point: it returns one
 * record per problem, each naming the FIELD it belongs to and the KIND of
 * problem it is. `validateCreate(form, ctx): string[]` is the message-only view
 * of the same list, in the same order.
 *
 * Checks implemented:
 *  1. Required name — non-empty, ≤ 255 characters, no astral (4-byte) characters
 *  2. Required flavorRef
 *  3. Required boot-source ref (imageRef | bootVolumeId | snapshotId)
 *  4. Networks satisfied — ≥ 1 entry in array mode, or explicit "auto" / "none"
 *  5. Image not active guard (short-circuits a doomed submission)
 *  6. Flavor-vs-image floor (delegated to validateFlavorFloor)
 *  7. Volume size floor — image→new-volume ≥ image.min_disk (via floor delegate)
 *                        — snapshot ≥ snapshot.size (separate, snapshot's own size)
 *  8. Batch + fixed_ip conflict — count > 1 with any fixed IP is rejected
 *  9. Batch + port conflict — count > 1 with any pre-created port is rejected
 * 10. Count — whole number, 1…MAX_INSTANCE_COUNT
 *
 * Every message is composed from `src/lib/validation/field-rules.ts`, the
 * product's one shared rule set, or stated here with the units the backend
 * reports (the flavor-floor messages). No regex lives in this file.
 *
 * `astralCharError` is chained onto Instance name. Nova does refuse an emoji name
 * (`400 An invalid 'name' value was provided. The name must be: printable
 * characters. Can not start or end with whitespace.`), but the product states the
 * same rule locally on its other name fields, so this field does the same
 * instead of making the user round-trip to Nova to discover it.
 *
 * It is `astralCharError` and NOT a charset allow-list: Nova accepts Cyrillic
 * and CJK instance names, so an allow-list would refuse names the backend
 * takes. Only U+10000–U+10FFFF is refused.
 *
 * Side-effect-free and Node-import-safe so vitest can assert it without a
 * browser or backend.
 */

import {
  astralCharError,
  maxLengthError,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";

import {
  validateFlavorFloor,
  bootModeFor,
  type FloorImage,
  type FloorFlavor,
} from "./flavor-floor";
import type { ServerCreateForm, NetworkAssignment } from "./server-payload";

// ─── field + kind taxonomy ────────────────────────────────────────────────────

/**
 * The form field a problem belongs to. The create screen maps these onto real
 * control ids so the message reaches `FormField`'s `error` prop — which is what
 * generates `aria-invalid`, `aria-describedby` and `role="alert"`, so the screen
 * never has to sniff the message text for substrings to guess a section.
 */
export type ServerFieldId =
  | "name"
  | "count"
  | "flavor"
  | "image"
  | "bootVolume"
  | "bootVolumeSize"
  | "snapshot"
  | "networks";

/**
 * What kind of problem it is. The distinction is semantic, not cosmetic, but it
 * is what lets the screen choose a treatment:
 *
 *  - `incomplete` — a required choice has not been made yet. Nothing was
 *    refused, so a freshly-opened form does not light up red over it; the first
 *    blocked submit reveals it (the click-to-reveal sequence `CreateShell` is
 *    built around and all three create clients share).
 *  - `refused` — the user supplied a value and it is not acceptable. This one
 *    marks its field and blocks the CTA immediately, per
 *    docs/UI-CONVENTIONS.md, "Field validation".
 *  - `conflict` — two individually-valid choices cannot both hold (batch plus a
 *    fixed IP). Neither field is wrong on its own, so it is revealed like
 *    `incomplete` rather than marking a field the moment it is typed.
 */
export type ServerErrorKind = "incomplete" | "refused" | "conflict";

export interface ServerValidationError {
  field: ServerFieldId;
  kind: ServerErrorKind;
  msg: string;
}

// ─── count ────────────────────────────────────────────────────────────────────

/**
 * Client-side ceiling on Count. A TYPO GUARD, deliberately not a mirror of any
 * quota — do not try to keep it in sync with one.
 *
 * The real ceiling is the project's own quota, and its verbatim fault is the
 * right answer for anything under this number. What this removes is the round
 * trip for values that can only be typos: a `min_count`/`max_count` of
 * `999999999` would otherwise reach Nova and come back as a quota fault. 100 sits
 * above every OpenStack default quota that bounds a batch (instances 10, cores 20,
 * ports 50), so no batch a real project could actually launch is refused here.
 */
export const MAX_INSTANCE_COUNT = 100;

/** The field's own visible label, so the CTA reason names what the user sees. */
const COUNT_LABEL = "Count";

/**
 * Validate the RAW Count string, before any coercion.
 *
 * This takes a string rather than `form.count` because coercing first (for
 * example `Math.max(1, parseInt(count, 10) || 1)`) turns `0`, `-1`, `1.5`, `abc`
 * and empty ALL into the number 1, so a real machine would be created and the
 * backend would never see what the user typed. A rule over the number cannot
 * catch any of them.
 */
export function instanceCountError(raw: string): string | undefined {
  return (
    requiredError(raw, COUNT_LABEL) ??
    numberRangeError(raw, { min: 1, max: MAX_INSTANCE_COUNT, integer: true }, COUNT_LABEL)
  );
}

// ─── context types ────────────────────────────────────────────────────────────

/** Resolved metadata about the selected resources, used to evaluate floors. */
export interface ValidateContext {
  /**
   * Selected image properties. `min_disk` and `min_ram` follow Glance conventions
   * (0 / null / undefined = unconstrained). `status` is the Glance image status
   * string; "active" is the only state the user can boot from.
   */
  image?: {
    min_disk?: number | null;
    min_ram?: number | null;
    /** Glance image status string ("active" | "queued" | "saving" | "error" | …). */
    status?: string;
  } | null;

  /**
   * Selected flavor properties. `ram` in MB (matches Glance min_ram units).
   * `disk` in GB (matches Glance min_disk units).
   */
  flavor?: FloorFlavor | null;

  /**
   * Selected snapshot properties. `size` is the snapshot's current size in GB —
   * the boot volume must be at least this large so the snapshot fits.
   */
  snapshot?: {
    size?: number | null;
  } | null;
}

// ─── internal helpers ─────────────────────────────────────────────────────────

/** True when the network assignment has at least one array entry. */
function hasNetworkEntries(networks: NetworkAssignment): boolean {
  if (!Array.isArray(networks)) return true; // "auto" | "none" are always considered satisfied
  return networks.length > 0;
}

/** True when any array entry carries a fixed IP address. */
function anyFixedIp(networks: NetworkAssignment): boolean {
  if (!Array.isArray(networks)) return false;
  return networks.some((n) => typeof n.fixedIp === "string" && n.fixedIp.trim().length > 0);
}

/** True when any array entry carries a pre-created port. */
function anyPort(networks: NetworkAssignment): boolean {
  if (!Array.isArray(networks)) return false;
  return networks.some((n) => typeof n.port === "string" && n.port.trim().length > 0);
}

// ─── public API ───────────────────────────────────────────────────────────────

/**
 * Validate a create form against the resolved context and return every problem,
 * each attributed to its field and classified by kind.
 *
 * @param form  The create form state.
 * @param ctx   Resolved resource context; all fields are optional — missing
 *              context disables the corresponding floor / status checks.
 */
export function validateCreateFields(
  form: ServerCreateForm,
  ctx: ValidateContext = {},
): ServerValidationError[] {
  const errors: ServerValidationError[] = [];
  const push = (field: ServerFieldId, kind: ServerErrorKind, msg: string) =>
    errors.push({ field, kind, msg });

  // ── 1. Required name ───────────────────────────────────────────────────────
  // Composed from the shared rules: one rule, one string, rendered both at the
  // field and in the footer so they cannot drift.
  const nameRequired = requiredError(form.name ?? "", "Instance name");
  // Length first, then the astral guard, chained with `??` into ONE record —
  // the field shows one message at a time and the record count stays stable.
  const nameRefused =
    maxLengthError(form.name ?? "", 255, "Instance name") ??
    astralCharError(form.name ?? "", "Instance name");
  if (nameRequired) push("name", "incomplete", nameRequired);
  else if (nameRefused) push("name", "refused", nameRefused);

  // ── 2. Required flavorRef ──────────────────────────────────────────────────
  if (!form.flavorRef || !form.flavorRef.trim()) {
    push("flavor", "incomplete", "A flavor is required");
  }

  // ── 3. Required boot-source ref ────────────────────────────────────────────
  switch (form.bootSource) {
    case "image":
    case "snapshot-image":
      if (!form.imageRef || !form.imageRef.trim()) {
        push("image", "incomplete", "An image is required");
      }
      break;
    case "volume":
      if (!form.bootVolumeId || !form.bootVolumeId.trim()) {
        push("bootVolume", "incomplete", "A boot volume is required");
      }
      break;
    case "snapshot":
      if (!form.snapshotId || !form.snapshotId.trim()) {
        push("snapshot", "incomplete", "A snapshot is required");
      }
      break;
    default:
      // TypeScript exhaustively types bootSource; this branch guards runtime.
      push("image", "incomplete", "A boot source is required");
  }

  // ── 4. Networks satisfied ──────────────────────────────────────────────────
  if (!hasNetworkEntries(form.networks)) {
    push("networks", "incomplete", "At least one network or port is required");
  }

  // ── 5. Image not active ────────────────────────────────────────────────────
  // Relevant on both image paths — Nova resolves the image record either way and
  // raises ImageNotActive regardless of whether the uuid arrived in `imageRef`
  // or in a BDM. A stale ctx.image from a previous
  // selection must not fire this guard when the user has switched to a volume or
  // snapshot boot source.
  if (
    (form.bootSource === "image" || form.bootSource === "snapshot-image") &&
    ctx.image?.status &&
    ctx.image.status !== "active"
  ) {
    push("image", "refused", `Image is not active (current status: ${ctx.image.status})`);
  }

  // ── 6 & 7. Flavor floor + volume size floor (delegated) ───────────────────
  // validateFlavorFloor handles:
  //   - RAM gate (unconditional)
  //   - disk-flavor gate (image-ephemeral mode, flavor.disk >= min_disk)
  //   - disk-volume gate (image-new-volume, bootVolumeSize >= min_disk)
  // Note: snapshot.size floor (7b) is handled separately below — it is the
  // snapshot's own byte size, not the image's min_disk, so it is NOT delegated.
  if (ctx.flavor && ctx.image) {
    // This screen ALWAYS provisions a new persistent boot volume from the image
    // (image→new-volume). `bootModeFor` is called without an ephemeral flag, so
    // bootSource "image" always maps to "image-new-volume" (demands
    // bootVolumeSize >= min_disk). The ephemeral-image path (imageRef without a
    // BDM) is intentionally NOT exercised by this UI. A screen that exposes
    // ephemeral image boot must pass an explicit ephemeral flag to `bootModeFor`
    // so the correct floor check is applied.
    const bootMode = bootModeFor(form.bootSource);
    const floorImage: FloorImage = {
      min_ram: ctx.image.min_ram ?? undefined,
      min_disk: ctx.image.min_disk ?? undefined,
    };
    const result = validateFlavorFloor(
      ctx.flavor,
      floorImage,
      bootMode,
      form.bootVolumeSize,
    );
    for (const v of result.violations) {
      switch (v.kind) {
        case "ram":
          // MiB, not MB: Nova reports flavor and image RAM in MiB (disk is GB,
          // which is why the disk branches below say GB). Binary math under an SI
          // label would misstate the amount.
          push(
            "flavor",
            "refused",
            `Flavor RAM (${v.actual} MiB) is below the image minimum RAM (${v.required} MiB)`,
          );
          break;
        case "disk-flavor":
          // Intentionally unreachable through validateCreate today: bootModeFor()
          // is called without the ephemeralImage flag so "image" always maps to
          // "image-new-volume", never "image-ephemeral". Kept for completeness.
          push(
            "flavor",
            "refused",
            `Flavor disk (${v.actual} GB) is below the image minimum disk (${v.required} GB)`,
          );
          break;
        case "disk-volume":
          push(
            "bootVolumeSize",
            "refused",
            `Boot volume size must be at least ${v.required} GB to meet the image minimum disk requirement`,
          );
          break;
      }
    }
  }

  // ── 7b. Snapshot size floor (separate — snapshot's own byte size) ──────────
  // The snapshot.size is the snapshot's current size; the new boot volume must
  // be at least as large so the snapshot fits. This is distinct from the image's
  // min_disk which is already checked above via validateFlavorFloor.
  if (form.bootSource === "snapshot" && ctx.snapshot?.size != null && ctx.snapshot.size > 0) {
    const volumeSize = form.bootVolumeSize ?? 0;
    if (volumeSize < ctx.snapshot.size) {
      push(
        "bootVolumeSize",
        "refused",
        `Boot volume size must be at least ${ctx.snapshot.size} GB to fit the snapshot`,
      );
    }
  }

  // ── 8. Batch + fixed_ip conflict ──────────────────────────────────────────
  const count = form.count ?? 1;
  if (count > 1 && anyFixedIp(form.networks)) {
    push("networks", "conflict", "You can’t assign a fixed IP when creating more than one instance");
  }

  // ── 9. Batch + port conflict ───────────────────────────────────────────────
  if (count > 1 && anyPort(form.networks)) {
    push(
      "networks",
      "conflict",
      "You can’t use a pre-created port when creating more than one instance",
    );
  }

  // ── 10. Count within bounds ────────────────────────────────────────────────
  // The screen validates the RAW string through `instanceCountError` before it
  // ever reaches this shape (a string field cannot round-trip through `number`
  // — see `instanceCountError`). This is the belt-and-braces guard on
  // the value that would actually be sent, so no route into
  // `buildServerCreatePayload` can carry a count Nova will refuse.
  if (form.count !== undefined) {
    const countBad = numberRangeError(
      String(form.count),
      { min: 1, max: MAX_INSTANCE_COUNT, integer: true },
      COUNT_LABEL,
    );
    if (countBad) push("count", "refused", countBad);
  }

  return errors;
}

/**
 * Message-only view of {@link validateCreateFields}, in the same order, for
 * callers that only need the strings.
 *
 * @returns Array of human-readable English error strings. Empty = valid.
 */
export function validateCreate(
  form: ServerCreateForm,
  ctx: ValidateContext = {},
): string[] {
  return validateCreateFields(form, ctx).map((e) => e.msg);
}
