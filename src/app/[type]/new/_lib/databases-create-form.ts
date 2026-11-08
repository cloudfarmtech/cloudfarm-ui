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

import {
  requiredError,
  maxLengthError,
  astralCharError,
  numberRangeError,
  cidrError,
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

/** IPv4 CIDR — the schema's own shape. Trove's pattern would accept
 *  `999.999.999.999`, so the octet bound is ours; it belongs to the SHARED rule,
 *  which this delegates to rather than keeping its own copy of the regex.
 *  Stays a boolean because the chip list styles each range on its own and
 *  reports the offending value by name rather than the rule's own sentence;
 *  blank is false here, since an empty chip is not a range. */
export function isValidCidr(value: string): boolean {
  return value.trim() ? !cidrError(value, "4", "Allowed source ranges") : false;
}

/** PostgreSQL users have no host concept — Trove rejects one. */
export function hostApplies(datastore: string): boolean {
  return datastore.toLowerCase() !== "postgresql";
}

export function validateDatabaseCreate(form: DatabaseCreateForm, hasNetworks: boolean): ValidationResult {
  const sections: SectionErrors = {};
  const fields: FieldErrors = {};
  const push = (section: DatabaseCreateSectionId, field: string | null, message: string) => {
    (sections[section] ??= []).push(message);
    if (field && !fields[field]) fields[field] = message;
  };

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
    numberRangeError(form.volume, { min: 1, max: 100, integer: true }, "Volume size");
  if (volumeError) push("size", "volume", volumeError);

  if (!form.network)
    push(
      "network",
      "network",
      hasNetworks
        ? "Select a network"
        : "This project has no network that can host a database",
    );

  // 32 is MySQL's documented `user` column width (MySQL 8.0 / MariaDB: the
  // `mysql.user.User` column is `char(32)`). Trove itself accepts 260
  // characters and builds the instance, so the account the whole database is
  // reached through is out of spec from the start — this is the one place the
  // client is deliberately stricter than the API, because the constraint is the
  // datastore's own and documented, not invented here.
  const userError = requiredError(form.user, "User") ?? maxLengthError(form.user, 32, "User");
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

  // Schema name: emptiness ONLY, deliberately. `vt-db;drop` is accepted by
  // Trove and the schema really is created, so a MySQL-identifier rule here
  // would be a client rule stricter than the backend. Do not add one without
  // evidence that the backend enforces it.
  const schemaError = requiredError(form.schema, "Database");
  if (schemaError) push("credentials", "schema", schemaError);

  if (!form.az) push("advanced", "az", "Select an availability zone");

  for (const cidr of form.cidrs) {
    if (!isValidCidr(cidr)) push("network", "cidrs", `“${cidr}” is not a valid CIDR`);
  }

  const count = Object.values(sections).reduce((n, list) => n + (list?.length ?? 0), 0);
  return { sections, fields, count };
}
