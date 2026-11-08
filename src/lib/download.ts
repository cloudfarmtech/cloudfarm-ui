"use client";

/**
 * download.ts — save generated text as a file from the browser.
 *
 * The console generates two credentials the operator must keep: a key pair's
 * private key and a cluster's kubeconfig. Both are produced client-side and
 * neither has a URL to link to, so both go out as an object-URL anchor click.
 * One home for that so a second surface never re-derives the revoke timing.
 */

/** Fired only for a document-less/blob-less environment; callers decide. */
export function saveTextFile(text: string, fileName: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Revoked late: Safari aborts an in-flight save if the URL dies immediately.
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
