/**
 * GET /api/auth/profile — re-reads the current session, refreshing the
 * token cookie with whatever skyline hands back.
 *
 * See `../_lib/exchange.ts` for why this is not `createSkylineProxy`.
 */
import { exchange } from "../_lib/exchange";

export const GET = (req: Request) => exchange(req, "/profile");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
