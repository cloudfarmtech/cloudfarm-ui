/**
 * @vitest-environment node
 */
/**
 * cinder.request-shape.test.ts — characterization of the wire request each
 * Cinder client function issues: the full path with its query string, the HTTP
 * method, the exact `init` keys, the `volume 3.59` microversion header and the
 * parsed JSON body. Functions already pinned by `cinder.test.ts`,
 * `cinder.snapshots.test.ts` and `cinder.backups.test.ts` are not repeated.
 *
 * `serviceBase` is mocked to a literal, so these assertions pin everything the
 * module appends to the base, not the base itself.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/cinder/v3",
}));

import { apiFetch } from "@/lib/api";
import { resetCoalesceForTests } from "./coalesce";
import {
  createVolume,
  createVolumeTransfer,
  deleteVolume,
  deleteVolumeTransfer,
  forceDelete,
  getBackup,
  getEncryption,
  getQuotaSetUsage,
  getSnapshot,
  getVolume,
  listAvailableVolumes,
  listMessages,
  listSnapshots,
  listVolumes,
  listVolumeTransfers,
  listVolumeTypes,
  migrateVolume,
  resetStatus,
  revertToSnapshot,
  setBootable,
  updateVolume,
  uploadToImage,
} from "./cinder";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/cinder/v3";
const MV_HEADERS = { "OpenStack-API-Version": "volume 3.59" };

beforeEach(() => {
  resetCoalesceForTests();
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
});

/** The `n`th apiFetch call as `{ url, init }`. */
function call(n = 0): { url: string; init: RequestInit } {
  const [url, init] = mockApiFetch.mock.calls[n];
  return { url: url as string, init: init as RequestInit };
}

/** Asserts a GET: only the microversion header, no method and no body. */
function expectGet(url: string): void {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(call().url).toBe(url);
  expect(call().init).toEqual({ headers: MV_HEADERS });
}

/** Asserts a write: exactly method, headers and (when given) a JSON body. */
function expectWrite(url: string, method: string, body?: unknown): void {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  const { url: actualUrl, init } = call();
  expect(actualUrl).toBe(url);
  expect(init.method).toBe(method);
  expect(init.headers).toEqual(MV_HEADERS);
  if (body === undefined) {
    expect(Object.keys(init).sort()).toEqual(["headers", "method"]);
  } else {
    expect(Object.keys(init).sort()).toEqual(["body", "headers", "method"]);
    expect(typeof init.body).toBe("string");
    expect(JSON.parse(init.body as string)).toEqual(body);
  }
}

/* ===========================================================================
 * Reads
 * ========================================================================= */

describe("listVolumes", () => {
  test("GETs /volumes/detail with no query string", async () => {
    await listVolumes();
    expectGet(`${BASE}/volumes/detail`);
  });

  test("two overlapping calls issue one request", async () => {
    await Promise.all([listVolumes(), listVolumes()]);
    expectGet(`${BASE}/volumes/detail`);
  });

  test("a call after the first settles issues a fresh request", async () => {
    await listVolumes();
    await listVolumes();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(call(1).url).toBe(`${BASE}/volumes/detail`);
  });
});

describe("listAvailableVolumes", () => {
  test("GETs /volumes/detail?status=available", async () => {
    await listAvailableVolumes();
    expectGet(`${BASE}/volumes/detail?status=available`);
  });

  test("does not join an in-flight listVolumes read", async () => {
    await Promise.all([listVolumes(), listAvailableVolumes()]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(call(0).url).toBe(`${BASE}/volumes/detail`);
    expect(call(1).url).toBe(`${BASE}/volumes/detail?status=available`);
  });
});

describe("listSnapshots", () => {
  test("GETs /snapshots/detail with no query string when no volume id is given", async () => {
    await listSnapshots();
    expectGet(`${BASE}/snapshots/detail`);
  });

  test("GETs /snapshots/detail with no query string for an empty volume id", async () => {
    await listSnapshots("");
    expectGet(`${BASE}/snapshots/detail`);
  });

  test("GETs /snapshots/detail?volume_id=<encoded id> when scoped to a volume", async () => {
    await listSnapshots("vol 1/a");
    expectGet(`${BASE}/snapshots/detail?volume_id=vol%201%2Fa`);
  });

  test("overlapping scoped and unscoped calls issue two requests", async () => {
    await Promise.all([listSnapshots(), listSnapshots("vol-1"), listSnapshots("vol-1")]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(call(0).url).toBe(`${BASE}/snapshots/detail`);
    expect(call(1).url).toBe(`${BASE}/snapshots/detail?volume_id=vol-1`);
  });
});

describe("listVolumeTypes", () => {
  test("GETs /types", async () => {
    await listVolumeTypes();
    expectGet(`${BASE}/types`);
  });
});

describe("getQuotaSetUsage", () => {
  test("GETs /os-quota-sets/<encoded project id>?usage=True", async () => {
    await getQuotaSetUsage("proj 1/x");
    expectGet(`${BASE}/os-quota-sets/proj%201%2Fx?usage=True`);
  });
});

describe("getVolume", () => {
  test("GETs /volumes/<encoded id>", async () => {
    await getVolume("vol 1/a");
    expectGet(`${BASE}/volumes/vol%201%2Fa`);
  });
});

describe("getSnapshot", () => {
  test("GETs /snapshots/<encoded id>", async () => {
    await getSnapshot("snap 1/a");
    expectGet(`${BASE}/snapshots/snap%201%2Fa`);
  });
});

describe("listMessages", () => {
  test("GETs /messages with no query string when no resource id is given", async () => {
    await listMessages();
    expectGet(`${BASE}/messages`);
  });

  test("GETs /messages?resource_uuid=<encoded id> when scoped to a resource", async () => {
    await listMessages("vol 1/a");
    expectGet(`${BASE}/messages?resource_uuid=vol%201%2Fa`);
  });
});

describe("getBackup", () => {
  test("GETs /backups/<encoded id>", async () => {
    await getBackup("bk 1/a");
    expectGet(`${BASE}/backups/bk%201%2Fa`);
  });
});

describe("getEncryption", () => {
  test("GETs /volumes/<encoded id>/encryption", async () => {
    await getEncryption("vol 1/a");
    expectGet(`${BASE}/volumes/vol%201%2Fa/encryption`);
  });
});

describe("listVolumeTransfers", () => {
  test("GETs /volume-transfers/detail", async () => {
    await listVolumeTransfers();
    expectGet(`${BASE}/volume-transfers/detail`);
  });
});

/* ===========================================================================
 * Writes
 * ========================================================================= */

describe("createVolume", () => {
  test("POSTs the caller's body to /volumes unchanged", async () => {
    await createVolume({
      volume: { size: 10, name: "data", volume_type: "ssd", source_volid: "vol-src" },
    });
    expectWrite(`${BASE}/volumes`, "POST", {
      volume: { size: 10, name: "data", volume_type: "ssd", source_volid: "vol-src" },
    });
  });
});

describe("updateVolume", () => {
  test("PUTs /volumes/<encoded id> with the patch wrapped in `volume`", async () => {
    await updateVolume("vol 1/a", { name: "renamed", description: "d" });
    expectWrite(`${BASE}/volumes/vol%201%2Fa`, "PUT", {
      volume: { name: "renamed", description: "d" },
    });
  });

  test("sends description:null verbatim to clear it", async () => {
    await updateVolume("vol-1", { description: null });
    expectWrite(`${BASE}/volumes/vol-1`, "PUT", { volume: { description: null } });
  });

  test("drops keys the caller left undefined", async () => {
    await updateVolume("vol-1", { name: "n", description: undefined });
    const body = JSON.parse(call().init.body as string);
    expect(body).toEqual({ volume: { name: "n" } });
    expect("description" in body.volume).toBe(false);
  });
});

describe("deleteVolume", () => {
  test("DELETEs /volumes/<encoded id> with no query string by default", async () => {
    await deleteVolume("vol 1/a");
    expectWrite(`${BASE}/volumes/vol%201%2Fa`, "DELETE");
  });

  test("DELETEs /volumes/<id> with no query string when cascade is false", async () => {
    await deleteVolume("vol-1", false);
    expectWrite(`${BASE}/volumes/vol-1`, "DELETE");
  });

  test("DELETEs /volumes/<id>?cascade=true when cascade is true", async () => {
    await deleteVolume("vol-1", true);
    expectWrite(`${BASE}/volumes/vol-1?cascade=true`, "DELETE");
  });
});

describe("setBootable", () => {
  test("POSTs os-set_bootable {bootable:true} to /volumes/<id>/action", async () => {
    await setBootable("vol 1/a", true);
    expectWrite(`${BASE}/volumes/vol%201%2Fa/action`, "POST", {
      "os-set_bootable": { bootable: true },
    });
  });

  test("POSTs os-set_bootable {bootable:false} to clear the flag", async () => {
    await setBootable("vol-1", false);
    expectWrite(`${BASE}/volumes/vol-1/action`, "POST", {
      "os-set_bootable": { bootable: false },
    });
  });
});

describe("revertToSnapshot", () => {
  test("POSTs revert {snapshot_id} to /volumes/<id>/action", async () => {
    await revertToSnapshot("vol 1/a", "snap-1");
    expectWrite(`${BASE}/volumes/vol%201%2Fa/action`, "POST", {
      revert: { snapshot_id: "snap-1" },
    });
  });
});

describe("uploadToImage", () => {
  test("POSTs the full body wrapped in os-volume_upload_image to /volumes/<id>/action", async () => {
    await uploadToImage("vol 1/a", {
      image_name: "img",
      disk_format: "qcow2",
      container_format: "bare",
      force: true,
      visibility: "private",
    });
    expectWrite(`${BASE}/volumes/vol%201%2Fa/action`, "POST", {
      "os-volume_upload_image": {
        image_name: "img",
        disk_format: "qcow2",
        container_format: "bare",
        force: true,
        visibility: "private",
      },
    });
  });

  test("sends only image_name when every optional field is absent", async () => {
    await uploadToImage("vol-1", { image_name: "img" });
    expectWrite(`${BASE}/volumes/vol-1/action`, "POST", {
      "os-volume_upload_image": { image_name: "img" },
    });
  });

  test("sends force:false verbatim when the caller set it", async () => {
    await uploadToImage("vol-1", { image_name: "img", force: false });
    expectWrite(`${BASE}/volumes/vol-1/action`, "POST", {
      "os-volume_upload_image": { image_name: "img", force: false },
    });
  });
});

describe("createVolumeTransfer", () => {
  test("POSTs the caller's body to /volume-transfers", async () => {
    await createVolumeTransfer({ transfer: { volume_id: "vol-1", name: "hand-off" } });
    expectWrite(`${BASE}/volume-transfers`, "POST", {
      transfer: { volume_id: "vol-1", name: "hand-off" },
    });
  });

  test("sends no name key when the caller omits it", async () => {
    await createVolumeTransfer({ transfer: { volume_id: "vol-1" } });
    expectWrite(`${BASE}/volume-transfers`, "POST", { transfer: { volume_id: "vol-1" } });
  });
});

describe("deleteVolumeTransfer", () => {
  test("DELETEs /volume-transfers/<encoded id>", async () => {
    await deleteVolumeTransfer("tr 1/a");
    expectWrite(`${BASE}/volume-transfers/tr%201%2Fa`, "DELETE");
  });
});

describe("resetStatus", () => {
  test("POSTs os-reset_status {status} to /volumes/<id>/action", async () => {
    await resetStatus("vol 1/a", "available");
    expectWrite(`${BASE}/volumes/vol%201%2Fa/action`, "POST", {
      "os-reset_status": { status: "available" },
    });
  });
});

describe("migrateVolume", () => {
  test("POSTs os-migrate_volume {host} to /volumes/<id>/action", async () => {
    await migrateVolume("vol 1/a", "node2@rbd#rbd");
    expectWrite(`${BASE}/volumes/vol%201%2Fa/action`, "POST", {
      "os-migrate_volume": { host: "node2@rbd#rbd" },
    });
  });
});

describe("forceDelete", () => {
  test("POSTs os-force_delete with an empty object to /volumes/<id>/action", async () => {
    await forceDelete("vol 1/a");
    expectWrite(`${BASE}/volumes/vol%201%2Fa/action`, "POST", { "os-force_delete": {} });
  });
});
