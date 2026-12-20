"use client";

/**
 * CreateSecretDialog — `POST /v1/secrets` on `/key-manager`.
 *
 * A `FormDialog` at the default `wide` tier, the size `docs/UI-CONVENTIONS.md, "Dialogs and
 * destructive actions"` assigns to create forms. Not a `/key-manager/new` route: this form picks
 * nothing from another service — no network, no flavor, no parent resource —
 * so it has none of what puts Servers or Load Balancers on a page of their own.
 *
 * ONE BRANCH: the payload is required, and the secret is created in a single
 * call with the material inline. Barbican also allows a metadata-only POST
 * completed later by a one-shot PUT, and this form deliberately does not offer
 * it — a payload-less secret comes back ACTIVE, reads identically to a real one
 * in every field the list shows, and cannot be completed from anywhere in this
 * console. The reasoning is in `barbican.ts`.
 *
 * THE MIME FIELDS ARE NOT ON SCREEN. Barbican accepts exactly two content
 * pairs and 400s the rest, so `payload_content_type` and
 * `payload_content_encoding` are derived in `secret-create.ts` rather than
 * offered as fields an operator could only get wrong. Text is the one shape
 * offered, which covers certificates, private keys, passphrases and tokens.
 *
 * THE TYPE MISMATCH IS A HINT, NEVER AN ERROR: Barbican does not compare the
 * payload with the declared type, so it accepts exactly what the warning
 * describes. Styling it as an error state
 * would tell the operator they are blocked by something that will not block
 * them, and the E2E asserts submit stays enabled while it shows.
 *
 * THE DIALOG STAYS OPEN ON FAILURE (`keepOpenOnSubmit`) — it closes on SUCCESS
 * only, through `useCreateSecret`'s `onSuccess`. Closing a form an operator has
 * just pasted a certificate into would throw that paste away for a failure they
 * may be able to fix in place.
 *
 * THE FAILURE ITSELF SURFACES ON THE TRACKED SONNER TOAST, not a dialog-level
 * banner — every other create in this console reports its failure the same
 * way, and the toast carries the verbatim fault framed by `createErrorBody`. A
 * rejection Barbican attributes to a field also renders on that field, inline —
 * `fault`/`faultField` here are fed by `useCreateSecret`'s `onFieldFault` seam
 * and drive `serverError()`/`aria-invalid` below. That field-attributed case
 * necessarily shows on BOTH the field and the toast (`trackOperation` starts
 * the toast before the response exists, so there is no way to know in advance
 * which kind of fault is coming); a fault with no field attribution shows on
 * the toast ONLY.
 *
 * GENERATE, FOR `symmetric`/`passphrase` ONLY (client-side generation, not
 * `POST /v1/orders`). Clicking it mints random material with
 * `crypto.getRandomValues` (`generateSymmetricKey`/`generatePassphrase` in
 * `secret-create.ts`), fills `Payload` with it, and moves this dialog into a
 * SECOND PHASE that renders `SecretReveal` instead of the form — the same reveal-then-lock
 * interlock `CreateKeyPairDialog` uses for a server-generated private key, borrowed here for a
 * client-generated one. Every other field is fixed the moment Generate
 * is clicked; there is no way back to the form except through the interlock.
 * Only once the operator has acknowledged saving it does `SecretReveal`'s
 * close call back into THIS dialog's own `submit()` — the exact function the
 * visible Create button calls — so the create request, its pending lock, its
 * close-on-success-only rule and its inline field-fault rendering are all the
 * same code path a manual paste already goes through, not a second one.
 */

import * as React from "react";

import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { SecretReveal } from "@/components/patterns/SecretReveal";

import { useCreateSecret } from "@/hooks/use-create-secret";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";

import { SECRET_TYPE_LABEL } from "./key-manager-cells";
import {
  ASYMMETRIC_ALGORITHMS,
  SECRET_TYPE_VALUES,
  SYMMETRIC_ALGORITHMS,
  applyAlgorithmChange,
  applyModeChange,
  bitLengthOptionsFor,
  buildSecretCreateBody,
  canGenerateSecret,
  emptySecretCreateForm,
  generatePassphrase,
  generateSymmetricKey,
  modeApplies,
  modeOptionsFor,
  PAYLOAD_MAX_BYTES,
  payloadShapeWarning,
  validateSecretCreate,
  type SecretCreateField,
  type SecretCreateForm,
} from "./_lib/secret-create";

const NAME_ID = "cf-secret-name";
const PAYLOAD_ID = "cf-secret-payload";
const TYPE_ID = "cf-secret-type";
const EXPIRATION_ID = "cf-secret-expiration";
const ALGORITHM_ID = "cf-secret-algorithm";
const BIT_LENGTH_ID = "cf-secret-bit-length";
const MODE_ID = "cf-secret-mode";

interface CreateSecretDialogProps {
  open: boolean;
  onClose: () => void;
  /** Fired on a stored secret, with the id parsed out of `secret_ref`. */
  onCreated?: (id: string) => void;
}

export function CreateSecretDialog(props: CreateSecretDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateSecretDialogBody key={resetKey} {...props} />;
}

function CreateSecretDialogBody({ open, onClose, onCreated }: CreateSecretDialogProps) {
  const { launch, isPending } = useCreateSecret();

  const [form, setForm] = React.useState<SecretCreateForm>(emptySecretCreateForm);
  // Field-attributed rejection ONLY — a fault with no field attribution never
  // lands here (see the file header); the toast is its only surface.
  const [fault, setFault] = React.useState<string | null>(null);
  const [faultField, setFaultField] = React.useState<SecretCreateField | null>(null);
  // "reveal" only while Generate's SecretReveal is up — see the file header.
  const [phase, setPhase] = React.useState<"form" | "reveal">("form");

  // A field edit clears the rejection that field owned — the operator is
  // acting on it, so keeping it on screen would read as a second failure.
  // Picking a bit length also clears the "Cleared: not valid for …" hint:
  // once the operator has set a value again, the fact that a previous switch
  // discarded one is not true of anything on screen.
  const set = <K extends keyof SecretCreateForm>(key: K, value: SecretCreateForm[K]) => {
    setForm((f) => ({
      ...f,
      [key]: value,
      ...(key === "bitLength" ? { bitLengthClearedBy: null } : null),
    }));
    if (faultField === key) {
      setFault(null);
      setFaultField(null);
    }
  };

  const v = validateSecretCreate(form);
  const shape = payloadShapeWarning(form.payload, form.secretType);

  const serverError = (field: SecretCreateField) =>
    faultField === field ? (fault ?? undefined) : undefined;

  // Every message this form can show, in one place, so the field schema and the
  // control's `aria-describedby` can never name a different set. FormDialog
  // renders a field's message as `<id>-error` and its hint as `<id>-hint`; the
  // control has to point at them, or the message reaches nobody using a screen
  // reader.
  const messages: Record<string, string | undefined> = {
    [NAME_ID]: serverError("name") ?? (v.nameBad ? v.nameReason : undefined),
    [EXPIRATION_ID]: serverError("expiration") ?? (v.expirationReason || undefined),
    [PAYLOAD_ID]: serverError("payload") ?? (v.payloadReason || undefined),
    [ALGORITHM_ID]: serverError("algorithm"),
    [BIT_LENGTH_ID]: serverError("bitLength") ?? (v.bitLengthReason || undefined),
    [MODE_ID]: serverError("mode") ?? (v.modeReason || undefined),
  };
  const describe = (id: string, hasHint = false) =>
    [hasHint ? `${id}-hint` : undefined, messages[id] ? `${id}-error` : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  const submit = () => {
    if (v.formInvalid || isPending) return;
    setFault(null);
    setFaultField(null);
    launch(buildSecretCreateBody(form), {
      onSuccess: (secret) => {
        onCreated?.(secret.id);
        onClose();
      },
      // The ONLY case that still lands in the dialog: a rejection Barbican
      // attributed to a field. Everything else (a server error, a
      // catalog miss) reaches the operator through the tracked toast alone.
      onFieldFault: ({ message, field }) => {
        setFault(message);
        setFaultField(field);
      },
    });
  };

  // Generate is offered only for the two types real random material makes
  // sense for (see `canGenerateSecret`), and only once everything ELSE on the
  // form is already valid — payload substituted, since that is the one field
  // Generate is about to fill. Otherwise an operator could acknowledge a
  // one-time secret and have `submit()` below silently no-op on a stale Name
  // or Expiration.
  const canGenerate = canGenerateSecret(form.secretType);
  const otherFieldsInvalid = validateSecretCreate({ ...form, payload: "x" }).formInvalid;

  const generate = () => {
    if (!canGenerate || otherFieldsInvalid || isPending) return;
    const value =
      form.secretType === "symmetric"
        ? generateSymmetricKey(form.bitLength)
        : generatePassphrase();
    set("payload", value);
    setPhase("reveal");
  };

  /* ------------------------------ Generate reveal ----------------------------- */
  // Every other field is fixed the instant Generate is clicked — this dialog
  // renders EITHER the form OR the reveal, never both (two live modal traps
  // fighting for focus is exactly the bug this avoids). `SecretReveal`'s own
  // interlock keeps X/Esc/backdrop inert until acknowledged; only then does
  // its one dismissal path call back into `submit()` above — the SAME
  // function the visible Create button calls, so the request, its pending
  // lock, its close-on-success-only rule and its inline field-fault all stay
  // one code path.
  if (open && phase === "reveal") {
    return (
      <SecretReveal
        open={open && phase === "reveal"}
        onClose={() => {
          setPhase("form");
          submit();
        }}
        title="Generated secret"
        meta={[
          ...(form.name.trim() ? [{ label: "Name", value: form.name.trim() }] : []),
          { label: "Type", value: SECRET_TYPE_LABEL[form.secretType] ?? form.secretType },
        ]}
        secret={form.payload}
        warning="This is the only time this secret is shown. If you close without saving it, it’s lost for good, because a secret can’t be edited here afterwards."
        acknowledgeLabel="I’ve saved this and understand it can’t be shown again."
        doneLabel="Create"
      />
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onSubmit={() => void submit()}
      verb={VERBS.create}
      resourceType="key-manager"
      pending={isPending}
      keepOpenOnSubmit
      // The one consequence that is not obvious from the form: this is the
      // only resource in the console with no edit of any kind.
      note="A secret can’t be renamed, re-typed or changed after it’s created."
      groups={[
        {
          fields: [
            {
              id: NAME_ID,
              label: "Name",
              error: messages[NAME_ID],
              control: (
                <Input
                  id={NAME_ID}
                  value={form.name}
                  placeholder="e.g. lb-prod-tls"
                  disabled={isPending}
                  aria-invalid={v.nameBad || faultField === "name" || undefined}
                  aria-describedby={describe(NAME_ID)}
                  onChange={(e) => set("name", e.target.value)}
                />
              ),
            },
          ],
        },
        {
          columns: 2,
          fields: [
            {
              id: TYPE_ID,
              label: "Type",
              // Advisory only, and it says so: Barbican never compares the
              // payload with the type, so this can warn but must never block.
              hint: shape
                ? `This looks like a ${shape}. The key manager stores the type you choose without checking it.`
                : undefined,
              control: (
                <Select
                  id={TYPE_ID}
                  value={form.secretType}
                  disabled={isPending}
                  onChange={(e) => set("secretType", e.target.value)}
                >
                  {SECRET_TYPE_VALUES.map((value) => (
                    <option key={value} value={value}>
                      {SECRET_TYPE_LABEL[value] ?? value}
                    </option>
                  ))}
                </Select>
              ),
            },
            {
              id: EXPIRATION_ID,
              label: "Expiration",
              error: messages[EXPIRATION_ID],
              control: (
                <DatePicker
                  id={EXPIRATION_ID}
                  value={form.expiration}
                  disabled={isPending}
                  aria-invalid={v.expirationBad || faultField === "expiration" || undefined}
                  aria-describedby={describe(EXPIRATION_ID)}
                  onChange={(next) => set("expiration", next)}
                />
              ),
            },
          ],
        },
        {
          fields: [
            {
              id: PAYLOAD_ID,
              label: "Payload",
              required: true,
              // Generate's own reveal already says "shown once" for the value
              // IT produces, so this hint only needs to promise that much for
              // the pasted case — restating it here for both would read as
              // two different rules about the same field.
              hint: canGenerate
                ? `Up to ${PAYLOAD_MAX_BYTES.toLocaleString()} bytes. Paste your own, or generate one below. Stored encrypted either way.`
                : `Up to ${PAYLOAD_MAX_BYTES.toLocaleString()} bytes. Stored encrypted. This console never displays it again.`,
              error: messages[PAYLOAD_ID],
              control: (
                <div className="flex flex-col gap-2">
                  {canGenerate ? (
                    <div className="flex justify-end">
                      <ReasonTooltip
                        reason={otherFieldsInvalid ? "Fix the highlighted fields first" : undefined}
                      >
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isPending || otherFieldsInvalid}
                          onClick={generate}
                        >
                          Generate
                        </Button>
                      </ReasonTooltip>
                    </div>
                  ) : null}
                  <Textarea
                    id={PAYLOAD_ID}
                    rows={6}
                    mono
                    value={form.payload}
                    placeholder="-----BEGIN CERTIFICATE-----&#10;MIIDdzCCAl…"
                    disabled={isPending}
                    aria-invalid={!!v.payloadReason || faultField === "payload" || undefined}
                    aria-describedby={describe(PAYLOAD_ID, true)}
                    onChange={(e) => set("payload", e.target.value)}
                  />
                </div>
              ),
            },
          ],
        },
        {
          title: "Advanced",
          // Follows Mode's visibility rather than leaving a dead third cell
          // when Mode does not apply to the chosen algorithm.
          columns: modeApplies(form.algorithm) ? 3 : 2,
          collapsible: true,
          fields: [
            {
              id: ALGORITHM_ID,
              label: "Algorithm",
              error: messages[ALGORITHM_ID],
              control: (
                <Select
                  id={ALGORITHM_ID}
                  value={form.algorithm}
                  placeholder="Select algorithm"
                  disabled={isPending}
                  aria-invalid={faultField === "algorithm" || undefined}
                  aria-describedby={describe(ALGORITHM_ID)}
                  onChange={(e) => {
                    // Changing the algorithm can invalidate both dependants.
                    setForm((f) => applyAlgorithmChange(f, e.target.value));
                    if (faultField === "algorithm") {
                      setFault(null);
                      setFaultField(null);
                    }
                  }}
                >
                  <optgroup label="Symmetric">
                    {SYMMETRIC_ALGORITHMS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Asymmetric">
                    {ASYMMETRIC_ALGORITHMS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                </Select>
              ),
            },
            {
              id: BIT_LENGTH_ID,
              label: "Bit length",
              // Narrowing the option list is silent — nothing was lost.
              // Discarding a value the operator had already set is the visible
              // loss (Bit length can't be hidden the way Mode can), so it gets
              // a plain hint naming what did it — an algorithm or, since a
              // mode narrows the list too, a mode. See `applyAlgorithmChange`
              // and `applyModeChange` in `secret-create.ts`.
              hint: form.bitLengthClearedBy
                ? `Cleared: not valid for ${form.bitLengthClearedBy}.`
                : undefined,
              error: messages[BIT_LENGTH_ID],
              control: (
                <Select
                  id={BIT_LENGTH_ID}
                  value={form.bitLength}
                  placeholder="Select bit length"
                  disabled={isPending}
                  aria-invalid={v.bitLengthBad || faultField === "bitLength" || undefined}
                  aria-describedby={describe(BIT_LENGTH_ID, !!form.bitLengthClearedBy)}
                  onChange={(e) => set("bitLength", e.target.value)}
                >
                  {/* Narrowed by the chosen algorithm, so RSA never offers 128
                      and AES never offers 4096 — and by the mode, so XTS never
                      offers a key size XTS-AES is not defined for, even while
                      the algorithm is still blank. */}
                  {bitLengthOptionsFor(form.algorithm, form.mode).map((bits) => (
                    <option key={bits} value={String(bits)}>
                      {bits}
                    </option>
                  ))}
                </Select>
              ),
            },
            {
              id: MODE_ID,
              label: "Mode",
              // A mode belongs to a symmetric block cipher. For RSA, EC or an
              // HMAC the field does not apply, so it is not drawn at all.
              hidden: !modeApplies(form.algorithm),
              // The mirror of Bit length's hint. An algorithm switch can discard
              // a mode while the field stays on screen (AES→DES drops GCM), so
              // the loss is announced next to the field just as Bit length's is.
              hint: form.modeClearedBy
                ? `Cleared: not valid for ${form.modeClearedBy}.`
                : undefined,
              error: messages[MODE_ID],
              control: (
                <Select
                  id={MODE_ID}
                  value={form.mode}
                  placeholder="Select mode"
                  disabled={isPending}
                  aria-invalid={v.modeBad || faultField === "mode" || undefined}
                  aria-describedby={describe(MODE_ID, !!form.modeClearedBy)}
                  onChange={(e) => {
                    // A mode narrows Bit length in turn (`xts`), so this goes
                    // through the same kind of transition the algorithm does.
                    setForm((f) => applyModeChange(f, e.target.value));
                    if (faultField === "mode") {
                      setFault(null);
                      setFaultField(null);
                    }
                  }}
                >
                  {/* 64-bit block ciphers never offer GCM or XTS. */}
                  {modeOptionsFor(form.algorithm).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ),
            },
          ],
        },
      ]}
      submit={{ disabled: v.formInvalid, disabledReason: v.ctaReason || undefined }}
    />
  );
}
