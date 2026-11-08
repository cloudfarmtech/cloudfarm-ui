/**
 * @vitest-environment node
 */
/**
 * images-detail-view.test.ts — unit tests for the PURE `openstack image
 * save` command builder behind the images-detail "Download via CLI" dialog
 * (no React, no network):
 *  - `imageSaveCommand`  filename sanitization (whitespace/slashes → "-"),
 *    disk-format extension, ".img" fallback when no disk format, and the
 *    image id.
 *  - `imageActionGate`  the per-action eligibility rules.
 */

import { describe, it, expect } from "vitest";

import {
  imageSaveCommand,
  imageActionGate,
  type ImageDetailView,
} from "./images-detail-view";

function view(over: Partial<ImageDetailView> = {}): ImageDetailView {
  return {
    id: "00000000-1111-4222-8333-444444444444",
    name: "ubuntu-jammy-jellyfish-x86_64",
    status: "active",
    visibility: "private",
    diskFormat: "raw",
    containerFormat: "bare",
    size: 100,
    minDisk: 8,
    minRam: 1024,
    protected: false,
    owner: { name: "p", id: "p" },
    created: "—",
    updated: "—",
    checksum: "—",
    tags: [],
    properties: [],
    ...over,
  };
}

describe("imageSaveCommand", () => {
  it("builds the exact CLI command", () => {
    expect(imageSaveCommand(view())).toBe(
      "openstack image save --file ubuntu-jammy-jellyfish-x86_64.raw 00000000-1111-4222-8333-444444444444",
    );
  });

  it("sanitizes whitespace in the name to a single hyphen", () => {
    expect(imageSaveCommand(view({ name: "my golden image" }))).toBe(
      "openstack image save --file my-golden-image.raw 00000000-1111-4222-8333-444444444444",
    );
  });

  it("sanitizes slashes and backslashes in the name to a hyphen", () => {
    expect(imageSaveCommand(view({ name: "team/project\\image" }))).toBe(
      "openstack image save --file team-project-image.raw 00000000-1111-4222-8333-444444444444",
    );
  });

  it("collapses runs of whitespace/slashes into a single hyphen", () => {
    expect(imageSaveCommand(view({ name: "a   b // c" }))).toBe(
      "openstack image save --file a-b-c.raw 00000000-1111-4222-8333-444444444444",
    );
  });

  it("uses the disk format as the file extension", () => {
    expect(imageSaveCommand(view({ diskFormat: "qcow2" }))).toBe(
      "openstack image save --file ubuntu-jammy-jellyfish-x86_64.qcow2 00000000-1111-4222-8333-444444444444",
    );
  });

  it("falls back to .img when there is no disk format", () => {
    expect(imageSaveCommand(view({ diskFormat: "" }))).toBe(
      "openstack image save --file ubuntu-jammy-jellyfish-x86_64.img 00000000-1111-4222-8333-444444444444",
    );
  });

  it("falls back to .img when disk format is the placeholder em-dash", () => {
    expect(imageSaveCommand(view({ diskFormat: "—" }))).toBe(
      "openstack image save --file ubuntu-jammy-jellyfish-x86_64.img 00000000-1111-4222-8333-444444444444",
    );
  });

  it("falls back to the id as the base filename when the name is empty", () => {
    expect(imageSaveCommand(view({ name: "" }))).toBe(
      "openstack image save --file 00000000-1111-4222-8333-444444444444.raw 00000000-1111-4222-8333-444444444444",
    );
  });

  it("does not double the extension when the name already ends with it", () => {
    expect(imageSaveCommand(view({ name: "already-named.raw" }))).toBe(
      "openstack image save --file already-named.raw 00000000-1111-4222-8333-444444444444",
    );
  });

  it("always includes the exact image id", () => {
    expect(imageSaveCommand(view({ id: "another-id-1234" }))).toContain("another-id-1234");
    expect(imageSaveCommand(view({ id: "another-id-1234" }))).toBe(
      "openstack image save --file ubuntu-jammy-jellyfish-x86_64.raw another-id-1234",
    );
  });
});

// A transient status gates every action for as long as Glance reports it —
// the product never times a transition client-side.

describe("imageActionGate", () => {
  const owned = { ownershipEditable: true } as const;

  it("gates every action while transient, however long the import has run", () => {
    for (const key of ["edit", "download", "protect", "delete"] as const) {
      const g = imageActionGate(key, { status: "saving", noObject: false, ...owned });
      expect(g.ok).toBe(false);
      expect(g.reason).toBe("Wait for the image to finish importing");
    }
  });

  it("keeps a non-owner's delete ownership-locked, never a bare 403", () => {
    const g = imageActionGate("delete", {
      status: "active",
      noObject: false,
      ownershipEditable: false,
      ownershipLockReason: "not-owned",
    });
    expect(g.ok).toBe(false);
    expect(g.ownershipLocked).toBe(true);
    expect(g.lockReason).toBe("not-owned");
  });

  it("blocks everything when no object is loaded", () => {
    for (const key of ["edit", "download", "protect", "delete"] as const) {
      expect(imageActionGate(key, { status: "saving", noObject: true, ...owned }).ok).toBe(false);
    }
  });

  it("preserves the non-transient per-status rules (edit off on killed, download only on active)", () => {
    expect(imageActionGate("edit", { status: "killed", noObject: false, ...owned }).ok).toBe(false);
    expect(imageActionGate("download", { status: "active", noObject: false, ...owned }).ok).toBe(true);
    expect(imageActionGate("download", { status: "deactivated", noObject: false, ...owned }).ok).toBe(false);
    expect(imageActionGate("delete", { status: "active", noObject: false, ...owned }).ok).toBe(true);
  });

  // A boot-from-volume instance snapshot is `active` with
  // `size: 0`: its disk lives in a Cinder snapshot, not in the image store, so
  // `openstack image save` writes an empty file and reports success.
  it("blocks download on an ACTIVE image that holds no data (size 0)", () => {
    const g = imageActionGate("download", { status: "active", noObject: false, size: 0, ...owned });
    expect(g.ok).toBe(false);
    expect(g.reason).toBe("This image record holds no image data to download");
  });

  // `null` is "size not known here" — a not-yet-populated read, or the neutral
  // `emptyImageView`. Collapsing it into the size-0 branch would disable
  // Download on any image whose detail read is still settling.
  it("does not treat an unknown size as emptiness", () => {
    expect(
      imageActionGate("download", { status: "active", noObject: false, size: null, ...owned }).ok,
    ).toBe(true);
    expect(
      imageActionGate("download", { status: "active", noObject: false, ...owned }).ok,
    ).toBe(true);
  });

  it("leaves the other actions alone on a zero-byte image", () => {
    for (const key of ["edit", "protect", "delete"] as const) {
      expect(
        imageActionGate(key, { status: "active", noObject: false, size: 0, ...owned }).ok,
      ).toBe(true);
    }
  });
});
