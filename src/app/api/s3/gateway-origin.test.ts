/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  resolveGatewayOrigin,
  GatewayOriginError,
  __clearGatewayOriginCache,
} from "./gateway-origin";

const CATALOG = {
  catalog: [
    { type: "compute", endpoints: [{ interface: "public", region: "staging", url: "https://nova/x" }] },
    {
      type: "object-store",
      endpoints: [
        { interface: "internal", region: "staging", url: "https://internal.rgw:8080/swift/v1/AUTH_x" },
        { interface: "public", region: "staging", url: "https://rgw.example.net:8080/swift/v1/AUTH_x" },
      ],
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

function respond(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce({
    ok: status < 400,
    status,
    json: async () => body,
  });
}

beforeEach(() => {
  __clearGatewayOriginCache();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

describe("resolveGatewayOrigin", () => {
  it("takes the ORIGIN of the public object-store endpoint", async () => {
    // RGW serves Swift under /swift/ and S3 at the root, so the origin of the
    // Swift catalog URL is the S3 endpoint.
    respond(CATALOG);

    await expect(resolveGatewayOrigin("staging", "tok")).resolves.toBe(
      "https://rgw.example.net:8080",
    );
  });

  it("prefers the public interface over internal and admin", async () => {
    respond(CATALOG);
    const origin = await resolveGatewayOrigin("staging", "tok");

    expect(origin).not.toContain("internal");
  });

  it("passes the caller's token to Keystone", async () => {
    respond(CATALOG);
    await resolveGatewayOrigin("staging", "tok-123");

    expect(fetchMock.mock.calls[0][1].headers["X-Auth-Token"]).toBe("tok-123");
  });

  describe("the region is never interpolated blindly", () => {
    // It arrives from the browser and is used to address a proxy path. Without
    // validation it would be a path-traversal parameter pointing our own server
    // at some other service.
    it.each(["../../evil", "a/b", "with space", "", "a".repeat(65)])(
      "refuses %j without calling out",
      async (region) => {
        await expect(resolveGatewayOrigin(region, "tok")).rejects.toBeInstanceOf(
          GatewayOriginError,
        );
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("accepts an ordinary region name", async () => {
      respond(CATALOG);
      await expect(resolveGatewayOrigin("staging", "tok")).resolves.toBeTruthy();
    });
  });

  it("REFUSES to guess when the catalog path is not under /swift/", async () => {
    // Then the gateway does not use the default prefix, the origin is not
    // known to be an S3 root, and proxying there would send bytes somewhere
    // unintended. Same refusal the browser-side derivation makes.
    respond({
      catalog: [
        {
          type: "object-store",
          endpoints: [{ interface: "public", region: "staging", url: "https://rgw:8080/other/v1" }],
        },
      ],
    });

    await expect(resolveGatewayOrigin("staging", "tok")).rejects.toThrow(/no usable object store/i);
  });

  it("reports a region with no object store rather than falling back", async () => {
    respond({ catalog: [{ type: "compute", endpoints: [] }] });

    await expect(resolveGatewayOrigin("staging", "tok")).rejects.toMatchObject({ status: 404 });
  });

  it("passes a Keystone rejection's status through, since it is the caller's to fix", async () => {
    respond({}, 401);

    await expect(resolveGatewayOrigin("staging", "tok")).rejects.toMatchObject({ status: 401 });
  });

  it("treats an unreachable Keystone as unavailability", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("network"));

    await expect(resolveGatewayOrigin("staging", "tok")).rejects.toMatchObject({ status: 503 });
  });

  it("caches per region, so a listing does not re-resolve for every object", async () => {
    respond(CATALOG);

    await resolveGatewayOrigin("staging", "tok");
    await resolveGatewayOrigin("staging", "tok");
    await resolveGatewayOrigin("staging", "another-token");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not let one region's answer serve another", async () => {
    respond(CATALOG);
    await resolveGatewayOrigin("staging", "tok");

    respond({
      catalog: [
        {
          type: "object-store",
          endpoints: [{ interface: "public", region: "other", url: "https://other:8080/swift/v1" }],
        },
      ],
    });

    await expect(resolveGatewayOrigin("other", "tok")).resolves.toBe("https://other:8080");
  });
});
