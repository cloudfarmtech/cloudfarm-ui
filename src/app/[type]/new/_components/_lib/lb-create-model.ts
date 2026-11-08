/**
 * lb-create-model.ts — module-level model/copy consts, types, and pure
 * helpers for the Load Balancer create screen. None of these reference
 * component state.
 */

import type { LbProvider } from "@/lib/openstack/octavia";
import { nextRowId } from "@/lib/utils";

export const GROUP_ORDER = ["lb", "listener", "pool", "member", "hm", "summary"] as const;
export type GroupId = (typeof GROUP_ORDER)[number];

export type IncludeState = "add" | "skip";

/** Provider card copy. */
export const PROVIDER_COPY: Record<LbProvider, { title: string; description: string }> = {
  amphora: {
    title: "Amphora",
    description:
      "Full L4 and L7: HTTP routing, session persistence, health monitors, and member weights.",
  },
  ovn: {
    title: "OVN",
    description: "Layer 4 load balancing for TCP and UDP. Uses source-IP-port balancing and provisions faster.",
  },
};

export const AZ_AUTO = "Automatic";
export const FLAVOR_DEFAULT = "Default";
export const PERSIST_NONE = "NONE";

export interface MemberRow {
  /** React key only — never sent to Octavia. A member row has no natural id
   *  while it is being typed, and keying by array index hands a removed row's
   *  DOM, and the caret in it, to the row that follows. */
  id: string;
  name: string;
  address: string;
  port: string;
  /** 0–256; blank = omit (API default 1). Amphora only. */
  weight: string;
}

export function newMemberRow(): MemberRow {
  return { id: nextRowId(), name: "", address: "", port: "8080", weight: "1" };
}

/** Accepts a raw string because the DETAIL tree renders `LbHealthMonitor.type`,
 *  which is typed `string`. Already falls back to the raw token. */
export function hmTypeLabel(type: string): string {
  return (
    { "UDP-CONNECT": "UDP connect", "TLS-HELLO": "TLS hello", PING: "Ping" } as Record<string, string>
  )[type] ?? type;
}

/** The summary's TLS row: `HTTPS` passes encrypted traffic through untouched
 *  (Passthrough); `TERMINATED_HTTPS` decrypts at the balancer (Terminated).
 *  Every other protocol has no TLS story at all — `null` means "omit the row". */
export function tlsModeLabel(protocol: string): "Terminated" | "Passthrough" | null {
  if (protocol === "TERMINATED_HTTPS") return "Terminated";
  if (protocol === "HTTPS") return "Passthrough";
  return null;
}

/** Client authentication's summary label — mirrors the detail dialog's own
 *  Select copy ("Optional" / "Required"); `NONE` is never passed in, since the
 *  caller omits the row entirely rather than print it. */
export function clientAuthLabel(value: string): string {
  return value === "MANDATORY" ? "Required" : "Optional";
}
