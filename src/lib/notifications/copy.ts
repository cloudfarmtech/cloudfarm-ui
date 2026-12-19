/**
 * copy.ts — the notification TITLE grammar. One string for every resource ×
 * lifecycle state, for every operation toast.
 *
 * This module is the single source of truth for the title string; the toast card
 * (chrome, icons, color, stack, Retry, a11y) is owned by sonner-theme.css / the
 * Toast component.
 *
 *   <Verb[state]> <ResourceType> <ResourceName> [<connector> <TargetType> <TargetName>]
 *
 *   pending → present continuous (gerund)   "Creating Instance web-prod-1"
 *   success → simple past                   "Created Instance web-prod-1"
 *   error   → "Failed to <base verb>"       "Failed to create Instance web-prod-1"
 *
 * Special forms: bulk `<Verb> <N> <PluralType>`, property edit
 * `<Verb> <Property> on <Type> <Name>`. Nameless resources: the name slot
 * is omitted while pending and filled with the resolved value (never a raw
 * UUID) on success.
 */

/** The lifecycle state a title is rendered for. */
export type OpState = "pending" | "success" | "error";

/** A verb in the three forms the grammar needs. `base` feeds the error title. */
export interface Verb {
  /** Bare infinitive used after "Failed to " — e.g. "create", "back up". */
  base: string;
  /** Present continuous — e.g. "Creating", "Backing up". */
  gerund: string;
  /** Simple past — e.g. "Created", "Backed up". */
  past: string;
}

/** Connector word before the target resource (verb-specific). */
export type Connector = "to" | "from" | "of" | "on";

/**
 * Conjugated verbs used across the console. Centralised so a verb reads the same
 * everywhere and multi-word particles split correctly in every tense:
 * never coin "Backuping".
 */
export const VERBS = {
  create: { base: "create", gerund: "Creating", past: "Created" },
  import: { base: "import", gerund: "Importing", past: "Imported" },
  delete: { base: "delete", gerund: "Deleting", past: "Deleted" },
  forceDelete: { base: "force delete", gerund: "Force deleting", past: "Force deleted" },
  start: { base: "start", gerund: "Starting", past: "Started" },
  stop: { base: "stop", gerund: "Stopping", past: "Stopped" },
  reboot: { base: "reboot", gerund: "Rebooting", past: "Rebooted" },
  hardReboot: { base: "hard reboot", gerund: "Hard rebooting", past: "Hard rebooted" },
  pause: { base: "pause", gerund: "Pausing", past: "Paused" },
  resume: { base: "resume", gerund: "Resuming", past: "Resumed" },
  suspend: { base: "suspend", gerund: "Suspending", past: "Suspended" },
  shelve: { base: "shelve", gerund: "Shelving", past: "Shelved" },
  unshelve: { base: "unshelve", gerund: "Unshelving", past: "Unshelved" },
  lock: { base: "lock", gerund: "Locking", past: "Locked" },
  unlock: { base: "unlock", gerund: "Unlocking", past: "Unlocked" },
  resize: { base: "resize", gerund: "Resizing", past: "Resized" },
  confirm: { base: "confirm", gerund: "Confirming", past: "Confirmed" },
  revert: { base: "revert", gerund: "Reverting", past: "Reverted" },
  rescue: { base: "rescue", gerund: "Rescuing", past: "Rescued" },
  unrescue: { base: "unrescue", gerund: "Unrescuing", past: "Unrescued" },
  rebuild: { base: "rebuild", gerund: "Rebuilding", past: "Rebuilt" },
  change: { base: "change", gerund: "Changing", past: "Changed" },
  // NOT the edit action's verb: the edit action has ONE name from trigger to
  // toast, `edit`. `update` is for the actions whose own trigger is neither Edit
  // nor Add — a Set/Clear gateway, an SNAT toggle, a Manage-security-groups
  // apply.
  update: { base: "update", gerund: "Updating", past: "Updated" },
  reset: { base: "reset", gerund: "Resetting", past: "Reset" },
  tag: { base: "tag", gerund: "Tagging", past: "Tagged" },
  save: { base: "save", gerund: "Saving", past: "Saved" },
  attach: { base: "attach", gerund: "Attaching", past: "Attached" },
  detach: { base: "detach", gerund: "Detaching", past: "Detached" },
  remove: { base: "remove", gerund: "Removing", past: "Removed" },
  assign: { base: "assign", gerund: "Assigning", past: "Assigned" },
  associate: { base: "associate", gerund: "Associating", past: "Associated" },
  disassociate: { base: "disassociate", gerund: "Disassociating", past: "Disassociated" },
  release: { base: "release", gerund: "Releasing", past: "Released" },
  // A floating IP's port forwarding. The task verb, not `create`/`add`: an
  // operator forwards a port, and the trigger, the dialog title, the submit and
  // the toast all read from this one word.
  forward: { base: "forward", gerund: "Forwarding", past: "Forwarded" },
  extend: { base: "extend", gerund: "Extending", past: "Extended" },
  migrate: { base: "migrate", gerund: "Migrating", past: "Migrated" },
  backup: { base: "back up", gerund: "Backing up", past: "Backed up" },
  restore: { base: "restore", gerund: "Restoring", past: "Restored" },
  allocate: { base: "allocate", gerund: "Allocating", past: "Allocated" },
  protect: { base: "protect", gerund: "Protecting", past: "Protected" },
  unprotect: { base: "unprotect", gerund: "Unprotecting", past: "Unprotected" },
  deactivate: { base: "deactivate", gerund: "Deactivating", past: "Deactivated" },
  reactivate: { base: "reactivate", gerund: "Reactivating", past: "Reactivated" },
  open: { base: "open", gerund: "Opening", past: "Opened" },
  failover: { base: "fail over", gerund: "Failing over", past: "Failed over" },
  cancel: { base: "cancel", gerund: "Cancelling", past: "Cancelled" },
  restart: { base: "restart", gerund: "Restarting", past: "Restarted" },
  promote: { base: "promote", gerund: "Promoting", past: "Promoted" },
  eject: { base: "eject", gerund: "Ejecting", past: "Ejected" },
  upgrade: { base: "upgrade", gerund: "Upgrading", past: "Upgraded" },
  // The object browser's drop/Upload flow. The only verb in this lexicon whose
  // in-flight toast carries a real percentage rather than a status transition —
  // see `Operation.progress`.
  upload: { base: "upload", gerund: "Uploading", past: "Uploaded" },
  // Object storage. Both are ONE operation with two shapes — the store copies,
  // then deletes — which is why they share a lexicon entry family rather than
  // borrowing `update` and `change`.
  rename: { base: "rename", gerund: "Renaming", past: "Renamed" },
  move: { base: "move", gerund: "Moving", past: "Moved" },
  // A DECISION, not a mutation of its own: the title of the dialog that asks
  // what an upload should do about a name already taken.
  resolve: { base: "resolve", gerund: "Resolving", past: "Resolved" },
  // Dialog-title verbs. `view` has no mutation behind it and so never reaches a
  // toast, but the dialog title comes from the same lexicon as every other
  // dialog's — that is the point of one verb home. `add` and `edit` are not
  // spelled out per screen in hand-written FormDialog titles.
  view: { base: "view", gerund: "Viewing", past: "Viewed" },
  add: { base: "add", gerund: "Adding", past: "Added" },
  // "Set" rather than "add" wherever the write is an UPSERT and the user cannot
  // tell which it was — a Trove configuration parameter is created and changed
  // by the same PATCH, so "Add" would be wrong half the time.
  set: { base: "set", gerund: "Setting", past: "Set" },
  edit: { base: "edit", gerund: "Editing", past: "Edited" },
  // The CSR flow's two acts: `generate` for the request, `complete` for pasting
  // the signed certificate back into the same record.
  generate: { base: "generate", gerund: "Generating", past: "Generated" },
  complete: { base: "complete", gerund: "Completing", past: "Completed" },
  send: { base: "send", gerund: "Sending", past: "Sent" },
} as const satisfies Record<string, Verb>;

export type VerbKey = keyof typeof VERBS;

/**
 * The verbs that END a resource: the ones whose confirm may wear the trash
 * glyph, which `docs/UI-CONVENTIONS.md` reserves for destructive DELETION.
 *
 * A destructive tone and a deletion are not the same thing. Promoting a replica
 * is destructive — the old primary's unreplicated writes are lost — but nothing
 * is deleted, and a trash can on a button reading "Promote" tells the operator
 * the opposite of what the action does. The same holds for Stop: a trash can has
 * no business on it, so a confirm that is not a deletion would otherwise have to
 * drop to the `action` tone and give up the danger colour. Keying the glyph on
 * the VERB instead lets a confirm be severe and non-deleting at once.
 *
 * `release` is here: a released floating IP is gone from the project, so the
 * operator is destroying a first-class resource that happens to be named for
 * where it goes back to. `detach`, `disassociate` and `eject` are not — the
 * thing they act on survives them.
 */
const DELETION_VERBS: readonly Verb[] = [
  VERBS.delete,
  VERBS.forceDelete,
  VERBS.remove,
  VERBS.release,
];

/** Whether `verb` ends the resource it names — see `DELETION_VERBS`. */
export function isDeletionVerb(verb: Verb): boolean {
  return DELETION_VERBS.includes(verb);
}

/**
 * TOP-LEVEL resources — the console's own collections, each with a list route
 * of its own. Membership here is what makes a confirm title Title Case: a
 * top-level confirm reads "Delete Network", a sub-resource confirm reads
 * "Delete listener". Keys are slugs plus the internal
 * `resource.type` aliases the action hooks pass.
 */
const TOP_LEVEL_TYPE_LABELS: Record<string, string> = {
  // slugs
  servers: "Instance",
  volumes: "Volume",
  "volume-snapshots": "Volume Snapshot",
  "instance-snapshots": "Instance Snapshot",
  backups: "Volume Backup",
  images: "Image",
  networks: "Network",
  flavors: "Flavor",
  databases: "Database",
  "database-configurations": "Configuration Group",
  // `/database-backups` — qualified, because `backups` is already "Volume
  // Backup". The detail page's nested slot keeps its bare "Backup" below.
  "database-backups": "Database Backup",
  "floating-ips": "Floating IP",
  routers: "Router",
  ports: "Port",
  "security-groups": "Security Group",
  "key-pairs": "Key Pair",
  // The slug is the service's, the screen is "Secrets" and this map names the
  // ROW — so a confirm reads "Delete Secret".
  "key-manager": "Secret",
  // "Secret Container", never bare "Container": this product already calls a
  // Swift container a Bucket, and an unqualified "Container" in a cloud console
  // reads as a compute container. Barbican's own 404 says "Secrets container
  // not found.", so the qualifier is the service's word, not an invention.
  "secret-containers": "Secret Container",
  // Security ▸ Certificates (`/certificates`): named for the resource, the
  // same way `/key-manager` is — a confirm reads "Delete Certificate".
  certificates: "Certificate",
  "application-credentials": "Application Credential",
  // EC2 (S3-compatible) credential — identified/created as an "access key".
  "access-keys": "Access Key",
  "server-groups": "Server Group",
  "load-balancers": "Load Balancer",
  k8s: "Kubernetes Cluster",
  buckets: "Bucket",
  // internal resource.type aliases used in the action hooks
  server: "Instance",
  instance: "Instance",
  volume: "Volume",
  snapshot: "Snapshot",
  backup: "Backup",
  image: "Image",
  network: "Network",
  port: "Port",
  "floating-ip": "Floating IP",
  floatingip: "Floating IP",
};

/**
 * SUB-RESOURCE types — children of a resource, with no collection route of
 * their own. Their confirm titles are sentence case. Anything a screen
 * passes that is NOT a key of `TOP_LEVEL_TYPE_LABELS` is treated as one, so a
 * newly coined sub-entity ("health monitor", "L7 policy") lands on the right
 * side without an entry; this map only exists for the ones whose label is not
 * simply their key Title-Cased.
 */
const SUB_TYPE_LABELS: Record<string, string> = {
  "volume-transfers": "Transfer",
  /**
   * Casing follows the SLOT the dialog occupies, not the tier of the noun it
   * names. A volume, an instance
   * snapshot, a volume-snapshot and a backup are each ALSO a real top-level
   * resource (`volume`/`volumes`, `instance-snapshots`, `volume-snapshots`,
   * `backups` above), so their confirm reads Title Case from their OWN list —
   * but the same object shown nested inside another resource's detail page
   * (an instance's attached volume / snapshot; a volume's own snapshot /
   * backup row) is a distinct SLOT, and it reads sentence case there.
   *
   * Slot keys are genuinely new, lowercase keys — never a same-string case
   * variant of an existing top-level key, and never the literal Title-Case
   * label (e.g. `"Snapshot"`) passed to exploit this map's case-sensitive
   * lookup. A key names a real, specific slot — it just isn't the
   * slug/alias the noun's OWN top-level screen uses. A slot key whose
   * Title-Cased form is already its label (`instance-snapshot`,
   * `volume-snapshot`, `volume-backup`) needs no entry here.
   */
  "attached-volume": "Volume",
  // A Trove backup, NOT a volume backup — keeps the bare noun.
  "database-backup": "Backup",
  // An instance's attached floating IP is the same slot as `attached-volume`:
  // Title Case from its own /floating-ips list, sentence case ("Disassociate
  // floating IP") nested on the instance detail page.
  "attached-floating-ip": "Floating IP",
};

const TYPE_LABELS: Record<string, string> = {
  ...TOP_LEVEL_TYPE_LABELS,
  ...SUB_TYPE_LABELS,
};

/**
 * Words that keep their canonical casing wherever a resource type is spelled
 * out — so a caller passing `floating-ips` or `l7 policy` still reads as
 * "Floating IPs" / "L7 Policy" in a title, a lede or a button.
 *
 * `kubernetes` is here because "Kubernetes Cluster" is a proper noun, not an
 * acronym, but `lowerKeepingAcronyms` can't tell the difference — without an
 * entry it would flatten to "kubernetes cluster" everywhere the label is
 * spelled out mid-sentence (create-error toast body, ConfirmDialog lede/plural,
 * sub-resource confirm titles).
 */
const ACRONYM_WORDS: Record<string, string> = {
  ip: "IP", ips: "IPs", l7: "L7", ssh: "SSH", dns: "DNS", vpn: "VPN", cidr: "CIDR",
  vm: "VM", vms: "VMs", lb: "LB", api: "API", cpu: "CPU", ram: "RAM", az: "AZ",
  qos: "QoS", k8s: "K8s", tls: "TLS", mtu: "MTU", id: "ID", ids: "IDs",
  kubernetes: "Kubernetes",
  // The object store's S3-compatible API. Without this the derived label
  // lowercases it to "s3", which is not what the protocol is called.
  s3: "S3",
};

/** The canonical-cased words of `ACRONYM_WORDS`, for mid-sentence lowercasing. */
const ACRONYM_FORMS = new Set(Object.values(ACRONYM_WORDS));

/**
 * Resolve a resource key to its display label — the SINGULAR, Title-Case
 * label, never the API slug and never OpenStack jargon. Keys are resource
 * slugs and the internal `resource.type` aliases the action code passes
 * ("server", "instance", "volume", …). An unknown key is Title-Cased verbatim
 * so a new resource still reads sanely before it gets an explicit entry.
 */
export function typeLabel(key: string): string {
  const hit = TYPE_LABELS[key];
  if (hit) return hit;
  // A slug's hyphens/underscores are structural word separators
  // (`floating-ips` → `Floating IPs`). A key that already contains a space is
  // already words, not a slug — its hyphens are the author's own compound
  // (`self-signed certificate`), so only split on the space and leave them be.
  const splitOn = /\s/.test(key) ? /\s+/ : /[-_\s]+/;
  return key
    .split(splitOn)
    .filter(Boolean)
    .map((w) => ACRONYM_WORDS[w.toLowerCase()] ?? capitalizeBase(w))
    .join(" ");
}

/** Pluralise a singular display label. Every current label takes a plain `s`. */
export function pluralize(label: string): string {
  return `${label}s`;
}

/** The verb word for a state (the only slot that changes between states). */
function verbWord(verb: Verb, state: OpState): string {
  switch (state) {
    case "pending":
      return verb.gerund;
    case "success":
      return verb.past;
    case "error":
      return `Failed to ${verb.base}`;
  }
}

/** Join non-empty slot words with single spaces. */
function join(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * The longest resource name a toast title spells out in full.
 *
 * 255 is the maximum name length Cinder, Nova and Neutron accept, so no name the
 * API would have taken is ever abbreviated here — the title stays the place the
 * user identifies WHICH resource an operation was about, which is exactly why a
 * tighter, prettier cap would be wrong. Anything longer than 255 was going to be
 * rejected by the backend anyway, so only enough of it is kept to recognise the
 * attempt, instead of a 1000-character title burying the verbatim fault in the
 * toast body below it.
 */
const NAME_MAX = 255;

/**
 * Clip an over-long name for a title's name / target-name slot. END-truncation
 * with a single `…`, following the product's truncation canon — middle
 * truncation is reserved exclusively for the `DetailHeader` title
 * (`src/components/patterns/TABLE-CONTRACT.md`, "Values and truncation").
 *
 * This touches ONLY the name the user typed, echoed back in the TITLE. The
 * verbatim backend fault lives in the toast BODY and is never routed through
 * here (see `createErrorBody`); neither is `confirmGate`, whose string the user
 * has to type back character for character.
 *
 * Deliberately no trim or normalise: `undefined` and `""` stay falsy so `join`
 * drops the slot, and a whitespace-only name survives unchanged — several
 * surfaces create genuinely unnamed resources. Counted in code points so a name
 * ending in an emoji is never cut mid-surrogate-pair.
 */
function clipName(name?: string): string | undefined {
  // A UTF-16 length within the cap means the code-point count is too.
  if (!name || name.length <= NAME_MAX) return name;
  const chars = Array.from(name);
  if (chars.length <= NAME_MAX) return name;
  return `${chars.slice(0, NAME_MAX).join("")}…`;
}

/** A name in the curly quotes a state report wears, or nothing when there is none. */
function quotedName(name?: string): string | undefined {
  return name ? `“${clipName(name)}”` : undefined;
}

/** The `<connector> <TargetType> <TargetName>` clause, or nothing without a connector and target. */
function targetClause(
  parts: Pick<OpTitleParts, "connector" | "targetType" | "targetName">,
): string | undefined {
  return parts.connector && (parts.targetName || parts.targetType)
    ? join(
        parts.connector,
        parts.targetType ? typeLabel(parts.targetType) : undefined,
        clipName(parts.targetName),
      )
    : undefined;
}

/** "X of N" when only some of a batch succeeded, else "N". */
function bulkScope(count: number, succeeded?: number): string {
  return succeeded != null && succeeded > 0 && succeeded < count
    ? `${succeeded} of ${count}`
    : String(count);
}

export interface OpTitleParts {
  /** The action verb (a `VERBS` entry, or any conforming Verb). */
  verb: Verb;
  /** Resource type — a slug/alias resolved via `typeLabel`, or a literal label. */
  type: string;
  /**
   * Resource name/value. Omit when not yet known at pending; a pending
   * title with no name gets a trailing ellipsis ("Allocating Floating IP…").
   */
  name?: string;
  /** Verb-specific connector before the target (attach→to, detach→from, …). */
  connector?: Connector;
  /** Target resource type — slug/alias resolved via `typeLabel`, or a label. */
  targetType?: string;
  /** Target resource name/value. */
  targetName?: string;
  /**
   * When the resource is nameless *because its value is not known yet* (a
   * Floating IP mid-allocation), set this so a pending title trails an ellipsis
   * ("Allocating Floating IP…"). Leave false for actions that simply never carry
   * a name slot ("Deleting Snapshot").
   */
  awaitingName?: boolean;
}

/**
 * The core single-resource title:
 *   `<Verb[state]> <Type> <Name> [<connector> <TargetType> <TargetName>]`
 */
export function opTitle(state: OpState, parts: OpTitleParts): string {
  const head = join(verbWord(parts.verb, state), typeLabel(parts.type), clipName(parts.name));

  const target = targetClause(parts);
  if (target) return join(head, target);

  // A pending title whose value is still resolving trails an ellipsis.
  return state === "pending" && !parts.name && parts.awaitingName
    ? `${head}…`
    : head;
}

export interface PropertyTitleParts {
  verb: Verb;
  /** The property being changed, Title-Case — "Tags", "Password", "Metadata". */
  property: string;
  /** Owning resource type — slug/alias or literal label. */
  type: string;
  /** Owning resource name. */
  name?: string;
}

/**
 * Property-edit title:
 *   `<Verb[state]> <Property> on <Type> <Name>`
 */
export function propertyTitle(state: OpState, parts: PropertyTitleParts): string {
  return join(
    verbWord(parts.verb, state),
    parts.property,
    "on",
    typeLabel(parts.type),
    clipName(parts.name),
  );
}

export interface BulkTitleParts {
  verb: Verb;
  /** Total resources the batch acted on. */
  count: number;
  /** Resource type — slug/alias or literal label (pluralised automatically). */
  type: string;
  /**
   * On a partial success, how many of `count` actually succeeded. When set and
   * `0 < succeeded < count`, a success title reads "<Past> X of N <Plural>".
   */
  succeeded?: number;
}

/**
 * Bulk title: one toast per batch.
 *   pending  → `<Verb> <N> <PluralType>`            "Deleting 5 Instances"
 *   success  → `<Verb> <N> <PluralType>`            "Deleted 5 Instances"
 *   partial  → `<Verb> <X> of <N> <PluralType>`     "Deleted 3 of 5 Instances"
 *   error    → `Failed to <verb> <N> <PluralType>`  "Failed to delete 5 Instances"
 */
export function bulkTitle(state: OpState, parts: BulkTitleParts): string {
  const plural = pluralize(typeLabel(parts.type));
  // Only a success can be partial; pending and error always name the whole batch.
  const scope =
    state === "success" ? bulkScope(parts.count, parts.succeeded) : String(parts.count);
  return join(verbWord(parts.verb, state), scope, plural);
}

/**
 * Bulk-delete "nothing eligible" toast. Fired when a bulk delete is triggered but no selected
 * row is eligible. Deliberately NOT verb-first (an exception to the toast-title grammar): the
 * title is `Couldn't delete {N} {type}` with a **sentence-case** type noun, count-aware singular
 * / plural. Pair it with `nothingDeletableReason(type)` for the description.
 */
export function nothingDeletableTitle(count: number, type: string): string {
  const label = lowerKeepingAcronyms(count === 1 ? typeLabel(type) : pluralize(typeLabel(type)));
  return `Couldn’t delete ${count} ${label}`;
}

// ACCEPTED-OPERATION titles — the second documented exception to the verb-first
// grammar at the top of this file (`nothingDeletableTitle` is the first).
//
// Most OpenStack writes return 202 while the resource is still transitioning
// (`PENDING_CREATE`, `CREATE_IN_PROGRESS`, `PENDING_UPDATE`, `deleting`). Such an
// operation ends at ACCEPTANCE: the terminal toast
// cannot honestly claim "Created" / "Resized" / "Deleted", so it reports what the
// backend actually confirmed — that the request was taken — and the resource
// table's own status column carries the rest.
//
// The subject leads instead of the verb, and the name is quoted, because the
// sentence is a STATE report rather than an action report. The type noun keeps
// the Title-Case label `bulkTitle`/`opTitle` use, so a toast reads the same
// whichever family it lands in.
//
//   single   → `Load Balancer “web-lb” is being created`
//   property → `Control plane on Kubernetes Cluster “prod” is being resized`
//   bulk     → `5 Snapshots are being deleted`
//   partial  → `3 of 5 Snapshots are being deleted`
//
// Operations we DO poll to a confirmed state before reporting (volume attach /
// detach / extend / delete, instance power actions) keep the ordinary past-tense
// `opTitle("success", …)`: tense follows confirmation.

/**
 * The passive participle for "is being <…>". `Verb.past` already carries the
 * right word in every entry of `VERBS` — including the multi-word particles
 * ("Backed up" → "backed up", "Force deleted" → "force deleted") and the
 * irregulars ("Rebuilt", "Reset") — so only its leading capital is dropped.
 */
function participle(verb: Verb): string {
  return verb.past.charAt(0).toLowerCase() + verb.past.slice(1);
}

export type StateReportParts = Omit<OpTitleParts, "verb" | "awaitingName">;

/**
 * Single-resource state report:
 *   `<Type> “<Name>” is being <participle> [<connector> <TargetType> <TargetName>]`
 */
export function stateReportTitle(verb: Verb, parts: StateReportParts): string {
  const subject = join(typeLabel(parts.type), quotedName(parts.name));
  return join(subject, "is being", participle(verb), targetClause(parts));
}

/**
 * Property-edit state report — the accepted-operation form of
 * {@link propertyTitle}:
 *   `<Property> on <Type> “<Name>” is being <participle>`
 */
export function propertyStateReportTitle(
  verb: Verb,
  parts: Omit<PropertyTitleParts, "verb">,
): string {
  return join(
    parts.property,
    "on",
    typeLabel(parts.type),
    quotedName(parts.name),
    "is being",
    participle(verb),
  );
}

/**
 * Bulk state report — the accepted-operation form of {@link bulkTitle}.
 * `succeeded` mirrors its partial form: when some targets were rejected, only
 * the accepted ones are in flight.
 */
export function bulkStateReportTitle(
  verb: Verb,
  parts: Omit<BulkTitleParts, "verb">,
): string {
  const plural = pluralize(typeLabel(parts.type));
  return join(bulkScope(parts.count, parts.succeeded), plural, "are being", participle(verb));
}

/** Delete shorthand for {@link stateReportTitle}. */
export function beingDeletedTitle(type: string, name?: string): string {
  return stateReportTitle(VERBS.delete, { type, name });
}

/** Delete shorthand for {@link bulkStateReportTitle}. */
export function bulkBeingDeletedTitle(
  count: number,
  type: string,
  succeeded?: number,
): string {
  return bulkStateReportTitle(VERBS.delete, { count, type, succeeded });
}

/**
 * Per-resource, consequence-naming description for the "nothing eligible" toast — tells the user
 * how to make the rows deletable. Jargon-free (no HTTP code or fault class name). Written per
 * resource; falls back to a generic line for any unlisted type.
 */
const NOTHING_DELETABLE_REASON: Record<string, string> = {
  networks: "All selected networks are in use. Clear their ports first.",
  routers: "All selected routers still have interfaces or floating IPs. Clear those first.",
  "security-groups": "All selected groups are still attached to a port. Detach them first.",
  images: "All selected images are protected. Unprotect them first.",
  "instance-snapshots":
    "All selected instance snapshots are protected or busy. Unprotect them, or wait for them to finish.",
};
export function nothingDeletableReason(type: string): string {
  return NOTHING_DELETABLE_REASON[type] ?? "None of the selected items can be deleted right now.";
}

/**
 * Mutation-error toast BODY: calm first-person-plural framing wrapping the
 * VERBATIM backend mutation fault — `We couldn’t {verb} the {resource}.
 * {fault}`. Shared home so every mutation path wraps the SAME sentence instead
 * of forking it per resource — the fault is surfaced verbatim
 * (CONTRIBUTING.md, "Required states"); this only frames it, never names the
 * service or invents a cause. Covers BOTH the initial mutation rejection and a
 * poll-terminal failure sentence (its state sentence becomes the fault
 * clause) — the caller passes whichever fault string it has. A calm
 * same-voice fallback when the backend gave no usable message.
 *
 * `verb` defaults to `VERBS.create`, so a 2-arg call reads
 * "We couldn’t create the …". Pass a different
 * verb (e.g. `VERBS.import`) for the rare non-create mutation that needs this
 * same framing rather than forking a second copy of the sentence
 * (`use-import-certificate.ts`).
 */
export function createErrorBody(type: string, fault?: string, verb: Verb = VERBS.create): string {
  const label = lowerKeepingAcronyms(typeLabel(type));
  const f = fault?.trim();
  return f
    ? `We couldn’t ${verb.base} the ${label}. ${f}`
    : `We couldn’t ${verb.base} the ${label}. Please try again.`;
}

/** Capitalise the first character only — a multi-word verb base keeps the rest lower. */
function capitalizeBase(base: string): string {
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/**
 * Imperative confirm/dialog title, sharing VERBS with the toast. The
 * casing is keyed to the resource TIER, not to the call site:
 *
 *   top-level → Title Case    "Delete Network"   / "Delete Networks"
 *   sub-resource → sentence   "Delete listener"  / "Remove address pair"
 *
 * Every sub-resource confirm is sentence case; a TOP-LEVEL resource confirm
 * stays Title Case. The tier is derived from `TOP_LEVEL_TYPE_LABELS` — a screen
 * never passes a casing flag.
 */
export function confirmTitle(verb: Verb, type: string, count = 1): string {
  const label = count > 1 ? pluralize(typeLabel(type)) : typeLabel(type);

  if (!(type in TOP_LEVEL_TYPE_LABELS)) {
    // Sentence case: the verb carries the only capital, and a true initialism
    // keeps its own ("Remove fixed IP", "Delete L7 policy").
    return join(capitalizeBase(verb.base), lowerKeepingAcronyms(label));
  }

  // Title Case EVERY word of the verb, not just the first character, so a
  // multi-word verb reads "Hard Reboot Instance" and "Fail over Load Balancer"
  // — capitalizeBase only reaches the first letter. The button label keeps
  // sentence case, which is why this is not shared with confirmVerbLabel.
  return join(titleCaseWords(verb.base), label);
}

/**
 * FormDialog title — imperative, sentence case (initialisms kept), 2-4 words.
 * NEVER Title Case, regardless of the resource's tier: "Create backup",
 * "Import key pair", "Associate floating IP" — the same shape for a
 * top-level resource and a sub-resource alike. `FormDialog` does not route its
 * title through `confirmTitle`, which Title-Cases every top-level noun
 * ("Create Backup", "Edit Snapshot") — correct for `ConfirmDialog`, wrong here.
 * This function is FormDialog's own, deliberately NOT tier-aware.
 */
export function formDialogTitle(verb: Verb, type: string): string {
  return join(capitalizeBase(verb.base), lowerKeepingAcronyms(typeLabel(type)));
}

/**
 * Prepositions AP style leaves lowercase in a title — those under five
 * letters. Never the FIRST word of the title, which always keeps its capital.
 */
const AP_LOWERCASE_PREPOSITIONS = new Set([
  "as", "at", "by", "down", "for", "from", "in", "into", "like", "near", "of",
  "off", "on", "onto", "out", "over", "past", "per", "than", "to", "up", "via",
  "with",
]);

function titleCaseWords(s: string): string {
  return s
    .split(" ")
    .map((w, i) => {
      const lower = w.toLowerCase();
      const acronym = ACRONYM_WORDS[lower];
      if (acronym) return acronym;
      // AP style — a short preposition stays lowercase everywhere but the
      // title's opening word ("Fail over Load Balancer", not "Fail Over …").
      if (i > 0 && AP_LOWERCASE_PREPOSITIONS.has(lower)) return lower;
      return capitalizeBase(w);
    })
    .join(" ");
}

/** The longest bulk confirm label before it falls back to "<Verb> <count>". */
const CONFIRM_LABEL_MAX = 24;

/**
 * Words a dismiss button already owns. A commit button that would render one of
 * them alone always carries its resource too, so a confirm can never show two
 * buttons reading "Cancel".
 */
const DISMISS_WORDS = /^(cancel|close|dismiss|back|stop)$/i;

/**
 * Confirm-button label. Single → "<Verb>". Bulk → "<Verb> <count> <plural type>"
 * ("Delete 2 routers"), falling back to "<Verb> <count>" when the full phrase
 * would crowd the 440px compact confirm.
 *
 * The resource noun on the bulk label belongs to the bulk confirm (count, name
 * list and counted confirm label). `type` is optional: a caller that has no
 * resource type in hand gets the terser "Delete 2".
 */
export function confirmVerbLabel(verb: Verb, count = 1, type?: string): string {
  const cap = capitalizeBase(verb.base);
  if (count <= 1) {
    if (!DISMISS_WORDS.test(cap) || !type) return cap;
    return `${cap} ${lowerKeepingAcronyms(typeLabel(type))}`;
  }
  if (!type) return `${cap} ${count}`;
  const full = `${cap} ${count} ${lowerKeepingAcronyms(pluralize(typeLabel(type)))}`;
  return full.length > CONFIRM_LABEL_MAX ? `${cap} ${count}` : full;
}

/**
 * Lowercase a spelled-out type for mid-sentence use WITHOUT flattening an
 * acronym: "Floating IPs" → "floating IPs", not "floating ips".
 */
export function lowerKeepingAcronyms(label: string): string {
  return label
    .split(" ")
    .map((w) => (ACRONYM_FORMS.has(w) ? w : w.toLowerCase()))
    .join(" ");
}

/**
 * A resource type as a sentence-case noun, acronyms intact: "Key pair",
 * "Floating IP". The header eyebrow beside a resource's own name.
 */
export function sentenceTypeLabel(type: string): string {
  return capitalizeBase(lowerKeepingAcronyms(typeLabel(type)));
}

/**
 * Submit-button label for a FormDialog, derived from the verb so the trigger,
 * the title, the button and the toast all read from one word. It is always the
 * BARE VERB — "Create", never "Create backup"; "Add", never "Add listener"
 * The one substitution is the edit class, which would otherwise put "Edit" on
 * the button that commits an edit: those resolve to "Save", not "Save changes".
 */
const SUBMIT_LABEL: Partial<Record<string, string>> = {
  edit: "Save",
  configure: "Save",
  manage: "Save",
  update: "Save",
};

export function submitVerbLabel(verb: Verb): string {
  return SUBMIT_LABEL[verb.base] ?? capitalizeBase(verb.base);
}

/**
 * The ONE type-to-confirm string. Exactly one target: the resource's own name.
 * More than one: the literal `DELETE`. There are no per-action strings.
 *
 * Derived from the targets by the component; a screen cannot pass one, which is
 * the whole point — every confirm gate reads the same way.
 */
export function confirmGate(targets: ReadonlyArray<{ name: string }>): string {
  return targets.length === 1 ? String(targets[0].name) : "DELETE";
}

/** How many skipped items a bulk confirm names before "+N more". */
export const SKIP_CAP = 4;

/** How many pairs the ConfirmDialog `facts` cascade-summary band shows. */
export const FACTS_CAP = 4;

/**
 * LOCK_REASON — a SEPARATE lexicon from the notification title grammar above
 * (this file's header comment scopes that grammar to toast titles only). This
 * is the copy for the `LockReason` pattern's tooltip: the reason a control is
 * locked (owned by another project / shared / system-protected / needs an
 * admin role) — distinct from a transient `disabled` state.
 *
 * The four strings are the canonical copy, verbatim; a genuinely new case is
 * added here, never hand-written at a call site.
 */
export type LockReasonKey = "not-owned" | "shared" | "protected" | "role";

export const LOCK_REASON = {
  "not-owned": "Owned by another project. You can use it, but not edit it.",
  shared: "Shared with your project as read-only.",
  protected: "Protected, system-managed resource. Not editable.",
  role: "Editing requires a project-admin role.",
} as const satisfies Record<LockReasonKey, string>;

/**
 * Short-form companion to `LOCK_REASON`, for the ONE placement where the full
 * tooltip sentence doesn't fit: a disabled row-action menu item. A disabled
 * Dropdown item can't reliably fire hover/focus, so the reason can't live in
 * a tooltip there — it's a leading lock glyph (the item's `icon`) + this
 * short trailing text (the item's `hint`) instead. Canonical, verbatim copy —
 * never hand-write a menu-item lock hint at the call site.
 */
export const LOCK_REASON_SHORT = {
  "not-owned": "owned by another project",
  shared: "shared read-only",
  protected: "protected resource",
  role: "needs a project-admin role",
} as const satisfies Record<LockReasonKey, string>;

/**
 * MENU_HINT_SHORT — the non-ownership companion to `LOCK_REASON_SHORT`. Same
 * placement (the `hint` trailing text of a disabled row-action menu item) and
 * same doctrine: casing by slot makes every inline disabled/blocker hint a
 * **lowercase fragment**, and these are hoisted here — never hand-written at a
 * call site — so the casing cannot drift per config. Distinct from
 * `LOCK_REASON` (the full-sentence tooltip) which stays a complete sentence.
 */
export type MenuHintKey = "sg-default-undeletable" | "flavor-disabled" | "fip-forwards-ports";

export const MENU_HINT_SHORT = {
  "sg-default-undeletable": "the default group",
  "flavor-disabled": "disabled, can’t launch new instances",
  // Neutron refuses both the associate PUT and the release DELETE with 409
  // FipInUseByPortForwarding while any forwarding exists. The full sentence
  // belongs to `/floating-ips/[id]`, where it sits beside a primary action as a
  // tooltip (`PORT_FORWARDING_REASON` in floating-ips-detail-view.ts); a kebab
  // item's trailing note is a fragment.
  "fip-forwards-ports": "forwards ports",
} as const satisfies Record<MenuHintKey, string>;
