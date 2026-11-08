/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  buildServerCreatePayload,
  encodeUserData,
  type ServerCreateForm,
} from "./server-payload";

/**
 * Payload mapping unit tests for the Instance create screen. They assert the
 * Nova `POST /servers` wire shape, not the implementation.
 */

/** Minimal valid image-boot form (ephemeral image boot — no bootVolumeSize). */
function baseImageForm(over: Partial<ServerCreateForm> = {}): ServerCreateForm {
  return {
    name: "web-01",
    flavorRef: "flavor-uuid-1",
    bootSource: "image",
    imageRef: "image-uuid-9",
    networks: "auto",
    ...over,
  };
}

describe("encodeUserData", () => {
  it("produces valid base64 that round-trips ASCII", () => {
    const raw = "#cloud-config\npackages:\n  - nginx\n";
    const encoded = encodeUserData(raw);
    // valid base64 charset
    expect(encoded).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    // round-trips
    expect(Buffer.from(encoded, "base64").toString("utf-8")).toBe(raw);
  });

  it("is UTF-8 safe (multi-byte characters survive round-trip)", () => {
    const raw = "name: café — naïve ☃ \u{1F600}";
    const encoded = encodeUserData(raw);
    expect(Buffer.from(encoded, "base64").toString("utf-8")).toBe(raw);
  });

  it("encodes empty string to empty base64", () => {
    expect(encodeUserData("")).toBe("");
  });
});

describe("buildServerCreatePayload — wrapping & scheduler_hints", () => {
  it("wraps the body under `server`", () => {
    const payload = buildServerCreatePayload(baseImageForm());
    expect(payload).toHaveProperty("server");
    expect(payload.server.name).toBe("web-01");
  });

  it("omits scheduler_hints entirely when no server group is set", () => {
    const payload = buildServerCreatePayload(baseImageForm());
    expect(payload).not.toHaveProperty("OS-SCH-HNT:scheduler_hints");
  });

  it("emits OS-SCH-HNT:scheduler_hints as a SIBLING of server (never nested)", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ serverGroupId: "sg-group-uuid" }),
    );
    // sibling of server
    expect(payload["OS-SCH-HNT:scheduler_hints"]).toEqual({ group: "sg-group-uuid" });
    // never nested inside server
    expect("OS-SCH-HNT:scheduler_hints" in payload.server).toBe(false);
  });
});

describe("buildServerCreatePayload — imageRef", () => {
  it("carries the real image uuid for ephemeral image boot", () => {
    const payload = buildServerCreatePayload(baseImageForm({ imageRef: "img-42" }));
    expect(payload.server.imageRef).toBe("img-42");
  });

  it("is \"\" for volume boot", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ bootSource: "volume", bootVolumeId: "vol-1", imageRef: undefined }),
    );
    expect(payload.server.imageRef).toBe("");
  });

  it("is \"\" for snapshot boot", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({
        bootSource: "snapshot",
        snapshotId: "snap-1",
        bootVolumeSize: 20,
        imageRef: undefined,
      }),
    );
    expect(payload.server.imageRef).toBe("");
  });
});

describe("buildServerCreatePayload — security_groups", () => {
  it("defaults to [{name:'default'}] when none chosen", () => {
    const payload = buildServerCreatePayload(baseImageForm());
    expect(payload.server.security_groups).toEqual([{ name: "default" }]);
  });

  it("defaults to [{name:'default'}] when an empty array is given", () => {
    const payload = buildServerCreatePayload(baseImageForm({ securityGroups: [] }));
    expect(payload.server.security_groups).toEqual([{ name: "default" }]);
  });

  it("maps chosen names to {name} OBJECTS, never bare strings", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ securityGroups: ["web", "ssh"] }),
    );
    expect(payload.server.security_groups).toEqual([
      { name: "web" },
      { name: "ssh" },
    ]);
    // no bare strings
    for (const sg of payload.server.security_groups ?? []) {
      expect(typeof sg).toBe("object");
    }
  });

  it("drops blank/whitespace-only group names", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ securityGroups: ["web", "   ", ""] }),
    );
    expect(payload.server.security_groups).toEqual([{ name: "web" }]);
  });

  // --- port attach-mode omits security_groups (Nova 400 otherwise) ---

  it("OMITS security_groups entirely in port attach-mode (a port carries its own SGs)", () => {
    // A pre-created port owns its security groups; Nova returns 400 if
    // `security_groups` is sent alongside a `port`. The key must be ABSENT.
    const payload = buildServerCreatePayload(
      baseImageForm({ networks: [{ port: "port-7" }] }),
    );
    expect("security_groups" in payload.server).toBe(false);
    expect(payload.server.security_groups).toBeUndefined();
  });

  it("OMITS security_groups even when the user explicitly chose SGs, if ANY network is port-based", () => {
    // Mixed list: one uuid network + one port. The port presence forces omission.
    const payload = buildServerCreatePayload(
      baseImageForm({
        networks: [{ uuid: "net-1" }, { port: "port-7" }],
        securityGroups: ["web", "ssh"],
      }),
    );
    expect("security_groups" in payload.server).toBe(false);
  });

  it("STILL defaults to [{name:'default'}] for a uuid-only network list (no port present)", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ networks: [{ uuid: "net-1" }] }),
    );
    expect(payload.server.security_groups).toEqual([{ name: "default" }]);
  });

  it("STILL passes explicit SGs through for a uuid-only network list", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ networks: [{ uuid: "net-1" }], securityGroups: ["web", "ssh"] }),
    );
    expect(payload.server.security_groups).toEqual([{ name: "web" }, { name: "ssh" }]);
  });

  it("STILL defaults to [{name:'default'}] for 'auto'/'none' network modes", () => {
    expect(
      buildServerCreatePayload(baseImageForm({ networks: "auto" })).server.security_groups,
    ).toEqual([{ name: "default" }]);
    expect(
      buildServerCreatePayload(baseImageForm({ networks: "none" })).server.security_groups,
    ).toEqual([{ name: "default" }]);
  });
});

describe("buildServerCreatePayload — key_name", () => {
  it("emits the keypair NAME", () => {
    const payload = buildServerCreatePayload(baseImageForm({ keyName: "my-key" }));
    expect(payload.server.key_name).toBe("my-key");
  });

  it("omits key_name when not provided", () => {
    const payload = buildServerCreatePayload(baseImageForm());
    expect(payload.server).not.toHaveProperty("key_name");
  });
});

describe("buildServerCreatePayload — networks", () => {
  it("passes through 'auto'", () => {
    expect(buildServerCreatePayload(baseImageForm({ networks: "auto" })).server.networks).toBe(
      "auto",
    );
  });

  it("passes through 'none'", () => {
    expect(buildServerCreatePayload(baseImageForm({ networks: "none" })).server.networks).toBe(
      "none",
    );
  });

  it("maps specific networks to {uuid} elements", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ networks: [{ uuid: "net-1" }, { uuid: "net-2" }] }),
    );
    expect(payload.server.networks).toEqual([{ uuid: "net-1" }, { uuid: "net-2" }]);
  });

  it("includes fixed_ip when given (trimmed)", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ networks: [{ uuid: "net-1", fixedIp: " 10.0.0.5 " }] }),
    );
    expect(payload.server.networks).toEqual([{ uuid: "net-1", fixed_ip: "10.0.0.5" }]);
  });

  it("maps a pre-created port to {port}", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ networks: [{ port: "port-7" }] }),
    );
    expect(payload.server.networks).toEqual([{ port: "port-7" }]);
  });
});

describe("buildServerCreatePayload — user_data", () => {
  it("base64-encodes user_data", () => {
    const raw = "#cloud-config\n";
    const payload = buildServerCreatePayload(baseImageForm({ userData: raw }));
    expect(payload.server.user_data).toBe(encodeUserData(raw));
    expect(Buffer.from(payload.server.user_data!, "base64").toString("utf-8")).toBe(raw);
  });

  it("omits user_data when empty", () => {
    const payload = buildServerCreatePayload(baseImageForm({ userData: "" }));
    expect(payload.server).not.toHaveProperty("user_data");
  });
});

describe("buildServerCreatePayload — min_count / max_count", () => {
  it("defaults both to 1", () => {
    const payload = buildServerCreatePayload(baseImageForm());
    expect(payload.server.min_count).toBe(1);
    expect(payload.server.max_count).toBe(1);
  });

  it("maps a single count to equal min_count and max_count", () => {
    const payload = buildServerCreatePayload(baseImageForm({ count: 5 }));
    expect(payload.server.min_count).toBe(5);
    expect(payload.server.max_count).toBe(5);
  });
});

describe("buildServerCreatePayload — hidden fields never emitted", () => {
  it("never emits adminPass, OS-DCF:diskConfig or personality", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({
        serverGroupId: "g1",
        keyName: "k",
        userData: "x",
        metadata: { a: "b" },
      }),
    );
    const server = payload.server;
    // adminPass has no field on ServerCreateForm at all (root-password injection
    // is not offered) — this guards against it being reintroduced on the wire type.
    expect("adminPass" in server).toBe(false);
    expect("OS-DCF:diskConfig" in server).toBe(false);
    expect("personality" in server).toBe(false);
    // also not on the top-level payload
    expect("adminPass" in payload).toBe(false);
    expect("personality" in payload).toBe(false);
  });
});

describe("buildServerCreatePayload — optional fields omitted when empty", () => {
  it("omits metadata, description, tags, config_drive, availability_zone when empty", () => {
    const payload = buildServerCreatePayload(baseImageForm());
    const server = payload.server;
    expect(server).not.toHaveProperty("metadata");
    expect(server).not.toHaveProperty("description");
    expect(server).not.toHaveProperty("tags");
    expect(server).not.toHaveProperty("config_drive");
    expect(server).not.toHaveProperty("availability_zone");
  });

  it("omits metadata when an empty object is given", () => {
    const payload = buildServerCreatePayload(baseImageForm({ metadata: {} }));
    expect(payload.server).not.toHaveProperty("metadata");
  });

  it("omits tags when only blank tags are given", () => {
    const payload = buildServerCreatePayload(baseImageForm({ tags: ["  ", ""] }));
    expect(payload.server).not.toHaveProperty("tags");
  });

  it("includes optional fields when set (and trims tags)", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({
        metadata: { env: "prod" },
        description: "frontend node",
        tags: [" web ", "edge"],
        availabilityZone: "nova",
      }),
    );
    expect(payload.server.metadata).toEqual({ env: "prod" });
    expect(payload.server.description).toBe("frontend node");
    expect(payload.server.tags).toEqual(["web", "edge"]);
    expect(payload.server.availability_zone).toBe("nova");
  });
});

describe("buildServerCreatePayload — imageRef BDM-aware", () => {
  it("image→new-volume sends imageRef='' and an image boot BDM", () => {
    const p = buildServerCreatePayload({
      name: "a",
      flavorRef: "f",
      bootSource: "image",
      imageRef: "img-1",
      bootVolumeSize: 40,
      networks: [{ uuid: "n" }],
    });
    expect(p.server.imageRef).toBe("");
    expect(p.server.block_device_mapping_v2?.[0]).toMatchObject({
      source_type: "image",
      uuid: "img-1",
      boot_index: 0,
    });
  });

  it("ephemeral image (no bootVolumeSize) keeps imageRef and emits no boot BDM", () => {
    const p = buildServerCreatePayload({
      name: "a",
      flavorRef: "f",
      bootSource: "image",
      imageRef: "img-1",
      networks: "none",
    });
    expect(p.server.imageRef).toBe("img-1");
    expect(p.server.block_device_mapping_v2).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- *
 * Boot-from-volume INSTANCE SNAPSHOT — the image's own bdm defines the disks.
 * -------------------------------------------------------------------------- */

describe("buildServerCreatePayload — snapshot-image boot", () => {
  const snapForm = (over: Partial<ServerCreateForm> = {}): ServerCreateForm => ({
    name: "web-01",
    flavorRef: "flavor-uuid-1",
    bootSource: "snapshot-image",
    imageRef: "bfv-snapshot-image-1",
    networks: "auto",
    ...over,
  });

  // Nova resolves the image from `imageRef` and expands its own
  // block_device_mapping into one volume per backing snapshot.
  it("carries the image uuid in imageRef, not in a BDM", () => {
    const { server } = buildServerCreatePayload(snapForm());
    expect(server.imageRef).toBe("bfv-snapshot-image-1");
    expect(server).not.toHaveProperty("block_device_mapping_v2");
  });

  // Sending a boot-index-0 image BDM here does not error — Nova filters it —
  // but it would state a boot-volume size and a delete rule the backend
  // discards, and the second of those is destructive.
  it("emits no boot BDM even when a size and a delete rule are supplied", () => {
    const { server } = buildServerCreatePayload(
      snapForm({ bootVolumeSize: 40, bootDeleteOnTermination: true }),
    );
    expect(server.imageRef).toBe("bfv-snapshot-image-1");
    expect(server.block_device_mapping_v2).toBeUndefined();
  });

  // Data volumes at boot_index -1 coexist with the image-defined root: the
  // merge keys on device_name, and the image root still supplies boot_index 0.
  it("keeps blank data volumes alongside the image-defined root", () => {
    const { server } = buildServerCreatePayload(
      snapForm({ dataVolumes: [{ size: 100, deleteOnTermination: false }] }),
    );
    expect(server.imageRef).toBe("bfv-snapshot-image-1");
    expect(server.block_device_mapping_v2).toEqual([
      {
        boot_index: -1,
        source_type: "blank",
        destination_type: "volume",
        volume_size: 100,
        delete_on_termination: false,
      },
    ]);
  });
});

describe("buildServerCreatePayload — BDM v2", () => {
  it("ephemeral image boot (no bootVolumeSize) emits NO block_device_mapping_v2", () => {
    const payload = buildServerCreatePayload(baseImageForm());
    expect(payload.server).not.toHaveProperty("block_device_mapping_v2");
  });

  it("boot-from-volume → existing-volume BDM with no volume_size", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ bootSource: "volume", bootVolumeId: "vol-1", imageRef: undefined }),
    );
    const bdm = payload.server.block_device_mapping_v2!;
    expect(bdm).toHaveLength(1);
    expect(bdm[0]).toEqual({
      boot_index: 0,
      uuid: "vol-1",
      source_type: "volume",
      destination_type: "volume",
      delete_on_termination: false,
    });
    expect(bdm[0]).not.toHaveProperty("volume_size");
  });

  it("boot-from-snapshot → snapshot BDM with volume_size", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({
        bootSource: "snapshot",
        snapshotId: "snap-1",
        bootVolumeSize: 40,
        imageRef: undefined,
      }),
    );
    const bdm = payload.server.block_device_mapping_v2![0];
    expect(bdm).toEqual({
      boot_index: 0,
      uuid: "snap-1",
      source_type: "snapshot",
      destination_type: "volume",
      volume_size: 40,
      delete_on_termination: false,
    });
  });

  it("image→new-volume → image BDM with volume_size", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({ imageRef: "img-7", bootVolumeSize: 30 }),
    );
    const bdm = payload.server.block_device_mapping_v2![0];
    expect(bdm).toEqual({
      boot_index: 0,
      uuid: "img-7",
      source_type: "image",
      destination_type: "volume",
      volume_size: 30,
      delete_on_termination: false,
    });
  });

  it("delete_on_termination defaults to FALSE in every boot BDM (destructive-if-true)", () => {
    const volume = buildServerCreatePayload(
      baseImageForm({ bootSource: "volume", bootVolumeId: "v" }),
    ).server.block_device_mapping_v2![0];
    const snapshot = buildServerCreatePayload(
      baseImageForm({ bootSource: "snapshot", snapshotId: "s", bootVolumeSize: 10 }),
    ).server.block_device_mapping_v2![0];
    const image = buildServerCreatePayload(
      baseImageForm({ bootVolumeSize: 10 }),
    ).server.block_device_mapping_v2![0];
    expect(volume.delete_on_termination).toBe(false);
    expect(snapshot.delete_on_termination).toBe(false);
    expect(image.delete_on_termination).toBe(false);
  });

  it("delete_on_termination flows through when explicitly true", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({
        bootSource: "volume",
        bootVolumeId: "v",
        bootDeleteOnTermination: true,
      }),
    );
    expect(payload.server.block_device_mapping_v2![0].delete_on_termination).toBe(true);
  });

  it("appends blank data-volume BDMs (boot_index -1, default delete_on_termination false)", () => {
    const payload = buildServerCreatePayload(
      baseImageForm({
        bootVolumeSize: 20,
        dataVolumes: [{ size: 50 }, { size: 100, deleteOnTermination: true }],
      }),
    );
    const bdms = payload.server.block_device_mapping_v2!;
    expect(bdms).toHaveLength(3); // boot + 2 data
    expect(bdms[1]).toEqual({
      boot_index: -1,
      source_type: "blank",
      destination_type: "volume",
      volume_size: 50,
      delete_on_termination: false,
    });
    expect(bdms[2].delete_on_termination).toBe(true);
  });
});
