"use client";

/**
 * use-object-links.ts — download and share, both of which are one presigned URL.
 *
 * This is the whole reason the S3 lane exists on this screen. A presigned GET
 * carries its own authorisation in the query string, so:
 *
 *   - **Download is an ordinary link.** No `X-Auth-Token` header to smuggle
 *     into a navigation, no `fetch(...).blob()` holding a multi-gigabyte object
 *     in browser memory, and no size ceiling. A bare GET with no
 *     authorisation header returns the object.
 *   - **Share works for someone who is not signed in**, which is what makes it
 *     a share at all.
 *
 * Both are signed for the GATEWAY ORIGIN, never for our `/api/s3` proxy: a
 * download opens as a top-level navigation (not a CORS request, so it needs no
 * proxy) and a share link is opened by someone outside our network who cannot
 * reach the proxy at all.
 */

import * as React from "react";

import { useS3Context } from "@/hooks/use-s3-context";
import { presignGetUrl, MAX_PRESIGN_EXPIRY_SECONDS } from "@/lib/openstack/s3/sigv4";

/**
 * How long a download link lives.
 *
 * Short on purpose: it is consumed immediately by the browser that asked for
 * it, so a long window would only widen the time a copied URL keeps working.
 */
const DOWNLOAD_EXPIRY_SECONDS = 300;

/**
 * The expiries offered for a share link.
 *
 * The list stops at 7 days because that is the gateway's hard ceiling —
 * 604801 seconds is refused outright.
 * Offering more would mint a request the store rejects and hand the operator a
 * link that never worked. The list ending where it does IS the statement; a
 * sentence explaining an absence nobody can see would be a footnote about the
 * API rather than about their choice.
 */
export const SHARE_EXPIRIES = [
  { value: "900", label: "15 minutes" },
  { value: "3600", label: "1 hour" },
  { value: "10800", label: "3 hours" },
  { value: "43200", label: "12 hours" },
  { value: "86400", label: "24 hours" },
  { value: String(MAX_PRESIGN_EXPIRY_SECONDS), label: "7 days" },
] as const;

export const SHARE_EXPIRY_DEFAULT = "86400";

export interface UseObjectLinksResult {
  /** False when no EC2 key exists or the gateway could not be located. */
  ready: boolean;
  /** Open the object in the browser's own downloader. */
  download: (bucket: string, key: string) => Promise<void>;
  /** Mint a time-limited link anyone can open. */
  share: (bucket: string, key: string, expiresIn: number) => Promise<string>;
}

/** The last path segment — what the file should be called once saved. */
export function fileNameOf(key: string): string {
  return key.split("/").filter(Boolean).pop() ?? key;
}

export function useObjectLinks(): UseObjectLinksResult {
  const { context, readiness } = useS3Context();

  const download = React.useCallback(
    async (bucket: string, key: string) => {
      if (!context) throw new Error("Object storage access isn’t set up yet.");

      const url = await presignGetUrl({
        origin: context.origin,
        bucket,
        key,
        expiresIn: DOWNLOAD_EXPIRY_SECONDS,
        credentials: context.credentials,
        // The filename has to ride in the SIGNED query: browsers ignore the
        // HTML `download` attribute for cross-origin URLs, so without this the
        // file would be saved under the key's last segment whatever that is,
        // and a non-ASCII name would not survive at all.
        downloadFilename: fileNameOf(key),
      });

      // A top-level navigation, not an anchor click with `download`: the
      // gateway's Content-Disposition is what makes the browser save it, and
      // this keeps the bytes entirely out of the page.
      window.location.assign(url);
    },
    [context],
  );

  const share = React.useCallback(
    async (bucket: string, key: string, expiresIn: number) => {
      if (!context) throw new Error("Object storage access isn’t set up yet.");

      return presignGetUrl({
        origin: context.origin,
        bucket,
        key,
        expiresIn,
        credentials: context.credentials,
        downloadFilename: fileNameOf(key),
      });
    },
    [context],
  );

  return { ready: readiness === "ready", download, share };
}
