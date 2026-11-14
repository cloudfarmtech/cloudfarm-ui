/**
 * @vitest-environment node
 */
/**
 * errors.test.ts — Gate 2 unit tests for the ONE canonical OpenStack error-body
 * parser (`parseOpenStackError`) + inline formatter (`formatFault`). PURE, no
 * network.
 *
 * The parser must understand every service's error envelope (Nova/Cinder single-
 * key fault class, Neutron `NeutronError`, Keystone/generic `error`, Octavia
 * `faultstring`, Magnum's Pecan/WSME `errors` array, Trove `msg`), degrade
 * gracefully on HTML/plain bodies (Glance/Swift), and never surface a raw
 * fault-class enum as the user-facing message (docs/UI-CONVENTIONS.md, "Copy,
 * casing and terminology" — `faultClass` is internal only).
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import { parseOpenStackError, formatFault, formatServiceError, serviceErrorMessage } from "./errors";

const apiErr = (status: number, body?: string, message = `Request failed (${status}).`) =>
  new ApiError(message, status, "unknown", body);

/* ------------------------------ Nova / Cinder ----------------------------- */

describe("parseOpenStackError — Nova/Cinder single-key fault class", () => {
  it("extracts a Nova conflictingRequest message + code", () => {
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'x' already exists.", code: 409 } });
    const f = parseOpenStackError(apiErr(409, body));
    expect(f.message).toBe("Key pair 'x' already exists.");
    expect(f.code).toBe(409);
    expect(f.faultClass).toBe("conflictingRequest");
  });

  it("extracts a Cinder badRequest with dependent-volumes 400", () => {
    const body = JSON.stringify({ badRequest: { message: "Snapshot has dependent volumes.", code: 400 } });
    const f = parseOpenStackError(apiErr(400, body));
    expect(f.message).toBe("Snapshot has dependent volumes.");
    expect(f.code).toBe(400);
  });

  it("handles Cinder overLimit", () => {
    const body = JSON.stringify({ overLimit: { message: "VolumeLimitExceeded: quota reached.", code: 413 } });
    expect(parseOpenStackError(apiErr(413, body)).message).toBe("VolumeLimitExceeded: quota reached.");
  });

  it("falls back to the HTTP status when the envelope omits code", () => {
    const body = JSON.stringify({ itemNotFound: { message: "Instance not found." } });
    expect(parseOpenStackError(apiErr(404, body)).code).toBe(404);
  });
});

/* -------------------------------- Neutron --------------------------------- */

describe("parseOpenStackError — Neutron NeutronError", () => {
  it("uses NeutronError.message and exposes the exception type as faultClass", () => {
    const body = JSON.stringify({ NeutronError: { type: "SecurityGroupInUse", message: "Security group in use.", detail: "" } });
    const f = parseOpenStackError(apiErr(409, body));
    expect(f.message).toBe("Security group in use.");
    expect(f.faultClass).toBe("SecurityGroupInUse");
  });

  it("falls back to NeutronError.detail when message is empty", () => {
    const body = JSON.stringify({ NeutronError: { type: "RouterInUse", message: "", detail: "Router has active ports." } });
    expect(parseOpenStackError(apiErr(409, body)).message).toBe("Router has active ports.");
  });
});

/* -------------------------------- Octavia --------------------------------- */

describe("parseOpenStackError — Octavia WSME faultstring", () => {
  it("uses faultstring as the message and faultcode as faultClass", () => {
    const body = JSON.stringify({ faultstring: "Load Balancer is immutable and cannot be updated.", faultcode: "Client", debuginfo: null });
    const f = parseOpenStackError(apiErr(409, body));
    expect(f.message).toBe("Load Balancer is immutable and cannot be updated.");
    expect(f.faultClass).toBe("Client");
    // Octavia carries no numeric code in the body — use the HTTP status.
    expect(f.code).toBe(409);
  });
});

/* ---------------------------- Magnum (Pecan) ------------------------------- */
// Wire samples in the exact shape Magnum returns.

describe("parseOpenStackError — Magnum Pecan/WSME errors array", () => {
  it("prefers `detail` over `title` for an invalid-name 400 (wire sample)", () => {
    const body =
      '{"errors": [{"request_id": "", "code": "client", "status": 400, "title": "Invalid input for field/attribute name", "detail": "Invalid input for field/attribute name. Value: \'Bad_Name!\'. Value should match the pattern ^[a-zA-Z][a-zA-Z0-9_.-]*$", "links": []}]}';
    const f = parseOpenStackError(apiErr(400, body));
    expect(f.message).toBe(
      "Invalid input for field/attribute name. Value: 'Bad_Name!'. Value should match the pattern ^[a-zA-Z][a-zA-Z0-9_.-]*$",
    );
    expect(f.code).toBe(400);
    expect(f.faultClass).toBe("client");
  });

  it("prefers `detail` over `title` for an unknown-flavor 400 (wire sample)", () => {
    const body =
      '{"errors": [{"request_id": "", "code": "client", "status": 400, "title": "Unable to find flavor nonexistent-flavor-xyz", "detail": "Unable to find flavor nonexistent-flavor-xyz.", "links": []}]}';
    const f = parseOpenStackError(apiErr(400, body));
    expect(f.message).toBe("Unable to find flavor nonexistent-flavor-xyz.");
    expect(f.code).toBe(400);
    expect(f.faultClass).toBe("client");
  });

  it("falls back to `title` when `detail` is absent", () => {
    const body = JSON.stringify({ errors: [{ code: "server", status: 503, title: "Service temporarily unavailable" }] });
    const f = parseOpenStackError(apiErr(503, body));
    expect(f.message).toBe("Service temporarily unavailable");
    expect(f.code).toBe(503);
    expect(f.faultClass).toBe("server");
  });

  it("falls through when the first entry is null, not an object", () => {
    const f = parseOpenStackError(apiErr(500, JSON.stringify({ errors: [null] })));
    expect(f).toEqual({ message: "Request failed (500)." });
  });

  it("falls through when the first entry is a bare string", () => {
    const f = parseOpenStackError(apiErr(400, JSON.stringify({ errors: ["text"] })));
    expect(f).toEqual({ message: "Request failed (400)." });
  });

  it("falls back to the HTTP status when the entry omits a numeric `status`", () => {
    const body = JSON.stringify({ errors: [{ code: "client", title: "Bad request" }] });
    expect(parseOpenStackError(apiErr(400, body)).code).toBe(400);
  });
});

/* ---------------------------------- Trove --------------------------------- */

describe("parseOpenStackError — Trove single-key fault (uses message, not msg)", () => {
  it("extracts a Trove badRequest via the generic single-key path", () => {
    const body = JSON.stringify({ badRequest: { code: 400, message: "The volume size must be given." } });
    const f = parseOpenStackError(apiErr(400, body));
    expect(f.message).toBe("The volume size must be given.");
    expect(f.code).toBe(400);
  });
});

/* --------------------------- Keystone / generic --------------------------- */

describe("parseOpenStackError — Keystone/generic error", () => {
  it("extracts Keystone { error: { code, message, title } }", () => {
    const body = JSON.stringify({ error: { code: 401, message: "The request you have made requires authentication.", title: "Unauthorized" } });
    const f = parseOpenStackError(apiErr(401, body));
    expect(f.message).toBe("The request you have made requires authentication.");
    expect(f.code).toBe(401);
  });

  it("extracts a Nova-style generic { error: { message, code } }", () => {
    const body = JSON.stringify({ error: { message: "Unexpected API Error.", code: 500 } });
    expect(parseOpenStackError(apiErr(500, body)).message).toBe("Unexpected API Error.");
  });
});

/* ----------------------- Glance / Swift — non-JSON ------------------------ */

describe("parseOpenStackError — this console's own flat { error } envelope", () => {
  it("reads a top-level string `error` with the HTTP status as its code", () => {
    const f = parseOpenStackError(apiErr(502, JSON.stringify({ error: "Couldn’t reach the cloud backend." })));
    expect(f).toEqual({ message: "Couldn’t reach the cloud backend.", code: 502 });
  });

  it("ignores a blank string `error`", () => {
    expect(parseOpenStackError(apiErr(500, JSON.stringify({ error: "  " }))).message).toBe(
      "Request failed (500).",
    );
  });

  it("still reads the object form `{ error: { message } }`", () => {
    const body = JSON.stringify({ error: { message: "Nested wins.", code: 409 } });
    expect(parseOpenStackError(apiErr(409, body))).toMatchObject({ message: "Nested wins.", code: 409 });
  });
});

describe("parseOpenStackError — Glance flat { message } envelope", () => {
  it("reads a top-level string `message` with the HTTP status as its code", () => {
    expect(parseOpenStackError(apiErr(403, JSON.stringify({ message: "Image is protected." })))).toEqual({
      message: "Image is protected.",
      code: 403,
    });
  });

  it("lets a nested envelope win over a top-level `message`", () => {
    const body = JSON.stringify({ message: "outer", badRequest: { message: "inner", code: 400 } });
    expect(parseOpenStackError(apiErr(400, body)).message).toBe("inner");
  });

  it("ignores a blank or non-string `message`", () => {
    expect(parseOpenStackError(apiErr(500, JSON.stringify({ message: "  " }))).message).toBe("Request failed (500).");
    expect(parseOpenStackError(apiErr(500, JSON.stringify({ message: 42 }))).message).toBe("Request failed (500).");
  });
});

describe("parseOpenStackError — non-JSON bodies degrade gracefully", () => {
  it("strips HTML from a Glance/webob error page", () => {
    const body = "<html><head><title>413</title></head><body><h1>413 Request Entity Too Large</h1></body></html>";
    const f = parseOpenStackError(apiErr(413, body));
    expect(f.message).toBe("413 Request Entity Too Large");
    expect(f.code).toBe(413);
  });

  it("uses a plain-text body verbatim (trimmed)", () => {
    expect(parseOpenStackError(apiErr(403, "  Access denied.  ")).message).toBe("Access denied.");
  });

  // A webob HTML fault escapes every quote in the message, so
  // stripping tags alone left the operator reading `&#x27;image&#x27;`. The
  // product's rule is the VERBATIM backend fault; an entity is not verbatim.
  it("decodes the character references a webob HTML fault escapes its message with", () => {
    const body =
      "<html><head><title>400 Bad Request</title></head><body><h1>400 Bad Request</h1>" +
      "  Provided object does not match schema &#x27;image&#x27;: &#x27;zzz&#x27; is too long" +
      "</body></html>";
    expect(parseOpenStackError(apiErr(400, body)).message).toBe(
      "400 Bad Request Provided object does not match schema 'image': 'zzz' is too long",
    );
  });

  it("decodes named and decimal references too", () => {
    expect(parseOpenStackError(apiErr(400, "a &quot;b&quot; &amp; &#99; &lt;d&gt;")).message).toBe(
      'a "b" & c <d>',
    );
  });

  // `&amp;` is applied last so an ESCAPED reference stays literal text rather
  // than being decoded a second time.
  it("does not double-decode an escaped reference", () => {
    expect(parseOpenStackError(apiErr(400, "literal &amp;#x27; here")).message).toBe(
      "literal &#x27; here",
    );
  });

  // A decoded `<` must never reconstitute a tag: decoding runs AFTER stripping,
  // so the result is inert literal text.
  it("leaves a decoded angle bracket as literal text, not as a tag", () => {
    expect(parseOpenStackError(apiErr(400, "&lt;script&gt;alert(1)&lt;/script&gt;")).message).toBe(
      "<script>alert(1)</script>",
    );
  });

  it("leaves an out-of-range or control-character reference untouched", () => {
    expect(parseOpenStackError(apiErr(400, "x &#0; &#9999999999; y")).message).toBe(
      "x &#0; &#9999999999; y",
    );
  });

  it("caps an absurdly long body so a toast can't explode", () => {
    const long = "x".repeat(1000);
    expect(parseOpenStackError(apiErr(500, long)).message.length).toBeLessThanOrEqual(301);
  });
});

/* --------------------------------- Barbican -------------------------------- */

// Barbican is the ONLY service here with a flat envelope — the human sentence
// sits in a top-level `description`, nothing is nested, and every other branch
// in the parser misses it. Before this was handled, a failed secret delete
// showed "Request failed (404)." instead of Barbican's own words, breaking the
// verbatim-fault half of the mutation-failure rule. Bodies below are in the
// exact shape Barbican returns.

describe("parseOpenStackError — Barbican flat envelope", () => {
  it("extracts the description and numeric code from a 404", () => {
    const body = JSON.stringify({ code: 404, title: "Not Found", description: "Secret not found." });
    const f = parseOpenStackError(apiErr(404, body));
    expect(f.message).toBe("Secret not found.");
    expect(f.code).toBe(404);
    // `title` is the internal fault class — never rendered in user copy.
    expect(f.faultClass).toBe("Not Found");
  });

  it("extracts a 400 from an invalid query string", () => {
    const body = JSON.stringify({
      code: 400,
      title: "Bad Request",
      description: "URI provided invalid query string parameters.",
    });
    expect(parseOpenStackError(apiErr(400, body)).message).toBe(
      "URI provided invalid query string parameters.",
    );
  });

  it("extracts the 500 raised by a deployment whose secret store cannot write", () => {
    const body = JSON.stringify({
      code: 500,
      title: "Internal Server Error",
      description: "Secret creation failure seen - please contact site administrator.",
    });
    expect(parseOpenStackError(apiErr(500, body)).message).toBe(
      "Secret creation failure seen - please contact site administrator.",
    );
  });

  it("falls back to the HTTP status when the body carries no numeric code", () => {
    const body = JSON.stringify({ title: "Not Found", description: "Secret not found." });
    expect(parseOpenStackError(apiErr(404, body)).code).toBe(404);
  });

  it("does NOT hijack the Keystone 401, which is nested and uses `message`", () => {
    // keystonemiddleware answers an unauthenticated Barbican call with a
    // DIFFERENT shape. The nested branch must still win — this is the
    // regression the flat branch's placement (last, before the give-up) buys.
    const body = JSON.stringify({
      error: { code: 401, title: "Unauthorized", message: "The request you have made requires authentication." },
    });
    const f = parseOpenStackError(apiErr(401, body));
    expect(f.message).toBe("The request you have made requires authentication.");
    expect(f.code).toBe(401);
  });

  it("ignores a `description` that is empty or not a string", () => {
    expect(parseOpenStackError(apiErr(500, JSON.stringify({ description: "   " }))).message).toBe(
      "Request failed (500).",
    );
    expect(parseOpenStackError(apiErr(500, JSON.stringify({ description: 42 }))).message).toBe(
      "Request failed (500).",
    );
  });
});

/* --------------------------------- fallback ------------------------------- */

describe("parseOpenStackError — fallback precedence", () => {
  it("uses the ApiError.message (no code) when there is no usable body", () => {
    const f = parseOpenStackError(apiErr(500, undefined));
    expect(f.message).toBe("Request failed (500).");
    // The generic message already encodes failure — do not double up a code suffix.
    expect(f.code).toBeUndefined();
  });

  it("uses the provided fallback when the ApiError has neither body nor message", () => {
    expect(parseOpenStackError(apiErr(409, undefined, ""), "Could not delete.").message).toBe("Could not delete.");
  });

  it("uses a plain Error's message", () => {
    expect(parseOpenStackError(new Error("network down")).message).toBe("network down");
  });

  it("uses the fallback for an unrecognisable throw", () => {
    expect(parseOpenStackError("boom", "Try again.").message).toBe("Try again.");
    expect(parseOpenStackError(undefined).message).toBe("We couldn't complete that request. Please try again.");
  });
});

/* -------------------------------- formatFault ----------------------------- */

describe("formatFault", () => {
  it("appends the HTTP code suffix when present", () => {
    expect(formatFault({ message: "Snapshot has dependent volumes.", code: 400 })).toBe(
      "Snapshot has dependent volumes. (HTTP 400)",
    );
  });

  it("returns the bare message when no code is present", () => {
    expect(formatFault({ message: "Request failed (500)." })).toBe("Request failed (500).");
  });

  // A network failure is an ApiError with status 0 — there is no HTTP code to show.
  it("never prints a code of 0", () => {
    expect(formatFault({ message: "The service is temporarily unavailable.", code: 0 })).toBe(
      "The service is temporarily unavailable.",
    );
  });

  it("does not repeat a status a webob page's text already opens with", () => {
    expect(formatFault({ message: "409 Conflict Image is in use.", code: 409 })).toBe("409 Conflict Image is in use.");
    // Only the same code at the very start counts.
    expect(formatFault({ message: "Quota 409 reached.", code: 409 })).toBe("Quota 409 reached. (HTTP 409)");
    expect(formatFault({ message: "4090 objects", code: 409 })).toBe("4090 objects (HTTP 409)");
  });

  it("does not repeat the code the generic sentence already carries", () => {
    expect(formatFault({ message: "Request failed (409).", code: 409 })).toBe("Request failed (409).");
  });
});

/* ---------------------------- formatServiceError --------------------------- */

describe("formatServiceError", () => {
  it("renders the parsed message with the body's code", () => {
    const body = JSON.stringify({ conflictingRequest: { message: "Key pair 'k' already exists.", code: 409 } });
    expect(formatServiceError(apiErr(409, body))).toBe("Key pair 'k' already exists. (HTTP 409)");
  });

  it("uses the HTTP status when the body carries no code", () => {
    expect(formatServiceError(apiErr(409, "<html><body>Image is in use.</body></html>"))).toBe(
      "Image is in use. (HTTP 409)",
    );
  });

  it("does not double the code on a bodiless ApiError", () => {
    expect(formatServiceError(apiErr(409))).toBe("Request failed (409).");
  });

  it("leaves the code off a network failure", () => {
    const err = new ApiError("The service is temporarily unavailable.", 0, "unavailable");
    expect(formatServiceError(err)).toBe("The service is temporarily unavailable.");
  });

  it("shows the code for a Barbican flat envelope", () => {
    const body = JSON.stringify({ code: 404, title: "Not Found", description: "Secret not found." });
    expect(formatServiceError(apiErr(404, body))).toBe("Secret not found. (HTTP 404)");
  });

  it("passes a plain Error through with no code", () => {
    expect(formatServiceError(new Error("network down"))).toBe("network down");
  });

  it("uses the caller's fallback for a throw carrying nothing usable", () => {
    expect(formatServiceError(apiErr(500, undefined, ""), "Could not delete.")).toBe(
      "Could not delete. (HTTP 500)",
    );
    expect(formatServiceError(undefined, "Could not delete.")).toBe("Could not delete.");
  });
});

describe("serviceErrorMessage", () => {
  it("carries the HTTP status as the code when the body has none", () => {
    expect(serviceErrorMessage(apiErr(500, "plain text fault"))).toEqual({ message: "plain text fault", code: 500 });
  });

  it("gives a non-Error throw the generic sentence, as a toast does", () => {
    expect(serviceErrorMessage("just a string")).toEqual({
      message: "We couldn't complete that request. Please try again.",
    });
  });
});
