/**
 * The running build's identity, as GET /api/version.
 *
 * The values are IMPORTED, not read at runtime: `release/build-info.json` is
 * tracked at an all-null development default, and a release build overwrites it
 * before `next build`, so the identity is baked into the bundle. The route
 * therefore answers without a filesystem read or any network call, which lets a
 * smoke check compare the running process against the release it was built from.
 */
import { NextResponse } from "next/server";
import buildInfo from "../../../../release/build-info.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(buildInfo);
}
