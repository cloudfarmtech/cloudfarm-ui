import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ActionBar } from "./server-detail-actions";
import { emptyView } from "./server-detail-view";
import type { ServerDetailView, ServerStatusKey, ServerVolumeRow } from "./server-detail-view";
import type { ConfirmConfig } from "./server-detail-dialog-types";
import { SERVER_ACTION_CONSEQUENCE } from "../../_components/_lib/server-action-consequences";

/**
 * The six interrupting lifecycle actions — Stop, Soft reboot, Hard reboot,
 * Pause, Suspend, Shelve — ask before they run, each with the warning clause
 * from the one shared copy home. Their inverses bring the instance back and
 * still run the moment they are picked; asking about those would be noise.
 *
 * The confirm KIND is asserted literally on purpose: `handleConfirmSubmit`
 * hands it straight to `onAction`, which is typed `(name: string) => void`, so
 * a name that is not a `LifecycleAction` key is a silent runtime no-op rather
 * than a type error.
 */
function renderBar(status: ServerStatusKey, overrides: Partial<ServerDetailView> = {}) {
  const onConfirm = vi.fn<(cfg: ConfirmConfig) => void>();
  const onAction = vi.fn<(name: string, label: string) => void>();
  const view = render(
    <ActionBar
      view={{ ...emptyView("srv-1"), name: "web-01", status, ...overrides }}
      actionsMode="live"
      session={{ projectId: "proj-1", isAdmin: true }}
      onAction={onAction}
      onConfirm={onConfirm}
      onDialog={() => {}}
      onEditTags={() => {}}
      onConsole={() => {}}
    />,
  );
  return { view, onConfirm, onAction };
}

/** Picks a More-menu item by its label. */
async function pickFromMore(view: ReturnType<typeof render>, label: string) {
  const user = userEvent.setup();
  await user.click(view.getByText("More"));
  await user.click(await view.findByText(label));
}

describe("Instance action bar — the interrupting actions confirm first", () => {
  it.each([
    ["Stop", "stop", "running"],
    ["Pause", "pause", "running"],
    ["Suspend", "suspend", "running"],
    ["Shelve", "shelve", "running"],
    ["Hard reboot…", "hardReboot", "running"],
  ] as Array<[string, keyof typeof SERVER_ACTION_CONSEQUENCE, ServerStatusKey]>)(
    "%s opens a confirm carrying its warning clause instead of firing",
    async (label, kind, status) => {
      const { view, onConfirm, onAction } = renderBar(status);
      await pickFromMore(view, label);

      expect(onAction).not.toHaveBeenCalled();
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onConfirm.mock.calls[0][0]).toEqual({
        kind,
        targets: [{ id: "srv-1", name: "web-01" }],
        consequence: SERVER_ACTION_CONSEQUENCE[kind],
        consequenceTone: "warning",
      });
    },
  );

  it("Soft reboot — the bar's own visible button — confirms too, not just the menu", async () => {
    const user = userEvent.setup();
    const { view, onConfirm, onAction } = renderBar("running");

    await user.click(view.getByRole("button", { name: "Soft reboot" }));

    expect(onAction).not.toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalledWith({
      kind: "reboot",
      targets: [{ id: "srv-1", name: "web-01" }],
      consequence: SERVER_ACTION_CONSEQUENCE.reboot,
      consequenceTone: "warning",
    });
  });

  it.each([
    ["Unpause", "unpause", "paused"],
    ["Resume", "resume", "suspended"],
    ["Unshelve", "unshelve", "shelved"],
    ["Lock", "lock", "running"],
  ] as Array<[string, string, ServerStatusKey]>)(
    "%s brings the instance back (or only labels it) and runs straight away",
    async (label, name, status) => {
      const { view, onConfirm, onAction } = renderBar(status);
      await pickFromMore(view, label);

      expect(onConfirm).not.toHaveBeenCalled();
      expect(onAction).toHaveBeenCalledWith(name, expect.any(String));
    },
  );

  it("Start runs straight away from the bar's own button when the instance is Off", async () => {
    const user = userEvent.setup();
    const { view, onConfirm, onAction } = renderBar("off");

    await user.click(view.getByRole("button", { name: "Start" }));

    expect(onConfirm).not.toHaveBeenCalled();
    expect(onAction).toHaveBeenCalledWith("start", "Start");
  });
});

/**
 * Delete's consequence is BUILT, not asserted — `buildDeleteConsequence`
 * (unit-tested in isolation in `_lib/delete-consequence.test.ts`) has to
 * actually receive this instance's own boot-volume disposition. These render
 * through the real `ActionBar` wiring so a regression in how `bootVolume`,
 * `deleteOnTermination` and `floatingIp` are read off `view` — not just in
 * the builder itself — shows up here. The wiring must not read the DISPLAY
 * field `onDelete`, which collapses Nova's genuinely-absent
 * `delete_on_termination` to "Keep", or an unknown disposition would be
 * asserted as "preserved" instead of falling back to neutral wording.
 */
function bootVolumeRow(deleteOnTermination: boolean | undefined): ServerVolumeRow {
  return {
    name: "boot-vol",
    size: "80 GB",
    device: "/dev/vda",
    role: "boot",
    volumeType: "SSD",
    // Mirrors `mapVolumeRow`'s own display collapse: an absent flag still
    // renders "Keep" in the Volumes table even though it is NOT known to be
    // "Keep" — this is exactly the field the Delete confirm must not read.
    onDelete: deleteOnTermination ? "Delete" : "Keep",
    deleteOnTermination,
  };
}

describe("Instance action bar — Delete's confirm reads this instance's own disks", () => {
  it("asserts the boot disk is destroyed when Nova reported delete_on_termination: true", async () => {
    const { view, onConfirm } = renderBar("running", {
      volumes: [bootVolumeRow(true)],
    });
    await pickFromMore(view, "Delete");

    const consequence = onConfirm.mock.calls[0][0].consequence;
    expect(consequence).toContain("boot disk is deleted permanently");
  });

  it("asserts the boot disk is preserved when Nova reported delete_on_termination: false", async () => {
    const { view, onConfirm } = renderBar("running", {
      volumes: [bootVolumeRow(false)],
    });
    await pickFromMore(view, "Delete");

    const consequence = onConfirm.mock.calls[0][0].consequence;
    expect(consequence).not.toContain("boot disk is deleted permanently");
    expect(consequence).toMatch(/boot disk is set to keep|boot disk is preserved/i);
  });

  it("asserts neither disposition when Nova never reported delete_on_termination — the display field alone would say Keep", async () => {
    const { view, onConfirm } = renderBar("running", {
      volumes: [bootVolumeRow(undefined)],
    });
    await pickFromMore(view, "Delete");

    const consequence = onConfirm.mock.calls[0][0].consequence;
    expect(consequence).not.toContain("boot disk is deleted permanently");
    expect(consequence).not.toMatch(/boot disk is set to keep|boot disk is preserved/i);
    expect(consequence).toContain("cannot be undone");
  });
});

/**
 * The floating-IP half of the same wiring, and the same failure shape as the
 * boot disk's: `view.overview.floatingIp` is null for a Neutron read that is
 * still loading or has FAILED as well as for an instance that genuinely has no
 * address. Reading the address alone silently drops the warning exactly when
 * the operator is least able to check for themselves.
 */
describe("Instance action bar — Delete's confirm and an unreadable floating IP", () => {
  const overviewWith = (
    floatingIp: { ip: string } | null,
    floatingIpReadState: "loading" | "error" | "ready" | undefined,
  ) => ({ ...emptyView("srv-1").overview, floatingIp, floatingIpReadState });

  it("names the address when the read landed", async () => {
    const { view, onConfirm } = renderBar("running", {
      volumes: [bootVolumeRow(true)],
      overview: overviewWith({ ip: "203.0.113.10" }, "ready"),
    });
    await pickFromMore(view, "Delete");

    expect(onConfirm.mock.calls[0][0].consequence).toContain(
      "Its floating IP 203.0.113.10 stays allocated",
    );
  });

  it("stays silent about a floating IP when the read landed and found none", async () => {
    const { view, onConfirm } = renderBar("running", {
      volumes: [bootVolumeRow(true)],
      overview: overviewWith(null, "ready"),
    });
    await pickFromMore(view, "Delete");

    expect(onConfirm.mock.calls[0][0].consequence).not.toMatch(/stays allocated/i);
  });

  it("still warns that an address may survive when the read FAILED — null must not read as 'has none'", async () => {
    const { view, onConfirm } = renderBar("running", {
      volumes: [bootVolumeRow(true)],
      overview: overviewWith(null, "error"),
    });
    await pickFromMore(view, "Delete");

    const consequence = onConfirm.mock.calls[0][0].consequence;
    expect(consequence).toMatch(/stays allocated/i);
    expect(consequence).toMatch(/Floating IPs/);
    // No address is invented for one that was never read.
    expect(consequence).not.toMatch(/Its floating IP/);
  });

  it("warns the same way while the read is still in flight", async () => {
    const { view, onConfirm } = renderBar("running", {
      volumes: [bootVolumeRow(true)],
      overview: overviewWith(null, "loading"),
    });
    await pickFromMore(view, "Delete");

    expect(onConfirm.mock.calls[0][0].consequence).toMatch(/stays allocated/i);
  });
});
