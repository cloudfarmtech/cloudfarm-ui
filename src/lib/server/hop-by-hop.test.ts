/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { buildDropSet, HOP_BY_HOP_FIXED, CLIENT_SUPPLIED_IDENTITY } from "./hop-by-hop";

describe("buildDropSet", () => {
  /**
   * The eight names are spelled out on purpose. A loop over `HOP_BY_HOP_FIXED`
   * checking `drop.has(name)` cannot fail: `drop` is seeded from that same set,
   * so an emptied set runs zero assertions and a deleted entry stops being
   * checked.
   *
   * Set equality catches a removal and an addition, and the addition half is the
   * one that matters most here: `content-encoding` is dropped on the skyline
   * proxy's response leg (`fetch` decodes the body) and deliberately forwarded
   * on the S3 proxy's (`node:http` decodes nothing), so it must never be
   * promoted into this shared fixed list. The asymmetry is only safe while this
   * list is exactly these eight.
   */
  it("pins the fixed hop-by-hop list to exactly the RFC 9110 7.6.1 names", () => {
    const fixed = [
      "connection",
      "keep-alive",
      "proxy-authenticate",
      "proxy-authorization",
      "te",
      "trailer",
      "transfer-encoding",
      "upgrade",
    ];
    expect([...HOP_BY_HOP_FIXED].sort()).toEqual([...fixed].sort());

    // And every one of them reaches the drop set of a request that says nothing.
    const drop = buildDropSet(new Headers());
    for (const name of fixed) expect(drop.has(name)).toBe(true);
  });

  it("drops the field names the Connection header enumerates (RFC 9110 7.6.1)", () => {
    const drop = buildDropSet(new Headers({ connection: "x-test-hop" }));
    expect(drop.has("x-test-hop")).toBe(true);
  });

  it("handles a comma-separated Connection list with stray whitespace", () => {
    const drop = buildDropSet(new Headers({ connection: "keep-alive,  X-One , x-two" }));
    expect(drop.has("x-one")).toBe(true);
    expect(drop.has("x-two")).toBe(true);
  });

  it("ignores the `close` token, which names no field", () => {
    const drop = buildDropSet(new Headers({ connection: "close" }));
    expect(drop.has("close")).toBe(false);
  });

  it("accepts node:http's header bag as well as Headers", () => {
    const drop = buildDropSet({ connection: "x-test-hop", "content-type": "text/plain" });
    expect(drop.has("x-test-hop")).toBe(true);
  });

  /**
   * `node:http` hands a repeated header as an array, not a comma-joined string.
   * Connection is not repeated in practice, but the header bag's shape does not
   * know that, so `connectionValue` must still cope with it. The S3 proxy is the
   * `node:http` consumer of this module.
   */
  it("handles a Connection header node:http delivered as an array", () => {
    const drop = buildDropSet({ connection: ["keep-alive", "x-one"] });
    expect(drop.has("x-one")).toBe(true);
  });

  it("folds in the caller's extra names", () => {
    const drop = buildDropSet(new Headers(), ["x-cf-region"]);
    expect(drop.has("x-cf-region")).toBe(true);
  });

  it("trims the caller's extra names, symmetric with the Connection path", () => {
    const drop = buildDropSet(new Headers(), [" x-cf-region "]);
    expect(drop.has("x-cf-region")).toBe(true);
  });

  /**
   * Spelled out and pinned by equality, for the same reason as the fixed list
   * above: a membership loop cannot see a name that was never added.
   */
  it("pins the forwarded-identity headers a client must not supply", () => {
    expect([...CLIENT_SUPPLIED_IDENTITY].sort()).toEqual(
      [
        "forwarded",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-port",
        "x-forwarded-proto",
        "x-real-ip",
        "x-auth-token",
      ].sort(),
    );
  });
});
