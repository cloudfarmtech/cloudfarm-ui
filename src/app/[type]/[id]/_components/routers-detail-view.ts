// View-model for the Router (Neutron L3) detail screen. The presentational client
// renders purely from this shape; the Neutron reads (router + interfaces/ports +
// extraroutes + floating-ips) are mapped into it by the data hook.

import type {
  RouterFloatingIp as BaseRouterFloatingIp,
  RouterGateway,
  RouterInterface,
  RouterStaticRoute as BaseRouterStaticRoute,
} from "../../_components/router-config";

export type { RouterGateway, RouterInterface };

/** A static (extra) route, extended for the detail-page route table with its hop
 *  subnet + network cross-link. Both are optional — they are resolved from the
 *  next-hop's connected interface; the table falls back to "—" when absent. */
export interface RouterStaticRoute extends BaseRouterStaticRoute {
  /** Hop subnet display name. */
  subnet?: string;
  /** Hop network (name + id) for the cross-link to /networks/<id>. */
  net?: { name: string; id: string };
}

/** A floating IP routed via this router, extended for the detail-page FIP table
 *  with its destination subnet + network. Both are optional — they are resolved from
 *  the FIP's fixed port; the table falls back to "—". */
export interface RouterFloatingIp extends BaseRouterFloatingIp {
  /** Destination subnet display name. */
  subnet?: string;
  /** Destination network (name + id) for the cross-link to /networks/<id>. */
  net?: { name: string; id: string };
}

export type RouterStatus = "ACTIVE" | "DOWN" | "BUILD" | "ERROR";

import type { PageState } from "@/lib/async-state";
export type { PageState };

/** Admin-only router attributes (DVR / HA / flavor). */
export interface RouterAdminAttrs {
  distributed: boolean;
  ha: boolean;
  /** Router flavor name, or "" for the default. */
  flavor: string;
}

export interface RouterDetailView {
  /** Short display id shown in the header (full uuid lives in `uid`). */
  id: string;
  uid: string;
  name: string;
  status: RouterStatus;
  adminStateUp: boolean;
  /** RAW ISO timestamp ("" when absent) — `ValueDateTime` formats it. */
  created: string;
  /** RAW ISO timestamp ("" when absent) — `ValueDateTime` formats it. */
  updated: string;
  revision: number;
  /** Availability zone(s), comma-joined; "" when none. */
  az: string;
  description: string;
  tags: string[];
  gateway: RouterGateway | null;
  interfaces: RouterInterface[];
  routes: RouterStaticRoute[];
  floatingIps: RouterFloatingIp[];
  /** Owning project (admin only). */
  project: { name: string; id: string };
  /** Admin-only attributes (DVR / HA / flavor). */
  adminAttrs: RouterAdminAttrs;
}
