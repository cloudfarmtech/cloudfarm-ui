/**
 * @vitest-environment node
 */
/**
 * neutron-errors.test.ts — Gate 2 unit tests for Neutron's error-envelope parsing
 * (PURE, no network):
 *  - `neutronMessageFromBody`  pull NeutronError.message (→ detail) from raw body
 *  - `neutronErrorMessage`     user-facing message for a thrown error, or null
 *
 * Contracts: a 409 SecurityGroupInUse / 400 invalid-combo message is surfaced
 * verbatim; an unexpected body shape degrades gracefully (null / caller default).
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import { neutronMessageFromBody, neutronErrorMessage } from "./neutron-errors";

const envelope = (over: Record<string, unknown>) => JSON.stringify({ NeutronError: over });

/* ----------------------------- neutronMessageFromBody --------------------- */

describe("neutronMessageFromBody", () => {
  it("extracts the NeutronError.message", () => {
    expect(neutronMessageFromBody(envelope({ type: "SecurityGroupInUse", message: "Security Group d1e9 in use." })))
      .toBe("Security Group d1e9 in use.");
  });

  it("falls back to NeutronError.detail when message is absent", () => {
    expect(neutronMessageFromBody(envelope({ detail: "Cannot remove default security group." })))
      .toBe("Cannot remove default security group.");
  });

  it("trims the surfaced message", () => {
    expect(neutronMessageFromBody(envelope({ message: "  Invalid combination.  " }))).toBe("Invalid combination.");
  });

  it("returns null for an empty / undefined body", () => {
    expect(neutronMessageFromBody(undefined)).toBeNull();
    expect(neutronMessageFromBody("")).toBeNull();
  });

  it("returns null for non-JSON or an unexpected shape (graceful)", () => {
    expect(neutronMessageFromBody("<html>502 Bad Gateway</html>")).toBeNull();
    expect(neutronMessageFromBody(JSON.stringify({ error: "nope" }))).toBeNull();
    expect(neutronMessageFromBody(envelope({ message: "   " }))).toBeNull();
  });
});

/* ------------------------------ neutronErrorMessage ----------------------- */

describe("neutronErrorMessage", () => {
  it("surfaces a 409 SecurityGroupInUse message verbatim", () => {
    const err = new ApiError("Request failed (409).", 409, "unknown", envelope({ type: "SecurityGroupInUse", message: "Security group in use." }));
    expect(neutronErrorMessage(err)).toBe("Security group in use.");
  });

  it("surfaces a 400 invalid-combination message verbatim", () => {
    const err = new ApiError("Request failed (400).", 400, "unknown", envelope({ message: "Cannot create rule: protocol icmp does not support ports." }));
    expect(neutronErrorMessage(err)).toBe("Cannot create rule: protocol icmp does not support ports.");
  });

  it("falls back to the ApiError.message when the body has no usable message", () => {
    expect(neutronErrorMessage(new ApiError("Request failed (500).", 500, "unavailable"))).toBe("Request failed (500).");
  });

  it("returns null for an ApiError with neither a usable body nor a message", () => {
    expect(neutronErrorMessage(new ApiError("", 409, "unknown"))).toBeNull();
  });

  it("uses a plain Error's message", () => {
    expect(neutronErrorMessage(new Error("network down"))).toBe("network down");
  });

  it("returns null for an unrecognisable throw (caller keeps its default)", () => {
    expect(neutronErrorMessage("boom")).toBeNull();
    expect(neutronErrorMessage(undefined)).toBeNull();
  });
});
