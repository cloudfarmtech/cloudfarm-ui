"use client";

/**
 * use-s3-context.ts — everything an S3 call needs, or the reason it cannot be
 * made.
 *
 * The S3 lane authenticates with an EC2 access key, which the console
 * deliberately does NOT create: the operator issues an Access/Secret pair
 * themselves under EC2 Credentials in Settings. So this hook only ever READS —
 * when no key exists, the answer is `blocked`, and the surface directs the
 * operator rather than offering to provision anything.
 *
 * The secret is held in memory for the session and never persisted. A Keystone
 * token expires; an EC2 secret is long-lived and independently valid, so
 * storing it would be strictly worse than storing the token.
 */

import { useQuery } from "@tanstack/react-query";

import { useScope } from "@/hooks/use-overview";
import { useEc2Credentials } from "@/hooks/use-ec2-credentials";
import { resolveS3Origin, type S3Context } from "@/lib/openstack/s3/client";
import { qk, STALE } from "@/lib/query-keys";

export type S3Readiness =
  /** Still working out whether the lane is usable. */
  | "pending"
  /** No EC2 key exists — the operator has to issue one. NOT an error. */
  | "blocked"
  /** The key exists but the gateway could not be located. */
  | "unavailable"
  | "ready";

export interface UseS3ContextResult {
  /** Present only when `readiness === "ready"`. */
  context: S3Context | null;
  readiness: S3Readiness;
}

/** How often a failed S3-origin read is re-read while the lane is open. */
export const S3_ORIGIN_RETRY_MS = STALE.short;

/** Re-read only a failed origin; a resolved one (even `null`) never polls.
 *  Pure and exported for unit tests. */
export function s3OriginRefetch(q: { state: { status: string } }): number | false {
  return q.state.status === "error" ? S3_ORIGIN_RETRY_MS : false;
}

/**
 * Resolve the S3 context for the current project and region.
 *
 * `blocked` is kept distinct from `unavailable` on purpose. A missing key is a
 * precondition the OPERATOR controls and can satisfy in Settings; a missing
 * gateway is the deployment's problem and no action of theirs will fix it.
 * Collapsing them would send someone to Settings to solve something Settings
 * cannot touch.
 */
export function useS3Context(): UseS3ContextResult {
  const { region } = useScope();
  const { credentials, isLoading: credentialsLoading } = useEc2Credentials();

  // The catalog lookup is a property of the deployment, not of the user, so it
  // is cached per region and never goes stale. It shares the entry of
  // `useObjectStoreEndpoint` — `resolveS3Origin` IS `getObjectStoreEndpoint` —
  // and sits outside `qk.buckets.all`, so a bucket or object mutation's
  // invalidation does not re-read the catalog. A resolved answer — `null`
  // included — is kept for good; a FAILED read is not: it is re-read on the
  // next mount (an errored entry has no data, so it is stale) and every
  // `S3_ORIGIN_RETRY_MS` while the lane stays open, so a transient catalog
  // fault does not leave the lane unavailable until a reload.
  const originQuery = useQuery({
    queryKey: qk.objectStoreEndpoint(region),
    queryFn: () => resolveS3Origin(region),
    enabled: region != null && credentials.length > 0,
    staleTime: Infinity,
    retryOnMount: true,
    refetchInterval: s3OriginRefetch,
  });

  if (credentialsLoading) return { context: null, readiness: "pending" };

  // Deliberately the FIRST credential rather than a chosen one: they are
  // interchangeable for signing, and asking the operator to pick between keys
  // they did not know they had would be a decision with no meaning.
  const credential = credentials[0];
  if (!credential) return { context: null, readiness: "blocked" };

  if (originQuery.isPending) return { context: null, readiness: "pending" };
  if (!originQuery.data || region == null) {
    return { context: null, readiness: "unavailable" };
  }

  return {
    context: {
      origin: originQuery.data,
      region,
      credentials: { accessKey: credential.access, secretKey: credential.secret },
    },
    readiness: "ready",
  };
}
