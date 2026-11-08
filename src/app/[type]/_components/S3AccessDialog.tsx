"use client";

/**
 * S3AccessDialog — read-only, and scoped to ONE bucket. It creates nothing.
 *
 * Ceph RGW serves S3 and Swift from the same gateway: Swift under
 * `rgw_swift_url_prefix` (default `swift`), S3 at the root. So the ORIGIN of
 * the Swift catalog URL is the S3 endpoint — an unauthenticated GET to that
 * origin answers with an S3 `ListAllMyBucketsResult`.
 * `getObjectStoreEndpoint()` refuses to derive one
 * when the catalog path is not under `/swift/`, because then the two APIs are
 * not laid out that way and the origin would be a guess.
 */

import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";
import { VERBS } from "@/lib/notifications";
import type { BucketRow } from "@/hooks/use-buckets";

interface S3AccessDialogProps {
  /** The bucket this dialog is about, or null for the project-level view.
   *
   *  A null bucket does not mean "closed" — see `open`. The empty state has no
   *  row to scope to, so it opens this dialog with no subject. Every other
   *  entry point passes a bucket and names it. */
  bucket: BucketRow | null;
  /** Whether the dialog is open.
   *
   *  Separate from `bucket` on purpose: opening on `bucket != null` would make
   *  "closed" and "open with no subject" the same state and leave the
   *  bucket-less view unreachable. */
  open: boolean;
  onClose: () => void;
  /** Derived origin, or null when it could not be derived safely. */
  endpoint: string | null;
  isLoading: boolean;
  isError: boolean;
  /** Region, for the `--region`-shaped row. */
  region: string | null;
  /** Deep-link to the EC2/S3 credential surface. The dialog creates no
   *  credential itself; it points at the surface that does. */
  onOpenSettings: () => void;
}

/**
 * The bucket's own S3 URL, VIRTUAL-HOSTED–style — the bucket becomes a
 * subdomain of the endpoint host (`https://<bucket>.<host>:<port>`), not the
 * path-style alternative.
 *
 * KNOWN LIMIT: a gateway without wildcard DNS cannot resolve this URL until
 * `rgw_dns_name`, a wildcard record and a matching certificate are in place.
 * The example COMMAND beside it is unaffected: `--endpoint-url` +
 * `s3://<bucket>` is addressing-agnostic, so the dialog still hands the
 * operator something that runs.
 */
function bucketUrl(endpoint: string, name: string): string {
  return `https://${name}.${endpoint.replace(/^https?:\/\//, "")}`;
}

export function S3AccessDialog({
  bucket,
  open,
  onClose,
  endpoint,
  isLoading,
  isError,
  region,
  onOpenSettings,
}: S3AccessDialogProps) {
  const rows: ViewDialogRow[] =
    endpoint && bucket
      ? [
          {
            label: "Endpoint",
            value: endpoint,
            type: "mono",
            copyable: true,
            copyLabel: "Copy endpoint",
          },
          {
            label: "Bucket URL",
            value: bucketUrl(endpoint, bucket.name),
            type: "mono",
            copyable: true,
            copyLabel: "Copy bucket URL",
          },
          ...(region
            ? [{ label: "Region", value: region, type: "mono" as const }]
            : []),
          { label: "Addressing", value: "Virtual-hosted–style" },
        ]
      : [];

  // Three distinct absences, and they are not the same thing: still loading,
  // the catalog read failed, or the catalog resolved but no S3 root could be
  // derived from it. Only the last is a permanent state.
  const note = isLoading
    ? "Looking up the endpoint…"
    : isError
      ? "The endpoint couldn’t be looked up. Retry in a moment."
      : !endpoint
        ? "No S3 endpoint is published for this region. Ask your operator for the address."
        : "Create an access key under Settings to authenticate.";

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.view}
      // NOT "buckets": the dialog is about S3 access TO a bucket, and
      // resourceType="buckets" would generate the misleading title
      // "View Bucket". The bucket itself is the `subject`.
      resourceType="s3-access"
      subject={bucket?.name}
      rows={rows}
      commands={
        endpoint && bucket
          ? [
              {
                label: "List this bucket",
                value: `aws s3 ls s3://${bucket.name} --endpoint-url ${endpoint}`,
                copyLabel: "Copy command",
              },
            ]
          : undefined
      }
      secondary={{ label: "S3 Access Keys", onClick: onOpenSettings }}
      note={note}
      noteTone={endpoint || isLoading ? "info" : "unavailable"}
    />
  );
}
