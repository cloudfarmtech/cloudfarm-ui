/**
 * database-user-edit.ts — the pure rules behind editing a database user and
 * managing its database access.
 *
 * Trove treats any `name` or `host` present in an edit body as a change, so a
 * body that re-sends both unchanged is refused with `UserAlreadyExists` against
 * the user itself. The body therefore carries only the keys that differ from
 * the row. Access is edited as a difference between the user's current grants
 * and the wanted ones: one grant request for everything added, one revoke per
 * database removed.
 */

import type { TroveUserUpdate } from "@/lib/openstack/trove";
import type { DatabaseUserRow } from "./databases-detail-view";

/** What the Edit user dialog holds. A blank `password` means "keep it". */
export interface UserEditValues {
  name: string;
  host: string;
  password: string;
}

/** A blank host is legal and means `%`, as it does when a user is added. */
const DEFAULT_HOST = "%";

/**
 * The edit body for `values` against `row`, or `null` when nothing changed.
 * A blank password is omitted: nothing can read a password back, so blank can
 * only mean "leave it".
 */
export function userUpdateBody(
  row: Pick<DatabaseUserRow, "name" | "host">,
  values: UserEditValues,
): TroveUserUpdate | null {
  const body: TroveUserUpdate = {};
  const name = values.name.trim();
  const host = values.host.trim() || DEFAULT_HOST;
  if (name !== row.name) body.name = name;
  if (host !== row.host) body.host = host;
  if (values.password) body.password = values.password;
  return Object.keys(body).length > 0 ? body : null;
}

/** The databases to grant and to revoke to move from `current` to `next`. */
export function accessDiff(
  current: readonly string[],
  next: readonly string[],
): { grant: string[]; revoke: string[] } {
  const have = new Set(current);
  const want = new Set(next);
  return {
    grant: [...want].filter((d) => !have.has(d)),
    revoke: [...have].filter((d) => !want.has(d)),
  };
}
