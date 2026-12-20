# UI conventions

Cross-screen product rules. When you are choosing a carrier, a word, a case or a dialog
width, the answer is here. Table sizing, resize and truncation behaviour is in
[`src/components/patterns/TABLE-CONTRACT.md`](../src/components/patterns/TABLE-CONTRACT.md).

## Status, chips and values — the tier contract

A value gets the **quietest tier whose test it passes**. Plain text is the default; a louder
tier is earned.

| Tier | Carrier | Test |
|---|---|---|
| Status | `StatusIndicator` — dot with halo, or spinner | Does the backend change this value on its own? An operator-set flag is never a status, however state-like it reads. |
| Categorical chip | `Badge` `size="sm"` `tone="neutral"` | Is it a closed, low-cardinality classification on an axis the list could sort or filter by? |
| Attribute marker | `AttributeMarker`, always with a `reason` | Does one always-identical word qualify the identity beside it, naming how the platform treats this record? A marker never takes a column of its own. |
| Count | `Badge` `mono` `size="sm"` in a data cell; `EligibilityCount` inside a control | A cardinal number of related objects. |
| Removable chip | `TagField`, or a create-form editor drawing the same pill | A token the operator types and removes. |
| Freeform tag | `Tag` | User-authored arbitrary strings. Must stay visually distinct from a categorical chip so an operator's string is never read as a system classification. |

- **The tier follows the slot**, not only the value. A detail-page Overview grid value is
  always plain text; the detail-header badge slot is where categorical chips live. Load
  balancer Provider is plain text in one and a chip in the other.
- **Colour belongs to status.** A categorical chip is neutral and differentiates by glyph, not
  hue. The one exception is a value denoting risk the operator must notice: the only such
  value is an application credential's `Unrestricted`. A marker is never toned.
- **Monospace follows content** — machine literals matched against CLI output (CIDRs, IPs,
  `type · seg N`, column-aligned counts). Human labels are sans. Expressed through the
  carrier's `mono` prop, never a `style` prop or a font `className`. `Badge` accepts
  `className` for layout and `iconColor` for the leading glyph, not for typography.

Rules a generating rule cannot reconstruct:

- Unknown status is a neutral grey dot (`--color-disabled`), no halo, raw string unchanged —
  never infer success or progress. Action-required is a warning dot plus the state label,
  never a pill or a glyph in a chip. The halo is the semantic colour at 22%.
  - A status reports what the service reports and nothing else. Never time a transition
    client-side and never restyle, re-tone or annotate a status because a clock ran out —
    a long-running transition is still that transition.
- Status vocabulary uses the real state verb (`Building…`, `Resizing…`, `Rebooting…`,
  `Migrating…`), never a generic `Working`. `BUILD` is `Building`; a server awaiting resize
  confirmation is `Confirm resize`.
- Where the API separates lifecycle from health — Nova `status`/`task_state`, Octavia and
  Trove provisioning/operating, Magnum status/health — render both. `ACTIVE` + `ERROR` is a
  provisioned resource with a dead data plane; collapsing that hides it. Omit the second chip
  while its value is blank; never a dash or `Unknown`.
- A count equal to zero keeps the column's normal treatment — the chip stays. Zero is a count,
  not an absence, and not a warning.
- A missing scalar value is a muted em dash `—` unless absence has a distinct domain meaning.
- Never expose a raw fault or status enum. `capitalize()` over a free-text API field is
  exposure with cosmetics — map the known values, fall back to the em dash.
- Overview's aggregate is success-tone `All clear` or warning-tone `Needs attention`. A derived
  aggregate judgement is status in badge form, not a categorical chip, so the neutral-only rule
  does not apply to it; it renders at `md` size.
- A fault-panel code is a categorical chip: a fault code annotates an error rather than being a
  sortable axis.

## Icons

`src/components/icons` is the geometry home. A concept uses one shared glyph; screens do
not copy SVG paths or select local alternatives.

| Concept | Glyph |
|---|---|
| Instance | `MonitorCog` |
| Volume | `HardDrive` |
| Image | `Disc3` |
| Network | network-squares |
| Load Balancer | `Scale` |
| Server Group | four-square layout-grid |
| Floating IP | `shield-check` |
| External network / gateway | globe |
| Router | `route` |
| Security Group | `Shield` |
| Launch instance | `Rocket` |
| Snapshot create | camera |
| Restore / create from snapshot or backup | `archive-restore` |
| Backup `Full` | archive |
| Extend volume | resize / arrows-pointing-out |
| Suspend instance | moon |
| Attach / Associate | `plug` |
| Detach / Disassociate | `unplug` |
| K8s Labels section | tag |
| K8s Create Storage section | `HardDrive` — the same Volume/storage concept, not a separate one |
| Back navigation | shared arrow-left |
| Refresh / Retry | shared refresh/reboot glyph |
| Repeatable-row remove | simplified trash; the full trash glyph is reserved for destructive deletion |
| More actions / Columns | shared chevron-down |
| Disabled action hint | clock in the trailing icon slot |
| Always-on Columns item | lock marker |
| Volume-type column header | text only, no leading glyph |
| SecretReveal title | no icon |
| Images selected-file card | no leading icon |

A blocked action keeps its own glyph; explain the block in the text hint rather than swapping
to a padlock. Circle-alert marks communicate state; triangle-alert marks communicate risk or
warning. Decorative icons never replace the text label or accessible name.

## Copy, casing and terminology

Use the OpenStack noun in every label, button, title, heading and column header. A hyperscaler
analogy appears **only** in helper text, and only as a `similar to …` clause. Never: VM,
virtual machine, disk, drive, AMI, template, instance type, machine type, elastic IP, public
IP, firewall, network ACL, VPC, subnet-for-network, NIC, ENI, account, subscription, tenant.

The singular Title-Case display label is owned by `TOP_LEVEL_TYPE_LABELS` and
`SUB_TYPE_LABELS` in `src/lib/notifications/copy.ts`. Use it verbatim (`Floating IP`,
`Security Group`, `Key Pair`). Membership in `TOP_LEVEL_TYPE_LABELS` is what makes a confirm
title Title Case.

| Slot | Casing |
|---|---|
| Read-only field labels, table headers, panel titles | AP Title Case; short prepositions lowercase |
| Form-field labels | Sentence case, `--fs-sm` |
| Create/edit form-dialog title | Sentence case; initialisms preserved (`IP`, `SSH`, `QoS`, `ID`) |
| Top-level resource confirm title | Title Case |
| Sub-resource confirm title | Sentence case |
| Create-page hero and create CTA | Title Case |
| Inline disabled/blocker hint | Lowercase fragment (`detach first`, `in use — ports attached`) |
| Standalone fallback value | Sentence case |
| List subtitle | A sentence with terminal punctuation |
| Empty-state title | A short label without terminal punctuation |
| Summary/review row label | Sentence case, matching its form-field label |
| Chip and marker labels | Sentence case; initialisms preserved (`SSH`, `X.509`, `OVN`) |

Fixed words: `External` (never Public) · `Ingress` / `Egress` (never Inbound/Outbound) ·
`Enabled` / `Disabled` (never On/Off) · `Fixed IP` / `Floating IP` · `GiB` / `MiB` ·
`Availability zone`, spelled out everywhere including placeholders · `Instances` on Overview ·
`Associate` / `Disassociate` for floating IPs, with `Allocate` reserved for taking a new
address · `Kubernetes Cluster` for K8s chrome · `Building` for `BUILD`.

Other copy rules: a list filter placeholder starts `Filter by …`, never `Filter by any field`
· create-page back links read `Back to <Collection>` · form-dialog submit labels are verb plus
resource noun, and edit dialogs use `Save`, not `Save changes` · a pending submit keeps its
label and adds a spinner rather than swapping to a gerund · a dialog whose write the backend
can reject stays open until that write is ACCEPTED, so the rejection lands on the form the
user filled in — `keepOpenOnSubmit` on a FormDialog, `keepOpenOnConfirm` on a ConfirmDialog,
with the caller closing it from the write's own success · dialog-opening menu labels carry
no ellipsis · a create dialog's resource-name field is simply `Name` · backup surfaces use the
field `Type` with `Full` / `Incremental` · an attached-volume force option is a checkbox
labelled `Force (volume is in use)`.

**No lexical noise.** Add no hint, subtitle or helper the screen does not need. If a word can
be deleted without losing meaning, delete it.

**No API tokens in user copy** — no `device_owner`, raw enums, endpoint paths, or a bare UUID
standing in for a resource name in prose, toasts or headings. A dedicated ID field, copy-ID
affordance or mono cell renders a UUID as *data*, which is allowed. The Overview page in
particular reads for a general user: no service codenames, no raw internals.

### Voice

Calm, professional, first-person-plural on failure. Every non-happy state names a concrete
next step or the reason. No slang, hype, emoji, exclamation marks or jokey filler.

- **Load-failure heading**: bare `Couldn't load <X>` — curly apostrophe, no period, no `We`
  prefix — on all three tiers (list card, per-section slot, full-page detail). The body carries
  the friendly retry instruction and never exposes a service name or HTTP code.
- **Mutation failure**: `We couldn't <action> the <resource>.` followed by the **verbatim**
  backend fault. This governs the framing sentence, not the raw message.
- **Confirmation** asks a direct question and names the resource: `Delete volume data-01?`
- **Destructive confirmation** states reversibility explicitly. Irreversible uses the exact
  string `This action cannot be undone.`; reversible states what is retained.
- **Empty state**: a headline of at most six words, one supporting line, and one Title-Case
  `<Verb> <Type>` action — or no action when the emptiness comes from a filter.
- **Warning**: states a consequence, not an alarm.
- **Success** never claims completion the backend has not confirmed.

| Do | Don't |
|---|---|
| `We couldn't attach the volume. The instance must be stopped first.` | `Error: attach failed.` |
| `Delete instance web-prod-1?` | `Are you sure you want to delete this?` |
| `Create your first instance to run a workload.` | `Spin up your first instance to get started!` |
| `A flavor is a compute size, similar to an EC2 instance type.` (helper only) | Labelling the field `Instance type` |

### Field validation

Client-side rules live in `src/lib/validation/field-rules.ts` and nowhere else. A screen
composes named rules; it does not write its own regex, so one input is accepted or refused
identically in every dialog.

- A validation message is **one clause with no trailing full stop** — `Name is required`, not
  `Name is required.` and never two sentences.
- The **same string** feeds the inline error and `CreateShell.ctaReason`. Two renderings of one
  rule must never differ in wording or punctuation.
- The message goes through `FormField`'s `error` prop with `htmlFor` set, which is what generates
  `aria-invalid`, `aria-describedby` and `role="alert"`. A message drawn beside the field as loose
  markup reaches no one — that is forking the pattern, which the component boundary forbids.
- **One idiom for a refused input:** mark the field, state the rule under it, and disable the CTA
  with the reason on screen. Never a live button that silently swallows the click, and never a
  marked field with no message anywhere.
- Validate against what the backend actually accepts. The character rule rejects only
  astral-plane (4-byte) characters — Cyrillic and CJK names are accepted by these services and
  must stay accepted. Do not invent a client rule stricter than the backend's own.
  - One carve-out: where a service **accepts** a value it will not **honour** — stores it,
    answers 200, then silently applies something else — the guard has to live here, because
    nothing downstream will ever say so. Two rules qualify: the cipher-list shape
    (`cipherListError`, which mirrors upstream Octavia's own pattern) and the obsolete TLS
    versions the amphora refuses to serve, which the forms do not offer. A rule added under
    this carve-out cites the evidence that the value is not honoured.
- Numeric fields that must be whole numbers say so ("<Label> must be an integer") and refuse a
  fraction. Never silently round: the user gets what they typed or a message, never a different
  resource.

### Hint tone

Every hint, note and notice slot in the pattern layer shares one severity type, `HintTone`.
Whether a slot shows an icon depends on where it sits (inline annotation, block notice or
footer note). The rule and the slot list are in `src/components/patterns/hint-tone.ts`.

### Tooltip

A tooltip is a hint revealed on demand for a control too small to carry it: one or two
sentences, never interactive, and never the sole carrier of information (the same string is
also the trigger's accessible name). Anything longer is a hint. Geometry, placement and timing
are in `src/components/ui/tooltip.tsx` (`Tooltip`); a call site sets `side` and its content,
never a width, an offset or a delay.

### Severity taxonomy

The same muted/warning/danger choice recurs outside `HintTone` — a facet's
own load state, a transfer's outcome, anything else that renders its status
in ink rather than through the hint slots above. One rule decides it,
independent of which component is doing the rendering:

- **Muted** — the thing the user came here for still works, and what they're
  looking at is a complete-enough answer. A facet whose own service failed
  but still offers a real, if partial, value list stays muted: the bar's
  other facets are unaffected, and the fallback is a genuine answer, just
  not a complete one (`FilterBar.state="error"`, `filter-bar.tsx`).
- **Danger** — something failed and needs the user's attention or a retry,
  even if part of the operation succeeded. A transfer that failed outright,
  or one where only some files made it, both render danger and stay
  pinned in view rather than auto-dismissing (`TransferTray`'s `failed` and
  `partial` states, `TransferTray.tsx`) — unlike the muted facet, there is
  no complete answer sitting behind the failure.
- **Error** (blocking) — the action cannot proceed until the user fixes
  something. Field and dialog-level validation always renders this way
  (`ViewDialog`/`FormDialog`'s `error` tone), never muted, never a milder
  warning.

The test that tells them apart: does a real, adequate answer remain in view
(muted), did something the user needed fail outright (danger), or is the
user's own action blocked until they act (error)? A component invents a new
answer to this question only when none of the three fits — it never
re-derives one that already exists here.

## Notifications

Titles follow `src/lib/notifications/copy.ts`:
`<Verb[state]> <Type> <Name> [<connector> <TargetType> <TargetName>]`. Pending is a gerund,
error is `Failed to <base>`, and the type label keeps its Title Case. Bulk titles are
`<Verb> N <Type>`. A toast title never becomes a three-part sentence.

**Tense follows confirmation.** A simple-past title is only for an operation whose response
confirms the change — a synchronous write returning the settled resource (Neutron network
create → ACTIVE), or one polled to a confirmed state (volume attach, detach, extend, delete;
instance power actions). Everything the backend merely accepted ends at acceptance with the
state-report form instead: `Load Balancer "web-lb" is being created`, `5 Snapshots are being
deleted`. Subject leads, the name is quoted, the type noun keeps its Title-Case label.

An accepted operation is **terminal**. Its toast self-dismisses on the normal short timer and
nothing polls on after it. Progress and post-acceptance failure belong to the resource's own
status column, never to a late toast. A synchronous rejection still raises the error toast
with the verbatim fault.

- A tracked mutation updates one persistent toast from loading to its terminal state; screens
  do not emit unrelated one-shot lifecycle messages.
- Create success includes an `Open <resource>` deep link when the resource has a destination.
- Partial bulk success uses success tone and explains the failures in the body. A fully
  successful bulk delete gets a short confirming body sentence.
- When no selected resource is eligible, use `Couldn't delete N <type>` plus a
  resource-specific, plain-language remedy: clear ports for Networks; clear interfaces and
  floating IPs for Routers; detach security groups from ports; unprotect Images.
- A list Retry action emits no toast.
- Copying a discrete cell value emits `Copied <label>`; multi-line mono blocks keep their
  inline copy affordance without a toast.

## Dialogs and destructive actions

| Tier | Width | Use |
|---|---:|---|
| compact | 440px | Destructive confirms and narrow single-field mutations |
| narrow | 480px | Forms that are a single column of short fields |
| standard | 520px | Read-only View dialogs and confirms with informational pre-flight content |
| wide | 660px | Create/edit forms, including tree or nested-list forms |

There are no per-resource width exceptions: the four widths are tokens in
`src/styles/tokens/spacing.css` (`--dialog-width-*`), and `dialog-size-scale.test.ts` fails on
a fifth.

- Single named-resource deletion requires typing the resource name. Bulk or high-blast-radius
  deletion requires typing `DELETE`.
- A blocked destructive dialog keeps its normal action title; the reason sits in the footer beside
  the held action, in a polite live region the action names with `aria-describedby`.
- First-class resources use `Delete`; surviving associations use `Detach` or `Disassociate`;
  entries that exist only inside a parent use `Remove`.
- In-section creation uses `Add <noun>`, and the trigger and submit verbs match.
- An enabled destructive glyph wears the danger tone wherever it is visible — an icon
  action is `IconButton tone="danger"` (danger ink at rest, stronger ink on a danger-tint
  hover), and a menu Delete row takes the `danger` flag on label and glyph. The tone makes
  the affordance findable; safety lives in the confirm step, never in a muted glyph. A disabled
  or permission-gated glyph renders the normal disabled treatment, not danger.
- Shared dialog and component internals come from the pattern tier. A screen owns placement,
  content and composition, but never forks a pattern's internal chrome.

## Monospace weight

`font-mono` carries family only; weight comes from the cell's own module. The per-slot weights
are documented at the `--fw-*` tokens in `src/styles/tokens/typography.css`.

## Navigation and sections

- Named resources with detail routes link to the detail page. Resources with only a collection
  route link to the collection. Values with no destination are plain text.
- A floating IP's own row identity links to its detail page (`/floating-ips/{id}`), in the mono
  face at Regular weight — a mono identifier carries no extra weight, colour alone marks
  identity. A floating IP shown as a *value* on another resource's surface is a copyable
  address, not a cross-link; a table cell that carries the
  address's own id links to that id's page.
- Accessible cross-link names are `Open <resource> <name>`, including identity values like an
  IP (`Open floating IP {ip}`, not `Open {ip}`) — a screen-reader user needs the noun most
  exactly where the value is least self-describing.
- Blocker-row links use the visible label `Open`, because the row identifies the destination.
- Strong named cross-links use the shared 14px heading / 600 treatment.
- Accordion summaries use a bare count; add a qualifier only to disambiguate.
- A populated sub-resource table has no trailing `Add` button — Add belongs in the section
  header or action menu, and in the empty state.
- A detail page adds no aggregate section-error banner. A primary-read failure replaces the
  page content with the page error state; independently queried sections own their own
  loading, error and retry state.

## Focus and selection

Focus uses `--border-focus` / `--color-focus-ring`. Never brand primary
(`--color-primary*`) — a `:focus` or `:focus-visible` rule painted with a primary token
renders a sienna focus where the product's is blue. Checkbox and radio selection uses the info
tokens.
