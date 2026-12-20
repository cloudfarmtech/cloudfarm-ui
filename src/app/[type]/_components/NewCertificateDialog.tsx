"use client";

/**
 * NewCertificateDialog — the errand of getting a certificate, both ways this
 * product offers. Named for the errand rather than for one exit, because a
 * dialog named for signing requests cannot honestly hold both.
 *
 * ONE COMPONENT, TWO MODES: the authority exit is one errand split by however
 * long the authority takes, sharing every fixture; only the verb and the fields
 * change.
 *
 * `mode="request"` renders the shared inputs plus the SIGNING field. It covers
 * the empty and filled forms for both signing methods, the pending states, the
 * produced CSR that replaces the form, the dialog-level keygen-failure panel,
 * and the store-failure case (the ordinary filled form with a toast the hook
 * owns).
 *
 * `mode="complete"` covers the empty paste, the parsed certificate, the two
 * local failures (mismatch, not-a-certificate) and the pending submit.
 *
 * THE SIGNING METHOD IS A FIELD, NOT A SECOND DIALOG — and a `RadioGroup`
 * rather than a `SegmentedControl` (the choice this dialog's other selector,
 * Key, makes), because each option needs a line of its own and the self-signed
 * option's line is where the untrusted fact is stated. That line is one of four
 * devices carrying it; the other three are the generated title and verb (never
 * a generic "Generate"), the footer note, and the stored record's own Issuer
 * value, which outlives this dialog entirely.
 *
 * THE VERB AND RESOURCE TYPE FOLLOW THE CHOICE, so the title says which act is
 * about to happen: "Generate signing request" or "Generate self-signed
 * certificate" — `formDialogTitle` composes both from `VERBS.generate` and the
 * `resourceType` below, and the hyphen survives because `typeLabel` de-slugifies
 * only actual slugs (`copy.ts`).
 *
 * VALIDITY IS NOT A FIELD: one year, fixed, decided inside `generateSelfSigned`
 * and stated in the option's own line.
 *
 * THE PRIVATE KEY, on both exits, is generated and stored inside
 * `useCertificateCsr` — it never reaches this component's state, is never
 * rendered, and there is no code path here that could echo it even by accident.
 *
 * TWO FAILURE SHAPES, DELIBERATELY DIFFERENT:
 *   - the BROWSER refusing to generate a key is `LocalCertificateError`, and
 *     lands in this dialog's own error panel. Nothing was sent, no field is at
 *     fault, and the only move is to retry.
 *   - the STORE rejecting the write is the tracked error toast in Barbican's
 *     own words, verbatim (`use-certificate-csr.ts`), with the dialog left
 *     open so the operator's inputs survive and the submit button is the retry.
 * Getting these the same way round is a real defect, which is why each has its
 * own test.
 *
 * There is no "I hold the key" option here: `ImportCertificateDialog` owns that
 * path, and a field whose outcome is "leave this dialog" is a field spent on the
 * one errand this surface cannot help with.
 *
 * LOCAL VALIDATION on the complete side, never a dialog panel or a toast (same
 * doctrine as `ImportCertificateDialog`): a paste that is itself a CSR is
 * caught before parsing even runs (a signing request and a certificate are
 * different PEM tags, so this is a plain prefix check, not a guess); a paste
 * that parses but was not signed for this record's own key is a mismatch —
 * the failure an operator hits when two rotations are in flight at once and
 * they paste the certificate that came back for the OTHER one. Both land on
 * the Signed certificate field, never the dialog level.
 *
 * The mismatch check is CRYPTOGRAPHIC, not a common-name string comparison: the
 * paste is a certificate, but not for this key, and a different common name is
 * neither necessary nor sufficient for that. It reuses `buildPkcs12`
 * (`@/lib/certificates`), which runs `assertKeyMatchesCertificate` internally —
 * the SAME comparison `ImportCertificateDialog` relies on, not a second
 * implementation. The request's stored private key is fetched ONCE per open
 * (`fetchPendingPrivateKey`, `use-certificate-csr.ts`) and reused for every
 * keystroke's check; a key that has not loaded yet, or could not be fetched,
 * means "cannot check" and is never reported as a mismatch — see
 * `assertKeyMatchesCertificate`'s own doc comment for why that distinction is
 * load-bearing, not cosmetic.
 *
 * `onCompleted` carries a `secretRef`, not a container ref. In Octavia's source
 * a `generic` container can never satisfy `BarbicanCert`'s `certificate`-type
 * check (upstream source; not observed), so completion assembles a real PKCS12
 * secret instead of merely adding a third reference to the container — see
 * `use-certificate-csr.ts`'s header for the full trace.
 */

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { CopyButton } from "@/components/patterns/CopyButton";
import { FormDialog, type FormDialogGroup } from "@/components/patterns/FormDialog";
import { ISSUER_FIRST_HINT, RENEWAL_WINDOW_DAYS } from "@/components/patterns/CertificatePicker";
import { ValueDateTime } from "@/components/patterns/ValueCell";
import { KpGlyph, KP_PATH } from "@/components/icons";

import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { useWebCryptoAvailable } from "@/hooks/use-web-crypto";
import {
  CERTIFICATES_INSECURE_DIALOG_MESSAGE,
  CERTIFICATES_INSECURE_SUBMIT_REASON,
} from "./certificate-config";
import { SECRET_STRING_MAX, secretNameLengthError } from "./_lib/secret-create";
import {
  fetchPendingPrivateKey,
  LocalCertificateError,
  useCertificateCsr,
  type GenerateSigningRequestResult,
} from "@/hooks/use-certificate-csr";
import { chainLength } from "@/hooks/use-import-certificate";
import {
  buildPkcs12,
  daysUntilExpiry,
  expiresWithinDays,
  formatDaysRemaining,
  isExpired,
  parsePemCertificate,
  type CertificateFacts,
  type CsrKeyType,
} from "@/lib/certificates";
import { VERBS } from "@/lib/notifications";

const CN_ID = "cf-csr-cn";
const SANS_ID = "cf-csr-sans";
const NAME_ID = "cf-csr-name";
const KEYTYPE_ID = "cf-csr-keytype";
const METHOD_ID = "cf-csr-method";
const OUT_ID = "cf-csr-out";
const SIGNED_ID = "cf-csr-signed";
const CHAIN_ID = "cf-csr-chain";

const KEY_TYPES: { value: CsrKeyType; label: string }[] = [
  { value: "rsa2048", label: "RSA 2048" },
  { value: "rsa4096", label: "RSA 4096" },
  { value: "ec256", label: "ECDSA P-256" },
];

/** Who signs the certificate — the choice that sets the verb, the resource
 *  type and the exit. */
type SigningMethod = "authority" | "self-signed";

const SIGNING_METHODS: { value: SigningMethod; label: string; hint: string }[] = [
  {
    value: "authority",
    label: "Certificate authority",
    hint: "Generates a request to send for signing.",
  },
  {
    value: "self-signed",
    label: "Self-signed",
    // The untrusted fact, stated as the mechanism rather than as advice: what
    // a client DOES, and what would have to change. The first of four devices
    // carrying the fact — read while choosing, not announced afterwards.
    hint: "Issued here, valid for one year. Clients reject it until this certificate is in their trust store.",
  },
];

function splitSans(text: string): string[] {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Same 30-day window `CertificatePicker`/`ImportCertificateDialog` ratify,
 *  so every surface that reads an expiry agrees about one date. */
function expiryTier(facts: CertificateFacts, now = new Date()): "expired" | "soon" | null {
  if (isExpired(facts, now)) return "expired";
  if (expiresWithinDays(facts, RENEWAL_WINDOW_DAYS, now)) return "soon";
  return null;
}

const MSG_NOT_CERTIFICATE =
  "This is a signing request, not a certificate. Paste the certificate the authority sent back.";
function mismatchMessage(name: string): string {
  return `This certificate was not issued for this signing request. Check you pasted the one that came back for ${name}.`;
}

type CompletePreview =
  | { status: "empty" }
  | { status: "loading" }
  | { status: "ready"; facts: CertificateFacts; chainCount: number }
  | { status: "error"; message: string };

/** The request's own stored private key, fetched once per open so every
 *  keystroke's mismatch check reuses it rather than re-reading it. `"idle"`/
 *  `"unavailable"` both mean "cannot check yet" — never "does not match". */
type KeyState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; pem: string }
  | { status: "unavailable" };

export interface PendingSigningRequest {
  containerId: string;
  containerRef: string;
  /** The operator's own label for the request, or "" when left blank. */
  name: string;
  commonName: string;
  csrPem: string;
}

export interface NewCertificateDialogProps {
  open: boolean;
  mode: "request" | "complete";
  /** Required when `mode === "complete"`. */
  pending?: PendingSigningRequest | null;
  onClose: () => void;
  /** Fired once the request is created, with the CONTAINER'S own ref — never
   *  a bare Barbican `secret_ref` (this record is a container from the start;
   *  see `use-certificate-csr.ts`'s header). The dialog stays open afterward
   *  to show the produced CSR, so this is a progress signal, not a close. */
  onGenerated?: (result: GenerateSigningRequestResult) => void;
  /** Fired once the request is completed, with the NEW PKCS12 secret's ref —
   *  never the request container's ref (a `generic` container can never
   *  satisfy Octavia's `certificate`-type check, so completion assembles a
   *  real secret instead — see `use-certificate-csr.ts`). */
  onCompleted?: (result: { secretRef: string }) => void;
  /** Fired once a SELF-SIGNED certificate has been issued and stored, with
   *  the new secret — the exit that lets a field select what the operator
   *  just made. The dialog closes on its own afterwards, since there is
   *  nothing left to show: unlike a CSR, the result is not public material. */
  onIssued?: (result: { id: string; secretRef: string }) => void;
}

export function NewCertificateDialog(props: NewCertificateDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <NewCertificateDialogBody key={resetKey} {...props} />;
}

function NewCertificateDialogBody({
  open,
  mode,
  pending,
  onClose,
  onGenerated,
  onCompleted,
  onIssued,
}: NewCertificateDialogProps) {
  const {
    generateSigningRequest,
    generateSelfSignedCertificate,
    completeSigningRequest,
    isGenerating,
    isIssuing,
    isCompleting,
  } = useCertificateCsr();

  const [method, setMethod] = React.useState<SigningMethod>("authority");
  const [cn, setCn] = React.useState("");
  const [sans, setSans] = React.useState("");
  const [keyType, setKeyType] = React.useState<CsrKeyType>("rsa2048");
  const [name, setName] = React.useState("");
  const [created, setCreated] = React.useState<GenerateSigningRequestResult | null>(null);
  /** The dialog-level panel — ONLY ever a `LocalCertificateError`. A store
   *  rejection never reaches here; it is the tracked toast's, verbatim. */
  const [localError, setLocalError] = React.useState<string | null>(null);
  /** Every exit this dialog has generates a key or parses a certificate, so
   *  an origin without WebCrypto disarms all of them (`@/lib/secure-context`).
   *  Guarded here rather than only at the caller: the certificate dialogs open
   *  from a listener and pool field too, not just from a gated list. */
  const secure = useWebCryptoAvailable();

  const [signed, setSigned] = React.useState("");
  const [chain, setChain] = React.useState("");
  const [preview, setPreview] = React.useState<CompletePreview>({ status: "empty" });
  const [keyState, setKeyState] = React.useState<KeyState>({ status: "idle" });

  const requestCn = pending?.commonName ?? "";
  const requestLabel = pending?.name || pending?.commonName || "this request";
  const pendingContainerId = pending?.containerId;

  // Fetched ONCE per open, not per keystroke: the mismatch check below reuses
  // this rather than re-reading the key on every paste. A fetch failure
  // leaves this "unavailable" rather than surfacing anywhere — see the file
  // header on why "cannot check" must never become "does not match".
  React.useEffect(() => {
    if (mode !== "complete" || !open || !pendingContainerId) {
      setKeyState({ status: "idle" });
      return;
    }
    let cancelled = false;
    setKeyState({ status: "loading" });
    fetchPendingPrivateKey(pendingContainerId).then(
      (pem) => {
        if (!cancelled) setKeyState({ status: "ready", pem });
      },
      () => {
        if (!cancelled) setKeyState({ status: "unavailable" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [mode, open, pendingContainerId]);

  // Runs the local parse the moment there is a full paste — this IS the
  // "refuse to arm submit until parsing succeeds" behaviour, mirroring
  // ImportCertificateDialog's own preview effect. The cryptographic pairing
  // check runs after a successful parse, using whatever `keyState` already
  // holds — it does not itself fetch anything.
  React.useEffect(() => {
    if (mode !== "complete") return;
    const pasted = signed.trim();
    if (!pasted) {
      setPreview({ status: "empty" });
      return;
    }
    // A signing request and a certificate are different PEM tags — this is a
    // plain prefix check, not a guess, and it must run BEFORE the certificate
    // parser, which would otherwise fail on it with a less specific message.
    if (/-----BEGIN CERTIFICATE REQUEST-----/.test(pasted)) {
      setPreview({ status: "error", message: MSG_NOT_CERTIFICATE });
      return;
    }
    let cancelled = false;
    setPreview({ status: "loading" });
    void (async () => {
      let facts: CertificateFacts;
      try {
        facts = await parsePemCertificate(pasted);
      } catch (err) {
        if (!cancelled) {
          setPreview({
            status: "error",
            message: err instanceof Error ? err.message : MSG_NOT_CERTIFICATE,
          });
        }
        return;
      }
      if (keyState.status === "ready") {
        try {
          // Reuses `assertKeyMatchesCertificate` via `buildPkcs12` — the SAME
          // comparison `ImportCertificateDialog` relies on, not a second
          // implementation. The chain is intentionally omitted here: pairing
          // is a leaf-certificate-and-key question, not a chain one.
          await buildPkcs12({ certificatePem: pasted, privateKeyPem: keyState.pem, chainPem: "" });
        } catch (err) {
          const isKeyMismatch =
            err instanceof Error && /does not match the certificate/i.test(err.message);
          if (isKeyMismatch) {
            if (!cancelled) setPreview({ status: "error", message: mismatchMessage(requestLabel) });
            return;
          }
          // Any other `buildPkcs12` failure at this point is not a state this
          // dialog has copy for (the certificate already parsed cleanly) — let
          // it through to submit rather than inventing copy for an unreached
          // case.
        }
      }
      if (!cancelled) {
        setPreview({ status: "ready", facts, chainCount: Math.max(0, chainLength(pasted) - 1) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, signed, requestLabel, keyState]);

  if (mode === "complete" && !pending) return null;

  const busy = isGenerating || isIssuing;
  const nameError = secretNameLengthError(name);

  /** The one place a thrown failure is sorted into its shape. A
   *  `LocalCertificateError` means nothing was sent, so it belongs in the
   *  panel; anything else either already reached the tracked toast with
   *  Barbican's verbatim fault, or is the same-tick re-entrant guard, which
   *  has nothing to show. */
  const reportSubmitFailure = (err: unknown) => {
    if (err instanceof LocalCertificateError) setLocalError(err.message);
  };

  const submitRequest = async () => {
    if (!cn.trim() || nameError || busy) return;
    // A previous refusal is cleared on the retry itself, so a panel can never
    // outlive the attempt that produced it.
    setLocalError(null);
    const input = { commonName: cn.trim(), sans: splitSans(sans), keyType, name };
    try {
      if (method === "self-signed") {
        const result = await generateSelfSignedCertificate(input);
        onIssued?.(result);
        onClose();
        return;
      }
      const result = await generateSigningRequest(input);
      setCreated(result);
      onGenerated?.(result);
    } catch (err) {
      reportSubmitFailure(err);
    }
  };

  const submitComplete = async () => {
    if (!pending || preview.status !== "ready" || isCompleting) return;
    try {
      const result = await completeSigningRequest({
        containerId: pending.containerId,
        name: pending.name,
        signedPem: signed,
        chainPem: chain,
      });
      onCompleted?.(result);
      onClose();
    } catch {
      // Same as above.
    }
  };

  if (mode === "request") {
    if (created) {
      // ---- request created: the produced CSR, public and copyable --------
      return (
        <FormDialog
          open={open}
          onOpenChange={(o) => {
            if (!o) onClose();
          }}
          onSubmit={onClose}
          verb={VERBS.generate}
          resourceType="signing request"
          groups={[
            {
              fields: [
                {
                  id: OUT_ID,
                  label: "Certificate signing request (CSR)",
                  hint:
                    "Send this to your certificate authority. Until you paste the signed " +
                    "certificate back here, it waits in Certificates as “awaiting " +
                    "signature” and no listener can use it.",
                  control: (
                    <div style={{ position: "relative" }}>
                      <Textarea id={OUT_ID} value={created.csrPem} rows={7} mono readOnly spellCheck={false} />
                      <CopyButton value={created.csrPem} label="signing request" floating />
                    </div>
                  ),
                },
              ],
            },
          ]}
          submit={{ label: "Close" }}
        />
      );
    }

    // ---- the request form, for both signing methods: empty, filled, pending,
    //      keygen failed, store failed, stored ------------------------------
    const selfSigned = method === "self-signed";
    return (
      <FormDialog
        open={open}
        onOpenChange={(o) => {
          if (!o) onClose();
        }}
        onSubmit={() => void submitRequest()}
        verb={VERBS.generate}
        // The verb and the resource type follow the choice, so the title says
        // which act is about to happen — "Generate self-signed certificate" is
        // never a generic "Generate" (the second device).
        resourceType={selfSigned ? "self-signed certificate" : "signing request"}
        pending={busy}
        keepOpenOnSubmit
        // The third device: what happens to the key, in this dialog's own voice.
        note={
          selfSigned
            ? "The key is generated in your browser and stored with the certificate. It is never shown, downloaded or echoed."
            : "The key is generated and stored here. Only the request leaves the browser."
        }
        // The insecure-origin panel OUTRANKS any local error: without
        // WebCrypto no key can be generated, so every other message this
        // dialog could show is downstream of a cause the operator can
        // actually act on. It replaces the keygen-failure copy for this case,
        // since that copy would tell them to reload — and a reload of an
        // unencrypted page is still unencrypted.
        error={secure ? localError : CERTIFICATES_INSECURE_DIALOG_MESSAGE}
        groups={[
          {
            fields: [
              {
                id: CN_ID,
                label: "Common name",
                required: true,
                hint: "The domain name this certificate is for.",
                control: (
                  <Input
                    id={CN_ID}
                    value={cn}
                    autoComplete="off"
                    disabled={busy}
                    placeholder="e.g. shop.example.com"
                    onChange={(e) => setCn(e.target.value)}
                  />
                ),
              },
              {
                id: SANS_ID,
                label: "Subject alternative names",
                // Self-signed: the console adds the common name itself, so the
                // authority-specific instruction would be busywork here.
                hint: selfSigned
                  ? "Alternative domain names, one per line. The common name is included automatically."
                  : "Alternative domain names, one per line. Most authorities require the " +
                    "common name to appear here too.",
                control: (
                  <Textarea
                    id={SANS_ID}
                    rows={4}
                    value={sans}
                    disabled={busy}
                    spellCheck={false}
                    placeholder="One domain name per line"
                    onChange={(e) => setSans(e.target.value)}
                  />
                ),
              },
              {
                id: NAME_ID,
                label: "Name",
                error: nameError,
                hint: selfSigned
                  ? `Optional, ${SECRET_STRING_MAX} characters or fewer. How this appears in the certificates list.`
                  : `Optional, ${SECRET_STRING_MAX} characters or fewer. How this appears in the certificates list while it waits for a signature.`,
                control: (
                  <Input
                    id={NAME_ID}
                    value={name}
                    autoComplete="off"
                    disabled={busy}
                    placeholder={selfSigned ? "e.g. shop-staging" : "e.g. shop-prod-2027"}
                    onChange={(e) => setName(e.target.value)}
                  />
                ),
              },
              {
                id: KEYTYPE_ID,
                label: "Key",
                required: true,
                hint: selfSigned
                  ? "Generated in your browser and stored with the certificate. It is never shown or downloadable."
                  : "Generated here and stored when the request is created. It is never shown or downloadable.",
                control: (
                  <SegmentedControl
                    id={KEYTYPE_ID}
                    aria-label="Key type"
                    value={keyType}
                    options={KEY_TYPES}
                    disabled={busy}
                    onChange={(v) => setKeyType(v as CsrKeyType)}
                  />
                ),
              },
            ],
          },
          {
            // The inputs above describe the certificate; this describes what
            // happens to it, so it comes last — it is the choice that sets the
            // submit verb. A RadioGroup, not a SegmentedControl: each option
            // needs a sentence. The field's own `label` is a `<label>` element,
            // which names nothing on a radiogroup, so the group carries the
            // same word as its accessible name.
            fields: [
              {
                id: METHOD_ID,
                label: "Signing",
                required: true,
                control: (
                  <RadioGroup
                    name={METHOD_ID}
                    aria-label="Signing"
                    value={method}
                    options={SIGNING_METHODS}
                    disabled={busy}
                    onChange={(v) => setMethod(v as SigningMethod)}
                  />
                ),
              },
            ],
          },
        ]}
        submit={
          !secure
            ? { disabled: true, disabledReason: CERTIFICATES_INSECURE_SUBMIT_REASON }
            : !cn.trim()
              ? { disabled: true, disabledReason: "Enter a common name" }
              : nameError
                ? { disabled: true, disabledReason: nameError }
                : undefined
        }
      />
    );
  }

  // ---- the complete form: empty, parsed, mismatch, not a certificate,
  //      pending ---------------------------------------------------------
  const errorMessage = preview.status === "error" ? preview.message : undefined;
  const ready = preview.status === "ready" ? preview : null;
  const tier = ready ? expiryTier(ready.facts) : null;

  const groups: FormDialogGroup[] = [
    {
      fields: [
        { id: "cf-csr-req-name", label: "Request", locked: true, value: requestLabel },
        { id: "cf-csr-req-cn", label: "Common name", locked: true, value: requestCn },
      ],
    },
    {
      fields: [
        {
          id: SIGNED_ID,
          label: "Signed certificate",
          required: true,
          error: errorMessage,
          hint: errorMessage ? undefined : "PEM, as the authority sent it back.",
          control: (
            <Textarea
              id={SIGNED_ID}
              rows={7}
              mono
              spellCheck={false}
              value={signed}
              disabled={isCompleting}
              aria-invalid={!!errorMessage || undefined}
              placeholder="-----BEGIN CERTIFICATE-----"
              onChange={(e) => setSigned(e.target.value)}
            />
          ),
        },
        {
          id: CHAIN_ID,
          label: "Intermediate certificates",
          hint: ISSUER_FIRST_HINT,
          control: (
            <Textarea
              id={CHAIN_ID}
              rows={4}
              mono
              spellCheck={false}
              value={chain}
              disabled={isCompleting}
              placeholder="-----BEGIN CERTIFICATE-----"
              onChange={(e) => setChain(e.target.value)}
            />
          ),
        },
      ],
    },
  ];

  if (ready) {
    groups.push({
      variant: "readonly",
      title: "Certificate",
      columns: 2,
      subject: ready.facts.commonName,
      icon:
        tier === "expired" ? (
          <span style={{ color: "var(--color-danger)" }}>
            <KpGlyph d={KP_PATH.alert} size={16} sw={1.6} />
          </span>
        ) : (
          <KpGlyph d={KP_PATH.badgeCheck} size={16} sw={1.6} />
        ),
      fields: [
        {
          label: "Subject alternative names",
          span: 2,
          type: "mono",
          value: ready.facts.subjectAltNames.join(", "),
        },
        { label: "Issuer", value: ready.facts.issuer },
        { label: "Additional certificates", type: "count", value: String(ready.chainCount) },
        { label: "Valid from", type: "datetime", value: ready.facts.notBefore.toISOString() },
        {
          label: "Valid until",
          value: (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <ValueDateTime value={ready.facts.notAfter.toISOString()} />
              {tier === "expired" ? (
                <Badge size="sm" tone="danger">
                  Expired
                </Badge>
              ) : tier === "soon" ? (
                <Badge size="sm" tone="warning">
                  Expires in {formatDaysRemaining(daysUntilExpiry(ready.facts))}
                </Badge>
              ) : null}
            </span>
          ),
        },
      ],
    });
  }

  // Same precedence as the request mode above: the insecure origin is the
  // cause, everything else is a symptom. Completing a request parses the
  // pasted certificate and repackages it into PKCS12 — both WebCrypto — so
  // there is nothing here that could succeed.
  const submitDisabledReason = !secure
    ? CERTIFICATES_INSECURE_SUBMIT_REASON
    : errorMessage
      ? "Fix the certificate to continue"
      : !ready
        ? "Paste the signed certificate"
        : undefined;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onSubmit={() => void submitComplete()}
      verb={VERBS.complete}
      resourceType="signing request"
      pending={isCompleting}
      keepOpenOnSubmit
      note="The certificate is stored with its key and can then be selected by a listener."
      error={secure ? undefined : CERTIFICATES_INSECURE_DIALOG_MESSAGE}
      groups={groups}
      submit={{ disabled: !secure || !ready, disabledReason: submitDisabledReason }}
    />
  );
}
