// @vitest-environment node
/**
 * The contract of the response half of a proxy hop. Both callers
 * (`skyline-proxy.ts`, `app/api/auth/_lib/exchange.ts`) share this
 * contract; this file is the one place it is stated.
 */
import { describe, expect, it } from "vitest";
import { relayResponseHeaders, BODILESS } from "./response-relay";

function upstream(headers: Record<string, string>, cookies: string[] = []): Response {
  const h = new Headers(headers);
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(null, { headers: h });
}

describe("relayResponseHeaders", () => {
  it("relays an ordinary upstream header", () => {
    const out = relayResponseHeaders(upstream({ "x-request-id": "abc" }));
    expect(out.get("x-request-id")).toBe("abc");
  });

  it("drops content-encoding, because fetch already decoded the body", () => {
    // Forwarding it labels decoded bytes as still compressed, and the next real
    // HTTP hop fails to decode them.
    const out = relayResponseHeaders(upstream({ "content-encoding": "gzip" }));
    expect(out.get("content-encoding")).toBeNull();
  });

  it("drops content-length, which is pre-decompression and no longer true", () => {
    const out = relayResponseHeaders(upstream({ "content-length": "42" }));
    expect(out.get("content-length")).toBeNull();
  });

  it.each(["x-subject-token", "x-auth-token", "authorization"])(
    "drops %s — same-origin script reads a header as easily as a body",
    (name) => {
      const out = relayResponseHeaders(upstream({ [name]: "gAAAAAB-secret" }));
      expect(out.get(name)).toBeNull();
    },
  );

  it("drops every field the upstream's own Connection header names", () => {
    const out = relayResponseHeaders(upstream({ connection: "x-test-hop", "x-test-hop": "1" }));
    expect(out.get("x-test-hop")).toBeNull();
  });

  it("emits one set-cookie header per upstream cookie, never comma-joined", () => {
    // Skyline's login answers with both `session` and `time_expired`; collapsing
    // them loses the session cookie and every authenticated read answers 401.
    const out = relayResponseHeaders(
      upstream({}, ["session=jwt; Path=/; HttpOnly", "time_expired=0; Path=/"]),
    );
    expect(out.getSetCookie()).toEqual([
      "session=jwt; Path=/; HttpOnly",
      "time_expired=0; Path=/",
    ]);
  });

  it("neutralizes an upstream that answers in HTML", () => {
    // No OpenStack service and no skyline endpoint answers in HTML, so anything
    // that does is not an API answer and must not execute on this origin.
    const out = relayResponseHeaders(upstream({ "content-type": "text/html" }));
    expect(out.get("x-content-type-options")).toBe("nosniff");
    expect(out.get("content-disposition")).toBe("attachment");
  });

  it("reads the content type from the UNFILTERED upstream headers", () => {
    // An upstream `Connection: content-type` drops it from the relayed set;
    // reading the type back from there would silently disable the disposition.
    const out = relayResponseHeaders(upstream({ connection: "content-type", "content-type": "text/html" }));
    expect(out.get("content-type")).toBeNull();
    expect(out.get("content-disposition")).toBe("attachment");
  });

  it("returns a fresh Headers the caller may add to, leaving the upstream's untouched", () => {
    const source = upstream({ "x-a": "1" });
    const out = relayResponseHeaders(source);
    expect(out).not.toBe(source.headers);
    out.set("cache-control", "no-store");
    expect(out.get("cache-control")).toBe("no-store");
    expect(source.headers.get("cache-control")).toBeNull();
  });
});

describe("BODILESS", () => {
  it.each([204, 205, 304])("%i carries no body, whatever the method", (status) => {
    expect(BODILESS.has(status)).toBe(true);
  });

  it("200 does", () => {
    expect(BODILESS.has(200)).toBe(false);
  });
});
