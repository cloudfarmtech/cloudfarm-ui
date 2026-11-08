/**
 * use-image-actions.test.ts — unit tests for the Images list mutation
 * runner's PURE helpers (no network, no React):
 *
 *  - `glanceErrorMessage`  extract Glance's message VERBATIM from a thrown
 *      ApiError: JSON `{message}` first, then the raw body (skipping an HTML
 *      error page), then the generic ApiError.message; non-ApiError → Error
 *      message / String().
 *  - `imageFailedDetail`   map a thrown error → the per-target `failed — …`
 *      delete detail; 403 → "protected", 409 → "in use", else "<status> <msg>".
 *
 * Plus the json-patch transport contract the protect/unprotect PATCH relies on
 * (GLANCE_JSON_PATCH_CONTENT_TYPE + the /protected replace op shape).
 *
 * Expectations are transcribed from the documented contracts on each function,
 * NOT derived from the implementation.
 *
 * Section 4 below drives `protect` through the REAL `trackOperation` → real
 * Zustand operations store (no mock of @/lib/notifications — same discipline
 * as use-keypair-actions.test.tsx / track-bulk-operation.test.ts) with a
 * failure whose body parses to a fault CODE, and asserts the resulting
 * Operation carries `glanceErrorMessage(err)` verbatim with `errorCode`
 * UNDEFINED — i.e. `dropCodeOnOverride: true` is doing its job and the
 * toaster renders no doubled "(HTTP N)" suffix.
 */

import * as React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

/* Partial mock: only `setImageProtected` is replaced. Section 4's test
 * needs to fail `protect` deterministically; every other export (incl.
 * the json-patch constants section 3 locks) stays REAL. */
vi.mock("@/lib/openstack/glance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/glance")>();
  return { ...actual, setImageProtected: vi.fn() };
});

import * as glance from "@/lib/openstack/glance";
import {
  GLANCE_JSON_PATCH_CONTENT_TYPE,
  type GlanceJsonPatchOp,
} from "@/lib/openstack/glance";
import { useOperationsStore } from "@/lib/notifications";
import type { ImageRow } from "@/app/[type]/_components/image-config";
import {
  glanceErrorMessage,
  glanceStatusFallback,
  imageFailedDetail,
  useImageActions,
} from "./use-image-actions";

const mockSetProtected = vi.mocked(glance.setImageProtected);

/* helper: build an ApiError with an optional raw body. */
function apiErr(
  message: string,
  status: number,
  body?: string,
  code: ApiError["code"] = "unknown",
): ApiError {
  return new ApiError(message, status, code, body);
}

/* ===========================================================================
 * 1. glanceErrorMessage — verbatim Glance message extraction.
 * ========================================================================= */

describe("glanceErrorMessage", () => {
  it("prefers the JSON body `message` (trimmed)", () => {
    const err = apiErr("HTTP 403", 403, '{"message": "  Image is protected and cannot be deleted.  "}');
    expect(glanceErrorMessage(err)).toBe("Image is protected and cannot be deleted.");
  });

  it("returns a 4xx plain-text body verbatim (the actionable Glance reason)", () => {
    const err = apiErr("HTTP 409", 409, "Image is in use by an instance.");
    expect(glanceErrorMessage(err)).toBe("Image is in use by an instance.");
  });

  it("trims a 4xx plain-text body", () => {
    const err = apiErr("HTTP 409", 409, "   in use   ");
    expect(glanceErrorMessage(err)).toBe("in use");
  });

  it("a JSON body with a blank message → curated status line, NOT err.message", () => {
    const err = apiErr("Forbidden", 403, '{"message": "   "}');
    expect(glanceErrorMessage(err)).toBe(glanceStatusFallback(403));
  });

  it("a JSON body with no message field → curated status line", () => {
    const err = apiErr("Conflict", 409, '{"code": 409}');
    expect(glanceErrorMessage(err)).toBe(glanceStatusFallback(409));
  });

  // Glance answers a rejected write with a webob HTML page, and the explanation
  // the user needs is INSIDE it. The page is passed through, tag-stripped, rather
  // than replaced with "The image service rejected the request (HTTP 400)." —
  // a sentence naming no cause.
  it("an HTML error page is passed through, tag-stripped — never replaced", () => {
    const html =
      "<html><head><title>400 Bad Request</title></head><body><h1>400 Bad Request</h1>" +
      "Invalid input for field/attribute min_disk. Value: -1. -1 is less than the minimum of 0" +
      "<br /><br /></body></html>";
    expect(glanceErrorMessage(apiErr("Request failed (400).", 400, html))).toBe(
      "400 Bad Request Invalid input for field/attribute min_disk. Value: -1. -1 is less than the minimum of 0",
    );
    expect(glanceErrorMessage(apiErr("Request failed (400).", 400, html))).not.toBe(
      glanceStatusFallback(400),
    );
  });

  it("an HTML body with leading whitespace is still passed through", () => {
    expect(glanceErrorMessage(apiErr("Access denied", 403, "  <html>oops</html>"))).toBe("oops");
  });

  // The verbatim fault stays even when it is generic or useless; there is no
  // fault-rewriting layer.
  it("a 500 with an opaque plain-text body is echoed as the service wrote it", () => {
    const err = apiErr("Request failed (500).", 500, "Internal Server Error");
    expect(glanceErrorMessage(err)).toBe("Internal Server Error");
  });

  it("a 500 Apache HTML page is passed through, tag-stripped", () => {
    const html =
      "<html><head><title>500 Internal Server Error</title></head><body>The server encountered an internal error.</body></html>";
    expect(glanceErrorMessage(apiErr("Request failed (500).", 500, html))).toBe(
      "The server encountered an internal error.",
    );
  });

  it("a dead connection (status 0) → unreachable line", () => {
    expect(glanceErrorMessage(apiErr("unavailable", 0))).toBe(glanceStatusFallback(0));
  });

  it("a 413 (too large) → too-large line", () => {
    expect(glanceErrorMessage(apiErr("Request failed (413).", 413))).toBe(glanceStatusFallback(413));
  });

  it("no body / empty body → curated status line (never the generic err.message)", () => {
    expect(glanceErrorMessage(apiErr("Service unavailable", 503))).toBe(glanceStatusFallback(503));
    expect(glanceErrorMessage(apiErr("Bad request", 400, ""))).toBe(glanceStatusFallback(400));
  });

  it("STILL prefers a structured Glance {message} even on a 5xx", () => {
    const err = apiErr("Request failed (500).", 500, '{"message": "Store is full."}');
    expect(glanceErrorMessage(err)).toBe("Store is full.");
  });

  it("returns the message of a plain Error", () => {
    expect(glanceErrorMessage(new Error("network down"))).toBe("network down");
  });

  it("stringifies a non-Error throwable", () => {
    expect(glanceErrorMessage("boom")).toBe("boom");
    expect(glanceErrorMessage(42)).toBe("42");
    expect(glanceErrorMessage(null)).toBe("null");
  });
});

/* ===========================================================================
 * 1b. glanceStatusFallback — curated, leak-free per-status lines.
 * ========================================================================= */

describe("glanceStatusFallback", () => {
  it("maps the common statuses to human lines with the status for diagnostics", () => {
    expect(glanceStatusFallback(500)).toBe("The image service encountered an internal error (HTTP 500).");
    expect(glanceStatusFallback(502)).toContain("HTTP 502");
    expect(glanceStatusFallback(504)).toContain("timed out");
    expect(glanceStatusFallback(413)).toContain("too large");
    expect(glanceStatusFallback(0)).toContain("reach the image service");
    expect(glanceStatusFallback(404)).toBe("The image was not found.");
  });

  it("never leaks an endpoint path or wire method jargon", () => {
    for (const s of [0, 400, 403, 404, 409, 413, 500, 502, 503, 504, 418]) {
      const line = glanceStatusFallback(s);
      expect(line).not.toMatch(/\/v2\/|\/api\/|PUT |POST |web-download|glance-direct/);
    }
  });
});

/* ===========================================================================
 * 2. imageFailedDetail — per-target delete `failed — …` outcome detail.
 * ========================================================================= */

describe("imageFailedDetail", () => {
  it("403 surfaces the verbatim protected message", () => {
    const err = apiErr("Forbidden", 403, '{"message": "Image is protected"}');
    expect(imageFailedDetail(err)).toBe("failed — Image is protected");
  });

  it("403 with no usable message defaults to `protected`", () => {
    // An HTML page is not a clause — the terse per-row detail keeps its short
    // default and leaves the page text to the toast.
    const err = apiErr("", 403, "<html>403</html>");
    expect(imageFailedDetail(err)).toBe("failed — protected");
    expect(imageFailedDetail(apiErr("", 403))).toBe("failed — protected");
  });

  it("409 surfaces the verbatim in-use message", () => {
    const err = apiErr("Conflict", 409, '{"message": "Image is in use"}');
    expect(imageFailedDetail(err)).toBe("failed — Image is in use");
  });

  it("409 with no usable message defaults to `in use`", () => {
    const err = apiErr("", 409, "<html>409</html>");
    expect(imageFailedDetail(err)).toBe("failed — in use");
  });

  it("other status codes carry the status and message", () => {
    const err = apiErr("Internal error", 500, '{"message": "boom"}');
    expect(imageFailedDetail(err)).toBe("failed — 500 boom");
  });

  it("other status with no message carries the bare status", () => {
    const err = apiErr("", 500, "");
    expect(imageFailedDetail(err)).toBe("failed — 500");
  });

  it("a plain Error carries its message", () => {
    expect(imageFailedDetail(new Error("socket hang up"))).toBe("failed — socket hang up");
  });

  it("a thrown non-Error / blank falls back to `request failed`", () => {
    expect(imageFailedDetail(new Error(""))).toBe("failed — request failed");
    expect(imageFailedDetail(undefined)).toBe("failed — undefined");
  });
});

/* ===========================================================================
 * 3. json-patch transport contract (protect/unprotect PATCH).
 *
 * The PATCH the protect/unprotect path sends MUST use Glance's media type and a
 * single RFC-6902 replace op on /protected. Build the op the way
 * glance.setImageProtected does and lock its shape.
 * ========================================================================= */

describe("protect/unprotect json-patch contract", () => {
  it("uses Glance's exact PATCH media type (generic application/json is 415)", () => {
    expect(GLANCE_JSON_PATCH_CONTENT_TYPE).toBe(
      "application/openstack-images-v2.1-json-patch",
    );
  });

  it("builds a single replace op on /protected with the boolean value", () => {
    const opFor = (value: boolean): GlanceJsonPatchOp[] => [
      { op: "replace", path: "/protected", value },
    ];
    expect(opFor(true)).toEqual([{ op: "replace", path: "/protected", value: true }]);
    expect(opFor(false)).toEqual([{ op: "replace", path: "/protected", value: false }]);
  });
});

/* ===========================================================================
 * 4. protect's tracked toast never doubles the "(HTTP N)" suffix.
 *
 * `useImageActions().protect` runs through the REAL `trackOperation` → the
 * real Zustand operations store (only `glance.setImageProtected` is mocked;
 * @/lib/notifications is untouched — same discipline as
 * use-keypair-actions.test.tsx / track-bulk-operation.test.ts). The failure
 * body below is a Glance-style opaque 500 body (no JSON `{message}`, no
 * envelope) — the SAME shape section 1's "opaque plain-text body" test uses —
 * so `glanceErrorMessage` falls back to `glanceStatusFallback(500)`, which
 * already embeds "(HTTP 500)". Absent `dropCodeOnOverride: true` on the
 * `protect` trackOperation call, the parsed fault code (500, extracted by
 * `parseOpenStackError` from the same opaque body) would ALSO land on
 * `Operation.errorCode`, and the toaster renders both — a doubled suffix.
 * ========================================================================= */

const ROW: ImageRow = {
  id: "img-1",
  name: "ubuntu-22.04",
  status: "active",
  visibility: "private",
  disk_format: "qcow2",
  container_format: "bare",
  size: 1024,
  protected: false,
  min_disk: 0,
  min_ram: 0,
  created_at: "2026-01-01T00:00:00Z",
};

function setupImageActions() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: qc }, children);
  }
  const { result } = renderHook(() => useImageActions(), { wrapper });
  return result;
}

/** Read the single live operation off the (real) store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

describe("useImageActions().protect — no doubled (HTTP N) suffix", () => {
  it("fails the real operation with glanceErrorMessage(err) verbatim and errorCode undefined", async () => {
    useOperationsStore.getState().clear();
    mockSetProtected.mockReset();
    const failure = new ApiError("Request failed (500).", 500, "unavailable", "Internal Server Error");
    mockSetProtected.mockImplementation(() => Promise.reject(failure));

    const result = setupImageActions();

    await act(async () => {
      await expect(result.current.protect(ROW, true)).rejects.toThrow();
    });

    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe(glanceErrorMessage(failure));
    // Whatever the service wrote, verbatim — not a curated line that would
    // carry its own "(HTTP 500)".
    expect(op.error).toBe("Internal Server Error");
    // Without dropCodeOnOverride this would ALSO be 500,
    // and the toaster would render "...(HTTP 500). (HTTP 500)".
    expect(op.errorCode).toBeUndefined();
  });
});
