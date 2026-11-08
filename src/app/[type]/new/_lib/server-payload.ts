/**
 * server-payload.ts — PURE form→Nova mapping for the Instance create screen.
 *
 * `buildServerCreatePayload(form)` maps the create form's state onto the exact
 * Nova `POST /servers` request body. It is intentionally side-effect-free and
 * import-safe from Node (vitest) so tests can assert the wire shape without a
 * browser or a backend. `startSingleServerCreate` in src/hooks/use-create-server.ts
 * submits the result.
 *
 * Key wire facts encoded here (easy to get wrong, hence called out):
 *  - `OS-SCH-HNT:scheduler_hints` is a SIBLING of `server`, never nested inside.
 *  - `security_groups` is an array of OBJECTS `{ name }`, not bare strings.
 *  - `key_name` is the keypair NAME (not its id).
 *  - `user_data` is BASE64-encoded (UTF-8 safe).
 *  - `delete_on_termination` defaults to FALSE everywhere (destructive if true).
 *  - For volume/snapshot boot, `imageRef` is "" and the boot disk is a BDM v2.
 *  - For `snapshot-image` boot (an instance snapshot whose Glance record carries
 *    its own block_device_mapping), `imageRef` carries the uuid and there is no
 *    boot BDM at all — Nova expands the image's own mapping into one volume per
 *    backing Cinder snapshot.
 *  - `adminPass` (password-inject auth) is NOT emitted. Root-password injection is
 *    not offered: Nova's change-password action answers 501 when the hypervisor
 *    driver cannot set a password (upstream source; not observed). The create
 *    screen authenticates by `key_name` only.
 *  - OS-DCF:diskConfig / personality are deliberately NOT emitted.
 */

/* --------------------------------- inputs --------------------------------- */

/**
 * `snapshot-image` is NOT a fourth tab. It is the image tab when the chosen
 * image is a boot-from-volume INSTANCE SNAPSHOT — a Glance record whose own
 * `block_device_mapping` property defines the disks. It has to be its own member
 * because it differs from `image` on BOTH axes the builder otherwise ties
 * together: `imageRef` carries the uuid AND a (data-volume-only) BDM array may
 * still be present.
 */
export type BootSource = "image" | "volume" | "snapshot" | "snapshot-image";

/**
 * One network attachment. Mutually exclusive shapes:
 *  - `{ uuid, fixedIp? }` — attach to a network (Neutron picks the IP unless a
 *    fixed IP is given).
 *  - `{ port }` — attach a pre-created Neutron port (carries its own IP / SGs).
 */
export interface NetworkAttachment {
  uuid?: string;
  port?: string;
  fixedIp?: string;
}

/**
 * Network assignment for the instance:
 *  - `"auto"` — let Nova pick (single tenant network).
 *  - `"none"` — no NIC.
 *  - `NetworkAttachment[]` — explicit list (≥ 1).
 */
export type NetworkAssignment = "auto" | "none" | NetworkAttachment[];

/** A blank data volume created and attached alongside the instance (Advanced). */
export interface DataVolumeSpec {
  /** Size in GB. */
  size: number;
  /** Destroy the volume with the instance. Default false (kept). */
  deleteOnTermination?: boolean;
}

export interface ServerCreateForm {
  /** Instance name (required). */
  name: string;
  /** Flavor id / uuid (required). */
  flavorRef: string;

  /** Boot path. */
  bootSource: BootSource;
  /** Image uuid — required when bootSource === "image". */
  imageRef?: string;
  /** Existing bootable volume uuid — required when bootSource === "volume". */
  bootVolumeId?: string;
  /** Snapshot uuid — required when bootSource === "snapshot". */
  snapshotId?: string;
  /**
   * Boot-volume size in GB. Used when a NEW boot volume is created:
   * image boot (new-volume-from-image) and snapshot boot. Ignored for
   * boot-from-existing-volume.
   */
  bootVolumeSize?: number;
  /** Destroy the boot volume with the instance. Default false. */
  bootDeleteOnTermination?: boolean;

  /** Connectivity. */
  networks: NetworkAssignment;

  /** Keypair NAME (not id). Optional. */
  keyName?: string;
  /** Security-group NAMES. Defaults to ["default"] when omitted/empty. */
  securityGroups?: string[];

  /** Availability zone. Optional. */
  availabilityZone?: string;
  /** Raw cloud-init text — base64-encoded into the payload. Optional. */
  userData?: string;
  /** Free-form string→string metadata. Optional. */
  metadata?: Record<string, string>;
  /** Instance count. Mapped to min_count = max_count = count in the Nova body. Defaults to 1. */
  count?: number;
  /** Free-form description. Optional. */
  description?: string;
  /** Instance tags. Optional. */
  tags?: string[];
  /** Server-group uuid → scheduler_hints.group. Optional. */
  serverGroupId?: string;
  /** Extra blank data volumes (Advanced). Optional. */
  dataVolumes?: DataVolumeSpec[];
}

/* --------------------------------- output --------------------------------- */

export interface BlockDeviceMappingV2 {
  boot_index: number;
  uuid?: string;
  source_type: "image" | "volume" | "snapshot" | "blank";
  destination_type: "volume" | "local";
  volume_size?: number;
  delete_on_termination: boolean;
}

export interface NovaNetwork {
  uuid?: string;
  port?: string;
  fixed_ip?: string;
}

export interface NovaServerBody {
  name: string;
  flavorRef: string;
  imageRef: string;
  networks: NovaNetwork[] | "auto" | "none";
  min_count: number;
  max_count: number;
  block_device_mapping_v2?: BlockDeviceMappingV2[];
  key_name?: string;
  security_groups?: { name: string }[];
  availability_zone?: string;
  user_data?: string;
  metadata?: Record<string, string>;
  description?: string;
  tags?: string[];
}

export interface SchedulerHints {
  group?: string;
}

export interface ServerCreatePayload {
  server: NovaServerBody;
  "OS-SCH-HNT:scheduler_hints"?: SchedulerHints;
}

/* -------------------------------- helpers --------------------------------- */

/** UTF-8-safe base64 encode that works in the browser and in Node (vitest). */
export function encodeUserData(raw: string): string {
  if (typeof globalThis.Buffer !== "undefined") {
    return globalThis.Buffer.from(raw, "utf-8").toString("base64");
  }
  // Browser path: encodeURIComponent → percent bytes → binary string → btoa.
  const bytes = encodeURIComponent(raw).replace(/%([0-9A-F]{2})/g, (_, h) =>
    String.fromCharCode(parseInt(h, 16)),
  );
  return btoa(bytes);
}

/**
 * Port attach-mode detector. True when the assignment is an explicit list and
 * ANY entry attaches a pre-created Neutron port. In that mode the port owns its
 * security groups and Nova returns 400 if `security_groups` is sent alongside a
 * `port` — so the payload must OMIT `security_groups` entirely. Other network
 * modes ("auto"/"none"/uuid-only lists) are unaffected.
 */
function hasPortAttachment(assignment: NetworkAssignment): boolean {
  if (assignment === "auto" || assignment === "none") return false;
  return assignment.some((n) => Boolean(n.port));
}

function mapNetworks(assignment: NetworkAssignment): NovaNetwork[] | "auto" | "none" {
  if (assignment === "auto" || assignment === "none") return assignment;
  return assignment.map((n) => {
    if (n.port) return { port: n.port };
    const out: NovaNetwork = { uuid: n.uuid };
    if (n.fixedIp && n.fixedIp.trim()) out.fixed_ip = n.fixedIp.trim();
    return out;
  });
}

/** Build the boot block-device-mapping entry for the chosen source, or null. */
function bootBdm(form: ServerCreateForm): BlockDeviceMappingV2 | null {
  const del = form.bootDeleteOnTermination ?? false;
  switch (form.bootSource) {
    case "volume":
      // Boot from an EXISTING volume — no volume_size (the volume already sized).
      return {
        boot_index: 0,
        uuid: form.bootVolumeId,
        source_type: "volume",
        destination_type: "volume",
        delete_on_termination: del,
      };
    case "snapshot":
      // New boot volume CREATED from a snapshot.
      return {
        boot_index: 0,
        uuid: form.snapshotId,
        source_type: "snapshot",
        destination_type: "volume",
        volume_size: form.bootVolumeSize,
        delete_on_termination: del,
      };
    case "snapshot-image":
      // No boot BDM at all. Nova expands the image's OWN block_device_mapping
      // into one volume per backing Cinder snapshot, sized and flagged as they
      // were recorded at snapshot time.
      //
      // Sending an explicit boot-index-0 image BDM here does not error — Nova's
      // `_check_and_transform_bdm` filters exactly that entry out when the image
      // defines its own root (`not_image_and_root_bdm`) and the image-defined
      // mapping wins. But the request would then STATE a boot-volume size and a
      // `delete_on_termination` the backend discards, and the second of those is
      // destructive. The honest request omits what it cannot decide.
      return null;
    case "image":
      // This screen always provisions a new persistent boot volume from the image
      // (new-volume-from-image). The boot sources it exposes are: image→new-volume
      // / existing-volume / volume snapshot, plus the `snapshot-image` variant of
      // the image tab above. It has no ephemeral image boot surface.
      //
      // The branch below (bootVolumeSize == null → return null, no BDM) is the
      // ephemeral-image-boot path. It is intentionally NOT exercised by this UI.
      // A screen that exposes ephemeral image boot must also pass an ephemeral
      // flag to `bootModeFor` in validate.ts so the correct floor check
      // (disk-flavor, not disk-volume) is applied.
      if (form.bootVolumeSize == null) return null; // ephemeral image boot → no BDM
      return {
        boot_index: 0,
        uuid: form.imageRef,
        source_type: "image",
        destination_type: "volume",
        volume_size: form.bootVolumeSize,
        delete_on_termination: del,
      };
    default:
      return null;
  }
}

/* -------------------------------- builder --------------------------------- */

/**
 * Map the create form to the exact Nova `POST /servers` body.
 *
 * @throws never — callers validate first (see flavor-floor + the form's own
 * required-field checks). This function trusts its input and produces the wire
 * shape; missing required ids surface as `undefined` in the BDM/imageRef so the
 * backend rejects them rather than this silently inventing values.
 */
export function buildServerCreatePayload(form: ServerCreateForm): ServerCreatePayload {
  const isImageBoot = form.bootSource === "image";
  // The boot-from-volume instance-snapshot path: the uuid rides in `imageRef`
  // and there is no boot BDM, so Nova reads the image's own mapping.
  const isSnapshotImageBoot = form.bootSource === "snapshot-image";

  const server: NovaServerBody = {
    name: form.name,
    flavorRef: form.flavorRef,
    // imageRef carries the real image uuid on two paths: ephemeral image boot
    // (bootSource==="image" with no bootVolumeSize → no BDM, image boots
    // in-place), and `snapshot-image`, where Nova must resolve the image to
    // expand its own block_device_mapping.
    //
    // Everywhere a boot BDM IS present we send "" (empty string, not
    // null/omitted) — what skyline-console and Horizon send, and unambiguously
    // safe. Nova does not reject a non-empty imageRef alongside a boot BDM:
    // `servers.py::_image_from_req_data` through `BlockDeviceDict.from_api`,
    // `_check_and_transform_bdm` and `_validate_bdm` contains no such rejection
    // (upstream source; not observed). The only related error is the inverse —
    // `source_type: "image"` with `destination_type: "local"` is refused unless
    // an image uuid was specified at boot_index 0. The `snapshot-image` shape
    // below depends on that.
    imageRef:
      isSnapshotImageBoot || (isImageBoot && form.bootVolumeSize == null)
        ? (form.imageRef ?? "")
        : "",
    networks: mapNetworks(form.networks),
    // Single Count field → Nova batch keys are always equal (min_count = max_count).
    min_count: form.count ?? 1,
    max_count: form.count ?? 1,
  };

  // ---- block_device_mapping_v2 (boot + any blank data volumes) ----
  const bdms: BlockDeviceMappingV2[] = [];
  const boot = bootBdm(form);
  if (boot) bdms.push(boot);
  for (const dv of form.dataVolumes ?? []) {
    bdms.push({
      boot_index: -1,
      source_type: "blank",
      destination_type: "volume",
      volume_size: dv.size,
      delete_on_termination: dv.deleteOnTermination ?? false,
    });
  }
  if (bdms.length) server.block_device_mapping_v2 = bdms;

  // ---- recommended / defaulted ----
  if (form.keyName) {
    server.key_name = form.keyName;
  }

  // Port attach-mode: a pre-created port carries its own security groups. Nova
  // returns 400 if `security_groups` is sent alongside a `port`, so omit the key
  // entirely. All other modes keep the explicit/default behavior.
  if (!hasPortAttachment(form.networks)) {
    const sgs = (form.securityGroups ?? []).filter((s) => s.trim());
    // Nova defaults to "default" when omitted; we make it explicit for clarity.
    server.security_groups = (sgs.length ? sgs : ["default"]).map((name) => ({ name }));
  }

  if (form.availabilityZone) server.availability_zone = form.availabilityZone;

  if (form.userData && form.userData.length) {
    server.user_data = encodeUserData(form.userData);
  }

  if (form.metadata && Object.keys(form.metadata).length) {
    server.metadata = form.metadata;
  }

  if (form.description) server.description = form.description;
  const tags = (form.tags ?? []).map((t) => t.trim()).filter(Boolean);
  if (tags.length) server.tags = tags;

  const payload: ServerCreatePayload = { server };

  // ---- scheduler_hints — SIBLING of server, never nested ----
  if (form.serverGroupId) {
    payload["OS-SCH-HNT:scheduler_hints"] = { group: form.serverGroupId };
  }

  return payload;
}
