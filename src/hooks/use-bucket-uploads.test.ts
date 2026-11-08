/**
 * @vitest-environment node
 */
/**
 * use-bucket-uploads.test.ts — the pure naming logic behind an upload.
 *
 * The runner itself (XHR, store choreography) is exercised through the e2e
 * journey; what is pinned here is the naming, because it is silently wrong
 * rather than loudly broken: a name that escapes the destination prefix writes
 * OUTSIDE the folder the drop overlay just promised to write into.
 */

import { describe, it, expect } from "vitest";

import {
  uploadObjectName,
} from "./use-bucket-uploads";

describe("uploadObjectName", () => {
  it("hangs the relative path off the destination prefix", () => {
    expect(uploadObjectName("releases/2026-08/", "checksums.txt")).toBe(
      "releases/2026-08/checksums.txt",
    );
  });

  it("preserves a dropped folder's structure", () => {
    expect(uploadObjectName("releases/", "images/hero@2x.png")).toBe(
      "releases/images/hero@2x.png",
    );
  });

  it("writes to the bucket root when there is no prefix", () => {
    expect(uploadObjectName("", "index.html")).toBe("index.html");
  });

  it("cannot be walked out of the destination folder", () => {
    // The relative path comes from the browser's directory-entry API. A `..`
    // segment reaching it would write a sibling of the folder the overlay
    // named, which is the one thing a destination promise must not allow.
    expect(uploadObjectName("releases/", "../secrets/key.pem")).toBe("releases/secrets/key.pem");
    expect(uploadObjectName("releases/", "/etc/passwd")).toBe("releases/etc/passwd");
    expect(uploadObjectName("releases/", "./a//b.txt")).toBe("releases/a/b.txt");
  });
});
