/**
 * Readiness. 200 once the process holds the configuration it needs to serve
 * traffic; 503 naming every missing variable otherwise.
 *
 * Deliberately LOCAL ONLY — it must never call Skyline or any other network
 * service. Skyline connectivity is covered by a separate smoke check, not
 * this endpoint: a Skyline outage during a deployment must not roll back a
 * correctly installed UI, and this endpoint would otherwise turn someone else's
 * incident into ours.
 *
 * Only `SKYLINE_HOST` is checked; `SKYLINE_PROXY_TARGET` is deliberately not.
 * Both proxy mounts are route handlers that resolve the host per request
 * (`src/lib/server/skyline-proxy.ts`), so the target is read at run time. It
 * stays unchecked because it DERIVES from a checked variable: unset, it is
 * `${SKYLINE_HOST}/api/openstack/skyline/api/v1`, which is correct for the
 * standard Apache-fronted skyline. Requiring it would answer 503 on every
 * correct deployment that simply took the default, and cause the deployment
 * tooling to roll back a correctly installed build — the exact harm this
 * endpoint exists to prevent.
 *
 * `SKYLINE_HOST` itself is checked precisely because its default is a
 * development convenience: an artifact deployed to a host without it proxies
 * every OpenStack call to loopback and fails while looking healthy. Checking it
 * here is the difference between "the process has started" and "the operator
 * configured it".
 */
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REQUIRED_ENV_VARS = ["SKYLINE_HOST"] as const;

export function GET() {
  const missing = REQUIRED_ENV_VARS.filter((name) => !process.env[name]);

  if (missing.length > 0) {
    return NextResponse.json(
      {
        status: "not_ready",
        reason: `Missing required configuration: ${missing.join(", ")}`,
      },
      { status: 503 },
    );
  }

  return NextResponse.json({ status: "ready" });
}
