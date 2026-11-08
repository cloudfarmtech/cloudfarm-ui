/**
 * POST /api/auth/switch_project/{id} — re-scopes the session to another
 * project and returns a fresh token, moved into the cookie by `exchange`.
 *
 * Next.js 16: `params` is a Promise (breaking change from Next 15) — the id
 * must be awaited before it can be used to build the upstream path.
 */
import { exchange } from "../../_lib/exchange";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return exchange(req, `/switch_project/${encodeURIComponent(id)}`);
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
