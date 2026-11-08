/**
 * use-create-volume.test.ts — unit tests for the Create-Volume payload
 * mapping (`buildCreateVolumeBody`): the source-type branch → the correct
 * POST {cinder}/volumes body (pure — no network, no polling), plus
 * `startVolumeCreate`'s accepted lifecycle (Cinder + the operations store are
 * exercised for real there — see the bottom describe).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Cinder is MOCKED for the `startVolumeCreate` sync tests below (no real
// network); the pure body-mapping / predicate tests above never touch it.
vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    createVolume: vi.fn(),
    getVolume: vi.fn(),
  };
});

import * as cinder from "@/lib/openstack/cinder";
import { getQueryClient } from "@/lib/query-client";
import { useOperationsStore } from "@/lib/notifications";
import {
  type VolumeCreateForm,
  buildCreateVolumeBody,
  volumeCreateErrorBody,
  startVolumeCreate,
} from "./use-create-volume";

const mockCreateVolume = vi.mocked(cinder.createVolume);
const mockGetVolume = vi.mocked(cinder.getVolume);

function form(over: Partial<VolumeCreateForm> = {}): VolumeCreateForm {
  return { name: "data-prod-02", size: 100, ...over };
}

describe("buildCreateVolumeBody — source-type branch", () => {
  it("empty volume → no source key set", () => {
    const body = buildCreateVolumeBody(form()).volume;
    expect(body.imageRef).toBeUndefined();
    expect(body.snapshot_id).toBeUndefined();
    expect(body.source_volid).toBeUndefined();
    expect(body.size).toBe(100);
  });

  it("from image → imageRef only (the bootable source)", () => {
    const body = buildCreateVolumeBody(form({ imageRef: "img-uuid" })).volume;
    expect(body.imageRef).toBe("img-uuid");
    expect(body.snapshot_id).toBeUndefined();
    expect(body.source_volid).toBeUndefined();
  });

  it("from snapshot → snapshot_id only", () => {
    const body = buildCreateVolumeBody(form({ snapshotId: "snap-uuid" })).volume;
    expect(body.snapshot_id).toBe("snap-uuid");
    expect(body.imageRef).toBeUndefined();
    expect(body.source_volid).toBeUndefined();
  });

  it("clone volume → source_volid only", () => {
    const body = buildCreateVolumeBody(form({ sourceVolid: "vol-uuid" })).volume;
    expect(body.source_volid).toBe("vol-uuid");
    expect(body.imageRef).toBeUndefined();
    expect(body.snapshot_id).toBeUndefined();
  });
});

describe("buildCreateVolumeBody — passthrough + trimming", () => {
  it("passes volume type and AZ through", () => {
    const body = buildCreateVolumeBody(
      form({ volumeType: "SSD · high-IOPS", availabilityZone: "fra1-b" }),
    ).volume;
    expect(body.volume_type).toBe("SSD · high-IOPS");
    expect(body.availability_zone).toBe("fra1-b");
  });

  it("trims name and description; empties collapse to undefined", () => {
    const body = buildCreateVolumeBody(
      form({ name: "  vol-x  ", description: "  hi  " }),
    ).volume;
    expect(body.name).toBe("vol-x");
    expect(body.description).toBe("hi");

    const blank = buildCreateVolumeBody(form({ name: "   ", description: "   " })).volume;
    expect(blank.name).toBeUndefined();
    expect(blank.description).toBeUndefined();
  });

  it("omits an empty metadata map, keeps a populated one", () => {
    expect(buildCreateVolumeBody(form({ metadata: {} })).volume.metadata).toBeUndefined();
    expect(
      buildCreateVolumeBody(form({ metadata: { env: "prod" } })).volume.metadata,
    ).toEqual({ env: "prod" });
  });

  it("omits empty optional source / type / AZ strings rather than sending ''", () => {
    const body = buildCreateVolumeBody(
      form({ volumeType: "", availabilityZone: "", imageRef: "", snapshotId: "", sourceVolid: "" }),
    ).volume;
    expect(body.volume_type).toBeUndefined();
    expect(body.availability_zone).toBeUndefined();
    expect(body.imageRef).toBeUndefined();
    expect(body.snapshot_id).toBeUndefined();
    expect(body.source_volid).toBeUndefined();
  });

  it("always wraps the payload under the `volume` envelope with size", () => {
    const payload = buildCreateVolumeBody(form({ size: 250 }));
    expect(payload).toHaveProperty("volume");
    expect(payload.volume.size).toBe(250);
  });
});

describe("volumeCreateErrorBody — create-error voice", () => {
  // `We couldn’t create the {resource}. {verbatim fault}`.
  it("frames the verbatim backend fault (no service name, no HTTP code)", () => {
    expect(
      volumeCreateErrorBody("Quota exceeded: this project has reached its 20 TB volume limit."),
    ).toBe(
      "We couldn’t create the volume. Quota exceeded: this project has reached its 20 TB volume limit.",
    );
  });

  it("falls back to a calm first-person-plural line when the backend gave no message", () => {
    expect(volumeCreateErrorBody(undefined)).toBe(
      "We couldn’t create the volume. Please try again.",
    );
    expect(volumeCreateErrorBody("")).toBe(
      "We couldn’t create the volume. Please try again.",
    );
  });
});

/**
 * Cinder returns the volume in `creating`, so the create ends at ACCEPTANCE: the
 * toast reports that the volume is being created and the Volumes table's own
 * status column carries the rest. A toast that never claims "Created" can
 * never get ahead of a row that still says "Creating".
 */
describe("startVolumeCreate — accepted lifecycle", () => {
  function liveOp() {
    const ops = useOperationsStore.getState().operations;
    return ops[ops.length - 1];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    useOperationsStore.getState().clear();
    mockCreateVolume.mockResolvedValue({ volume: { id: "v-new" } } as never);
  });

  it("ends at acceptance with the state-report title, never claiming success", async () => {
    const handle = startVolumeCreate(form());
    await expect(handle.result).resolves.toBe("v-new");

    expect(liveOp().status).toBe("accepted");
    expect(liveOp().title).toBe("Volume \u201Cdata-prod-02\u201D is being created");
  });

  it("never reads the volume back: acceptance is the terminal outcome", async () => {
    await startVolumeCreate(form()).result;
    expect(mockGetVolume).not.toHaveBeenCalled();
  });

  it("refreshes the list the moment Cinder accepts the POST", async () => {
    const client = getQueryClient();
    const invalidateSpy = vi
      .spyOn(client, "invalidateQueries")
      .mockResolvedValue(undefined);

    await startVolumeCreate(form()).result;

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["volumes"] });
    invalidateSpy.mockRestore();
  });

  it("surfaces a rejected POST as an error, not an acceptance", async () => {
    mockCreateVolume.mockRejectedValue(new Error("Volume quota exceeded."));

    await expect(startVolumeCreate(form()).result).rejects.toThrow();
    expect(liveOp().status).toBe("error");
    expect(liveOp().error).toContain("Volume quota exceeded.");
  });
});
