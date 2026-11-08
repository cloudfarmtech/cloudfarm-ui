/**
 * @vitest-environment node
 */
/**
 * use-port-actions.test.ts — unit tests for the Ports DELETE data-layer's PURE
 * helper `failedDetail`: a thrown Neutron error → the per-target failure detail.
 *
 * Ports have NO delete pre-flight; a bound port (router / compute / dhcp /
 * octavia) 409s and its message must surface VERBATIM (CONTRIBUTING.md,
 * "Required states"). So `failedDetail` prefers Neutron's own
 * `NeutronError.message`, falling back to a status line only when the body
 * carries none.
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import { failedDetail } from "./use-port-actions";

function neutronBody(message: string): string {
  return JSON.stringify({ NeutronError: { type: "PortInUse", message } });
}

describe("failedDetail", () => {
  it("surfaces Neutron's 409 message VERBATIM from the error body", () => {
    const err = new ApiError("Request failed (409).", 409, "unknown", neutronBody(
      "Unable to complete operation on port b1c2 for network a1b2, port is still in use.",
    ));
    expect(failedDetail(err)).toBe(
      "Unable to complete operation on port b1c2 for network a1b2, port is still in use.",
    );
  });

  it("uses NeutronError.detail when message is absent", () => {
    const body = JSON.stringify({ NeutronError: { detail: "device_owner is not empty" } });
    const err = new ApiError("Request failed (409).", 409, "unknown", body);
    expect(failedDetail(err)).toBe("device_owner is not empty");
  });

  it("falls back to the generic ApiError message when the body has no NeutronError", () => {
    const err = new ApiError("Request failed (409).", 409);
    expect(failedDetail(err)).toBe("Request failed (409).");
  });

  it("returns a status line when an ApiError carries neither body nor message", () => {
    const err = new ApiError("", 500);
    expect(failedDetail(err)).toBe("Request failed (500).");
  });

  it("uses the message of a plain Error", () => {
    expect(failedDetail(new Error("network down"))).toBe("network down");
  });

  it("falls back to a generic detail for a non-Error throw", () => {
    expect(failedDetail("boom")).toBe("The port could not be deleted.");
  });
});
