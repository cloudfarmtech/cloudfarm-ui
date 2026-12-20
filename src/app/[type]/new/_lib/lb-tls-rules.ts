/**
 * lb-tls-rules.ts — the TLS half of the Load Balancer form's gating. PURE.
 *
 * Every rule here is transcribed from Octavia's own
 * `api/v2/controllers/listener.py::_validate_create_listener` (upstream source;
 * not observed). The point is not to be stricter than the backend — it is to say
 * in the form what the backend would say in a 400, at the field that caused it.
 *
 * Certificate validation itself belongs to Octavia and is SYNCHRONOUS: a ref
 * that cannot be fetched or parsed fails the request and surfaces verbatim in
 * the dialog. Nothing here tries to predict that.
 *
 * Shared by the create wizard and by ListenerDialog / PoolDialog, so the two
 * can never drift into disagreeing about what a valid TLS listener is.
 */

import { cipherListError, maxLengthError } from "@/lib/validation/field-rules";
import type { ClientAuthentication, LbProvider, TlsVersion } from "@/lib/openstack/octavia";

/** Octavia's `tls_ciphers` column is `StringType(max_length=2048)`. */
const CIPHERS_MAX = 2048;

/**
 * The hint under every Cipher list field: the same two constraints
 * `cipherErrors` enforces (colon-separated shape, `CIPHERS_MAX` length), then
 * what a blank field means. The length is interpolated, never typed.
 */
export const CIPHER_LIST_HINT = `Colon-separated cipher names, ${CIPHERS_MAX} characters or fewer. Blank uses the deployment’s default suite.`;

/**
 * The listener and the pool apply the identical pair of cipher rules, so they
 * are composed once here rather than written out twice — the second copy is
 * where the two would drift.
 *
 * Length is Octavia's own column width and is enforced by the service. Shape
 * is `VALID_CIPHER_RE`, checked here because Octavia may accept a malformed
 * list and silently apply the default suite instead. Length is reported first
 * so an over-long malformed string says one thing, not two.
 */
function cipherErrors(tlsCiphers: string): string | undefined {
  return (
    maxLengthError(tlsCiphers, CIPHERS_MAX, "Cipher list") ??
    cipherListError(tlsCiphers, "Cipher list")
  );
}

export type TlsFieldKey =
  | "tlsCertificate"
  | "tlsClientCa"
  | "tlsCrl"
  | "tlsCiphers"
  | "tlsVersions"
  | "tlsAlpn"
  | "poolTlsCrl"
  | "poolTlsCiphers"
  | "poolTlsVersions"
  | "poolTlsAlpn";

export type TlsFieldErrors = Partial<Record<TlsFieldKey, string>>;

export interface ListenerTlsInput {
  protocol: string;
  provider: LbProvider;
  defaultCertificateRef: string;
  sniCertificateRefs: string[];
  clientAuthentication: ClientAuthentication;
  clientCaRef: string;
  crlRef: string;
  tlsCiphers: string;
  tlsVersions: TlsVersion[];
  alpnProtocols: string[];
}

export interface PoolTlsInput {
  enabled: boolean;
  caRef: string;
  crlRef: string;
  tlsCiphers: string;
  tlsVersions: TlsVersion[];
  alpnProtocols: string[];
}

/** OVN's `_check_for_supported_protocols` accepts TCP, UDP and SCTP only. */
export function tlsOffloadAvailable(provider: LbProvider): boolean {
  return provider !== "ovn";
}

/** `HTTPS` passes traffic through; only `TERMINATED_HTTPS` decrypts. */
export function listenerTerminatesTls(protocol: string): boolean {
  return protocol === "TERMINATED_HTTPS";
}

export function listenerTlsErrors(input: ListenerTlsInput): TlsFieldErrors {
  const errors: TlsFieldErrors = {};
  if (!listenerTerminatesTls(input.protocol)) return errors;

  const hasDefault = input.defaultCertificateRef.trim().length > 0;
  const hasSni = input.sniCertificateRefs.some((r) => r.trim().length > 0);
  const hasCa = input.clientCaRef.trim().length > 0;

  // "An SNI or default certificate container reference must be provided for
  // TERMINATED_HTTPS protocol listeners." — said at the field the operator
  // is most likely to have missed.
  if (!hasDefault && !hasSni) {
    errors.tlsCertificate = "Select a certificate, or add one under SNI";
  }

  if (input.clientAuthentication !== "NONE" && !hasCa) {
    errors.tlsClientCa = "Client authentication needs a certificate authority";
  }
  if (input.crlRef.trim() && !hasCa) {
    errors.tlsCrl = "A revocation list needs a certificate authority";
  }
  // Octavia also refuses a client CA with no server certificate at all; that
  // case is already reported on tlsCertificate, so it is not repeated here.

  // `common/validate.py::check_tls_version_list` 400s on an EMPTY
  // list but accepts `None` (absent, meaning "use the default") — so this
  // rule fires only once the operator has touched the field down to nothing,
  // never simply because no override was chosen.
  if (input.tlsVersions.length === 0) {
    errors.tlsVersions = "Select at least one TLS version";
  }
  // Exactly parallel: `common/validate.py::check_alpn_protocols` 400s on an
  // EMPTY list and returns for `None`, with the same "either specify at least
  // one … or remove this parameter" wording. `listener.py` calls it inside the
  // same `_can_tls_offload` block that guards the version check.
  if (input.alpnProtocols.length === 0) {
    errors.tlsAlpn = "Select at least one ALPN protocol";
  }
  const ciphers = cipherErrors(input.tlsCiphers);
  if (ciphers) errors.tlsCiphers = ciphers;
  return errors;
}

export function poolTlsErrors(input: PoolTlsInput): TlsFieldErrors {
  const errors: TlsFieldErrors = {};
  if (!input.enabled) return errors;

  // A pool may encrypt to its members without presenting a client certificate
  // and without pinning a CA — Octavia requires neither. Only the CRL has a
  // prerequisite.
  if (input.crlRef.trim() && !input.caRef.trim()) {
    errors.poolTlsCrl = "A revocation list needs a certificate authority";
  }
  // `pool.py` runs the same `check_tls_version_list` under `tls_enabled` that
  // the listener runs — an empty list 400s here too.
  if (input.tlsVersions.length === 0) {
    errors.poolTlsVersions = "Select at least one TLS version";
  }
  // `pool.py` calls `check_alpn_protocols` (`validate.py`) under the same
  // `tls_enabled` guard as the version check — an empty pool ALPN list is a 400
  // exactly as the listener's is.
  if (input.alpnProtocols.length === 0) {
    errors.poolTlsAlpn = "Select at least one ALPN protocol";
  }
  const ciphers = cipherErrors(input.tlsCiphers);
  if (ciphers) errors.poolTlsCiphers = ciphers;
  return errors;
}
