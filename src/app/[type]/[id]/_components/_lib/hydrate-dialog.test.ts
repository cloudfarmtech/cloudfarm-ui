// hydrate-dialog.test.ts — pure mapping tests for hydrateDialog.
//
// Covers the rescue dialog never offering a cloud-default option (Nova rejects
// `{"rescue":null}` on every boot-from-volume instance this product can
// create), so the live Glance list is the only source.
//
// Scope note: this file only proves what hydrateDialog itself does — it
// replaces the field's options with the live list and carries liveState,
// nothing more. `required`/`noDefault` are NOT asserted here: `patch()`
// only spreads the input field through unchanged, so hardcoding those flags
// in a fixture and reading them back would only prove object spread works,
// not that the real dialog is configured that way. That's covered instead
// by "dialogFor — rescue" in server-detail-dialogs.test.tsx, which calls
// `dialogFor("rescue", …)` directly and asserts on its actual output.

import { describe, expect, it } from "vitest";

import { hydrateDialog, type HydrateDialogArgs } from "./hydrate-dialog";
import type { PickerResult, SgPickerResult } from "@/hooks/use-server-pickers";

const emptyPickerResult: PickerResult = {
  options: [],
  isLoading: false,
  isError: false,
  isEmpty: true,
};

const emptySgPickerResult: SgPickerResult = {
  groups: [],
  isLoading: false,
  isError: false,
  isEmpty: true,
};

const baseArgs: Omit<HydrateDialogArgs, "dialog"> = {
  flavorsP: emptyPickerResult,
  rescueImagesP: emptyPickerResult,
  networksP: emptyPickerResult,
  unboundPortsP: emptyPickerResult,
  subnetsP: emptyPickerResult,
  volumesP: emptyPickerResult,
  fipsP: emptyPickerResult,
  serverPortsP: emptyPickerResult,
  extNetworksP: emptyPickerResult,
  extSubnetsP: emptyPickerResult,
  sgP: emptySgPickerResult,
  currentSgNames: [],
  associatedFixedIps: [],
};

/** The attach-detach-floating-ip dialog's field shape (mirrors `dialogFor`'s
 *  "attach-detach-floating-ip" case in server-detail-dialogs.tsx) — only the
 *  `port` field is exercised below, the rest pass through `mapFields`
 *  unchanged. */
const FIP_DIALOG: HydrateDialogArgs["dialog"] = {
  kind: "attach-detach-floating-ip",
  initial: { fipMode: "existing", extSubnet: "Any subnet" },
  fields: [
    { key: "fipMode", label: "Source", type: "segment", options: [] },
    { key: "fip", label: "Floating IP", type: "select", options: [], required: true },
    { key: "extNet", label: "External network", type: "select", options: [] },
    { key: "extSubnet", label: "External subnet (optional)", type: "select", options: [] },
    { key: "port", label: "Target port", type: "select", options: [], required: true },
  ],
};

describe("hydrateDialog — rescue", () => {
  it("offers no cloud-default rescue image", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: {
        kind: "rescue",
        initial: {},
        fields: [
          {
            key: "image",
            label: "Rescue image",
            type: "select",
            required: true,
            noDefault: true,
            placeholder: "Select a rescue image…",
            options: [],
          },
        ],
      },
      rescueImagesP: {
        options: [{ value: "img-rescue", label: "rescue-image" }],
        isLoading: false,
        isError: false,
        isEmpty: false,
      },
    });

    const image = hydrated?.fields.find((f) => f.key === "image");
    expect(image?.liveOptions?.map((o) => o.value)).toEqual(["img-rescue"]);
  });

  it("carries the live picker state (loading/error/empty) onto the field", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: {
        kind: "rescue",
        initial: {},
        fields: [{ key: "image", label: "Rescue image", type: "select", options: [] }],
      },
      rescueImagesP: { options: [], isLoading: true, isError: false, isEmpty: false },
    });

    const image = hydrated?.fields.find((f) => f.key === "image");
    expect(image?.liveState).toEqual({ isLoading: true, isError: false, isEmpty: false });
  });
});

describe("hydrateDialog — attach-detach-floating-ip", () => {
  it("excludes fixed IPs that already carry a floating IP", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: FIP_DIALOG,
      serverPortsP: {
        options: [
          { value: "port-taken", label: "eth0 · 10.10.10.76", fixedIps: ["10.10.10.76"] },
          { value: "port-free", label: "eth1 · 10.10.10.140", fixedIps: ["10.10.10.140"] },
        ],
        isLoading: false,
        isError: false,
        isEmpty: false,
      },
      associatedFixedIps: ["10.10.10.76"],
    });
    const port = hydrated?.fields.find((f) => f.key === "port");
    expect(port?.liveOptions?.map((o) => o.value)).toEqual(["port-free"]);
  });

  it("leaves no target when every fixed IP is taken", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: FIP_DIALOG,
      serverPortsP: {
        options: [
          { value: "port-taken", label: "eth0 · 10.10.10.76", fixedIps: ["10.10.10.76"] },
        ],
        isLoading: false,
        isError: false,
        isEmpty: false,
      },
      associatedFixedIps: ["10.10.10.76"],
    });
    expect(hydrated?.fields.find((f) => f.key === "port")?.liveOptions).toEqual([]);
  });

  // NOTE on what this proves: `hydrateDialog`'s OWN filter is per fixed IP —
  // given a port option and an `associatedFixedIps` set, it keeps the port
  // iff at least one of the option's OWN `fixedIps` is absent from that set.
  // This test proves exactly that, using a fixture where only one of the
  // port's two fixed IPs is taken. It does NOT prove the PRODUCT filters by
  // pair end-to-end: `associatedFixedIpsFromNetworks` (_lib/associated-fixed-
  // ips.ts), which builds the real `associatedFixedIps` input from
  // `view.networks`, cannot currently produce a value like this one for a
  // real dual-stack port — a port with a floating IP contributes ALL its
  // fixed IPs (see that file's doc comment), so in production a dual-stack
  // port with only one address taken loses the free one too. That gap is
  // accepted rather than closed: floating IPs are IPv4-only, so on a
  // realistic dual-stack port the address `associatedFixedIpsFromNetworks`
  // over-excludes is the IPv6 one, which could never take a floating IP
  // anyway.
  it("hydrateDialog's OWN filter is per fixed IP, given a port option that carries several", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: FIP_DIALOG,
      serverPortsP: {
        options: [
          {
            value: "port-dual",
            label: "eth0 · 10.10.10.76, 10.10.10.140",
            fixedIps: ["10.10.10.76", "10.10.10.140"],
          },
        ],
        isLoading: false,
        isError: false,
        isEmpty: false,
      },
      // Only ONE of this port's two fixed IPs is taken.
      associatedFixedIps: ["10.10.10.76"],
    });
    expect(hydrated?.fields.find((f) => f.key === "port")?.liveOptions).toEqual([
      { value: "port-dual", label: "eth0 · 10.10.10.76, 10.10.10.140", fixedIps: ["10.10.10.76", "10.10.10.140"] },
    ]);
  });

  it("excludes a port with no fixed IP at all (nothing for a floating IP to bind to)", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: FIP_DIALOG,
      serverPortsP: {
        options: [{ value: "port-bare", label: "eth1 · no fixed IP", fixedIps: [] }],
        isLoading: false,
        isError: false,
        isEmpty: false,
      },
      associatedFixedIps: [],
    });
    expect(hydrated?.fields.find((f) => f.key === "port")?.liveOptions).toEqual([]);
  });

  it("reports isEmpty from the FILTERED list, not the raw picker's — otherwise the blocked-submit gate (server-detail-dialogs.tsx) never fires and the dialog submits with an undefined port", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: FIP_DIALOG,
      serverPortsP: {
        options: [
          { value: "port-taken", label: "eth0 · 10.10.10.76", fixedIps: ["10.10.10.76"] },
        ],
        isLoading: false,
        isError: false,
        // The raw picker is NOT empty — there's one port. It's the FILTER
        // that empties it, and the field's liveState must say so.
        isEmpty: false,
      },
      associatedFixedIps: ["10.10.10.76"],
    });
    const port = hydrated?.fields.find((f) => f.key === "port");
    expect(port?.liveState).toEqual({ isLoading: false, isError: false, isEmpty: true });
  });

  it("does not filter when nothing is associated yet (loading/undetermined)", () => {
    const hydrated = hydrateDialog({
      ...baseArgs,
      dialog: FIP_DIALOG,
      serverPortsP: {
        options: [
          { value: "port-a", label: "eth0 · 10.10.10.76", fixedIps: ["10.10.10.76"] },
        ],
        isLoading: false,
        isError: false,
        isEmpty: false,
      },
      associatedFixedIps: [],
    });
    expect(hydrated?.fields.find((f) => f.key === "port")?.liveOptions?.map((o) => o.value)).toEqual(["port-a"]);
  });
});
