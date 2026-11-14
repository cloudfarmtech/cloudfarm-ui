/**
 * @vitest-environment node
 */
/**
 * use-floating-ip-actions.test.ts — unit tests for the release-failure detail
 * behind the Floating IPs mutations. No render, no network — the fan-out +
 * tracked toast are not covered here. Neutron envelope parsing is the canonical
 * parser's and is covered in `errors.test.ts`.
 *
 *  - fipFailedDetail      per-target release failure detail (409 → "in use",
 *      else "failed — <status> <message>").
 *
 * Expectations are transcribed from the documented contracts on each function.
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import { fipFailedDetail } from "./use-floating-ip-actions";

const apiError = (status: number, body?: string, message = "Request failed") =>
  new ApiError(message, status, "unknown", body);

/* ------------------------------- fipFailedDetail -------------------------- */

describe("fipFailedDetail — per-target release failure detail", () => {
  it("maps a 409 to the 'in use' detail", () => {
    expect(fipFailedDetail(apiError(409))).toBe("failed — in use");
  });

  it("includes the status + verbatim Neutron message for other ApiErrors", () => {
    const body = JSON.stringify({ NeutronError: { message: "FIP is reserved." } });
    expect(fipFailedDetail(apiError(404, body))).toBe("failed — 404 FIP is reserved.");
  });

  it("renders just the status when there is no message", () => {
    expect(fipFailedDetail(apiError(500, undefined, ""))).toBe("failed — 500");
  });

  it("maps a non-ApiError to its message", () => {
    expect(fipFailedDetail(new Error("network down"))).toBe("failed — network down");
  });
});
