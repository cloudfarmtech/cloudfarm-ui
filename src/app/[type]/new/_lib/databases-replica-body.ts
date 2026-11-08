/**
 * databases-replica-body.ts — turns the Create Replica dialog's state into the
 * exact `POST /instances` body for a REPLICA, and nothing else.
 *
 * Deliberately separate from `databases-create-body.ts` rather than a set of
 * optional fields on it, because the two payloads are governed by INVERTED
 * rules. A normal create requires `flavorRef`, `volume`, `datastore`, `users`
 * and `databases`; a replica create rejects all five outright:
 *
 * - `flavorRef` → "Cannot specify flavor when creating replicas." (400)
 * - `datastore` → "Cannot specify datastore when creating replicas." (400)
 * - `volume`    → "Cannot specify volume when creating replicas." (400)
 * - `locality`  → "Cannot specify locality when creating replicas." (400)
 * - `users` / `databases` → `ReplicaCreateWithUsersDatabasesError`
 *
 * Trove derives each of them from the source: `flavor_id` off the source's DB
 * row, the datastore version off the source's version id, and volume type AND
 * size off the source's Cinder volume. Sending our own value is not an
 * override, it is a rejection — so the one honest shape is to omit them.
 *
 * What a replica MAY still carry, and why this file sends each:
 *
 * 1. **`nics` — the field that silently ruins the instance if omitted.** Same
 *    rule as a normal create: with no user port Trove attaches only the
 *    management network, whose ports are filtered out of every read, so
 *    `addresses` comes back empty and nothing can connect. The replica does
 *    NOT inherit the source's network. One entry, capped by the schema, and
 *    never with `ip_address` ("Cannot specify IP address when creating
 *    replicas.").
 * 2. **`access` is not inherited either.** When it is omitted Trove derives
 *    `is_public` from whether a floating IP is present, so a public source
 *    would silently yield a private replica. As on the create form, only
 *    `allowed_cidrs` is ever sent — exposure is a later Edit access action —
 *    and an empty list is omitted entirely rather than sent as `[]`, which
 *    would be an explicit "no ranges".
 * 3. **`configuration`, never `configuration_id`** — the same rule the create
 *    body documents: `apischema` advertises `configuration_id` but
 *    `InstanceController.create` only ever reads `configuration`, so the
 *    advertised key attaches nothing AND returns 200.
 *
 * `availability_zone` is deliberately never sent: a non-admin cannot read the
 * source's AZ by any call, so an AZ choice here could not be made relative to
 * the primary — the scheduler places it.
 *
 * `replica_count` is deliberately never sent either: the schema allows 1..3, but
 * any count above 1 makes Trove rewrite each new instance's name to `name-1` …
 * `name-N` and return only the LAST one, so the typed name would silently become
 * a prefix. One replica per action keeps the name the user typed the name the
 * replica gets.
 */

export interface DatabaseReplicaCreateInput {
  /** The replica's own name. Sent verbatim — see `replica_count` above. */
  name: string;
  /** The source instance's id — `replica_of`. Trove rejects a source that is
   *  itself a replica ("Cannot create a replica of a replica"), which is why
   *  the action is offered only on a standalone or primary instance. */
  sourceId: string;
  /** Required in practice, exactly as on the create form. */
  networkId: string;
  allowedCidrs?: string[];
  configurationId?: string;
}

export interface TroveReplicaCreateBody {
  name: string;
  replica_of: string;
  nics: { network_id: string }[];
  access?: { allowed_cidrs: string[] };
  configuration?: string;
}

export function buildDatabaseReplicaBody(
  input: DatabaseReplicaCreateInput,
): TroveReplicaCreateBody {
  const body: TroveReplicaCreateBody = {
    name: input.name.trim(),
    replica_of: input.sourceId,
    nics: [{ network_id: input.networkId }],
  };

  const cidrs = (input.allowedCidrs ?? []).map((c) => c.trim()).filter(Boolean);
  if (cidrs.length) body.access = { allowed_cidrs: cidrs };

  if (input.configurationId) body.configuration = input.configurationId;

  return body;
}
