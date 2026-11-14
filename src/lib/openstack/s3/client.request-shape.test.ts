/**
 * @vitest-environment node
 */
/**
 * client.request-shape.test.ts — characterization of the exact request
 * `resolveS3Origin`, `headObjectIfExists` and `deleteObject` send.
 *
 * `fetch` is stubbed (the S3 lane calls it directly), and `resolveS3Origin`'s
 * catalog read goes through a mocked `apiFetch`. The clock is frozen so the
 * SigV4 headers are deterministic and can be pinned literally.
 */

import { vi, it, expect, describe, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({ catalog: [] })) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn((service: string) => `/api/openstack/RegionOne/${service}/v3`),
  swiftBase: () => "/api/openstack/RegionOne/swift/v1/AUTH_proj-a-0001",
}));

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import { deleteObject, headObjectIfExists, resolveS3Origin, type S3Context } from "./client";

const mockApiFetch = vi.mocked(apiFetch);

const ctx: S3Context = {
  origin: "https://openstack.example.com:8080",
  region: "RegionOne",
  credentials: { accessKey: "AKIDEXAMPLE", secretKey: "secret" },
};

const EMPTY_SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const AMZ_DATE = "20240305T105808Z";
/** Signed for the gateway host `openstack.example.com:8080`, region us-east-1. */
const SIG_PREFIX =
  "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20240305/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=";

let fetchMock: ReturnType<typeof vi.fn>;

function respond(status: number, headers: Record<string, string> = {}, body = "") {
  fetchMock.mockResolvedValueOnce({
    ok: status < 400,
    status,
    text: async () => body,
    headers: new Headers(headers),
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2024-03-05T10:58:08.123Z"));
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({ catalog: [] });
  vi.mocked(serviceBase).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("resolveS3Origin", () => {
  it("reads the Keystone /auth/catalog once and never calls fetch directly", async () => {
    mockApiFetch.mockResolvedValueOnce({
      catalog: [
        {
          type: "object-store",
          endpoints: [
            {
              interface: "public",
              region_id: "RegionOne",
              url: "https://openstack.example.com:8080/swift/v1/AUTH_x",
            },
          ],
        },
      ],
    });

    await expect(resolveS3Origin("RegionOne")).resolves.toBe("https://openstack.example.com:8080");

    expect(serviceBase).toHaveBeenCalledWith("keystone");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual(["/api/openstack/RegionOne/keystone/v3/auth/catalog"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the same single catalog read when no region is given", async () => {
    await expect(resolveS3Origin(null)).resolves.toBeNull();

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual(["/api/openstack/RegionOne/keystone/v3/auth/catalog"]);
  });
});

describe("headObjectIfExists", () => {
  it("sends a signed HEAD for the encoded object path to the same-origin proxy", async () => {
    respond(200, { "content-length": "1" });

    await headObjectIfExists(ctx, "docs", "a b/c+d.pdf");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/s3/docs/a%20b/c%2Bd.pdf",
      {
        method: "HEAD",
        headers: {
          "x-amz-date": AMZ_DATE,
          "x-amz-content-sha256": EMPTY_SHA,
          Authorization:
            `${SIG_PREFIX}dc8da76546011ace58bdc9f4259a024ad81445c990925254350fd3726129454a`,
          "x-cf-region": "RegionOne",
        },
        signal: undefined,
        cache: "no-store",
      },
    ]);
  });

  it("encodes RFC 3986 reserved characters in each key segment", async () => {
    respond(200);

    await headObjectIfExists(ctx, "docs", "don't (1)!*.txt");

    expect(fetchMock.mock.calls[0][0]).toBe("/api/s3/docs/don%27t%20%281%29%21%2A.txt");
  });

  it("sends exactly one HEAD and resolves null on a 404", async () => {
    respond(404);

    await expect(headObjectIfExists(ctx, "docs", "gone.pdf")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/s3/docs/gone.pdf");
    expect(fetchMock.mock.calls[0][1].method).toBe("HEAD");
  });

  it("sends exactly one HEAD and rejects on any other failure", async () => {
    respond(403);

    await expect(headObjectIfExists(ctx, "docs", "secret.pdf")).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("deleteObject", () => {
  it("sends a signed DELETE for the encoded object path to the same-origin proxy", async () => {
    respond(204);

    await deleteObject(ctx, "docs", "a b/c+d.pdf");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      "/api/s3/docs/a%20b/c%2Bd.pdf",
      {
        method: "DELETE",
        headers: {
          "x-amz-date": AMZ_DATE,
          "x-amz-content-sha256": EMPTY_SHA,
          Authorization:
            `${SIG_PREFIX}3933590ae0e8b4971abffa5fbf1a9420a5047498acdc54c550c824e17fa55b38`,
          "x-cf-region": "RegionOne",
        },
        signal: undefined,
        cache: "no-store",
      },
    ]);
  });

  it("sends exactly one DELETE and resolves on a 404", async () => {
    respond(404);

    await expect(deleteObject(ctx, "docs", "gone.pdf")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends exactly one DELETE and rejects on any other failure", async () => {
    respond(500);

    await expect(deleteObject(ctx, "docs", "a.pdf")).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
