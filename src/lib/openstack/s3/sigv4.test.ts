/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  calculateSignature,
  encodeS3Path,
  objectPath,
  presignGetUrl,
  signRequest,
  MAX_PRESIGN_EXPIRY_SECONDS,
} from "./sigv4";

/**
 * The anchor for this whole file is AWS's own published SigV4 test suite case
 * `get-vanilla`. Its expected signature is external ground truth: it does not
 * come from this implementation, and an error anywhere in the key derivation,
 * the canonical request or the string-to-sign changes it.
 *
 * The rest of the tests cover the parts `get-vanilla` cannot reach — S3's path
 * encoding and the presigned-URL form — and those are anchored on how a Ceph
 * RADOS Gateway answers them.
 */
const AWS_SUITE = {
  accessKey: "AKIDEXAMPLE",
  secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
  service: "service",
  host: "example.amazonaws.com",
  amzDate: "20150830T123600Z",
  dateStamp: "20150830",
  emptyPayload: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  expectedSignature: "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
};

describe("calculateSignature", () => {
  it("reproduces AWS's published get-vanilla signature", async () => {
    const { signature } = await calculateSignature({
      method: "GET",
      canonicalUri: "/",
      canonicalQuery: "",
      signedHeaders: {
        host: AWS_SUITE.host,
        "x-amz-date": AWS_SUITE.amzDate,
      },
      payloadHash: AWS_SUITE.emptyPayload,
      credentials: { accessKey: AWS_SUITE.accessKey, secretKey: AWS_SUITE.secretKey },
      region: AWS_SUITE.region,
      service: AWS_SUITE.service,
      amzDate: AWS_SUITE.amzDate,
      dateStamp: AWS_SUITE.dateStamp,
    });

    expect(signature).toBe(AWS_SUITE.expectedSignature);
  });

  it("names the signed headers in sorted order, lowercased", async () => {
    const { signedHeaderList } = await calculateSignature({
      method: "GET",
      canonicalUri: "/",
      canonicalQuery: "",
      signedHeaders: {
        "x-amz-date": AWS_SUITE.amzDate,
        host: AWS_SUITE.host,
        "x-amz-content-sha256": AWS_SUITE.emptyPayload,
      },
      payloadHash: AWS_SUITE.emptyPayload,
      credentials: { accessKey: AWS_SUITE.accessKey, secretKey: AWS_SUITE.secretKey },
      region: AWS_SUITE.region,
      service: AWS_SUITE.service,
      amzDate: AWS_SUITE.amzDate,
      dateStamp: AWS_SUITE.dateStamp,
    });

    expect(signedHeaderList).toBe("host;x-amz-content-sha256;x-amz-date");
  });

  it("builds the credential scope as date/region/service/aws4_request", async () => {
    const { credentialScope } = await calculateSignature({
      method: "GET",
      canonicalUri: "/",
      canonicalQuery: "",
      signedHeaders: { host: AWS_SUITE.host, "x-amz-date": AWS_SUITE.amzDate },
      payloadHash: AWS_SUITE.emptyPayload,
      credentials: { accessKey: AWS_SUITE.accessKey, secretKey: AWS_SUITE.secretKey },
      region: AWS_SUITE.region,
      service: AWS_SUITE.service,
      amzDate: AWS_SUITE.amzDate,
      dateStamp: AWS_SUITE.dateStamp,
    });

    expect(credentialScope).toBe("20150830/us-east-1/service/aws4_request");
  });
});

describe("encodeS3Path", () => {
  it("encodes each segment and keeps the separators", () => {
    expect(encodeS3Path(["bucket", "a b", "c+d"])).toBe("/bucket/a%20b/c%2Bd");
  });

  it("encodes a slash INSIDE a segment rather than letting it split the path", () => {
    // An object key may contain a slash as a literal character. Splitting on it
    // would address a different object.
    expect(encodeS3Path(["bucket", "a/b"])).toBe("/bucket/a%2Fb");
  });

  it("leaves RFC 3986 unreserved characters alone", () => {
    expect(encodeS3Path(["bucket", "A-Z_a-z.0-9~"])).toBe("/bucket/A-Z_a-z.0-9~");
  });

  it("encodes the characters encodeURIComponent would wrongly pass through", () => {
    // encodeURIComponent leaves !'()* alone; SigV4's canonical URI must not.
    // A mismatch here is a SignatureDoesNotMatch on exactly the keys that
    // contain them.
    expect(encodeS3Path(["b", "!'()*"])).toBe("/b/%21%27%28%29%2A");
  });
});

describe("objectPath", () => {
  it("splits a key on its separators and encodes each part", () => {
    expect(objectPath("team-assets", "exports/2024/q1 backup-00001")).toBe(
      "/team-assets/exports/2024/q1%20backup-00001",
    );
  });

  it("addresses a bucket alone when there is no key", () => {
    expect(objectPath("team-assets")).toBe("/team-assets");
  });

  /**
   * A folder marker's key ENDS IN A SLASH, and that slash is part of the
   * canonical URI the signature covers. Dropping the empty final segment — the
   * obvious "tidy-up" — signs `/docs/reports` for a PUT to `/docs/reports/` and
   * brings back SignatureDoesNotMatch on folder creation.
   */
  it("keeps the trailing slash of a folder marker", () => {
    expect(objectPath("docs", "reports/")).toBe("/docs/reports/");
    expect(objectPath("docs", "reports/2026 q1/")).toBe("/docs/reports/2026%20q1/");
  });
});

describe("signRequest", () => {
  const credentials = { accessKey: "AKIDEXAMPLE", secretKey: "secret" };

  it("returns the three headers RGW needs, and an Authorization naming them", async () => {
    const headers = await signRequest({
      method: "GET",
      host: "gw.example.net:8080",
      path: "/bucket",
      query: "list-type=2",
      credentials,
      now: new Date(Date.UTC(2026, 7, 23, 10, 15, 0)),
    });

    expect(headers["x-amz-date"]).toBe("20260823T101500Z");
    expect(headers["x-amz-content-sha256"]).toBe(AWS_SUITE.emptyPayload);
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20260823\//);
    expect(headers.Authorization).toContain(
      "SignedHeaders=host;x-amz-content-sha256;x-amz-date",
    );
    expect(headers.Authorization).toMatch(/Signature=[0-9a-f]{64}$/);
  });

  it("signs UNSIGNED-PAYLOAD when asked, so a multi-GB body is never hashed", async () => {
    const headers = await signRequest({
      method: "PUT",
      host: "gw.example.net:8080",
      path: "/bucket/big.iso",
      credentials,
      payloadHash: "UNSIGNED-PAYLOAD",
      now: new Date(Date.UTC(2026, 7, 23, 10, 15, 0)),
    });

    expect(headers["x-amz-content-sha256"]).toBe("UNSIGNED-PAYLOAD");
  });

  it("produces a different signature when the query differs", async () => {
    const now = new Date(Date.UTC(2026, 7, 23, 10, 15, 0));
    const a = await signRequest({
      method: "GET", host: "h", path: "/b", query: "list-type=2", credentials, now,
    });
    const b = await signRequest({
      method: "GET", host: "h", path: "/b", query: "list-type=2&prefix=x", credentials, now,
    });

    expect(a.Authorization).not.toBe(b.Authorization);
  });
});

describe("presignGetUrl", () => {
  const credentials = { accessKey: "AKIDEXAMPLE", secretKey: "secret" };
  const base = {
    origin: "https://gw.example.net:8080",
    bucket: "docs",
    key: "reports/q3.pdf",
    credentials,
    now: new Date(Date.UTC(2026, 7, 23, 10, 15, 0)),
  };

  it("carries every query parameter RGW requires, plus the signature", async () => {
    const url = new URL(await presignGetUrl({ ...base, expiresIn: 900 }));

    expect(url.origin).toBe("https://gw.example.net:8080");
    expect(url.pathname).toBe("/docs/reports/q3.pdf");
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("X-Amz-Date")).toBe("20260823T101500Z");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(url.searchParams.get("X-Amz-Credential")).toBe(
      "AKIDEXAMPLE/20260823/us-east-1/s3/aws4_request",
    );
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("signs a filename into response-content-disposition", async () => {
    // The HTML download attribute is ignored cross-origin, so the filename can
    // only travel in the signed query. RGW returns it verbatim.
    const url = new URL(
      await presignGetUrl({ ...base, expiresIn: 900, downloadFilename: "звіт.pdf" }),
    );

    expect(url.searchParams.get("response-content-disposition")).toBe(
      "attachment; filename*=UTF-8''%D0%B7%D0%B2%D1%96%D1%82.pdf",
    );
  });

  it("changes the signature when the disposition changes", async () => {
    const plain = await presignGetUrl({ ...base, expiresIn: 900 });
    const named = await presignGetUrl({ ...base, expiresIn: 900, downloadFilename: "a.pdf" });

    expect(new URL(plain).searchParams.get("X-Amz-Signature")).not.toBe(
      new URL(named).searchParams.get("X-Amz-Signature"),
    );
  });

  it("accepts the gateway's maximum expiry of exactly 7 days", async () => {
    // The gateway's boundary: 604800 -> 200, 604801 -> 403.
    await expect(
      presignGetUrl({ ...base, expiresIn: MAX_PRESIGN_EXPIRY_SECONDS }),
    ).resolves.toContain("X-Amz-Expires=604800");
  });

  it("refuses an expiry past the maximum rather than minting a URL that 403s", async () => {
    // RGW rejects it with an EMPTY <Message>, so a request that got that far
    // would surface a fault with nothing in it. Refuse locally instead.
    await expect(
      presignGetUrl({ ...base, expiresIn: MAX_PRESIGN_EXPIRY_SECONDS + 1 }),
    ).rejects.toThrow("A presigned URL must expire between 1 second and 7 days.");
  });

  it("refuses a non-positive expiry", async () => {
    await expect(presignGetUrl({ ...base, expiresIn: 0 })).rejects.toThrow(
      "A presigned URL must expire between 1 second and 7 days.",
    );
  });
});
