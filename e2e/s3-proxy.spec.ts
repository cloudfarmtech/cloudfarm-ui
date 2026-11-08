import { test, expect } from "@playwright/test";

/**
 * E2E — the ONE hop the S3 proxy's own tests cannot see.
 *
 * SigV4 signs the canonical URI byte for byte, and a folder is a zero-byte
 * object whose key ENDS IN A SLASH, so creating one addresses
 * `/api/s3/<bucket>/<name>/`. Next's default trailing-slash handling answers
 * that with a 308 to the slash-less path; the browser re-sends the PUT there, and
 * the gateway then canonicalises a URI the signature never covered — 403
 * SignatureDoesNotMatch, on folder creation and nothing else.
 *
 * The redirect happens in the ROUTER, above the route handler, so no unit test
 * of `proxy.ts` can observe it. This drives the real server instead. It needs no
 * credentials: a request with no `x-cf-region` is refused BY THE HANDLER, and
 * that refusal is itself the proof the request was never redirected away.
 */
test.describe("the S3 proxy hop", () => {
  test("does not redirect a folder-marker path", async ({ request }) => {
    const res = await request.fetch("/api/s3/some-bucket/reports/", {
      method: "PUT",
      maxRedirects: 0,
      failOnStatusCode: false,
    });

    expect(res.status(), "a 307/308 here rewrites the signed canonical URI").not.toBe(307);
    expect(res.status()).not.toBe(308);
    // The handler answered, which it only can when the path reached it intact.
    expect(await res.text()).toContain("No region was given for the object store.");
  });

  test("still reaches the handler without a trailing slash", async ({ request }) => {
    const res = await request.fetch("/api/s3/some-bucket/report.txt", {
      method: "PUT",
      maxRedirects: 0,
      failOnStatusCode: false,
    });

    expect(res.status()).toBe(400);
    expect(await res.text()).toContain("No region was given for the object store.");
  });
});
