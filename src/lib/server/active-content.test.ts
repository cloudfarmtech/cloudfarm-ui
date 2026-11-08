/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { neutralizeActiveContent, ACTIVE_TYPES } from "./active-content";

function headersWith(contentType?: string): Headers {
  const h = new Headers();
  if (contentType !== undefined) h.set("content-type", contentType);
  return h;
}

describe("neutralizeActiveContent", () => {
  it("always sets nosniff", () => {
    const h = headersWith("application/json");
    neutralizeActiveContent(h);
    expect(h.get("x-content-type-options")).toBe("nosniff");
  });

  it("leaves an ordinary API response alone", () => {
    const h = headersWith("application/json");
    neutralizeActiveContent(h);
    expect(h.get("content-type")).toBe("application/json");
    expect(h.get("content-disposition")).toBeNull();
  });

  it("makes HTML download instead of rendering, without touching its type", () => {
    const h = headersWith("text/html; charset=utf-8");
    neutralizeActiveContent(h);
    // The type is REPORTED unchanged — s3/client.ts shows it to the operator.
    expect(h.get("content-type")).toBe("text/html; charset=utf-8");
    // `attachment` is what stops a browser rendering it as a document.
    expect(h.get("content-disposition")).toBe("attachment");
  });

  it("neutralises SVG, which carries script", () => {
    const h = headersWith("image/svg+xml");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe("attachment");
    expect(h.get("content-type")).toBe("image/svg+xml");
  });

  it("matches the media type regardless of parameters or case", () => {
    const h = headersWith("TEXT/HTML ;charset=UTF-8");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe("attachment");
  });

  it("marks XML as an attachment but leaves S3 listing parseable", () => {
    // No exemption is needed: s3/client.ts parses with a HARDCODED
    // `parseFromString(text, "application/xml")` and never reads this header,
    // and `attachment` is irrelevant to a `fetch()` call.
    const h = headersWith("application/xml");
    neutralizeActiveContent(h);
    expect(h.get("content-type")).toBe("application/xml");
    expect(h.get("content-disposition")).toBe("attachment");
    expect(h.get("x-content-type-options")).toBe("nosniff");
  });

  it("does nothing to a response with no content type", () => {
    const h = headersWith(undefined);
    neutralizeActiveContent(h);
    expect(h.get("content-type")).toBeNull();
    expect(h.get("content-disposition")).toBeNull();
    expect(h.get("x-content-type-options")).toBe("nosniff");
  });

  it("covers the whole XML family, not just a curated list: application/atom+xml", () => {
    // Verify that ACTIVE_TYPES is exported and covers named types.
    expect(ACTIVE_TYPES.has("text/html")).toBe(true);
    const h = headersWith("application/atom+xml");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe("attachment");
  });

  it("leaves non-active types alone: application/json", () => {
    const h = headersWith("application/json");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBeNull();
  });

  /**
   * A browser does not read the whole `Content-Type` value as one media type. Per
   * the Fetch spec's "extract a MIME type", it splits the header on COMMAS and
   * takes the last parseable member — so `application/json, text/html` is
   * `text/html` to the thing that renders it. Two reachable shapes produce that
   * value: one stored header containing a comma (the same attacker-controlled
   * channel as a `+xml` subtype — `s3/client.ts` forwards an optional
   * `contentType` verbatim and `use-s3-uploads.ts` passes the browser's
   * `file.type`), and two `Content-Type` headers from the upstream, which
   * `Headers.get()` joins with `", "`. Splitting on `;` alone would report both
   * as inactive, so the object would render as HTML on this origin with no
   * `Content-Disposition` at all.
   */
  it("treats a comma-joined type as active when any member is active", () => {
    const h = headersWith("application/json, text/html");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe("attachment");
    expect(h.get("content-type")).toBe("application/json, text/html");
  });

  it("matches a comma-joined type with no space, and per-member parameters", () => {
    const h = headersWith("text/plain,text/html; charset=utf-8");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe("attachment");
  });

  /** The comma rule must not make every multi-member value active. */
  it("leaves a comma-joined value alone when no member is active", () => {
    const h = headersWith("application/json, text/plain");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBeNull();
    expect(h.get("x-content-type-options")).toBe("nosniff");
  });

  it("rewrites inline disposition to attachment, preserving filename", () => {
    const h = headersWith("text/html");
    h.set("content-disposition", 'inline; filename="report.html"');
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe('attachment; filename="report.html"');
  });

  it("handles disposition with no semicolon", () => {
    const h = headersWith("text/html");
    h.set("content-disposition", "inline");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe("attachment");
  });

  it("handles disposition with spaces around semicolon", () => {
    const h = headersWith("text/html");
    h.set("content-disposition", "inline ; filename=\"report.html\"");
    neutralizeActiveContent(h);
    // `Headers` trims only the leading and trailing whitespace of a value, so
    // `inline ; filename=…` arrives at the rewrite verbatim and the output is
    // fully determined: the type token is replaced and the slice starts at the
    // `;`, which drops the space that preceded it.
    expect(h.get("content-disposition")).toBe('attachment; filename="report.html"');
  });

  it("leaves already-correct attachment disposition equivalent", () => {
    const h = headersWith("text/html");
    h.set("content-disposition", 'attachment; filename="report.html"');
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe('attachment; filename="report.html"');
  });

  it("does not touch disposition on non-active types", () => {
    const h = headersWith("application/json");
    h.set("content-disposition", "inline; filename=\"data.json\"");
    neutralizeActiveContent(h);
    expect(h.get("content-disposition")).toBe("inline; filename=\"data.json\"");
  });
});
