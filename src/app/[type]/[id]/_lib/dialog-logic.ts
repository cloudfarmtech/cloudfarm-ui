import { ipv4Error, ipv4InCidr, maxLengthError } from "@/lib/validation/field-rules";

/**
 * dialog-logic.ts — the PURE validation / transform decisions behind the
 * parameter dialogs on `/servers/[id]`, extracted from
 * `ServerDetailClient.handleDialogSubmit` so they are unit-testable in isolation.
 * No React, no toast, no fetch: each function takes the
 * raw form values and returns either a validated value or a `FieldError`. The
 * component owns the side effects — no toast, no dialog close: a client-side
 * rule break stays in the dialog, addressed to the field that owns it
 * (`FormDialog`'s per-field `error` / `keepOpenOnSubmit` contract), never
 * reported as a backend mutation failure the way `fail()` reports a genuine
 * Nova/Neutron rejection.
 */

/** A client-side rule break, addressed to the field that owns it. */
export interface FieldError {
  field: string;
  message: string;
}

/* ─── Modify tags ─────────────────────────────────────────────────────────────
 * The Tags field is a single comma-separated string. Parsing splits on comma,
 * trims, and drops empties — so a comma can never survive INTO a tag. */

export function parseTags(raw: string): string[] {
  return raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/* ─── Tags: the rules Nova enforces, checked where the tag is typed ──────────
 * Nova caps a tag at 60 characters and rejects `,` and `/`
 * (`'…' does not match '^[^,/]*$'`). Left unchecked, either surfaces only as a
 * 400 on Save, which also discards every chip the user had added. The Edit
 * tags chip field is a DIFFERENT entry point from `parseTags` above (which
 * splits on comma and so can never admit one) — this is the check that field
 * applies. */

export const MAX_TAG_LENGTH = 60;

export function validateTag(tag: string): FieldError | null {
  const lengthMessage = maxLengthError(tag, MAX_TAG_LENGTH, "Tag");
  if (lengthMessage) return { field: "tag", message: lengthMessage };
  if (/[,/]/.test(tag)) {
    return { field: "tag", message: "Tag cannot contain a comma or a slash" };
  }
  return null;
}

/* ─── Manage security groups (DIFF) ──────────────────────────────────────────
 * The transfer list yields a {name: selected} map; diffing it against the
 * instance's CURRENT group names produces the add / remove lists Nova applies
 * by name. A group already attached and still selected (or absent and still
 * unselected) is a no-op and appears in neither list. */

export interface SecurityGroupDiff {
  add: string[];
  remove: string[];
}

export function diffSecurityGroups(
  selected: Record<string, boolean>,
  current: readonly string[],
): SecurityGroupDiff {
  const cur = new Set(current);
  const add: string[] = [];
  const remove: string[] = [];
  for (const [name, on] of Object.entries(selected)) {
    if (on && !cur.has(name)) add.push(name);
    if (!on && cur.has(name)) remove.push(name);
  }
  return { add, remove };
}

export function isNoOpSecurityGroupDiff(diff: SecurityGroupDiff): boolean {
  return diff.add.length === 0 && diff.remove.length === 0;
}

/* ─── Attach interface: the optional Fixed IP ────────────────────────────────
 * Left unchecked, an address outside the chosen subnet reaches Nova, which can
 * answer HTTP 500 with a launchpad URL and a Python class name — surfaced to
 * the operator verbatim. The subnet's CIDR is already on screen (carried on
 * the subnet picker's own option, see `toSubnetOptions`), so the check
 * belongs here. With no subnet selected ("Any subnet") there is nothing to
 * check against and the value passes through. */

/** The subnet field's minimal shape for `resolveFixedIpCidr` — value + the
 *  CIDR `toSubnetOptions` carries on the option itself. */
export interface FixedIpSubnetOption {
  value: string;
  cidr?: string;
}

/** The subnet `<Select>`'s own sentinel — "no specific subnet chosen"
 *  (`hydrateDialog` always prepends it ahead of the live subnet list). */
export const ANY_SUBNET = "Any subnet";

/**
 * Which CIDR (if any) `validateFixedIp` should check the typed address
 * against, given the subnet field's resolved value and its live options.
 *
 * Two cases genuinely have nothing to check against: a network with NO
 * subnets, and a network with SEVERAL subnets where the operator left (or
 * explicitly chose) "Any subnet" — Neutron picks among them itself and the
 * client cannot know which one, so checking would be a guess.
 *
 * A network with EXACTLY ONE subnet is a THIRD, different case, and must not
 * be folded into the "several, no choice" one above: `usePickerSubnets`'s own
 * auto-collapse rule (`subnetsP.options.length > 1`) means the Subnet field
 * never renders at all when there is only one, so the resolved value sits at
 * the same "Any subnet" default a several-subnets network would show — but
 * unlike that case, Neutron has only one subnet it CAN use, so it is
 * deterministic and known. Treating it the same as "several, no choice" would
 * skip the check for a network whose single subnet never shows a Subnet field.
 */
export function resolveFixedIpCidr(
  subnetSel: string,
  subnetOptions: readonly FixedIpSubnetOption[],
): string | undefined {
  const sel = (subnetSel ?? "").trim();
  if (sel && sel !== ANY_SUBNET) {
    return subnetOptions.find((o) => o.value === sel)?.cidr;
  }
  const real = subnetOptions.filter((o) => o.value !== ANY_SUBNET);
  return real.length === 1 ? real[0]?.cidr : undefined;
}

export function validateFixedIp(ip: string, cidr: string | undefined): FieldError | null {
  const value = (ip ?? "").trim();
  if (!value) return null;
  const shape = ipv4Error(value, "Fixed IP");
  if (shape) return { field: "fixedIp", message: shape };
  if (!cidr) return null;
  if (!ipv4InCidr(value, cidr)) {
    return { field: "fixedIp", message: `Fixed IP must be inside ${cidr}` };
  }
  return null;
}

/* ─── Attach floating IP (branch selection) ──────────────────────────────────
 * The single FIP `<Select>` mixes "allocate new" options (value `new:<netId>`)
 * with existing unassociated FIPs (value = fip id). The prefix discriminates
 * which Neutron path the submit takes. */

export const FIP_ALLOCATE_PREFIX = "new:";

export type FloatingIpSelection =
  | { mode: "allocate"; networkId: string }
  | { mode: "associate"; fipId: string };

export function classifyFloatingIpSelection(fip: string): FloatingIpSelection {
  return fip.startsWith(FIP_ALLOCATE_PREFIX)
    ? { mode: "allocate", networkId: fip.slice(FIP_ALLOCATE_PREFIX.length) }
    : { mode: "associate", fipId: fip };
}

/* ─── Edit description (normalize + length cap) ───────────────────────────────
 * The textarea value is trimmed; an empty value is VALID (it CLEARS the Nova
 * description — Nova accepts ""). Nova caps the description at 255 chars, so a
 * trimmed value over that length is addressed back to the "desc" field, never
 * dispatched. Mirrors the inline `case "desc"` dispatch in
 * ServerDetailClient.handleDialogSubmit. Message text is byte-identical to the
 * shared `maxLengthError` rule; its destination is a field, not a toast. */

export const MAX_DESCRIPTION = 255;

export type DescriptionResult = { value: string } | { error: FieldError };

export function prepareDescription(raw: string): DescriptionResult {
  const value = (raw ?? "").trim();
  const message = maxLengthError(value, MAX_DESCRIPTION, "Description");
  if (message) return { error: { field: "desc", message } };
  return { value };
}
