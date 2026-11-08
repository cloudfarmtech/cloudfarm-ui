/**
 * pending.ts — what a PENDING SIGNING REQUEST is, in ONE place.
 *
 * A signing request that has not come back yet is not a secret: it is a
 * `generic` Barbican container holding a `private_key` reference and a
 * `certificate_request` reference, written by `use-certificate-csr.ts`. Its two
 * member secrets are ordinary secrets in `GET /v1/secrets` — they are part of
 * the pending record, never records of their own.
 *
 * Barbican has no usable home for an unfinished signing request other than a
 * `generic` container. A Barbican without certificate-order support answers
 * `POST /v1/orders` with `type: "certificate"` with a 400 ("'certificate' is
 * not one of ['key', 'asymmetric']"). A `certificate`-type container requires a
 * `certificate` reference at create time, so a private key plus a request and
 * no certificate yet is refused there. A `generic` container checks no
 * reference names (upstream: barbican/common/validators.py,
 * `ContainerValidator`; upstream source; not observed; see also
 * `createContainer` in src/lib/openstack/barbican.ts).
 *
 * THREE surfaces have to agree about what a pending record is: the
 * Certificates list reads containers and hides the members, the picker must
 * not offer the private key as a selectable certificate authority, and delete
 * must address the container, not the secrets collection. The predicate and
 * the member set live here so the list and the picker cannot drift apart.
 *
 * `BarbicanContainer` is imported TYPE-ONLY, so `@/lib/certificates` — a pure
 * parsing/crypto layer — still pulls in no transport code.
 */

import type { BarbicanContainer } from "@/lib/openstack/barbican";

/** The two reference names the CSR flow writes. Both must be present. */
export const PRIVATE_KEY_REF_NAME = "private_key";
export const CERTIFICATE_REQUEST_REF_NAME = "certificate_request";

/**
 * A container this product created for a signing request.
 *
 * BOTH names must be present, and the type must be `generic` — an unrelated
 * `generic` container an operator built some other way never matches, and is
 * never touched by anything keyed on this.
 */
export function isCsrContainer(c: BarbicanContainer): boolean {
  if (c.type !== "generic") return false;
  const names = new Set(c.secret_refs.map((r) => r.name));
  return names.has(PRIVATE_KEY_REF_NAME) && names.has(CERTIFICATE_REQUEST_REF_NAME);
}

/**
 * Every secret id owned by a CSR container in `containers` — the private key
 * and the certificate request of every pending record.
 *
 * A member is represented ONCE, by its container's own row, and never again
 * as a row or an option of its own: it is not a certificate, and the private
 * key must never be offered as one.
 *
 * `parseSecretId` is injected rather than imported so this module stays free
 * of transport; both callers pass `secretId` from `barbican.ts`.
 */
export function csrMemberSecretIds(
  containers: BarbicanContainer[],
  parseSecretId: (ref: string) => string,
): Set<string> {
  const ids = new Set<string>();
  for (const c of containers) {
    if (!isCsrContainer(c)) continue;
    for (const ref of c.secret_refs) {
      const id = parseSecretId(ref.secret_ref);
      if (id) ids.add(id);
    }
  }
  return ids;
}
