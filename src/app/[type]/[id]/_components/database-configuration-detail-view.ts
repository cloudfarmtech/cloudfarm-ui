/**
 * database-configuration-detail-view.ts — view-model + pure assembler for
 * `/database-configurations/[id]` (Trove configuration groups). Mirrors
 * `databases-detail-view.ts`: the screen never touches `trove.*` wire types,
 * only this file and `use-database-configuration-detail.ts` know the shape.
 *
 * The wire-shape facts are documented beside the calls in
 * `src/lib/openstack/trove.ts` (`getConfiguration`, `TroveConfigurationValues`).
 *
 * THIS RESOURCE HAS NO STATUS AXIS. No lifecycle state, no task state, no
 * fault — `ConfigurationView` serializes none. There is deliberately no
 * `status` field here, no header chip and no poll. It is the only detail
 * surface built that way, so the absence is load-bearing rather than an
 * oversight.
 */

import type * as trove from "@/lib/openstack/trove";
import type { PageState } from "@/lib/async-state";

export type { PageState };

/**
 * One row of the Parameters section — a single entry of the group's `values`
 * map, enriched from the datastore version's parameter catalogue.
 *
 * The `values` map is the resource's whole point and is GET-ONE ONLY; the
 * collection route omits it entirely.
 */
export interface ConfigurationParameterRow {
  name: string;
  /** The value as Trove serialized it. Trove stores every configuration item's
   *  value as a STRING regardless of the parameter's declared type, so this is
   *  rendered verbatim and only coerced on the way back out. */
  value: string;
  /** Catalogue type for this parameter (`integer` / `string` / `boolean` /
   *  `float`), or `null` when the parameter is not in the version's catalogue —
   *  which happens for a group written before a datastore upgrade dropped the
   *  parameter. Such a row is still shown: hiding it would make the group look
   *  smaller than it is, and it is exactly the row a user needs to remove. */
  type: string | null;
  min: number | null;
  max: number | null;
  /** True when changing this parameter restarts every attached database. Known
   *  only from the catalogue, so `null` for an off-catalogue row. */
  restartRequired: boolean | null;
  /** True when `show()` masked this value on the way out. A masked value is NOT
   *  the stored value, so it must never be written back — see the write path in
   *  `use-database-configuration-actions.ts`. */
  masked: boolean;
}

/** One row of the "Applied to" section — `GET /configurations/{id}/instances`
 *  serializes exactly `{id, name}`, so there is no status column to render. */
export interface ConfigurationInstanceRow {
  id: string;
  name: string;
}

export interface DatabaseConfigurationDetailView {
  id: string;
  name: string;
  /** `""` when the group carries no description (Trove allows null). */
  description: string;

  /** `datastore_name` + `datastore_version_name` fused ("MariaDB 11.4") — the
   *  same fusion the list column and the instance detail apply. */
  datastoreLabel: string;
  datastoreName: string;
  datastoreVersion: string;
  /** The version's uuid — the join key for the parameter catalogue, and the
   *  only reliable way to identify a version (the display string "11.4"
   *  repeats across datastores). */
  datastoreVersionId: string | null;
  /** Point release ("11.4.10"), get-one only. `null` when absent. */
  datastoreVersionNumber: string | null;

  /** `instance_count` — get-one only. `null` when the field is absent, which
   *  must render as the miss dash and NEVER as `0`: a `0` would imply the group
   *  is safe to delete when Trove will 400. */
  instanceCount: number | null;

  /** NAIVE Trove datetimes, unparsed — `""`/`null` when absent. Every consumer
   *  goes through `toUtcDate`; `new Date` reads these as local. */
  createdAt: string;
  updatedAt: string | null;

  parameters: ConfigurationParameterRow[];
  instances: ConfigurationInstanceRow[];
}

export interface ConfigurationDetailReads {
  configuration: trove.TroveConfiguration;
  /** `GET /configurations/{id}/instances` — its own section read, settled
   *  independently so a failure never blanks the page. */
  instances: trove.TroveConfigurationInstanceRef[];
  /** The datastore version's parameter catalogue, keyed by parameter name.
   *  Empty when the catalogue read has not settled or failed — the Parameters
   *  section still renders every stored value, just without type/range hints. */
  catalogue: Map<string, trove.TroveVersionParameter>;
}

/**
 * Trove masks a configuration value on the way out of `show()` through
 * `strutils.mask_dict_password`, which substitutes this exact literal whenever
 * an oslo sanitize-key (`password`, `token`, `secret`, `private_key`, …) is a
 * case-insensitive SUBSTRING of the parameter name. A value equal to it is a
 * mask, not data, and there is no read anywhere in the API that returns the
 * real one.
 *
 * The predicate can be a pure false positive: it catches
 * `innodb_ft_min_token_size` / `innodb_ft_max_token_size` (substring "token")
 * and PostgreSQL's `password_encryption` — ordinary tuning parameters, declared
 * `integer` or `boolean`, none a secret.
 *
 * The check is an exact full-string match, not "contains ***": a real parameter
 * value could contain asterisks, and calling that masked would make the UI
 * refuse to write back something the user genuinely set.
 *
 * It is applied REGARDLESS of the declared type, which is stricter than
 * strictly necessary today. For an `integer`/`boolean` parameter a full PUT
 * echoing the mask fails loudly with a 422, so only a `string`-typed maskable
 * parameter could be silently corrupted — and none is known today.
 * The narrower rule would therefore be correct now and quietly wrong the moment
 * a datastore version ships a `string` parameter whose name contains
 * "password". The cost of the stricter rule is refusing to rename a group whose
 * `string` parameter happens to equal "***"; the cost of the narrower one is
 * unrecoverable data loss. `oslo`'s key list is deliberately NOT reimplemented
 * here — it is an implementation detail that changes between releases.
 */
export const TROVE_MASK_SENTINEL = "***";

export function isMaskedValue(value: string): boolean {
  return value === TROVE_MASK_SENTINEL;
}

function toParameterRow(
  name: string,
  raw: unknown,
  catalogue: Map<string, trove.TroveVersionParameter>,
): ConfigurationParameterRow {
  const value = raw == null ? "" : String(raw);
  const spec = catalogue.get(name) ?? null;
  return {
    name,
    value,
    type: spec?.type ?? null,
    min: spec?.min ?? null,
    max: spec?.max ?? null,
    restartRequired: spec ? Boolean(spec.restart_required) : null,
    masked: isMaskedValue(value),
  };
}

export function assembleDatabaseConfigurationDetailView(
  reads: ConfigurationDetailReads,
): DatabaseConfigurationDetailView {
  const { configuration: group } = reads;
  const datastoreName = group.datastore_name ?? "";
  const datastoreVersion = group.datastore_version_name ?? "";

  // Sorted by name so the section has a stable order across refetches. Trove
  // serializes `values` from a dict whose iteration order is the row order of
  // the underlying query, which is not guaranteed stable between reads.
  const parameters = Object.entries(group.values ?? {})
    .map(([name, raw]) => toParameterRow(name, raw, reads.catalogue))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    id: group.id,
    name: group.name,
    description: group.description ?? "",

    datastoreLabel: `${datastoreName} ${datastoreVersion}`.trim(),
    datastoreName,
    datastoreVersion,
    datastoreVersionId: group.datastore_version_id ?? null,
    datastoreVersionNumber: group.datastore_version_number ?? null,

    instanceCount: group.instance_count ?? null,

    createdAt: group.created ?? "",
    updatedAt: group.updated ?? null,

    parameters,
    instances: reads.instances.map((i) => ({ id: i.id, name: i.name })),
  };
}

export function emptyDatabaseConfigurationDetailView(
  id: string,
): DatabaseConfigurationDetailView {
  return {
    id,
    name: "",
    description: "",
    datastoreLabel: "",
    datastoreName: "",
    datastoreVersion: "",
    datastoreVersionId: null,
    datastoreVersionNumber: null,
    instanceCount: null,
    createdAt: "",
    updatedAt: null,
    parameters: [],
    instances: [],
  };
}
