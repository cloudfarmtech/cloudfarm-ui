"use client";

/**
 * ImportCertificateDialog — turn a certificate an operator already has into a
 * Barbican secret, with a PREVIEW before anything is written.
 *
 * A Barbican secret's name is free text and non-unique, and Barbican reports
 * nothing about a payload's contents (`use-import-certificate.ts`'s header).
 * Without a preview, an operator finds out they pasted the wrong certificate
 * only when Octavia rejects it three screens later. Submit stays disarmed
 * until `previewCertificate` succeeds — see `preview` state below.
 *
 * TWO MODES for `role === "server"`: paste PEM (certificate, private key,
 * optional chain — first in the mode control, though NOT the default) or
 * upload a prepared `.p12` bundle (second in the control, and the default —
 * it works whatever else is true). The CLI line an operator needs to build a
 * bundle is shown verbatim and copyable via `CommandBlock`, its output file
 * named from the `Name` field so the file it produces is the one this dialog
 * is about. The empty password (`-passout pass:`) is the ONLY device that
 * states the requirement — a load balancer supplies no password when it
 * reads the bundle, so a password-protected one can never be used, and a
 * prose warning would be a device an operator learns to skip. PKCS1/SEC1
 * private keys convert automatically one layer down (`private-key.ts`); this
 * dialog never asks which encoding the operator has and does not mention it —
 * a conversion nobody has to act on is not worth a line of copy. An ENCRYPTED
 * key cannot be converted and is refused with its own field error, below.
 *
 * `role === "ca"` has exactly one mode: paste PEM. The mode control is ABSENT
 * for it, not disabled — there is no second way in to choose between.
 * That paste takes a certificate authority OR a revocation list: both are the
 * same `text/plain` payload, they are mutually rejecting ASN.1 structures, and
 * `previewCertificate` identifies which by parsing (see
 * `use-import-certificate.ts`'s header).
 *
 * WHO PICKS THE ROLE. A listener or pool field opens this dialog with `role`
 * PINNED — the field knows what it needs, and asking again would be a question
 * with one right answer. The Certificates section opens it with no `role` at
 * all, because a section that lists both kinds cannot know which the operator
 * came to add; it then draws a "What to import" control above everything else,
 * and the mode control stays absent on the authority side.
 *
 * FIELD ERRORS, NEVER A PANEL OR A TOAST — five local failures are caught in
 * the browser and each is attributable to the field that owns it: a
 * password-protected or non-PKCS12 bundle lands on the file, a key that does
 * not match the certificate or that is itself encrypted lands on the key, an
 * unparseable PEM block lands on the block that would not parse.
 * `mapPreviewError` below is the dispatcher; `src/lib/certificates/` throws
 * the error CLASSES and this is a display-layer mapping onto the dialog's own
 * copy.
 *
 * BARBICAN'S OWN failure — anything the write itself rejects — surfaces on
 * the standard tracked toast, verbatim, per `use-import-certificate.ts`'s own
 * header (as `use-create-secret.ts` does), with NO Retry action: the dialog
 * stays open through its own submit and its submit button IS the retry
 * (`keepOpenOnSubmit`). This
 * dialog's `submit()` swallows a rejection from `importCertificate` silently:
 * either the toast already said it, or it is the re-entrant double-click
 * guard, which has nothing to say to begin with. Either way a pasted
 * certificate is never thrown away on failure.
 *
 * THE PREVIEW is a readonly `FormDialog` group: the common name is the
 * group's `subject`, with the certificate entity glyph (`badgeCheck`) beside
 * it — or, once the certificate is EXPIRED, the alert-triangle mark in
 * danger tone instead. Nothing is blocked: an operator mid-rotation has a
 * legitimate reason to import a lapsed certificate, so the tier is a toned
 * `Badge` beside the date and submit stays armed. The name itself stays
 * unrecoloured — only the glyph carries the tone, since it alone stops being
 * a concept mark and starts describing this one certificate's state. It is
 * ABSENT until there is something to show: an empty group claiming to have
 * read a certificate it has not seen would be worse than no group at all.
 *
 * CA COPY OBLIGATION: Octavia's own validation
 * (upstream: octavia/api/v2/controllers/base.py, `load_pem_x509_certificate`; not observed)
 * reads only the FIRST certificate in a pasted CA file — the rest are stored but never used for
 * validation. `previewCertificate`'s `otherCertificateCount` is real, not a constant (see its
 * own header), so the field's hint and the preview's "Additional certificates" row (not
 * "Intermediates", which is only true for the server role) both state this plainly.
 *
 * PRIVATE KEY MATERIAL IS NEVER RENDERED. Only `CertificateFacts` — public,
 * derived facts about the certificate — ever reaches this component; a pasted
 * private key lives in local state only, read by `materialise()` to be
 * re-packaged, and is never echoed back onto the screen. The word
 * "container" never appears; TLS termination is never called HTTPS.
 */

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { KpGlyph, KP_PATH } from "@/components/icons";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { FileField } from "@/components/ui/file-field";
import { CommandBlock } from "@/components/patterns/CommandBlock";
import { FormDialog, type FormDialogGroup } from "@/components/patterns/FormDialog";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import { ISSUER_FIRST_HINT, RENEWAL_WINDOW_DAYS } from "@/components/patterns/CertificatePicker";
import { ValueDateTime } from "@/components/patterns/ValueCell";

import type { CertificateRole } from "@/hooks/use-certificates";
import {
  previewCertificate,
  useImportCertificate,
  type CertificateImportSource,
  type CertificatePreview,
} from "@/hooks/use-import-certificate";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { useWebCryptoAvailable } from "@/hooks/use-web-crypto";
import {
  CERTIFICATES_INSECURE_DIALOG_MESSAGE,
  CERTIFICATES_INSECURE_SUBMIT_REASON,
} from "./certificate-config";
import { SECRET_STRING_MAX, secretNameLengthError } from "./_lib/secret-create";
import {
  daysUntilExpiry,
  expiresWithinDays,
  formatDaysRemaining,
  isExpired,
  Pkcs12PasswordProtectedError,
  PrivateKeyFormatError,
  type CertificateFacts,
} from "@/lib/certificates";
import { VERBS } from "@/lib/notifications";

type Mode = "upload" | "paste";

/** Field-attributed local failures — never a dialog-level panel, never a
 *  toast (see file header). At most one is ever set at a time: the preview
 *  either succeeds or fails on exactly one field. */
interface FieldErrors {
  file?: string;
  cert?: string;
  pkey?: string;
}

type PreviewState =
  | { status: "empty" }
  | { status: "loading" }
  | { status: "ready"; preview: CertificatePreview }
  | { status: "error"; errors: FieldErrors };

const NAME_ID = "cf-cert-import-name";
const FILE_ID = "cf-cert-import-file";
const CMD_ID = "cf-cert-import-cmd";
const ROLE_ID = "cf-cert-import-role";
const MODE_ID = "cf-cert-import-mode";
const CERT_ID = "cf-cert-import-cert";
const KEY_ID = "cf-cert-import-key";
const CHAIN_ID = "cf-cert-import-chain";
const CA_ID = "cf-cert-import-ca";

// Order and default: "Paste PEM" is listed FIRST but
// "Upload bundle" is what the dialog opens on — the two disagree on purpose.
const MODE_OPTIONS = [
  { value: "paste", label: "Paste PEM" },
  { value: "upload", label: "Upload bundle" },
];

/** Shown only when the caller pins no role — see the file header. A server
 *  certificate is what the section exists for, so it leads and it is the
 *  default. */
const ROLE_OPTIONS = [
  { value: "server", label: "Server certificate" },
  { value: "ca", label: "Certificate authority" },
];

/** The five field-error copy strings. Kept as named constants only so the
 *  dispatcher below reads as a table, not a wall of inline literals. */
const MSG_BUNDLE_PASSWORD =
  "This bundle is password-protected. Export it again with an empty password.";
const MSG_NOT_P12 = "This is not a PKCS#12 bundle. Export one, or paste the PEM instead.";
const MSG_KEY_MISMATCH = "This private key does not match the certificate.";
const MSG_KEY_ENCRYPTED =
  "This private key is encrypted. Decrypt it before pasting, or upload a bundle instead.";
const MSG_PEM_PARSE =
  "This PEM block will not parse. Paste the whole certificate, including both delimiter lines.";
/** The authority field takes either shape, so its parse failure names both
 *  rather than sending the operator to check delimiters for the one they were
 *  not pasting. */
const MSG_CA_PEM_PARSE =
  "This PEM block will not parse. Paste the whole certificate or revocation list, including both delimiter lines.";

/**
 * Attribute a caught preview failure to the field that owns it.
 *
 * This dispatches on the error CLASSES `src/lib/certificates/` throws (plus
 * one stable message string for the key/certificate mismatch, which has no
 * dedicated class) and substitutes the dialog's own copy for display. A
 * key-format failure this dialog does not specifically recognise keeps the
 * library's own actionable message rather than inventing copy for it.
 */
function mapPreviewError(err: unknown, ctx: { role: CertificateRole; mode: Mode }): FieldErrors {
  if (err instanceof Pkcs12PasswordProtectedError) {
    return { file: MSG_BUNDLE_PASSWORD };
  }
  if (err instanceof PrivateKeyFormatError) {
    return {
      pkey: /password-protected/i.test(err.message) ? MSG_KEY_ENCRYPTED : err.message,
    };
  }
  if (ctx.role === "server" && ctx.mode === "upload") {
    // Every remaining bundle-mode failure — an unreadable PFX, a bundle
    // holding no certificate, a malformed embedded certificate — is still
    // "this file isn't the PKCS#12 bundle it claims to be."
    return { file: MSG_NOT_P12 };
  }
  if (err instanceof Error && /does not match the certificate/i.test(err.message)) {
    return { pkey: MSG_KEY_MISMATCH };
  }
  // `PemCertificateFormatError` (both roles' pasted certificate) or anything
  // else from a PEM paste — including a raw, unwrapped failure from a
  // corrupt-but-correctly-labelled private key (`PrivateKeyInfo.fromBER`
  // inside `buildPkcs12`), which this dialog does not target specifically and
  // which lands here rather than on the key field.
  //
  // On the authority side the paste may have been either shape and BOTH
  // parses failed (`previewCertificate` re-throws the certificate error), so
  // the copy names both rather than only the one the parser tried first.
  return { cert: ctx.role === "ca" ? MSG_CA_PEM_PARSE : MSG_PEM_PARSE };
}

/** `openssl pkcs12 -export`, verbatim — including the empty `-passout`, which
 *  is the requirement rather than a suggestion (file header). The output file
 *  is named from `Name`, so the file the operator gets back is the one this
 *  dialog is about; the INPUT names stay generic — the operator's own files,
 *  which this product cannot know the names of. */
function bundleFileName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "bundle"}.p12`;
}
function pkcs12Command(name: string): string {
  return (
    "openssl pkcs12 -export -inkey key.pem -in cert.pem -certfile chain.pem" +
    ` -out ${bundleFileName(name)} -passout pass:`
  );
}

/** Which tier this certificate's expiry reads as — the same 30-day window
 *  `CertificatePicker` uses, so the dialog and the picker agree about
 *  one date. */
function expiryTier(facts: CertificateFacts, now = new Date()): "expired" | "soon" | null {
  if (isExpired(facts, now)) return "expired";
  if (expiresWithinDays(facts, RENEWAL_WINDOW_DAYS, now)) return "soon";
  return null;
}

/** One inline placeholder bar while the preview resolves — the group's shape
 *  is already true, only its values are not. */
function PreviewSkeleton({ width }: { width: string }) {
  return (
    <InlineSkeleton
      style={{ display: "inline-block", width, height: "0.75rem", verticalAlign: "middle" }}
    />
  );
}

export interface ImportCertificateDialogProps {
  open: boolean;
  /** Pinned by a listener or pool field, which knows what it needs. OMITTED by
   *  the Certificates section, which does not — the dialog then asks. See the
   *  file header. */
  role?: CertificateRole;
  onClose: () => void;
  /** Fired with Barbican's `secret_ref`, verbatim, on a successful import. */
  onImported: (secretRef: string) => void;
}

export function ImportCertificateDialog(props: ImportCertificateDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <ImportCertificateDialogBody key={resetKey} {...props} />;
}

function ImportCertificateDialogBody({
  open,
  role: pinnedRole,
  onClose,
  onImported,
}: ImportCertificateDialogProps) {
  const { importCertificate, isImporting } = useImportCertificate();

  /** Reading a certificate to preview it, and repackaging a PEM paste into a
   *  PKCS12 bundle, are both WebCrypto. Guarded in the dialog rather than only
   *  at its callers because this one opens from a listener and pool field as
   *  well as from the certificates list (`@/lib/secure-context`). */
  const secure = useWebCryptoAvailable();

  const [mode, setMode] = React.useState<Mode>("upload");
  /** Only ever read when the caller pinned no role. */
  const [chosenRole, setChosenRole] = React.useState<CertificateRole>("server");
  const role = pinnedRole ?? chosenRole;
  const [name, setName] = React.useState("");

  const [pickedFile, setPickedFile] = React.useState<File | null>(null);
  const [fileBytes, setFileBytes] = React.useState<Uint8Array | null>(null);

  const [certificatePem, setCertificatePem] = React.useState("");
  const [privateKeyPem, setPrivateKeyPem] = React.useState("");
  const [chainPem, setChainPem] = React.useState("");

  const [caPem, setCaPem] = React.useState("");

  const [preview, setPreview] = React.useState<PreviewState>({ status: "empty" });

  const ca = role === "ca";

  // The source `previewCertificate`/`importCertificate` both consume, or
  // `null` while the operator hasn't supplied enough to parse yet. A single
  // definition so the preview effect and submit can never disagree about what
  // "ready" means.
  const source = React.useMemo<CertificateImportSource | null>(() => {
    if (ca) {
      return caPem.trim() ? { kind: "ca", pem: caPem } : null;
    }
    if (mode === "upload") {
      return fileBytes ? { kind: "p12", bytes: fileBytes } : null;
    }
    return certificatePem.trim() && privateKeyPem.trim()
      ? { kind: "pem", certificatePem, privateKeyPem, chainPem }
      : null;
  }, [ca, mode, caPem, fileBytes, certificatePem, privateKeyPem, chainPem]);

  // Runs the preview the moment there is enough to parse, and on every
  // subsequent edit — this IS the "refuse to arm submit until parsing
  // succeeds" behaviour, not merely a display of it.
  React.useEffect(() => {
    // WITHOUT WEBCRYPTO THE PREVIEW MUST NOT RUN AT ALL. Every path through
    // `previewCertificate` fails on an insecure origin, and `mapPreviewError`
    // would then attribute that failure to a FIELD — reporting a bundle
    // exported with an empty password as "password-protected" and a complete
    // PEM as one that "will not parse". Both blame the operator for the one
    // thing they did correctly. The dialog-level panel below says what is
    // actually wrong instead; see `@/lib/secure-context`.
    if (!secure) {
      setPreview({ status: "empty" });
      return;
    }
    if (!source) {
      setPreview({ status: "empty" });
      return;
    }
    let cancelled = false;
    setPreview({ status: "loading" });
    previewCertificate(source).then(
      (result) => {
        if (!cancelled) setPreview({ status: "ready", preview: result });
      },
      (err: unknown) => {
        if (!cancelled) setPreview({ status: "error", errors: mapPreviewError(err, { role, mode }) });
      },
    );
    return () => {
      cancelled = true;
    };
    // `source` is a fresh object every render when non-null, so its own
    // derived fields (not the memoized reference) are what should retrigger
    // this — those are exactly the deps `source`'s own `useMemo` already
    // lists, kept in sync deliberately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secure, role, mode, caPem, fileBytes, certificatePem, privateKeyPem, chainPem]);

  // Guards against two file picks in quick succession resolving out of
  // order: without this, an earlier (slower) `arrayBuffer()` read could
  // resolve AFTER a later pick's and overwrite its bytes, leaving the picked
  // file from pick B paired with the bytes from pick A — the dialog would
  // then preview and import the wrong file under the right name. Same
  // `cancelled`-style idiom as the preview effect above, keyed by a
  // monotonic id rather than a boolean since a THIRD pick must still
  // invalidate a still-pending second one.
  const fileReadIdRef = React.useRef(0);
  const handleFile = (file: File | null) => {
    const readId = (fileReadIdRef.current += 1);
    setPickedFile(file);
    setFileBytes(null);
    if (!file) return;
    void file.arrayBuffer().then((buf) => {
      if (fileReadIdRef.current !== readId) return; // superseded by a later pick
      setFileBytes(new Uint8Array(buf));
    });
  };

  const nameError = secretNameLengthError(name);
  const canSubmit = secure && !nameError && preview.status === "ready" && !isImporting;

  const submit = async () => {
    if (!canSubmit || !source || preview.status !== "ready") return;
    try {
      const { secretRef } = await importCertificate(name, source, {
        role,
        preview: preview.preview,
      });
      onImported(secretRef);
      onClose();
    } catch {
      // Either the tracked toast already carried Barbican's verbatim fault
      // (`use-import-certificate.ts`), or this is the same-tick re-entrant
      // guard, which is a UI bug signal with nothing to show an operator. In
      // both cases the dialog just stays open — see the file header.
    }
  };

  const submitDisabledReason = !secure
    ? CERTIFICATES_INSECURE_SUBMIT_REASON
    : nameError
      ? nameError
      : preview.status === "ready"
        ? undefined
        : preview.status === "error"
          ? "Fix the certificate to continue"
          : preview.status === "loading"
            ? "Checking the certificate"
            : "Add a certificate to check it";

  const fieldErrors: FieldErrors = preview.status === "error" ? preview.errors : {};
  const resolving = preview.status === "loading";
  const result = preview.status === "ready" ? preview.preview : null;
  const ready = result?.kind === "certificate" ? result : null;
  const readyCrl = result?.kind === "crl" ? result.crl : null;
  const tier = ready ? expiryTier(ready.facts) : null;
  const expired = tier === "expired";

  const outFile = bundleFileName(name);

  const previewGroup: FormDialogGroup = {
    variant: "readonly",
    title: "Certificate",
    columns: 2,
    hidden: !(ready || resolving),
    icon: expired ? (
      <span style={{ color: "var(--color-danger)" }}>
        <KpGlyph d={KP_PATH.alert} size={16} sw={1.6} />
      </span>
    ) : (
      <KpGlyph d={KP_PATH.badgeCheck} size={16} sw={1.6} />
    ),
    subject: ready ? ready.facts.commonName : <PreviewSkeleton width="9rem" />,
    fields: [
      {
        label: "Subject alternative names",
        span: 2,
        type: ready ? "mono" : "text",
        value: ready
          ? ready.facts.subjectAltNames.length
            ? ready.facts.subjectAltNames.join(", ")
            : undefined
          : <PreviewSkeleton width="60%" />,
      },
      {
        label: "Issuer",
        value: ready ? ready.facts.issuer : <PreviewSkeleton width="70%" />,
      },
      {
        label: "Additional certificates",
        type: ready ? "count" : "text",
        value: ready ? String(ready.otherCertificateCount) : <PreviewSkeleton width="2rem" />,
      },
      {
        label: "Valid from",
        type: ready ? "datetime" : "text",
        value: ready ? ready.facts.notBefore.toISOString() : <PreviewSkeleton width="55%" />,
      },
      {
        label: "Valid until",
        value: ready ? (
          <span className="flex items-center gap-2">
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
        ) : (
          <PreviewSkeleton width="55%" />
        ),
      },
    ],
  };

  /**
   * The revocation-list twin of the group above — a CRL has no common name, no
   * subject alternative names and no validity window, so reusing the
   * certificate group with four blank rows would claim to have read something
   * it did not. Its three facts are exactly the ones `parsePemCrl` returns and
   * the ones `CertificatePicker` already shows for a stored CRL, so the
   * preview and the picker describe one record the same way.
   *
   * No skeleton branch: until the parse resolves, the dialog does not yet know
   * which of the two shapes it has, and the certificate group above holds the
   * loading state for both.
   */
  const crlPreviewGroup: FormDialogGroup = {
    variant: "readonly",
    title: "Revocation list",
    columns: 2,
    hidden: !readyCrl,
    icon: <KpGlyph d={KP_PATH.badgeCheck} size={16} sw={1.6} />,
    subject: readyCrl ? readyCrl.issuer : "",
    fields: [
      {
        label: "This update",
        type: "datetime",
        value: readyCrl ? readyCrl.thisUpdate.toISOString() : undefined,
      },
      {
        label: "Next update",
        type: readyCrl?.nextUpdate ? "datetime" : "text",
        // A CRL that declares no next issue date is a real, valid CRL — the
        // row falls back to the shared em-dash rather than inventing one.
        value: readyCrl?.nextUpdate ? readyCrl.nextUpdate.toISOString() : undefined,
      },
    ],
  };

  const materialGroup: FormDialogGroup =
    role === "server" && mode === "upload"
      ? {
          fields: [
            {
              id: FILE_ID,
              label: "Bundle",
              required: true,
              error: fieldErrors.file,
              hint: fieldErrors.file
                ? undefined
                : "A bundle is a single file that carries the certificate, its private key and any intermediates together. It must be in PKCS#12 format (.p12).",
              control: (
                <FileField
                  id={FILE_ID}
                  accept=".p12"
                  file={pickedFile}
                  disabled={isImporting}
                  invalid={!!fieldErrors.file}
                  onChange={handleFile}
                />
              ),
            },
            {
              id: CMD_ID,
              label: "Generate bundle",
              hint: `Packages your certificate, key and chain files into ${outFile}, named from Name above. It does not create a key or a certificate.`,
              control: <CommandBlock value={pkcs12Command(name)} />,
            },
          ],
        }
      : ca
        ? {
            fields: [
              {
                id: CA_ID,
                label: "Certificate or revocation list",
                required: true,
                error: fieldErrors.cert,
                hint: fieldErrors.cert
                  ? undefined
                  : "PEM, and no private key. A revocation list is accepted here too. If the paste holds several certificates, the first one is the authority, and the rest are stored but not used to validate.",
                control: (
                  <Textarea
                    id={CA_ID}
                    rows={9}
                    mono
                    spellCheck={false}
                    value={caPem}
                    placeholder="-----BEGIN CERTIFICATE-----"
                    disabled={isImporting}
                    onChange={(e) => setCaPem(e.target.value)}
                  />
                ),
              },
            ],
          }
        : {
            fields: [
              {
                id: CERT_ID,
                label: "Certificate",
                required: true,
                error: fieldErrors.cert,
                control: (
                  <Textarea
                    id={CERT_ID}
                    rows={6}
                    mono
                    spellCheck={false}
                    value={certificatePem}
                    placeholder="-----BEGIN CERTIFICATE-----"
                    disabled={isImporting}
                    onChange={(e) => setCertificatePem(e.target.value)}
                  />
                ),
              },
              {
                id: KEY_ID,
                label: "Private key",
                required: true,
                error: fieldErrors.pkey,
                control: (
                  <Textarea
                    id={KEY_ID}
                    rows={6}
                    mono
                    spellCheck={false}
                    value={privateKeyPem}
                    placeholder="-----BEGIN PRIVATE KEY-----"
                    disabled={isImporting}
                    onChange={(e) => setPrivateKeyPem(e.target.value)}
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
                    value={chainPem}
                    placeholder="-----BEGIN CERTIFICATE-----"
                    disabled={isImporting}
                    onChange={(e) => setChainPem(e.target.value)}
                  />
                ),
              },
            ],
          };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onSubmit={() => void submit()}
      verb={VERBS.import}
      resourceType="certificate"
      pending={isImporting}
      // The write can fail on Barbican's side (the toast) or the operator can
      // still be fixing a preview error — either way, closing would throw
      // away a paste (see file header).
      keepOpenOnSubmit
      // THE ONE EXCEPTION to "field errors, never a panel" (file header). The
      // five local failures are attributable to a field because they are
      // properties of what the operator supplied. This one is not: it is a
      // property of the page's origin, true of every field at once and fixable
      // in none of them. A panel is the honest place for it.
      error={secure ? undefined : CERTIFICATES_INSECURE_DIALOG_MESSAGE}
      groups={[
        {
          // Absent whenever the caller already knows — see the file header.
          hidden: pinnedRole != null,
          fields: [
            {
              id: ROLE_ID,
              label: "What to import",
              control: (
                <SegmentedControl
                  id={ROLE_ID}
                  aria-label="What to import"
                  value={role}
                  options={ROLE_OPTIONS}
                  disabled={isImporting}
                  onChange={(v) => setChosenRole(v as CertificateRole)}
                />
              ),
            },
          ],
        },
        {
          hidden: ca,
          fields: [
            {
              id: MODE_ID,
              label: "Certificate source",
              control: (
                <SegmentedControl
                  aria-label="Certificate source"
                  value={mode}
                  options={MODE_OPTIONS}
                  disabled={isImporting}
                  onChange={(v) => setMode(v as Mode)}
                />
              ),
            },
          ],
        },
        {
          fields: [
            {
              id: NAME_ID,
              label: "Name",
              hint: `Optional, ${SECRET_STRING_MAX} characters or fewer. Stored under the common name if you leave this empty.`,
              error: nameError,
              control: (
                <Input
                  id={NAME_ID}
                  value={name}
                  autoComplete="off"
                  placeholder="e.g. shop-prod"
                  disabled={isImporting}
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
          ],
        },
        materialGroup,
        previewGroup,
        crlPreviewGroup,
      ]}
      submit={{ disabled: !canSubmit, disabledReason: submitDisabledReason }}
    />
  );
}
