/**
 * The Nova status vocabulary for instances — the buckets, the words, and the
 * mapper that turns a raw ServerStatus into one of them.
 *
 * A LEAF module: it imports nothing from this directory, so the list config,
 * the row actions and the list controller can each read the vocabulary without
 * importing one another. `vm-actions.tsx` reading `STATUS_LABEL` from
 * `resource-config.tsx` would close an import cycle (resource-config →
 * servers-list-controller → vm-actions → resource-config). Such a cycle is
 * harmless only while every read happens inside a function body; a single
 * module-scope read would turn it into an init-order bug with no warning.
 * Keeping the vocabulary here makes that impossible rather than merely
 * unlikely.
 */

/* --------------------------------- status --------------------------------- */

// Eight presentation buckets covering all real Nova states, plus an `unknown`
// catch-all for any unmapped status.
// upstream: skyline_apiserver/policy/manager/nova.py and the ServerStatus enum
// in skyline_apiserver/schemas/extension.py.
//
// `attention` is distinct from `transitioning`: VERIFY_RESIZE and RESCUE are
// STABLE states that wait on an operator decision (confirm/revert resize, or
// exit rescue) — rendering them as an indefinite spinner ("transitioning")
// would be a lie. They get a warning treatment that reads "this is parked,
// waiting on you", not "this is busy, come back later".
export type StatusBucket =
  | "running"      // ACTIVE
  | "off"          // SHUTOFF, STOPPED
  | "paused"       // PAUSED
  | "suspended"    // SUSPENDED
  | "shelved"      // SHELVED, SHELVED_OFFLOADED
  | "transitioning"// BUILD, REBUILD, RESIZE, MIGRATING, REBOOT, HARD_REBOOT
  | "attention"    // VERIFY_RESIZE, RESCUE — stable, awaiting an operator decision
  | "error"        // ERROR, UNKNOWN
  | "unknown";     // Any unmapped Nova status — neutral dot, raw status string verbatim

export const STATUS_LABEL: Record<StatusBucket, string> = {
  running:       "Running",
  off:           "Off",
  paused:        "Paused",
  suspended:     "Suspended",
  shelved:       "Shelved",
  transitioning: "Working",
  attention:     "Confirm resize",
  error:         "Error",
  unknown:       "", // not displayed when rawLabel is provided
};

/**
 * Per-raw-status labels inside the `transitioning` bucket.
 *
 * The bucket collapses nine Nova statuses; "Working" names none of them, so a
 * resizing instance would read the same as a rebooting one. The transitional
 * cell reports its own verb instead ("Building", "Resizing", "Rebooting", …).
 *
 * Extend this map only with the product's agreed status wording, never from a
 * guess at the right word: a state left on the bucket word is honestly vague,
 * a guessed word can be confidently wrong.
 */
export const TRANSITIONING_LABEL: Record<string, string> = {
  BUILD:         "Building",
  RESIZE:        "Resizing",
  MIGRATING:     "Migrating",
  REBOOT:        "Rebooting",
  REBUILD:       "Rebuilding",
  REVERT_RESIZE: "Reverting resize",
  HARD_REBOOT:   "Rebooting",
  PASSWORD:      "Setting password",
  // SOFT_DELETED takes its own word but keeps the `transitioning` bucket.
  // Reading it as `attention` would be defensible (a soft-deleted instance
  // waits on restore or purge), but `attention` also unlocks
  // confirm/revert-resize in `eligible()`, which is wrong for a deleted
  // instance. Moving the bucket is a gating decision, not a label change.
  SOFT_DELETED:  "Pending deletion",
};

/**
 * The status word actually shown for a row — the ONE place that resolves it.
 *
 * `StatusCell` renders this and the Status column sorts by it, so a row can
 * never sort under a word the user cannot see. Both callers must stay on this
 * function; reading STATUS_LABEL[bucket] directly reintroduces that split.
 */
export function statusLabelFor(bucket: StatusBucket, rawStatus?: string | null): string {
  if (bucket === "unknown") return rawStatus ?? bucket;
  if (bucket === "attention" && rawStatus === "RESCUE") return "Rescue";
  if (bucket === "transitioning") {
    return TRANSITIONING_LABEL[(rawStatus ?? "").toUpperCase()] ?? STATUS_LABEL.transitioning;
  }
  return STATUS_LABEL[bucket];
}
// Maps the raw Nova ServerStatus string to a display bucket.
// Covers all values from skyline_apiserver/schemas/extension.py ServerStatus enum.
export function statusBucket(novaStatus: string | null | undefined): StatusBucket {
  switch ((novaStatus ?? "").toUpperCase()) {
    case "ACTIVE":        return "running";
    case "SHUTOFF":
    case "STOPPED":       return "off";
    case "PAUSED":        return "paused";
    case "SUSPENDED":     return "suspended";
    case "SHELVED":
    case "SHELVED_OFFLOADED": return "shelved";
    case "BUILD":
    case "REBUILD":
    case "RESIZE":
    case "REVERT_RESIZE":
    case "MIGRATING":
    case "REBOOT":
    case "HARD_REBOOT":
    case "PASSWORD":
    case "SOFT_DELETED":  return "transitioning";
    case "VERIFY_RESIZE":
    case "RESCUE":        return "attention";
    case "ERROR":
    case "UNKNOWN":       return "error";
    default:              return "unknown";
  }
}
