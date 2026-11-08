import { StatusIndicator } from "@/components/patterns/status-indicator";
import { ResourceLink } from "@/components/patterns/cells";
import { attachmentDisplay, attachmentOf, portStatusMeta } from "./_lib/port-model";

/**
 * port-cells.tsx — the SHARED renderers for a port's status and attachment, so
 * the list column and the detail header/section render identically (same field,
 * same presentation). The raw `device_owner` token is NEVER shown —
 * `attachmentOf` translates it (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology").
 */

/** Status dot + label via the ports bucket map (DOWN reads neutral, not error).
 *  `size` defaults to the list's "sm" — the detail header passes "md" (the
 *  design-system step every detail-header status chip renders at). */
export function PortStatusCell({ status, size = "sm" }: { status: string; size?: "sm" | "md" }) {
  const meta = portStatusMeta(status);
  return <StatusIndicator kind={meta.kind} label={meta.label} size={size} />;
}

/**
 * The port's attachment: a link to the owning instance/router NAMED AFTER THAT
 * RESOURCE, otherwise plain text ("Unattached" is muted; system labels are body
 * text).
 *
 * Built on the shared `ResourceLink` (the same underline-on-hover cross-link
 * style as every named cross-link).
 *
 * The visible label is the ATTACHED RESOURCE's own name — "web-01", not
 * "Attached to web-01". The row's subject is already the port and the column
 * header already says "Attachment", so a sentence would restate a relationship
 * the table's own structure carries, and bury the one word a reader scans for.
 * An unresolved name falls back to the resource's short id, per
 * `attachmentDisplay`.
 *
 * A port with no navigable owner keeps its translated class label — there is no
 * resource to name. The raw `device_owner` token is NEVER shown.
 */
export function PortAttachmentCell({
  deviceOwner,
  deviceId,
  serverName,
  routerName,
}: {
  deviceOwner: string;
  deviceId: string;
  serverName?: string;
  /**
   * Resolved router display name, from the caller's batched router join
   * (`use-ports.ts`). Undefined when that best-effort read failed or the router
   * is not visible to this project — the cell then names the router by its
   * short id.
   */
  routerName?: string;
}) {
  const a = attachmentOf(deviceOwner, deviceId, serverName);
  if (a.link) {
    const href = a.link.type === "instance" ? `/servers/${a.link.id}` : `/routers/${a.link.id}`;
    const { text, named } = attachmentDisplay(a, deviceId, serverName, routerName);
    return <ResourceLink href={href} name={named ? text : deviceId || text}>{text}</ResourceLink>;
  }
  const tone = a.klass === "unattached" ? "text-[var(--text-muted)]" : "text-[var(--text-body)]";
  return <span className={`text-[length:var(--fs-sm)] ${tone}`}>{a.label}</span>;
}
