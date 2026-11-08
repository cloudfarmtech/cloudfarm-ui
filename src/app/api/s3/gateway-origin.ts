/**
 * gateway-origin.ts — where the object store actually lives, asked of Keystone
 * rather than configured by hand.
 *
 * This exists so there is no `RGW_S3_ORIGIN` to keep in step with anything. The
 * browser derives the host it SIGNS from the Keystone catalog; if the proxy
 * derived its destination from an environment variable instead, the two could
 * drift, and the symptom would be `SignatureDoesNotMatch` on every call with
 * nothing in the UI to explain it. Reading both from the same source removes
 * the failure rather than documenting it.
 *
 * **Why the origin is resolved SERVER-side and never taken from the request.**
 * Letting the browser name the upstream would turn this route into an open
 * proxy: anything able to call it could make our server fetch an arbitrary URL,
 * including hosts reachable only from inside the network. The origin therefore
 * comes from Keystone, which the caller cannot influence beyond choosing a
 * region — and that region is matched against the catalog rather than
 * interpolated into a path.
 */

import "server-only";

const SKYLINE_HOST = process.env.SKYLINE_HOST ?? "http://localhost:9999";

/**
 * A region name we are willing to put in a URL.
 *
 * The region arrives from the browser, and it is used to address the Keystone
 * proxy path. Without this it would be a path-traversal parameter: a region of
 * `../../something` would address a different service entirely.
 */
const SAFE_REGION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

interface CatalogService {
  type: string;
  endpoints?: Array<{ interface?: string; region_id?: string; region?: string; url?: string }>;
}

/**
 * Resolved origins, keyed by region.
 *
 * The service catalog is a property of the DEPLOYMENT, not of the user — every
 * caller in a region resolves the same origin — so one lookup can serve
 * everybody. Cached for the process lifetime with a short TTL, which is the
 * difference between one Keystone call and one per object listed.
 */
const cache = new Map<string, { origin: string; expiresAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000;

/** Test seam. Never called in product code. */
export function __clearGatewayOriginCache(): void {
  cache.clear();
}

export class GatewayOriginError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "GatewayOriginError";
    this.status = status;
  }
}

/**
 * Pull the S3 origin for a region out of the Keystone catalog.
 *
 * RGW serves Swift under `rgw_swift_url_prefix` (default `swift`) and S3 at the
 * root — Ceph documents that the two cannot share a root — so a catalog URL of
 * `https://host:8080/swift/v1/AUTH_<id>` places S3 at `https://host:8080`
 * (https://docs.ceph.com/en/latest/radosgw/config-ref/).
 *
 * That reasoning is also the guard: if the path is not under `/swift/`, the
 * gateway does not use the default prefix, the origin is not known to be an
 * S3 root, and guessing would proxy bytes somewhere unintended. It fails
 * instead — the same refusal `getObjectStoreEndpoint()` already makes on the
 * browser side, kept identical on purpose so the two cannot disagree.
 */
export async function resolveGatewayOrigin(region: string, token: string): Promise<string> {
  if (!SAFE_REGION.test(region)) {
    throw new GatewayOriginError("Unknown region.", 400);
  }

  const cached = cache.get(region);
  if (cached && cached.expiresAt > Date.now()) return cached.origin;

  let res: Response;
  try {
    res = await fetch(
      `${SKYLINE_HOST}/api/openstack/${encodeURIComponent(region)}/keystone/v3/auth/catalog`,
      { headers: { "X-Auth-Token": token } },
    );
  } catch {
    throw new GatewayOriginError("The object store is temporarily unavailable.", 503);
  }

  if (!res.ok) {
    // 401 here is the caller's Keystone token, and it is theirs to fix — pass
    // the status through rather than flattening it into a generic failure.
    throw new GatewayOriginError("Couldn’t look up the object store.", res.status);
  }

  let catalog: CatalogService[] | undefined;
  try {
    ({ catalog } = (await res.json()) as { catalog?: CatalogService[] });
  } catch {
    throw new GatewayOriginError("Couldn’t look up the object store.", 502);
  }

  const endpoint = catalog
    ?.find((s) => s.type === "object-store")
    ?.endpoints?.find(
      (e) => e.interface === "public" && (e.region_id === region || e.region === region),
    );

  if (!endpoint?.url) {
    throw new GatewayOriginError("This region has no object store.", 404);
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint.url);
  } catch {
    throw new GatewayOriginError("This region has no usable object store.", 502);
  }

  if (!parsed.pathname.startsWith("/swift/")) {
    throw new GatewayOriginError("This region has no usable object store.", 502);
  }

  cache.set(region, { origin: parsed.origin, expiresAt: Date.now() + CACHE_TTL_MS });
  return parsed.origin;
}
