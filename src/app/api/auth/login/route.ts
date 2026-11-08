/**
 * POST /api/auth/login — exchanges credentials for a scoped session.
 *
 * Thin on purpose: cross-site rejection, header hygiene, JSON rewriting and
 * cookie minting all live in `../_lib/exchange.ts` so the four auth routes
 * share exactly one implementation of "strip the token before it leaves".
 */
import { exchange } from "../_lib/exchange";

export const POST = (req: Request) => exchange(req, "/login");

/** Node, not Edge: the handler buffers a JSON body and sets cookies. */
export const runtime = "nodejs";

/** Auth; nothing here is cacheable. */
export const dynamic = "force-dynamic";
