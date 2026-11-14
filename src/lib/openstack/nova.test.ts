/**
 * @vitest-environment node
 */
/**
 * nova.test.ts — typed Nova client.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a real browser
 * environment or network. Asserts URL construction and microversion header.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({ flavors: [] })) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/nova/v2.1",
}));

import { apiFetch, ApiError } from "@/lib/api";
import {
  listFlavors,
  listKeypairs,
  getKeypair,
  listAvailabilityZones,
  listServerGroups,
  createServer,
  getServer,
  attachInterface,
  attachVolume,
  updateServer,
  addServerMetadataItem,
  updateServerMetadataItem,
  removeServerMetadataItem,
  detachVolume,
  detachInterface,
  createRemoteConsole,
} from "./nova";
import { formatServiceError } from "@/lib/openstack/errors";

const mockApiFetch = vi.mocked(apiFetch);

// ---------------------------------------------------------------------------
// Flavors
// ---------------------------------------------------------------------------

test("listFlavors hits flavors/detail with nova microversion", async () => {
  await listFlavors();
  expect(apiFetch).toHaveBeenCalledWith(
    "/api/openstack/RegionOne/nova/v2.1/flavors/detail",
    expect.objectContaining({
      headers: expect.objectContaining({
        "X-OpenStack-Nova-API-Version": "2.79",
      }),
    }),
  );
});

// ---------------------------------------------------------------------------
// Remaining Nova endpoints
// ---------------------------------------------------------------------------

describe("nova client endpoints", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({});
  });

  test("listKeypairs calls os-keypairs with nova microversion", async () => {
    await listKeypairs();
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-keypairs",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-OpenStack-Nova-API-Version": "2.79",
        }),
      }),
    );
  });

  test("listAvailabilityZones calls os-availability-zone with nova microversion", async () => {
    await listAvailabilityZones();
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-availability-zone",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-OpenStack-Nova-API-Version": "2.79",
        }),
      }),
    );
  });

  test("listServerGroups calls os-server-groups with nova microversion", async () => {
    await listServerGroups();
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-server-groups",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-OpenStack-Nova-API-Version": "2.79",
        }),
      }),
    );
  });

  test("createServer POSTs to /servers with nova microversion", async () => {
    const body = {
      server: {
        name: "test",
        flavorRef: "m1.small",
        imageRef: "abc",
        networks: "auto" as const,
      },
    };
    await createServer(body);
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "X-OpenStack-Nova-API-Version": "2.79",
        }),
        body: JSON.stringify(body),
      }),
    );
  });

  test("getServer GETs /servers/{id} with nova microversion", async () => {
    await getServer("test-id-123");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/test-id-123",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-OpenStack-Nova-API-Version": "2.79",
        }),
      }),
    );
  });

  // ── attachInterface carries the optional Fixed IP ──────────────────────────
  const interfaceBody = () =>
    JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string) as {
      interfaceAttachment: {
        net_id?: string;
        port_id?: string;
        fixed_ips?: Array<{ ip_address: string }>;
      };
    };

  test("attachInterface includes fixed_ips when a fixed IP is supplied", async () => {
    await attachInterface("srv-1", {
      net_id: "net-1",
      fixed_ips: [{ ip_address: "10.0.4.50" }],
    });
    expect(interfaceBody().interfaceAttachment).toEqual({
      net_id: "net-1",
      fixed_ips: [{ ip_address: "10.0.4.50" }],
    });
  });

  test("attachInterface omits fixed_ips when none is supplied", async () => {
    await attachInterface("srv-1", { net_id: "net-1" });
    const att = interfaceBody().interfaceAttachment;
    expect(att).toEqual({ net_id: "net-1" });
    expect("fixed_ips" in att).toBe(false);
  });

  // ── attachVolume carries the optional Device ───────────────────────────────
  const volumeBody = () =>
    JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string) as {
      volumeAttachment: { volumeId: string; device?: string };
    };

  test("attachVolume includes device when a device path is supplied", async () => {
    await attachVolume("srv-1", "vol-1", "/dev/vdc");
    expect(volumeBody().volumeAttachment).toEqual({
      volumeId: "vol-1",
      device: "/dev/vdc",
    });
  });

  test("attachVolume omits device when none is supplied", async () => {
    await attachVolume("srv-1", "vol-1");
    const att = volumeBody().volumeAttachment;
    expect(att).toEqual({ volumeId: "vol-1" });
    expect("device" in att).toBe(false);
  });

  // ── updateServer (description) ────────────────────────────────────────────
  test("updateServer PUTs /servers/{id} with body exactly {server:{description}}", async () => {
    await updateServer("srv-1", { description: "primary web node" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "X-OpenStack-Nova-API-Version": "2.79" }),
      }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ server: { description: "primary web node" } });
  });

  test("updateServer sends an empty-string description (clears it) — NOT omitted", async () => {
    await updateServer("srv-1", { description: "" });
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ server: { description: "" } });
    // The key must be present with "" — omission would leave the description unchanged.
    expect("description" in body.server).toBe(true);
    expect(body.server.description).toBe("");
  });

  // ── Per-id reads behind the Overview View-details dialogs ─────────────────
  test("getKeypair GETs /os-keypairs/{name} — the NAME is the path segment", async () => {
    await getKeypair("ops@example.test");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/os-keypairs/ops%40example.test",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-OpenStack-Nova-API-Version": "2.79" }),
      }),
    );
  });

  test("getKeypair sends NO user_id query — Nova then answers for the calling user", async () => {
    await getKeypair("ops");
    expect(mockApiFetch.mock.calls[0][0]).not.toContain("user_id");
  });

  // ── Metadata: PER-KEY writes only ───────────────────────────────────────────
  test("addServerMetadataItem POSTs /servers/{id}/metadata (MERGE) with the one pair", async () => {
    await addServerMetadataItem("srv-1", "env", "prod");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/metadata",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "X-OpenStack-Nova-API-Version": "2.79" }),
      }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    // MERGE, not replace — only the one pair goes in the body, so every other
    // key on the server survives the write.
    expect(body).toEqual({ metadata: { env: "prod" } });
  });

  test("updateServerMetadataItem PUTs /metadata/{key} with a body key matching the URL key", async () => {
    await updateServerMetadataItem("srv-1", "owner", "team");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/metadata/owner",
      expect.objectContaining({ method: "PUT" }),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    // Nova 400s on a body/URI mismatch — exactly one pair, keyed by the URL key.
    expect(body).toEqual({ meta: { owner: "team" } });
  });

  test("updateServerMetadataItem percent-encodes the URL key but leaves the BODY key raw", async () => {
    await updateServerMetadataItem("srv-1", "a b/c", "v");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/metadata/a%20b%2Fc",
      expect.anything(),
    );
    const body = JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ meta: { "a b/c": "v" } });
  });

  test("removeServerMetadataItem DELETEs /metadata/{key} with no body", async () => {
    await removeServerMetadataItem("srv-1", "env");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/metadata/env",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(mockApiFetch.mock.calls[0][1]!.body).toBeUndefined();
  });

  test("removeServerMetadataItem swallows a 404 (the key is already gone)", async () => {
    mockApiFetch.mockRejectedValueOnce(new ApiError("Not found", 404));
    await expect(removeServerMetadataItem("srv-1", "gone")).resolves.toBeUndefined();
  });

  test("removeServerMetadataItem propagates every other fault", async () => {
    mockApiFetch.mockRejectedValueOnce(new ApiError("Forbidden", 403));
    await expect(removeServerMetadataItem("srv-1", "env")).rejects.toThrow("Forbidden");
  });

  // ── detach sub-resources (DELETE) ─────────────────────────────────────────
  test("detachVolume DELETEs the attachment under os-volume_attachments", async () => {
    await detachVolume("srv-1", "vol-9");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/os-volume_attachments/vol-9",
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ "X-OpenStack-Nova-API-Version": "2.79" }),
      }),
    );
  });

  test("detachInterface DELETEs the port under os-interface", async () => {
    await detachInterface("srv-1", "port-9");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/os-interface/port-9",
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ "X-OpenStack-Nova-API-Version": "2.79" }),
      }),
    );
  });

  // ── noVNC: createRemoteConsole (POST /servers/{id}/remote-consoles) ────────
  test("createRemoteConsole POSTs remote-consoles with the exact vnc/novnc body and nova microversion", async () => {
    await createRemoteConsole("srv-1");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/remote-consoles",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "X-OpenStack-Nova-API-Version": "2.79" }),
        body: JSON.stringify({ remote_console: { protocol: "vnc", type: "novnc" } }),
      }),
    );
  });

  test("createRemoteConsole returns the console URL from the response", async () => {
    // The response shape Nova returns:
    // { remote_console: { protocol: "vnc", type: "novnc", url: "https://…" } }
    mockApiFetch.mockResolvedValueOnce({
      remote_console: {
        protocol: "vnc",
        type: "novnc",
        url: "https://openstack.example.com:6080/vnc_lite.html?path=%3Ftoken%3D00000000-1111-4222-8333-444444444444",  // gitleaks:allow — mocked noVNC console URL; single-use/short-TTL by Nova's own design, cannot be replayed today
      },
    });
    const result = await createRemoteConsole("srv-1");
    expect(result.remote_console.url).toBe(
      "https://openstack.example.com:6080/vnc_lite.html?path=%3Ftoken%3D00000000-1111-4222-8333-444444444444",  // gitleaks:allow — mocked noVNC console URL; single-use/short-TTL by Nova's own design, cannot be replayed today
    );
  });

  test("createRemoteConsole propagates a 4xx so the caller can surface the backend message verbatim", async () => {
    const body = JSON.stringify({
      badRequest: {
        message: "Instance 'srv-1' is not ready to jump to console.",
        code: 400,
      },
    });
    mockApiFetch.mockRejectedValueOnce(new ApiError("Request failed", 400, "unknown", body));

    let caught: unknown;
    try {
      await createRemoteConsole("srv-1");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect(formatServiceError(caught)).toBe(
      "Instance 'srv-1' is not ready to jump to console. (HTTP 400)",
    );
  });
});
