import { describe, it, expect } from "vitest";
import { parseS3Fault, formatS3Error, s3CodeMessage, s3Error } from "./errors";

const envelope = (inner: string) => `<?xml version="1.0" encoding="UTF-8"?><Error>${inner}</Error>`;

describe("parseS3Fault", () => {
  it("reads code and message out of the envelope", () => {
    expect(
      parseS3Fault(envelope("<Code>NoSuchBucket</Code><Message>Not found</Message>")),
    ).toMatchObject({ code: "NoSuchBucket", message: "Not found" });
  });

  it("treats an EMPTY Message as absent rather than as an empty sentence", () => {
    // An over-long presigned expiry returns exactly this shape.
    // Reporting "" as the message would show the user a blank error.
    expect(parseS3Fault(envelope("<Code>AccessDenied</Code><Message></Message>"))).toMatchObject({
      code: "AccessDenied",
      message: undefined,
    });
  });

  it("survives angle brackets inside a message", () => {
    // An echoed object key can contain them, which is why this is a parser and
    // not a regex.
    const fault = parseS3Fault(
      envelope("<Code>NoSuchKey</Code><Message>key &lt;weird&gt; missing</Message>"),
    );
    expect(fault?.message).toBe("key <weird> missing");
  });

  it("returns null for a body that is not an S3 error envelope", () => {
    // An HTML page from something in front of the gateway must not be rendered
    // as if it were a sentence.
    expect(parseS3Fault("<html><body>502 Bad Gateway</body></html>")).toBeNull();
    expect(parseS3Fault("plain text")).toBeNull();
    expect(parseS3Fault(undefined)).toBeNull();
    expect(parseS3Fault("")).toBeNull();
  });

  it("reads the flat JSON form RGW's Swift handlers answer with", () => {
    expect(parseS3Fault('{"Code":"BucketNotEmpty","BucketName":"b","RequestId":"tx1"}')).toEqual({
      code: "BucketNotEmpty",
      message: undefined,
      requestId: "tx1",
    });
  });

  it("returns null for JSON that carries neither Code nor Message, or is not JSON", () => {
    expect(parseS3Fault('{"BucketName":"b"}')).toBeNull();
    expect(parseS3Fault("{not json")).toBeNull();
  });
});

describe("s3CodeMessage", () => {
  it("maps a known code and leaves an unknown one unmapped", () => {
    expect(s3CodeMessage("BucketNotEmpty")).toBe("The bucket still has objects in it. Delete them first.");
    expect(s3CodeMessage("SlowDown")).toBeUndefined();
    expect(s3CodeMessage(undefined)).toBeUndefined();
  });

  it("does not answer an inherited property name as a code", () => {
    expect(s3CodeMessage("toString")).toBeUndefined();
  });
});

describe("formatS3Error", () => {
  it("prefers the service's own words over any mapping", () => {
    // The verbatim backend fault wins whenever there is one (`CONTRIBUTING.md`,
    // "Required states").
    expect(
      formatS3Error(404, envelope("<Code>NoSuchBucket</Code><Message>gone, sorry</Message>")),
    ).toBe("gone, sorry");
  });

  it("falls back to a mapped sentence when the service sent no message", () => {
    // `Code` is a raw API enum and may not be shown; a mapped sentence is the
    // only honest rendering left.
    expect(formatS3Error(403, envelope("<Code>AccessDenied</Code><Message></Message>"))).toBe(
      "You don’t have permission to do that.",
    );
  });

  it("explains a signature failure in terms of the likely cause", () => {
    expect(formatS3Error(403, envelope("<Code>SignatureDoesNotMatch</Code>"))).toMatch(/clock/i);
  });

  it("degrades to the status rather than inventing copy for an unknown code", () => {
    expect(formatS3Error(500, envelope("<Code>SomethingNobodyHasSeen</Code>"))).toBe(
      "Request failed (500).",
    );
  });

  it("names a transport failure as unavailability, not as a status", () => {
    expect(formatS3Error(0, undefined)).toMatch(/temporarily unavailable/i);
  });
});

describe("s3Error", () => {
  it("keeps the raw envelope on the error for callers that want it verbatim", () => {
    const body = envelope("<Code>NoSuchKey</Code><Message>nope</Message>");
    const error = s3Error(404, body);

    expect(error.message).toBe("nope");
    expect(error.status).toBe(404);
    expect(error.body).toBe(body);
  });

  it("classifies a transport failure as unavailable", () => {
    expect(s3Error(0, undefined).code).toBe("unavailable");
  });

  it("classifies a 400 as validation", () => {
    expect(s3Error(400, envelope("<Code>InvalidBucketName</Code>")).code).toBe("validation");
  });
});
