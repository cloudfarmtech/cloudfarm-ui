/**
 * databases-create-form.ts — the create form's state shape and validation.
 *
 * Split out of the client so the validation contract is unit-testable without
 * mounting a page. The messages are user-facing copy pinned by
 * databases-create-form.test.ts.
 *
 * The rules themselves come from `src/lib/validation/field-rules.ts`, the
 * product's one shared set (docs/UI-CONVENTIONS.md, "Field validation"): this
 * file COMPOSES named rules and owns no character regex of its own. Chaining is
 * `requiredError(…) ?? <next rule>` — only `requiredError` reports emptiness,
 * every other rule returns `undefined` on blank, so the user sees one message
 * at a time rather than "required" and "malformed" together.
 */

import { TROVE_MAX_VOLUME_GB } from "@/lib/openstack/trove-limits";
import {
  requiredError,
  maxLengthError,
  astralCharError,
  numberRangeError,
  isValidCidr,
  troveHostError,
} from "@/lib/validation/field-rules";

export type DatabaseCreateSectionId =
  | "engine"
  | "size"
  | "network"
  | "credentials"
  | "advanced";

export interface DatabaseCreateForm {
  name: string;
  datastore: string;
  version: string;
  flavorStrId: string;
  volume: string;
  network: string;
  cidrs: string[];
  newCidr: string;
  schema: string;
  user: string;
  host: string;
  password: string;
  group: string;
  az: string;
}

/** Field-level messages, keyed by control id. */
export type FieldErrors = Partial<Record<string, string>>;
/** Section-level messages, in report order. */
export type SectionErrors = Partial<Record<DatabaseCreateSectionId, string[]>>;

export interface ValidationResult {
  sections: SectionErrors;
  fields: FieldErrors;
  count: number;
}

/** What a restore adds to validation: the reason the form cannot be submitted
 *  at all (see `restoreBlockMessage`), and the smallest volume that holds the
 *  backup. */
export interface RestoreConstraint {
  block: string | null;
  minVolumeGb: number;
}

/** PostgreSQL users have no host concept — Trove rejects one. */
export function hostApplies(datastore: string): boolean {
  return !isPostgres(datastore);
}

export function isPostgres(datastore: string): boolean {
  return datastore.toLowerCase() === "postgresql";
}

/**
 * The longest database (schema) name the engine's guest agent accepts: 64 for
 * MySQL and MariaDB, 63 for PostgreSQL. Trove's API checks only 1–255
 * characters and answers 202 before the guest agent applies the engine's own
 * limit, so a longer name is not refused to the caller (upstream:
 * trove/common/db/mysql/models.py and postgresql/models.py; not observed).
 */
export function schemaNameMax(datastore: string): number {
  return isPostgres(datastore) ? 63 : 64;
}

/** The refusal for a database (schema) name over the engine's limit, or `undefined`. */
export function schemaNameLengthError(name: string, datastore: string): string | undefined {
  return maxLengthError(name, schemaNameMax(datastore), "Database");
}

/** The hint under the database (schema) name field: the engine's own limit. */
export function schemaNameHint(datastore: string): string {
  return `${schemaNameMax(datastore)} characters or fewer.`;
}

/** The longest user name a MySQL or MariaDB guest accepts. */
const MYSQL_USER_NAME_MAX = 16;
/** The longest user name a PostgreSQL guest accepts. */
const POSTGRESQL_USER_NAME_MAX = 63;
/** The cap for a datastore the console does not recognise: the MySQL `user` column width. */
const OTHER_USER_NAME_MAX = 32;

/**
 * The longest database user name for the engine: 16 for MySQL and MariaDB, 63
 * for PostgreSQL, and 32 for any other datastore type. The limits are fixed in
 * the guest agent (upstream: trove/common/db/mysql/models.py and
 * postgresql/models.py; not observed), which applies them after the API has
 * answered 202, so a longer name is not refused to the caller and the form is
 * the only place a user can be told. Every user-name rule and hint reads this.
 */
export function userNameMax(datastore: string): number {
  const type = datastore.toLowerCase();
  if (type === "mysql" || type === "mariadb") return MYSQL_USER_NAME_MAX;
  if (type === "postgresql") return POSTGRESQL_USER_NAME_MAX;
  return OTHER_USER_NAME_MAX;
}

/** The refusal for a user name over the engine's limit, or `undefined`. */
export function userNameLengthError(name: string, datastore: string): string | undefined {
  return maxLengthError(name, userNameMax(datastore), "User");
}

/** The hint under the database user name field: the engine's own limit. */
export function userNameHint(datastore: string): string {
  return `${userNameMax(datastore)} characters or fewer.`;
}

export function validateDatabaseCreate(
  form: DatabaseCreateForm,
  hasNetworks: boolean,
  restore?: RestoreConstraint,
): ValidationResult {
  const sections: SectionErrors = {};
  const fields: FieldErrors = {};
  const push = (section: DatabaseCreateSectionId, field: string | null, message: string) => {
    (sections[section] ??= []).push(message);
    if (field && !fields[field]) fields[field] = message;
  };

  // First, so it is the engine section's lead message: the Engine section is
  // where the restore banner and the locked datastore sit.
  if (restore?.block) push("engine", null, restore.block);

  const name = form.name;
  // The 255 message is this form's own wording; the shared `maxLengthError`
  // grammar is deliberately NOT substituted for it. `astralCharError` is the
  // emoji guard: `🚀` in the name returns a Trove 500 with an incident id (the
  // backing column is utf8mb3), while Cyrillic and CJK names are created.
  const nameError =
    requiredError(name, "Name") ??
    (name.length > 255 ? "Name cannot be longer than 255 characters" : undefined) ??
    astralCharError(name, "Name") ??
    // Unicode-aware by MEANING, not by glyph: a Latin-only `/[a-z0-9]/i` would
    // refuse `тест-ру`, which Trove creates — a client rule stricter than the
    // backend.
    (/[\p{L}\p{N}]/u.test(name) ? undefined : "Name must contain at least one letter or number");
  if (nameError) push("engine", "name", nameError);

  if (!form.version) push("engine", "version", "Select a version");
  if (!form.flavorStrId) push("size", "flavor", "Select a flavor");

  // `integer: true` is load-bearing: `1.5` would pass the range check and the
  // CLIENT would then truncate it to 1, building a 1 GB instance from a typed
  // 1.5 without Trove ever seeing the fraction. The unit lives in the field
  // label ("Volume size (GB)"); the shared rule owns the grammar.
  const volumeError =
    requiredError(form.volume, "Volume size") ??
    numberRangeError(form.volume, { min: restore?.minVolumeGb ?? 1, max: TROVE_MAX_VOLUME_GB, integer: true }, "Volume size");
  if (volumeError) push("size", "volume", volumeError);

  if (!form.network)
    push(
      "network",
      "network",
      hasNetworks
        ? "Select a network"
        : "This project has no network that can host a database",
    );

  // The limit is the engine's own (`userNameMax`). Trove's API accepts 260
  // characters and answers 202, and the guest agent then refuses the name, so
  // the account the whole database is reached through would never appear — this
  // is the one place the client is deliberately stricter than the API.
  const userError = requiredError(form.user, "User") ?? userNameLengthError(form.user, form.datastore);
  if (userError) push("credentials", "user", userError);

  if (hostApplies(form.datastore)) {
    // Trove's own pattern, quoted from its 400 on `not a host!!`. The client
    // pre-check only stops the round trip; the backend's verbatim fault is
    // untouched and still surfaces for anything this misses.
    const hostError = requiredError(form.host, "Host") ?? troveHostError(form.host, "Host");
    if (hostError) push("credentials", "host", hostError);
  }

  // Minimum 8 characters, and blank or whitespace-only refused — this is the
  // login credential for the only account the instance will have. NO composition
  // rules: Trove enforces none, and inventing a complexity policy is out of
  // scope. `requiredError` trims, so "   " is reported as required rather than
  // as too short. A bare length comparison, not a new regex: `field-rules.ts`
  // has no min-length rule to compose yet.
  const passwordError =
    requiredError(form.password, "Password") ??
    (form.password.length < 8 ? "Password must be at least 8 characters" : undefined);
  if (passwordError) push("credentials", "password", passwordError);

  // Schema name: emptiness and the engine's length limit (`schemaNameMax`),
  // which the guest agent applies after the API has answered 202. No
  // identifier rule: `vt-db;drop` is accepted by Trove and the schema really is
  // created, so a MySQL-identifier rule here would be a client rule stricter
  // than the backend. Do not add one without evidence that the backend enforces
  // it.
  const schemaError = requiredError(form.schema, "Database") ?? schemaNameLengthError(form.schema, form.datastore);
  if (schemaError) push("credentials", "schema", schemaError);

  if (!form.az) push("advanced", "az", "Select an availability zone");

  for (const cidr of form.cidrs) {
    if (!isValidCidr(cidr, "4")) push("network", "cidrs", `“${cidr}” is not a valid CIDR`);
  }

  const count = Object.values(sections).reduce((n, list) => n + (list?.length ?? 0), 0);
  return { sections, fields, count };
}
