"use client";

/**
 * use-secret-payload.ts — the ON-DEMAND read of a Barbican secret's stored
 * material, behind `/key-manager/[id]`'s Payload section.
 *
 * A MUTATION, NOT A QUERY, and that is the whole design of this file. Every
 * other read on this screen is a `useQuery`, which is exactly what key
 * material must not be:
 *
 *   - a query with a key is CACHED — the payload would sit in the TanStack
 *     Query cache, readable by anything holding the client (including the
 *     devtools) long after the operator hid it again;
 *   - a query REFETCHES — on window focus, on remount, on invalidation, so
 *     the material would be re-read from Barbican at moments nobody asked
 *     for it, each one an entry in the network log;
 *   - a query is DECLARATIVE — it fires because the component rendered, and
 *     the one guarantee this feature rests on is that nothing reads the
 *     payload unless a person clicked.
 *
 * `useMutation` has none of those: no key, no cache entry, no refetch, and it
 * runs only when `mutate` is called. `reset()` then drops the material from
 * the hook's own state, which is why Hide is wired to it rather than to a
 * local `revealed` boolean — hiding the value must forget it, not fold it
 * behind a mask that still holds it.
 *
 * EVERY STORED FORMAT IS READABLE, in one of two shapes. A `text/plain`
 * secret is read through `getSecretPayloadText` and shown as itself. Anything
 * else — `application/octet-stream`, `application/pkcs8` — is served by
 * Barbican as DECODED BYTES, which are not a string: read through
 * `res.text()` they mojibake to U+FFFD and a clipboard copy then carries the
 * corruption instead of the key. Those are read through
 * `getSecretPayloadBytes` and rendered as BASE64, which is what this console
 * sent when it stored such a secret in the first place (`secret-create.ts`
 * writes `application/octet-stream` with `payload_content_encoding: base64`),
 * so what the operator reads back round-trips to what they pasted in.
 */

import { useMutation } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import { bytesToBase64 } from "@/lib/base64";
import * as barbican from "@/lib/openstack/barbican";

/** The one stored content type whose material IS text. */
export const TEXT_CONTENT_TYPE = "text/plain";

/** How the revealed material is rendered — its own text, or base64 of the
 *  bytes Barbican served. The section says which, because an operator copying
 *  the value has to know it is an encoding of the material, not the material. */
export type PayloadEncoding = "text" | "base64";

/** What the section renders instead of the value when the read fails. */
export interface SecretPayloadError {
  title: string;
  body: string;
}

/**
 * 403 and 404 are not the generic failure here, and both are reachable on a
 * secret whose METADATA read already succeeded:
 *
 *   - 403 — the payload route is believed to be owner-or-ACL, narrower than
 *     the metadata GET (upstream source; not observed). A read by the secret's
 *     own creator cannot separate "ACL gate, owner passes" from "no gate
 *     here". Handling it as an answer about access rather than an outage
 *     costs nothing if the gate does not exist and misleads badly if it does.
 *   - 404 — no payload stored. A secret created with an empty `POST {}` body
 *     reads ACTIVE with no `content_types` at all and 404s here. The section
 *     normally catches that case from the ABSENT `content_types` before ever
 *     calling, so this branch is the backstop for a secret that lost its
 *     payload between the two reads — or expired, which 404s identically.
 *
 * No verbatim backend fault is appended: the mutation-failure grammar in
 * CONTRIBUTING.md, "Required states" governs writes, and both of these are
 * answers rather than faults — Barbican's own text for them ("Secret payload
 * retrieval issue seen …") adds nothing a reader can act on.
 */
function payloadError(err: unknown): SecretPayloadError {
  const status = err instanceof ApiError ? err.status : 0;
  if (status === 403) {
    return {
      title: "You don’t have access to this payload",
      body: "Reading the stored material needs ownership of the secret, or access granted through its ACL. The secret’s details above are readable either way.",
    };
  }
  if (status === 404) {
    return {
      title: "This secret has no stored payload",
      body: "It was created without material, or it expired since this page loaded. A secret with no payload still reads as active.",
    };
  }
  return {
    title: "Couldn’t load the payload",
    body: "The key manager service did not answer and nothing was changed. Retry, and if it keeps failing check the service status.",
  };
}

export interface UseSecretPayloadResult {
  /** The material, or `null` while hidden — revealing sets it, `hide()` drops it. */
  payload: string | null;
  /** Which shape `payload` is in. Meaningless while it is `null`. */
  encoding: PayloadEncoding;
  isLoading: boolean;
  error: SecretPayloadError | null;
  reveal: () => void;
  /** Forgets the material AND clears any error, returning the section to rest. */
  hide: () => void;
}

export function useSecretPayload(
  id: string,
  /** RAW `content_types.default`. Decides both the shape of the result and the
   *  `Accept` the read sends — Barbican 406s a header the secret does not
   *  list. */
  contentType: string = TEXT_CONTENT_TYPE,
): UseSecretPayloadResult {
  const isText = contentType === TEXT_CONTENT_TYPE;
  const mutation = useMutation({
    mutationFn: () =>
      isText
        ? barbican.getSecretPayloadText(id)
        : barbican.getSecretPayloadBytes(id, contentType).then(bytesToBase64),
    // No `onError` toast. A failure here is section-local and rendered in
    // place — a global toast would announce, across every screen, that
    // someone tried to read key material.
  });

  return {
    payload: mutation.data ?? null,
    encoding: isText ? "text" : "base64",
    isLoading: mutation.isPending,
    error: mutation.isError ? payloadError(mutation.error) : null,
    reveal: () => mutation.mutate(),
    hide: () => mutation.reset(),
  };
}
