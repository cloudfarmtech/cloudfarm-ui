/**
 * Liveness. 200 whenever the process can answer at all.
 *
 * It must not depend on anything that can fail independently of the process —
 * a dependency check here would report the UI as dead when the UI is fine, and
 * the deployment tooling would roll back a healthy installation.
 */
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ status: "healthy" });
}
