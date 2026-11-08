/**
 * base64.ts — bytes to base64, in the one implementation that is safe for a
 * payload of any size.
 *
 * It lives apart from `pkcs10.ts`, whose other exports are a DER/CSR builder,
 * so anything else needing it does not have to import a certificate module or
 * write its own copy. `pkcs10.ts` re-exports it.
 */

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  // Chunked so a 2 KB key never blows the argument limit of String.fromCharCode.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
