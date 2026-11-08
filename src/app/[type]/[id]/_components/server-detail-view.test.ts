/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { RESCUE_STATUS, STATUS_MODEL, resolveBootSource } from "./server-detail-view";
import type { ServerVolumeRow } from "./server-detail-view";

/**
 * The instance-detail header's `action-required` state maps to the WARNING
 * treatment (dot + label + note), not an amber pill. The operator note is kept
 * so the header still explains the required action.
 */
describe("STATUS_MODEL — action-required ⇒ warning dot + preserved note", () => {
  it("maps action-required to kind 'warning' (not an 'alert' pill)", () => {
    expect(STATUS_MODEL["action-required"].kind).toBe("warning");
  });

  it("keeps the operator note so the header still explains the action", () => {
    expect(STATUS_MODEL["action-required"].note).toBe("Verify or revert the resize");
  });

  it("uses the 'Confirm resize' label", () => {
    expect(STATUS_MODEL["action-required"].label).toBe("Confirm resize");
  });
});

/**
 * The `action-required` bucket collapses VERIFY_RESIZE and RESCUE, and
 * STATUS_MODEL holds the resize half. A rescued instance is not being resized:
 * it must carry neither the "Confirm resize" label nor the resize note.
 */
describe("RESCUE_STATUS — the rescue half of action-required", () => {
  it("takes the same warning treatment as the resize half", () => {
    expect(RESCUE_STATUS.kind).toBe("warning");
  });

  it("is labelled 'Rescue', matching the /servers list cell", () => {
    expect(RESCUE_STATUS.label).toBe("Rescue");
  });

  it("never borrows the resize note", () => {
    expect(RESCUE_STATUS.note).not.toBe(STATUS_MODEL["action-required"].note);
    expect(RESCUE_STATUS.note).not.toMatch(/resize/i);
  });

  it("points at the way out of rescue", () => {
    expect(RESCUE_STATUS.note).toBe("Unrescue to exit");
  });
});

/**
 * `resolveBootSource` — the Overview "Image" value must always lead somewhere.
 *
 * This product provisions every instance `destination_type: "volume"`, and Nova
 * carries no image ref for a volume-backed server, so the DEFAULT case here is
 * the one where the value would otherwise be the literal text "Boot volume".
 */
describe("resolveBootSource — the Image value always leads somewhere", () => {
  const vol = (over: Partial<ServerVolumeRow> = {}): ServerVolumeRow => ({
    name: "boot-web-prod-01",
    volumeId: "vol-boot-1",
    size: "80 GB",
    device: "/dev/vda",
    role: "boot",
    volumeType: "SSD",
    onDelete: "Delete",
    ...over,
  });

  it("keeps Nova's own image ref when it has one", () => {
    const image = { name: "Ubuntu 24.04 LTS", href: "/images/img-1" };
    expect(resolveBootSource(image, [vol({ sourceImage: { id: "img-other" } })])).toEqual(image);
  });

  it("falls back to the image the BOOT VOLUME was created from, named", () => {
    expect(
      resolveBootSource(
        { name: "Boot volume" },
        [vol({ sourceImage: { id: "img-ubuntu", name: "Ubuntu 24.04 LTS" } })],
      ),
    ).toEqual({ name: "Ubuntu 24.04 LTS", href: "/images/img-ubuntu" });
  });

  it("keeps a name skyline resolved when the volume records only an image id", () => {
    expect(
      resolveBootSource({ name: "Rocky Linux 9" }, [vol({ sourceImage: { id: "img-rocky" } })]),
    ).toEqual({ name: "Rocky Linux 9", href: "/images/img-rocky" });
  });

  it("points at the boot VOLUME when no image was ever recorded", () => {
    expect(resolveBootSource({ name: "Boot volume" }, [vol()])).toEqual({
      name: "Boot volume",
      href: "/volumes/vol-boot-1",
    });
  });

  it("ignores DATA volumes — only the boot disk answers this question", () => {
    const data = vol({ role: "data", volumeId: "vol-data-9", sourceImage: { id: "img-nope" } });
    expect(resolveBootSource({ name: "Boot volume" }, [data])).toEqual({ name: "Boot volume" });
  });

  it("returns the primary read's value unchanged while the volumes section is still loading", () => {
    expect(resolveBootSource({ name: "Boot volume" }, [])).toEqual({ name: "Boot volume" });
  });

  it("never invents a link from a blank id", () => {
    expect(
      resolveBootSource({ name: "Boot volume" }, [vol({ volumeId: undefined, sourceImage: { id: "  " } })]),
    ).toEqual({ name: "Boot volume" });
  });
});
