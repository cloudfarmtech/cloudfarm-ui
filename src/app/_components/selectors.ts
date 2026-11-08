/**
 * selectors.ts — pure, typed transforms from service payloads to the
 * Overview's view models. All derivation lives here (NOT in JSX): the
 * client-derived "action required" list, the quota rails, and per-panel state.
 *
 * Copy is deliberately plain (no OpenStack jargon; see docs/UI-CONVENTIONS.md,
 * "Copy, casing and terminology").
 */

import { shortId } from "@/lib/format";
import type { NovaQuotaSet } from "@/lib/openstack/nova";
import type { CinderQuotaSet } from "@/lib/openstack/cinder";
import type { NeutronQuotaSet } from "@/lib/openstack/neutron";

import type {
  SkylineServer,
  SkylineVolume,
} from "@/hooks/use-overview";
import type { AttentionItem, PanelState, QuotaUsage } from "./data";

/* ------------------------------ status helpers ---------------------------- */

function serverStatus(server: SkylineServer): string {
  return (server.status ?? server.origin_data?.status ?? "").toUpperCase();
}

/**
 * What an attention row calls a resource.
 *
 * A stored object need not have a name — OpenStack allows blank ones almost
 * everywhere — so an unnamed resource falls back to its SHORT ID, the console's
 * convention for exactly this (`shortId`, the same first-8-hex form the resource
 * lists' ID column prints). Never the bare UUID: the row is a scannable line,
 * and a full UUID at mono size crowds out the sentence beside it.
 */
function displayName(name: string | null | undefined, id: string): string {
  const trimmed = name?.trim();
  return trimmed ? trimmed : shortId(id);
}

function serverName(server: SkylineServer): string {
  return displayName(server.name ?? server.origin_data?.name, server.id);
}

function volumeIsAttached(volume: SkylineVolume): boolean {
  const status = (volume.status ?? "").toLowerCase();
  if (status === "in-use") return true;
  return (volume.attachments?.length ?? 0) > 0;
}

/* ------------------------------ panel state ------------------------------- */

interface QueryLike {
  isPending: boolean;
  isError: boolean;
}

/**
 * Map one or more queries + an emptiness flag to the panel's state enum.
 * error wins over loading; an empty terminal payload shows the empty state.
 */
export function panelStateFor(queries: QueryLike[], isEmpty: boolean): PanelState {
  if (queries.some((q) => q.isError)) return "error";
  if (queries.some((q) => q.isPending)) return "loading";
  return isEmpty ? "empty" : "ready";
}

/* ----------------------------- action required ---------------------------- */

/**
 * Derive the action-required list from live resource state (no dedicated
 * endpoint):
 *   - instances in ERROR              → danger
 *   - instances in BUILD              → warning (still being created)
 *   - volumes with no attachment      → notice
 *
 * Certificate expiry is deliberately NOT a category. Barbican reports nothing
 * about a secret's contents, so expiry exists only after the payload is parsed
 * in the browser — and for a `pkcs12` certificate that payload is the bundle
 * INCLUDING ITS PRIVATE KEY, with no partial read to ask for instead. Reading
 * it here would make every landing on `/`, for every operator, download every
 * stored private key. Expiry lives only on `/certificates`, which an operator
 * opens on purpose. Covering only the public PEM certificates was rejected: a
 * panel that silently stops warning about some certificates is worse than one
 * that never claimed to.
 *
 * Floating-IP "unassigned" is intentionally omitted: skyline-apiserver exposes
 * ports, not floating IPs, so it cannot be derived reliably.
 */
export function selectAttentionItems(
  servers: SkylineServer[] | undefined,
  volumes: SkylineVolume[] | undefined,
): AttentionItem[] {
  const items: AttentionItem[] = [];

  for (const server of servers ?? []) {
    const status = serverStatus(server);
    if (status === "ERROR") {
      items.push({
        id: `vm-${server.id}`,
        name: serverName(server),
        description: "Instance has an error.",
        severity: "danger",
        actionLabel: "Open details",
        href: `/servers/${server.id}`,
      });
    } else if (status === "BUILD") {
      items.push({
        id: `vm-${server.id}`,
        name: serverName(server),
        description: "Still being created.",
        severity: "warning",
        actionLabel: "View progress",
        href: `/servers/${server.id}`,
      });
    }
  }

  for (const volume of volumes ?? []) {
    if (!volumeIsAttached(volume)) {
      items.push({
        id: `vol-${volume.id}`,
        name: displayName(volume.name, volume.id),
        description: "Volume is not attached.",
        severity: "neutral",
        actionLabel: "Attach or delete",
        href: `/volumes/${volume.id}`,
      });
    }
  }

  return items;
}

/* ------------------------------ usage & limits ---------------------------- */

/** Mebibytes in a gibibyte — Nova reports RAM quota in MB. */
const MB_PER_GB = 1024;

interface QuotaPair {
  used: number;
  limit: number;
}

/**
 * A quota row is worth a rail only when it has a real ceiling to press
 * against. OpenStack spells "no limit" as `-1` across Nova, Cinder and Neutron
 * (`nova/quota.py`, `cinder/quota.py`), and a rail against infinity draws
 * nothing meaningful; a ceiling of `0` says the project may not create the
 * resource at all, which is a permission fact, not a usage one. Both are
 * dropped rather than rendered as a flat or full bar that would misreport.
 */
function hasCeiling(pair: QuotaPair | undefined): pair is QuotaPair {
  return pair != null && pair.limit > 0;
}

function row(
  id: string,
  label: string,
  pair: QuotaPair | undefined,
  meta?: (used: number, limit: number) => string,
): QuotaUsage | null {
  if (!hasCeiling(pair)) return null;
  return {
    id,
    label,
    used: pair.used,
    limit: pair.limit,
    ...(meta ? { meta: meta(pair.used, pair.limit) } : {}),
  };
}

/** "96 / 256 GB" from a mebibyte pair. The RAIL still gets the raw MB pair, so
 *  the fill and the printed figure describe the same ratio exactly. */
function gbFromMb(used: number, limit: number): string {
  return `${Math.round(used / MB_PER_GB)} / ${Math.round(limit / MB_PER_GB)} GB`;
}

/** "320 / 2048 GB" — Cinder already reports gibibytes. */
function gb(used: number, limit: number): string {
  return `${used} / ${limit} GB`;
}

/**
 * Build the Usage and Limits rails from the three quota sets.
 *
 * The panel lists EVERY project quota the console can read — compute, storage
 * and network — sorted by pressure, highest first, so whatever is closest to
 * its limit is the first thing read and nothing hides behind a "more"
 * affordance. The list scrolls inside the panel.
 *
 * The three arguments are exactly `openstack quota list --compute`,
 * `--volume` and `--network`, this console's ONLY source of quota figures.
 * Two rows therefore cannot ship: Load Balancers (Octavia has no `--*` flag on
 * that command) and Instance Snapshots (no OpenStack quota exists for them at
 * all).
 *
 * A service whose read failed or has not landed passes `undefined` and simply
 * contributes no rows — the panel is honest about what it could read rather
 * than inventing a zero.
 *
 * Ties break on label so the order is deterministic between renders.
 */
export function selectQuotaRows(
  compute: NovaQuotaSet | undefined,
  volume: CinderQuotaSet | undefined,
  network: NeutronQuotaSet | undefined,
): QuotaUsage[] {
  const pair = (r: { in_use: number; limit: number } | undefined) =>
    r ? { used: r.in_use, limit: r.limit } : undefined;
  // Neutron spells consumption `used`, where Nova and Cinder say `in_use`.
  // This is the one place that difference is allowed to matter.
  const netPair = (r: { used: number; limit: number } | undefined) =>
    r ? { used: r.used, limit: r.limit } : undefined;

  const rows = [
    row("instances", "Instances", pair(compute?.instances)),
    row("cores", "vCPU", pair(compute?.cores)),
    row("ram", "RAM", pair(compute?.ram), gbFromMb),
    row("key-pairs", "Key Pairs", pair(compute?.key_pairs)),
    row("server-groups", "Server Groups", pair(compute?.server_groups)),

    row("volumes", "Volumes", pair(volume?.volumes)),
    row("volume-snapshots", "Volume Snapshots", pair(volume?.snapshots)),
    row("storage", "Storage", pair(volume?.gigabytes), gb),
    row("backups", "Backups", pair(volume?.backups)),
    row("backup-storage", "Backup Storage", pair(volume?.backup_gigabytes), gb),

    row("networks", "Networks", netPair(network?.network)),
    row("subnets", "Subnets", netPair(network?.subnet)),
    row("routers", "Routers", netPair(network?.router)),
    row("ports", "Ports", netPair(network?.port)),
    row("floating-ips", "Floating IPs", netPair(network?.floatingip)),
    row("security-groups", "Security Groups", netPair(network?.security_group)),
    row(
      "security-group-rules",
      "Security Group Rules",
      netPair(network?.security_group_rule),
    ),
  ].filter((r): r is QuotaUsage => r !== null);

  return rows.sort(
    (a, b) => b.used / b.limit - a.used / a.limit || a.label.localeCompare(b.label),
  );
}
