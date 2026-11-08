/**
 * secret-container-create.ts — the pure form logic behind
 * `CreateSecretContainerDialog` (Barbican `POST /v1/containers`).
 *
 * Validation and the request body live here: side-effect-free and
 * Node-import-safe, so vitest can pin every branch without a browser or a
 * backend. The dialog imports these and must not repeat any of the logic
 * inline.
 *
 * IT CARRIES MORE WEIGHT THAN A NORMAL VALIDATOR, and for a sharper reason
 * than the sibling secret form's. Barbican SKIPS every per-type rule when
 * `secret_refs` is empty or absent — `validate()` early-returns before any of
 * them run — so `{"type": "certificate"}` creates an empty, ACTIVE certificate
 * container. That container can never be repaired: `PATCH` and `PUT` are 405,
 * and `POST /v1/containers/{id}/secrets` refuses a non-`generic` container
 * outright. The minimum-one-reference rule below is the only thing standing
 * between an operator and a resource that is dead on arrival. See
 * `BarbicanContainerCreateBody` in src/lib/openstack/barbican.ts.
 *
 * THE RULES FIRE IN BARBICAN'S OWN ORDER, so what the form says is what the
 * service would have said:
 *
 *     schema → (service early-returns on empty refs — OUR rule covers that)
 *            → duplicate NAMES → duplicate SECRET IDS → host check
 *            → per-type unknown names → per-type minimum required
 *            → quota → secret existence, ref by ref
 *
 * The host check and the last two stages cannot be evaluated here: the first is
 * satisfied by construction (the picker only ever hands back a ref the list
 * read returned), and the last two are answers only the service has. They are
 * the faults the dialog stays open for.
 *
 * REFERENCE NAMES ARE COMPARED CASE-SENSITIVELY. Barbican strips whitespace, and the
 * duplicate check is then a plain `set()` over the stripped strings — case-sensitive (upstream
 * source; not observed). So `cert` and `Cert` are two names to Barbican, and refusing them here
 * would refuse something the backend accepts. We trim, and compare exactly.
 */

import type { BarbicanContainerCreateBody, BarbicanSecretRef } from "@/lib/openstack/barbican";

/* -------------------------------- constants ------------------------------- */

/** The three `type` values Barbican's schema enum admits. The DB enum also
 *  carries `dsa`, which the schema rejects — it is not offered. */
export const CONTAINER_TYPE_VALUES = ["generic", "rsa", "certificate"] as const;

export type ContainerTypeValue = (typeof CONTAINER_TYPE_VALUES)[number];

/** Generic imposes no fixed roles, so it is the one default that constrains
 *  nothing. Switching away from it clears what was filled — honest, because
 *  none of the typed slots existed yet. */
export const DEFAULT_CONTAINER_TYPE: ContainerTypeValue = "generic";

/** `maxLength` on the container `name` and on each reference name alike. */
export const CONTAINER_STRING_MAX = 255;

/**
 * OURS, not Barbican's. The schema carries no `maxItems` at all; the real
 * ceiling is `max_allowed_request_size_in_bytes` (25000), and exceeding it
 * truncates the body into a `400 Malformed JSON` that names no size and tells
 * an operator nothing. A stated limit is kinder than that. Ten is generous for
 * every real grouping.
 */
export const MAX_REFERENCES = 10;

/**
 * The reference names each typed container admits, from `_validate_rsa` and
 * `_validate_certificate`. A name outside its type's set is rejected, which is
 * why these are fixed SLOTS in the form rather than rows an operator names —
 * the constraint is made structurally unbreakable instead of merely validated.
 *
 * Labels are product words. `SECRET_TYPE_LABEL` is the one home for a SECRET's
 * type words; these are the reference ROLES inside a container, a different
 * vocabulary, and this is their one home.
 */
export interface ContainerSlot {
  /** The literal reference name sent on the wire. */
  key: string;
  label: string;
  required: boolean;
}

/** `certificate` requires ONLY `certificate` — Barbican answers 400 "The minimum
 *  required reference name is 'certificate' for Certificate type." otherwise.
 *  The private key is allowed, not required. */
export const CERTIFICATE_SLOTS: ContainerSlot[] = [
  { key: "certificate", label: "Certificate", required: true },
  { key: "private_key", label: "Private key", required: false },
  { key: "private_key_passphrase", label: "Private key passphrase", required: false },
  { key: "intermediates", label: "Intermediates", required: false },
];

/** `rsa` requires BOTH keys — two, not the three the official reference's
 *  "designed for exactly three secrets" implies. The passphrase is optional. */
export const RSA_SLOTS: ContainerSlot[] = [
  { key: "public_key", label: "Public key", required: true },
  { key: "private_key", label: "Private key", required: true },
  { key: "private_key_passphrase", label: "Private key passphrase", required: false },
];

export function slotsFor(type: ContainerTypeValue): ContainerSlot[] {
  if (type === "certificate") return CERTIFICATE_SLOTS;
  if (type === "rsa") return RSA_SLOTS;
  return [];
}

/* ---------------------------------- model --------------------------------- */

/** One Generic row: an operator-typed reference name plus a chosen secret. */
export interface ContainerRow {
  /** React list key. Never sent. */
  key: string;
  /** The reference name. */
  name: string;
  /** The `secret_ref`, verbatim from the list read, or `""` for none. */
  ref: string;
}

export interface ContainerForm {
  name: string;
  type: ContainerTypeValue;
  /** `generic` only. */
  rows: ContainerRow[];
  /** `certificate` / `rsa` only — slot key → `secret_ref`. */
  slots: Record<string, string>;
}

export function emptyContainerForm(): ContainerForm {
  return { name: "", type: DEFAULT_CONTAINER_TYPE, rows: [{ key: "r1", name: "", ref: "" }], slots: {} };
}

/* ------------------------------- validation ------------------------------- */

export interface ContainerCreateErrors {
  /** Field-level messages. */
  name?: string;
  /** Row key → message, for the Generic rows. */
  rows: Record<string, string>;
  /** Slot key → message, for the typed slots. */
  slots: Record<string, string>;
  /**
   * The one line naming what is missing. Undefined when the form is
   * submittable.
   */
  blocked?: string;
  /**
   * The field `blocked` is ABOUT, when one owns it.
   *
   * A reason that names a single control belongs under that control, not only
   * on the submit at the other end of the form — the operator is looking at
   * the field they have to fix. The dialog renders such a reason as that
   * field's hint and leaves the footer silent, so the sentence appears once.
   * Undefined for a reason about the form as a whole ("Choose at least one
   * secret"), which has nowhere else to go.
   */
  blockedField?: "name";
}

/** The references the form currently expresses, in row/slot order, skipping
 *  anything not yet chosen. */
export function formReferences(form: ContainerForm): BarbicanSecretRef[] {
  if (form.type === "generic") {
    return form.rows
      .filter((r) => r.ref)
      .map((r) => ({ name: r.name.trim() || null, secret_ref: r.ref }));
  }
  return slotsFor(form.type)
    .filter((s) => form.slots[s.key])
    .map((s) => ({ name: s.key, secret_ref: form.slots[s.key] }));
}

export function validateContainerForm(form: ContainerForm): ContainerCreateErrors {
  const errors: ContainerCreateErrors = { rows: {}, slots: {} };

  const name = form.name.trim();
  if (name.length > CONTAINER_STRING_MAX) {
    errors.name = `This name is ${form.name.length} characters. The limit is ${CONTAINER_STRING_MAX}.`;
  }

  if (form.type === "generic") {
    const rows = form.rows;
    const chosen = rows.filter((r) => r.ref);

    // Duplicate NAMES first, exactly as the service orders it. Trimmed, because
    // the service strips whitespace before comparing; case-sensitive, because
    // the service is.
    //
    // An ABSENT name collapses to the empty string in Barbican's own
    // `set(ref.get('name', '') ...)`, so two unnamed references collide and the
    // whole request is rejected. That is why a name is required from the second
    // reference onward rather than merely encouraged.
    const seen = new Map<string, string>();
    chosen.forEach((r) => {
      const n = r.name.trim();
      if (!n) return;
      if (seen.has(n)) errors.rows[r.key] = "Another row already uses this name.";
      else seen.set(n, r.key);
    });

    if (chosen.length > 1) {
      chosen.forEach((r) => {
        if (!r.name.trim() && !errors.rows[r.key]) {
          errors.rows[r.key] = "Give this reference a name.";
        }
      });
    }

    rows.forEach((r) => {
      if (r.name.trim().length > CONTAINER_STRING_MAX && !errors.rows[r.key]) {
        errors.rows[r.key] = `This name is ${r.name.length} characters. The limit is ${CONTAINER_STRING_MAX}.`;
      }
    });

    // Duplicate SECRET IDS — the same secret may not appear twice in one
    // container, even under two different names.
    const seenRef = new Set<string>();
    chosen.forEach((r) => {
      if (seenRef.has(r.ref)) {
        if (!errors.rows[r.key]) errors.rows[r.key] = "This secret is already referenced.";
      } else {
        seenRef.add(r.ref);
      }
    });
  } else {
    const refs = new Map<string, string>();
    slotsFor(form.type).forEach((s) => {
      const ref = form.slots[s.key];
      if (!ref) return;
      if (refs.has(ref)) errors.slots[s.key] = "This secret is already referenced.";
      else refs.set(ref, s.key);
    });
  }

  const blocked = blockedReason(form, errors);
  errors.blocked = blocked?.text;
  errors.blockedField = blocked?.field;
  return errors;
}

interface BlockedReason {
  text: string;
  /** Set when one control owns the reason — see `ContainerCreateErrors.blockedField`. */
  field?: "name";
}

/** The one line naming what is missing, in the order an operator meets it. */
function blockedReason(
  form: ContainerForm,
  errors: ContainerCreateErrors,
): BlockedReason | undefined {
  if (!form.name.trim()) {
    return { text: "Enter a name for the secret container", field: "name" };
  }
  if (errors.name) {
    return { text: `Shorten the name to ${CONTAINER_STRING_MAX} characters`, field: "name" };
  }

  if (form.type === "generic") {
    const rows = form.rows;
    if (rows.length > MAX_REFERENCES) {
      return { text: `Remove a secret — the limit is ${MAX_REFERENCES}` };
    }
    if (!rows.some((r) => r.ref)) return { text: "Choose at least one secret" };
    // The MISSING name is checked before the duplicate, even though the
    // service meets them the other way round: an unnamed second reference IS a
    // duplicate to Barbican (both names collapse to ""), and telling an
    // operator two rows share a name when neither has one names the symptom
    // instead of the cause.
    const chosen = rows.filter((r) => r.ref);
    if (chosen.length > 1 && !chosen.every((r) => r.name.trim())) {
      return { text: "Give every reference a name" };
    }
    if (Object.keys(errors.rows).length) return { text: "Two rows use the same name" };
    return undefined;
  }

  const slots = slotsFor(form.type);
  const missing = slots.filter((s) => s.required && !form.slots[s.key]);
  if (missing.length) {
    // Named, not counted: "Choose the certificate" is actionable in a way
    // "1 slot missing" is not.
    return {
      text:
        missing.length === 1
          ? `Choose the ${missing[0].label.toLowerCase()}`
          : `Choose the ${missing.map((s) => s.label.toLowerCase()).join(" and the ")}`,
    };
  }
  if (Object.keys(errors.slots).length) return { text: "Two references use the same secret" };
  return undefined;
}

export function isContainerFormValid(errors: ContainerCreateErrors): boolean {
  return errors.blocked === undefined;
}

/* --------------------------------- body ----------------------------------- */

/**
 * The `POST /v1/containers` body.
 *
 * An omitted key and an empty string differ, the same trap the secret form
 * carries: `name: ""` would be STORED as an empty string rather than becoming
 * null. A blank name is therefore OMITTED. (The form requires one, so this is
 * a guard rather than a path — and it is the guard that makes the function
 * safe to reuse.)
 */
export function buildContainerCreateBody(form: ContainerForm): BarbicanContainerCreateBody {
  const name = form.name.trim();
  const body: BarbicanContainerCreateBody = {
    type: form.type,
    secret_refs: formReferences(form),
  };
  if (name) body.name = name;
  return body;
}

/* ----------------------------- backend faults ----------------------------- */

/**
 * Which field, if any, owns a rejection the service returned.
 *
 * Deliberately narrow. Every schema and per-type fault the service can raise is
 * made unreachable by the rules above, so a 400 arriving here means our rules
 * and Barbican's have drifted — that belongs in the dialog-level region, where
 * it is visible as the anomaly it is, not pinned to a field as if the operator
 * had mistyped something.
 *
 * The ONE fault that is genuinely field-owned is the stale reference: a secret
 * deleted, expired, or in another project answers
 * `Secret provided for '<name>' doesn't exist.` The name in that message is the
 * reference name, which is exactly the row or slot the operator must revisit.
 */
export function containerCreateErrorField(message: string): { refName: string } | null {
  const m = /^Secret provided for '(.*)' doesn't exist\.?$/.exec(message.trim());
  if (!m) return null;
  return { refName: m[1] };
}
