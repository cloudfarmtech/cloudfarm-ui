/**
 * volumes-section-resize.test.tsx — the instance's Volumes rows can be RESIZED.
 *
 * Resize is Cinder's grow-only `os-extend`: the same action, the same
 * `dialogConfig("extend", …)` and the same shared `VolumeActionDialog` the
 * Volumes screens open. This section only reaches it.
 *
 * The gate is the interesting half: the dialog's floor IS the volume's current
 * size, so a row whose volume read failed has no honest Resize — offering one
 * would mean asking "grow past what?".
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { VolumesSection, resizeVolumeGate } from "./server-detail-sections";
import type { ServerDetailView, ServerVolumeRow } from "./server-detail-view";

const row = (over: Partial<ServerVolumeRow> = {}): ServerVolumeRow => ({
  name: "boot-web-prod-01",
  volumeId: "vol-1",
  size: "80 GB",
  sizeGb: 80,
  status: "in-use",
  device: "/dev/vda",
  role: "boot",
  volumeType: "SSD",
  onDelete: "Delete",
  ...over,
});

function viewWith(volumes: ServerVolumeRow[]): ServerDetailView {
  return {
    status: "running",
    locked: false,
    name: "web-prod-01",
    volumes,
    networks: [],
    snapshots: [],
  } as unknown as ServerDetailView;
}

function renderSection(volumes: ServerVolumeRow[], onResize = vi.fn()) {
  render(
    <VolumesSection
      view={viewWith(volumes)}
      onConfirm={vi.fn()}
      onDialog={vi.fn()}
      onResize={onResize}
      actionsMode="live"
    />,
  );
  return onResize;
}

describe("resizeVolumeGate", () => {
  it("allows an in-use volume — the normal case for a volume attached to an instance", () => {
    expect(resizeVolumeGate({ sizeGb: 80, status: "in-use" }, false)).toEqual({ ok: true });
  });

  it("allows an available volume too — Cinder extends both", () => {
    expect(resizeVolumeGate({ sizeGb: 80, status: "available" }, false)).toEqual({ ok: true });
  });

  it("withdraws it mid-transition, naming the state", () => {
    const gate = resizeVolumeGate({ sizeGb: 80, status: "extending" }, false);
    expect(gate.ok).toBe(false);
    expect(gate.ok === false && gate.reason).toMatch(/in use/i);
  });

  it("withdraws it when the size could not be read — there is no floor to grow past", () => {
    const gate = resizeVolumeGate({ sizeGb: undefined, status: "in-use" }, false);
    expect(gate.ok).toBe(false);
    expect(gate.ok === false && gate.reason).toMatch(/size could not be read/i);
  });

  it("withdraws it while actions are blocked, whatever the volume says", () => {
    expect(resizeVolumeGate({ sizeGb: 80, status: "in-use" }, true).ok).toBe(false);
  });
});

describe("VolumesSection — Resize row action", () => {
  it("is enabled and opens the resize flow for the row it sits on", async () => {
    const user = userEvent.setup();
    const data = row({ name: "web-data", volumeId: "vol-2", role: "data", device: "/dev/vdb" });
    const onResize = renderSection([data]);

    const btn = screen.getByRole("button", { name: "Resize volume web-data" });
    expect(btn).toBeEnabled();
    await user.click(btn);
    expect(onResize).toHaveBeenCalledWith(data);
  });

  it("is offered on the BOOT volume too — growing a root disk is the common case", () => {
    renderSection([row()]);
    expect(screen.getByRole("button", { name: "Resize volume boot-web-prod-01" })).toBeEnabled();
  });

  it("is disabled with its reason when the volume read failed", () => {
    renderSection([row({ sizeGb: undefined, size: "—" })]);
    const btn = screen.getByRole("button", {
      name: /Resize volume boot-web-prod-01 — This volume’s size could not be read/,
    });
    expect(btn).toBeDisabled();
  });

  it("carries no 'available when the Volumes feature ships' placeholder title", () => {
    renderSection([row()]);
    expect(screen.queryByTitle(/available when the Volumes feature ships/i)).toBeNull();
  });
});
