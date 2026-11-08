"use client";

/**
 * SecretPayloadSection — the on-demand read of a Barbican secret's stored
 * material, on `/key-manager/[id]`.
 *
 * WHY IT EXISTS. A detail page showing metadata only says nothing about the
 * material, so operators read the descriptive labels (`algorithm: desede`,
 * `mode: ctr`) AS the secret — a raw enum in the mono face, on a page whose
 * whole subject is key material, invites exactly that. Material an operator
 * stores here is readable back through the UI by anyone who can read the
 * secret's payload in Barbican.
 *
 * THE SECTION ALWAYS RENDERS, in all three cases — revealable, payload-less
 * and failed. That is the point: silence is what produced the misreading, so
 * the material has a place a reader looks for it rather than an absence for
 * the Overview to be mistaken for.
 *
 * IT IS ONE FIELD, not a paragraph and a button. At rest it is a masked
 * single-row `SecretField` with the eye inside it, exactly like a password
 * input; the eye is what asks for the material, and the same eye forgets it
 * again. An eye inside a masked field says "read on demand" without a sentence,
 * and the stored format is already a field of its own in Overview.
 *
 * NOTHING IS FETCHED UNTIL A CLICK — see `use-secret-payload.ts` for why that
 * is a mutation rather than a query, and why Hide forgets the value instead of
 * masking it.
 */

import * as React from "react";

import { Button } from "@/components/ui/button";
import { SecretField } from "@/components/patterns/SecretField";
import { Glyph } from "@/components/icons";
import { useSecretPayload, type PayloadEncoding } from "@/hooks/use-secret-payload";

import styles from "../resource-detail.module.css";

/**
 * What the field's controls CALL the value — "Reveal payload" / "Copy
 * payload", or "… base64 payload" for a secret stored as bytes.
 *
 * A binary secret is shown as base64, which is both a faithful rendering of the
 * bytes Barbican serves and the exact shape this console sends when it stores
 * such a secret (`secret-create.ts` writes `application/octet-stream` with
 * `payload_content_encoding: base64`). The section must not offer base64 as
 * though it were the material, so the encoding rides the control names (and
 * their tooltips) here, and the format itself is already stated as Payload
 * Format in Overview — which is why no caption repeats it inside this section.
 */
function valueName(encoding: PayloadEncoding): string {
  return encoding === "base64" ? "base64 payload" : "payload";
}

export interface SecretPayloadSectionProps {
  secretId: string;
  /** RAW `content_types.default` — `""` when no payload is stored. */
  contentType: string;
}

/** The muted panel both non-revealable cases and every failure render into. */
function PayloadNote({
  danger,
  title,
  body,
  action,
}: {
  danger?: boolean;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className={styles.payloadState}>
      <span className={danger ? styles.consoleStateIconDanger : styles.consoleStateIcon}>
        <Glyph name={danger ? "alertState" : "info"} size={18} strokeWidth={1.7} />
      </span>
      <div className={styles.payloadPanel}>
        <span className={styles.payloadStateTitle}>{title}</span>
        <span className={styles.payloadLead}>{body}</span>
        {action}
      </div>
    </div>
  );
}

export function SecretPayloadSection({
  secretId,
  contentType,
}: SecretPayloadSectionProps) {
  const { payload, encoding, isLoading, error, reveal, hide } = useSecretPayload(
    secretId,
    contentType,
  );

  /*
   * FOCUS FOLLOWS THE SWAP. Revealing does not replace the control that did
   * it — the field and its eye stay mounted through the whole cycle, which is
   * what the masked-field shape buys — but a FAILURE swaps the section for its
   * error note, and recovering from one swaps it back. Both of those would drop
   * the operator's place on the page. This is the accessibility baseline
   * (CONTRIBUTING.md, "Accessibility baseline": every path works from the
   * keyboard).
   *
   * `pending` is set by the gestures themselves rather than derived from the
   * phase, so focus moves ONLY as a consequence of the operator's own click
   * or Enter — never on a render this section did not cause.
   */
  const pending = React.useRef(false);
  const actionRef = React.useRef<HTMLButtonElement>(null);
  const fieldRef = React.useRef<HTMLDivElement>(null);
  const phase = error ? "error" : payload === null ? "rest" : "revealed";

  React.useEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    if (phase === "error") actionRef.current?.focus();
    // Back to the field: its own eye is the first control in it, and it is the
    // control the operator was on before the failure.
    else fieldRef.current?.querySelector("button")?.focus();
  }, [phase]);

  const onReveal = () => {
    // A second click while the first read is still in flight would fire the
    // mutation again — the field has no disabled state of its own to lean on.
    if (isLoading) return;
    pending.current = true;
    reveal();
  };
  const onHide = () => {
    pending.current = true;
    hide();
  };

  // No payload stored at all. Barbican's two-call create leaves such a secret
  // ACTIVE and identical in every column (`key-manager-config.tsx`), so this
  // is reachable — just never for a secret this console created, since its own
  // create is payload-required.
  if (!contentType) {
    return (
      <PayloadNote
        title="No payload stored"
        body="This secret carries a description only, and no material was ever written to it. A secret with no payload still reads as active."
      />
    );
  }

  if (error) {
    return (
      <PayloadNote
        danger
        title={error.title}
        body={error.body}
        action={
          <Button ref={actionRef} variant="secondary" size="sm" onClick={onReveal} disabled={isLoading}>
            Try again
          </Button>
        }
      />
    );
  }

  /*
   * ONE field, masked at rest and revealed in place. `masked` is derived from
   * whether the material is actually HELD, never from a local boolean: hiding
   * runs `mutation.reset()`, so the mask going back up and the value being
   * forgotten are the same event, and there is no state in which the field
   * shows dots over a payload still sitting in memory.
   *
   * Copy is withheld while masked. `SecretField` copies whether masked or not
   * — correct for a value it was handed, wrong here, where there is nothing to
   * copy until the read returns and an enabled control would put an empty
   * string on the clipboard.
   */
  return (
    <div ref={fieldRef} className={styles.payloadValue}>
      <SecretField
        value={payload ?? ""}
        masked={payload === null}
        onReveal={(revealed) => (revealed ? onReveal() : onHide())}
        copyable={payload !== null}
        multiline
        // The field IS this section's content, so it takes the section's
        // width. Hugging left it a short box in a wide accordion body, and
        // while masked it hugged a fixed dot run — a width that says nothing
        // about the value under it.
        fullWidth
        // No visible `label`: the accordion header this sits under already
        // reads "Payload", and a PAYLOAD caption directly beneath it is the
        // lexical noise the copy rules forbid. `valueName` is what makes the
        // controls announce "Reveal payload" / "Copy base64 payload" rather
        // than the generic "value".
        valueName={valueName(encoding)}
      />
    </div>
  );
}
