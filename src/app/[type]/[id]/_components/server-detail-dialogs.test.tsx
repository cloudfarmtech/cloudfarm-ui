import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  ServerConfirm,
  ParamDialog,
  dialogFor,
  imageRebuildCompat,
  bootVolumeInfo,
} from "./server-detail-dialogs";
import type { ConfirmConfig, DialogConfig } from "./server-detail-dialog-types";
import type { PickerResult } from "@/hooks/use-server-pickers";
import { ANY_SUBNET, prepareDescription } from "../_lib/dialog-logic";
import { submitDialog, type DialogSubmitActions } from "./_lib/dialog-submit";
import type { AttachInterfaceArgs } from "@/hooks/use-server-param-actions";

/**
 * No silent first-option default in the shared param-dialog picker, for the
 * three opt-in fields (Rebuild → image, Attach-interface →
 * network, Assign/Allocate floating-IP → external network). Every other
 * liveOptions select field must keep its existing auto-select-first-option
 * behavior unchanged (regression guard below).
 */

function readyPicker(options: PickerResult["options"]): PickerResult {
  return { options, isLoading: false, isError: false, isEmpty: options.length === 0 };
}

describe("ParamDialog — attach-interface network field (noDefault, opted in)", () => {
  function config(): DialogConfig {
    return {
      kind: "attach-interface",
      initial: { mode: "network", subnet: "Any subnet" },
      fields: [
        {
          key: "net",
          label: "Network",
          type: "select",
          required: true,
          noDefault: true,
          when: (v) => v.mode === "network",
          liveOptions: [
            { value: "net-eu-1", label: "eu-west (default)" },
            { value: "net-mgmt", label: "mgmt" },
          ],
          liveState: { isLoading: false, isError: false, isEmpty: false },
        },
        {
          key: "fixedIp",
          label: "Fixed IP (optional)",
          type: "text",
          when: (v) => v.mode === "network",
        },
      ],
    };
  }

  it("renders with NO option preselected and Attach disabled", () => {
    render(
      <ParamDialog config={config()} instanceName="i-1" onClose={() => {}} onSubmit={() => {}} />,
    );
    const net = screen.getByLabelText(/^Network/) as HTMLSelectElement;
    expect(net.value).toBe("");
    expect(screen.getByRole("button", { name: "Attach" })).toBeDisabled();
  });

  it("choosing a network enables Attach and submits that value", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <ParamDialog config={config()} instanceName="i-1" onClose={() => {}} onSubmit={onSubmit} />,
    );
    const net = screen.getByLabelText(/^Network/) as HTMLSelectElement;
    await user.selectOptions(net, "net-mgmt");
    expect(net.value).toBe("net-mgmt");
    const submit = screen.getByRole("button", { name: "Attach" });
    expect(submit).not.toBeDisabled();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ net: "net-mgmt" }),
    );
  });
});

describe("ParamDialog — Resize flavor field (no preselect, current excluded, undersized disabled)", () => {
  // Hydrated resize config as ServerDetailClient builds it: the flavor field is
  // `noDefault` and carries live options with the current flavor already
  // EXCLUDED and an undersized-disk candidate DISABLED (toResizeFlavorOptions).
  function config(): DialogConfig {
    return {
      kind: "resize",
      initial: {},
      fields: [
        {
          key: "flavor",
          label: "Target flavor",
          type: "flavor",
          required: true,
          noDefault: true,
          placeholder: "Select a flavor…",
          liveOptions: [
            { value: "s", label: "m1.small · 1 vCPU / 2 GB", disabled: true }, // undersized
            { value: "xl", label: "m1.xlarge · 8 vCPU / 16 GB" },
          ],
          liveState: { isLoading: false, isError: false, isEmpty: false },
        },
      ],
    };
  }

  it("renders with NO flavor preselected and Resize disabled initially", () => {
    render(
      <ParamDialog config={config()} instanceName="i-1" onClose={() => {}} onSubmit={() => {}} />,
    );
    const flavor = screen.getByLabelText(/^Target flavor/) as HTMLSelectElement;
    expect(flavor.value).toBe(""); // placeholder selected, nothing chosen
    expect(screen.getByRole("button", { name: "Resize" })).toBeDisabled();
  });

  // The resize target is a live set with per-option compatibility reasons, so it
  // renders through the Combobox (ChoiceList), the same control Rebuild's image
  // picker uses — focus opens the listbox.
  it("marks the undersized candidate as a disabled option, listed not filtered out", () => {
    render(
      <ParamDialog config={config()} instanceName="i-1" onClose={() => {}} onSubmit={() => {}} />,
    );
    fireEvent.focus(document.getElementById("dlg-flavor") as HTMLInputElement);
    // A listbox may only own options, so the rows are role="option" and a closed
    // one reads as aria-disabled rather than a disabled <button>.
    const undersized = screen.getByRole("option", { name: /m1\.small/ });
    expect(undersized).toHaveAttribute("aria-disabled", "true");
    const xlarge = screen.getByRole("option", { name: /m1\.xlarge/ });
    expect(xlarge).not.toHaveAttribute("aria-disabled");
  });

  it("choosing a valid target enables Resize and submits that flavor id", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <ParamDialog config={config()} instanceName="i-1" onClose={() => {}} onSubmit={onSubmit} />,
    );
    fireEvent.focus(document.getElementById("dlg-flavor") as HTMLInputElement);
    await user.click(screen.getByRole("option", { name: /m1\.xlarge/ }));
    fireEvent.mouseDown(document.body);
    const submit = screen.getByRole("button", { name: "Resize" });
    expect(submit).not.toBeDisabled();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ flavor: "xl" }),
    );
  });
});

describe("ParamDialog — Assign/Allocate floating IP external-network field (noDefault, opted in)", () => {
  function config(): DialogConfig {
    return {
      kind: "attach-detach-floating-ip",
      initial: { fipMode: "allocate", extSubnet: "Any subnet" },
      fields: [
        {
          key: "extNet",
          label: "External network",
          type: "select",
          required: true,
          noDefault: true,
          when: (v) => v.fipMode === "allocate",
          liveOptions: [{ value: "net-ext", label: "public" }],
          liveState: { isLoading: false, isError: false, isEmpty: false },
        },
        {
          key: "port",
          label: "Target port",
          type: "select",
          required: true,
          liveOptions: [{ value: "port-eth0-1111", label: "eth0 · 10.0.4.21" }],
          liveState: { isLoading: false, isError: false, isEmpty: false },
        },
      ],
    };
  }

  it("renders with NO external network preselected — even though it is the only option — and Assign disabled", () => {
    render(
      <ParamDialog config={config()} instanceName="i-1" onClose={() => {}} onSubmit={() => {}} />,
    );
    const extNet = screen.getByLabelText(/^External network/) as HTMLSelectElement;
    expect(extNet.value).toBe("");
    // The unaffected sibling field (`port`, not opted in) keeps its existing
    // auto-select-first-option behavior.
    const port = screen.getByLabelText(/^Target port/) as HTMLSelectElement;
    expect(port.value).toBe("port-eth0-1111");
    expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();
  });

  it("choosing the external network enables Assign", async () => {
    const user = userEvent.setup();
    render(
      <ParamDialog config={config()} instanceName="i-1" onClose={() => {}} onSubmit={() => {}} />,
    );
    const extNet = screen.getByLabelText(/^External network/) as HTMLSelectElement;
    await user.selectOptions(extNet, "net-ext");
    expect(screen.getByRole("button", { name: "Assign" })).not.toBeDisabled();
  });
});

describe("ParamDialog — unaffected select fields keep the existing first-option default", () => {
  it("a plain liveOptions field with no noDefault still auto-selects the first option and stays submit-enabled", () => {
    const cfg: DialogConfig = {
      kind: "attach-detach-volume",
      initial: { vol: "" },
      fields: [
        {
          key: "vol",
          label: "Volume",
          type: "select",
          required: true,
          liveOptions: [
            { value: "vol-data", label: "data-02 (100 GB)" },
            { value: "vol-scratch", label: "backup-scratch (250 GB)" },
          ],
          liveState: { isLoading: false, isError: false, isEmpty: false },
        },
      ],
    };
    render(<ParamDialog config={cfg} instanceName="i-1" onClose={() => {}} onSubmit={() => {}} />);
    const vol = screen.getByLabelText(/^Volume/) as HTMLSelectElement;
    expect(vol.value).toBe("vol-data");
    expect(screen.getByRole("button", { name: "Attach" })).not.toBeDisabled();
  });
});

/**
 * Emptying Create-snapshot's Image name, or filling it with whitespace only,
 * must not leave Create enabled: submitting would reach
 * `fail("Enter an image name.")`, which closes the dialog and toasts a
 * client-side rule as a mutation failure. This is a submit-disable gate, a
 * different mechanism from the field-error seam covered below (which still
 * runs too, as a defense-in-depth backstop in
 * `ServerDetailClient.handleDialogSubmit`'s `case "snapshot"`) — a required
 * text field left blank must never reach submit in the first place.
 *
 * Unlike the silent `noDefault` gate (no reason: the control's own placeholder
 * explains it), a blank `<Input>` has nothing of its own to say, so this gate
 * DOES populate `submit.disabledReason` — FormDialog's own contract tests
 * (FormDialog.test.tsx, `describe("submit.disabledReason")`) cover the
 * touched-reveal / aria-describedby / live-region mechanics generically; the
 * assertions below only confirm THIS gate feeds that mechanism with the right
 * text, not re-prove the mechanism itself (CONTRIBUTING.md, "Verification": one
 * pattern contract test, not one per consumer).
 *
 * `dialogFor` is the REAL production config builder, not a hand-rolled
 * fixture, so this goes red if the "name" field's `required: true` is ever
 * dropped from it, not just if the gate itself regresses.
 */
describe("ParamDialog — required text field blocks submit while blank", () => {
  it("blocks Create until the snapshot has a name, and explains why once touched", async () => {
    const user = userEvent.setup();
    const cfg = dialogFor("snapshot", "web-01");
    render(
      <ParamDialog config={cfg} instanceName="web-01" onClose={() => {}} onSubmit={() => {}} />,
    );

    const name = screen.getByLabelText(/Image name/i) as HTMLInputElement;
    const submit = screen.getByRole("button", { name: /^Create$/ });
    // dialogFor seeds a default "<instance>-<date>" name, so Create opens
    // enabled and states no rule (a dialog never opens red).
    expect(submit).not.toBeDisabled();
    expect(submit).not.toHaveAttribute("aria-describedby");

    await user.clear(name);
    expect(submit).toBeDisabled();
    // Reachable both by hover (`title`) and by the linked, on-screen reason
    // region (`aria-describedby`) — never a tooltip-only dead button.
    expect(submit).toHaveAttribute("title", "Image name is required");
    expect(submit).toHaveAccessibleDescription("Image name is required");

    await user.type(name, "   ");
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription("Image name is required");

    await user.type(name, "nightly-snapshot");
    expect(submit).not.toBeDisabled();
  });
});

/**
 * Pattern contract — a client-side rule break stays IN the dialog, addressed to the field that owns
 * it, never a toast that titles itself as a backend rejection: `FormDialog`'s `keepOpenOnSubmit` +
 * per-field `error` contract, the same one Create network / Create port / Create router / Import
 * key pair / New certificate / Create database configuration / Create server group / Bucket already
 * use. ONE test at this seam covers every ParamDialog consumer (CONTRIBUTING.md, "Verification":
 * one pattern contract test, not one per consumer); further validators rely on this wiring.
 *
 * `onSubmit` below is a one-line dispatch to the REAL `prepareDescription`,
 * mirroring `ServerDetailClient.handleDialogSubmit`'s own `case "desc"` —
 * not a fixture that hands back the exact string the assertions check for.
 * The over-length message is computed
 * live by the shared validator, so the test goes red if that validator, or
 * `ParamDialog`'s rendering of what it returns, regresses.
 */
function descConfig(): DialogConfig {
  // Mirrors ServerDetailClient.openEditDialog's own "desc" config exactly
  // (kind, field key/label/type) — dialogFor doesn't build this one kind,
  // Overview's inline-edit trigger does.
  return {
    kind: "desc",
    initial: { desc: "Primary production web node." },
    fields: [{ key: "desc", label: "Description", type: "textarea" }],
  };
}

/**
 * Owns `config` in real state the way `ServerDetailClient` does (`dialog` /
 * `setDialog(null)`), so `onClose` genuinely closes the dialog here too. A
 * fixed `config` prop would make "the dialog is still open" pass no matter
 * what `ParamDialog` does — there would be nothing left to make it close.
 */
function DescDialogHarness({ onCloseSpy }: { onCloseSpy?: () => void }) {
  const [config, setConfig] = React.useState<DialogConfig | null>(descConfig());
  return (
    <ParamDialog
      config={config}
      instanceName="web-01"
      onClose={() => {
        setConfig(null);
        onCloseSpy?.();
      }}
      onSubmit={(_config, values) => {
        const result = prepareDescription((values.desc as string) ?? "");
        if ("error" in result) return result.error;
      }}
    />
  );
}

describe("ParamDialog — a client-side rule break stays on the field", () => {
  it("keeps the dialog open, marks the field invalid, links the message, and keeps the typed value", async () => {
    const user = userEvent.setup();
    const tooLong = "D".repeat(300);
    render(<DescDialogHarness />);

    const field = screen.getByLabelText("Description") as HTMLTextAreaElement;
    await user.clear(field);
    // Paste, not `type`: 300 keystrokes re-render this controlled textarea 300
    // times, which put the test at ~2s idle and over the 5s budget under a
    // loaded full-suite run. One input event exercises the same change path.
    await user.click(field);
    await user.paste(tooLong);
    await user.click(screen.getByRole("button", { name: /^Save$/ }));

    // The dialog is still here — no optimistic close (real `onClose` wiring,
    // via the harness's own state — see its doc comment).
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    // aria-invalid + aria-describedby → the message under it, via the shared
    // `${id}-error` convention (FormDialog's `Field`).
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Description must be 255 characters or fewer/);
    // role="alert" — announced without the operator needing to find it.
    expect(screen.getByRole("alert")).toHaveTextContent(/255 characters or fewer/);
    // The user's typed input survives the rejected submit.
    expect(field.value).toBe(tooLong);
    // Accessibility — focus lands on the field the error is about, not left
    // on the Save button five DOM nodes away.
    expect(field).toHaveFocus();
  });

  it("clears the field's error the moment its value changes", async () => {
    const user = userEvent.setup();
    render(<DescDialogHarness />);

    const field = screen.getByLabelText("Description") as HTMLTextAreaElement;
    await user.clear(field);
    await user.click(field);
    await user.paste("D".repeat(300));
    await user.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(field).toHaveAttribute("aria-invalid", "true");

    await user.type(field, " ");
    expect(field).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("closes the dialog on a valid submit — the parent closes on success, this pattern never auto-closes itself", async () => {
    const user = userEvent.setup();
    const onCloseSpy = vi.fn();
    render(<DescDialogHarness onCloseSpy={onCloseSpy} />);

    await user.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

/**
 * An out-of-range Fixed IP must be rejected by the check itself, not merely
 * by a rendered error.
 *
 * This harness calls the SHIPPED routing (`submitDialog`,
 * `_lib/dialog-submit.ts`) instead of re-implementing its attach-interface
 * branch, so the call-site lookup
 * `cfg.fields.find((f) => f.key === "subnet")?.liveOptions` is covered too:
 * renaming that key in production turns these red. What is load-bearing here
 * is whether the SUBNET side resolves the right CIDR — including when the
 * Subnet field never rendered at all — and that runs against production's own
 * field lookup and its own `pick`.
 */
function AttachInterfaceHarness({
  config,
  onAttach,
  onCloseSpy,
}: {
  config: DialogConfig;
  onAttach: (args: AttachInterfaceArgs) => void;
  onCloseSpy?: () => void;
}) {
  const [cfg, setCfg] = React.useState<DialogConfig | null>(config);
  return (
    <ParamDialog
      config={cfg}
      instanceName="web-01"
      onClose={() => {
        setCfg(null);
        onCloseSpy?.();
      }}
      onSubmit={(c, values) =>
        submitDialog(c, values, {
          actions: { ...noopActions, attachInterface: onAttach },
          currentSgNames: [],
          onNoOpSecurityGroups: () => {},
        })
      }
    />
  );
}

/** Every mutation the shipped routing can dispatch, stubbed — the harness
 *  swaps in a spy for the one it is asserting on. */
const noopActions: DialogSubmitActions = {
  snapshot: () => {},
  resize: () => {},
  rescue: () => {},
  attachInterface: () => {},
  attachVolume: () => {},
  attachFloatingIp: () => {},
  manageSecurityGroups: () => {},
  updateDescription: () => {},
};

/** A network with TWO subnets — the Subnet field renders (hydrateDialog's own
 *  auto-collapse gate is `subnetsP.options.length > 1`) and the operator
 *  picks one explicitly. */
function multiSubnetConfig(): DialogConfig {
  return {
    kind: "attach-interface",
    initial: { mode: "network", net: "net-internal", subnet: ANY_SUBNET },
    fields: [
      {
        key: "net",
        label: "Network",
        type: "select",
        required: true,
        noDefault: true,
        when: (v) => v.mode === "network",
        liveOptions: [{ value: "net-internal", label: "app-net" }],
      },
      {
        key: "subnet",
        label: "Subnet",
        type: "select",
        when: (v) => v.mode === "network",
        liveOptions: [
          { value: ANY_SUBNET, label: "Any subnet" },
          { value: "sub-a", label: "subnet-a (10.0.4.0/24)", cidr: "10.0.4.0/24" },
          { value: "sub-b", label: "subnet-b (10.0.5.0/24)", cidr: "10.0.5.0/24" },
        ],
      },
      { key: "fixedIp", label: "Fixed IP (optional)", type: "text", when: (v) => v.mode === "network" },
    ],
  };
}

/** A network with exactly ONE subnet — `hydrateDialog`'s `when` gate
 *  (`subnetsP.options.length > 1`) is false, so the Subnet field never
 *  renders at all. Network `app-net`, one subnet (`app-subnet`,
 *  `10.0.8.0/24`), no Subnet field on screen. The single subnet's CIDR still rides on the
 *  field's `liveOptions` (hydrateDialog patches those unconditionally), it
 *  just has nowhere to render. */
function singleSubnetAutoCollapsedConfig(): DialogConfig {
  return {
    kind: "attach-interface",
    initial: { mode: "network", net: "net-internal" },
    fields: [
      {
        key: "net",
        label: "Network",
        type: "select",
        required: true,
        noDefault: true,
        when: (v) => v.mode === "network",
        liveOptions: [{ value: "net-internal", label: "app-net" }],
      },
      {
        key: "subnet",
        label: "Subnet",
        type: "select",
        when: () => false,
        liveOptions: [
          { value: ANY_SUBNET, label: "Any subnet" },
          { value: "sub-internal", label: "app-subnet (10.0.8.0/24)", cidr: "10.0.8.0/24" },
        ],
      },
      { key: "fixedIp", label: "Fixed IP (optional)", type: "text", when: (v) => v.mode === "network" },
    ],
  };
}

describe("ParamDialog — attach-interface Fixed IP vs. subnet", () => {
  it("multi-subnet network, an explicit subnet chosen, address outside it — rejected, no dispatch", async () => {
    const user = userEvent.setup();
    const onAttach = vi.fn();
    render(<AttachInterfaceHarness config={multiSubnetConfig()} onAttach={onAttach} />);

    await user.selectOptions(screen.getByLabelText("Subnet"), "sub-a");
    const field = screen.getByLabelText("Fixed IP (optional)") as HTMLInputElement;
    await user.type(field, "192.0.2.55");
    await user.click(screen.getByRole("button", { name: /^Attach$/ }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Fixed IP must be inside 10\.0\.4\.0\/24/);
    expect(screen.getByRole("alert")).toHaveTextContent(/Fixed IP must be inside 10\.0\.4\.0\/24/);
    expect(onAttach).not.toHaveBeenCalled();
  });

  it("single-subnet network, the Subnet field auto-collapsed and never rendered, address outside the one real subnet — rejected, no dispatch", async () => {
    const user = userEvent.setup();
    const onAttach = vi.fn();
    render(<AttachInterfaceHarness config={singleSubnetAutoCollapsedConfig()} onAttach={onAttach} />);

    // No Subnet field at all.
    expect(screen.queryByLabelText("Subnet")).not.toBeInTheDocument();

    const field = screen.getByLabelText("Fixed IP (optional)") as HTMLInputElement;
    await user.type(field, "192.0.2.55");
    await user.click(screen.getByRole("button", { name: /^Attach$/ }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Fixed IP must be inside 10\.0\.8\.0\/24/);
    expect(screen.getByRole("alert")).toHaveTextContent(/Fixed IP must be inside 10\.0\.8\.0\/24/);
    expect(onAttach).not.toHaveBeenCalled();
  });

  it("single-subnet auto-collapsed network, address inside the one real subnet — accepted and dispatched", async () => {
    const user = userEvent.setup();
    const onAttach = vi.fn();
    render(<AttachInterfaceHarness config={singleSubnetAutoCollapsedConfig()} onAttach={onAttach} />);

    const field = screen.getByLabelText("Fixed IP (optional)") as HTMLInputElement;
    await user.type(field, "10.0.8.140");
    await user.click(screen.getByRole("button", { name: /^Attach$/ }));

    // No `subnet_id`: the auto-collapsed field's untouched value resolves —
    // through production's own `pick`, not a mirror's `|| ANY_SUBNET` — to the
    // "Any subnet" sentinel, which is the plain one-call attach.
    expect(onAttach).toHaveBeenCalledWith({
      net_id: "net-internal",
      fixed_ips: [{ ip_address: "10.0.8.140" }],
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

/**
 * The Assign-floating-IP target-port picker also blocks on the NETWORKS
 * section's read (`foldNetworksIntoPortPicker`, ServerDetailClient): without
 * it, the "already carries a floating IP" filter has no input and an
 * unfiltered list would offer a target Neutron 409s on. Fail-safe and
 * deliberate — but the generic block reason "Options failed to load" would
 * read as the port list having failed when it was a different section's read,
 * so the field carries its own reason.
 */
describe("ParamDialog — the target port's block reason when its state is errored", () => {
  function fipConfigWithErroredPort(): DialogConfig {
    const cfg = dialogFor("attach-detach-floating-ip", "i-1");
    if (!cfg) throw new Error("dialogFor returned no config");
    return {
      ...cfg,
      fields: cfg.fields.map((f) =>
        f.key === "port"
          ? { ...f, liveOptions: [], liveState: { isLoading: false, isError: true, isEmpty: true } }
          : f.key === "fip"
            ? {
                ...f,
                liveOptions: [{ value: "fip-1", label: "203.0.113.10" }],
                liveState: { isLoading: false, isError: false, isEmpty: false },
              }
            : f,
      ),
    };
  }

  it("names what cannot be established, not the port list", () => {
    render(
      <ParamDialog
        config={fipConfigWithErroredPort()}
        instanceName="web-01"
        onClose={() => {}}
        onSubmit={() => {}}
      />,
    );
    const submit = screen.getByRole("button", { name: "Assign" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute(
      "title",
      "Couldn’t check which addresses are free, close and retry",
    );
  });

  it("still falls back to the generic reason on a field with no reason of its own", () => {
    const cfg: DialogConfig = {
      kind: "attach-detach-volume",
      initial: {},
      fields: [
        {
          key: "vol",
          label: "Volume",
          type: "select",
          required: true,
          liveOptions: [],
          liveState: { isLoading: false, isError: true, isEmpty: true },
        },
      ],
    };
    render(
      <ParamDialog config={cfg} instanceName="web-01" onClose={() => {}} onSubmit={() => {}} />,
    );
    expect(screen.getByRole("button", { name: "Attach" })).toHaveAttribute(
      "title",
      "Options failed to load, close and retry",
    );
  });
});

describe("dialogFor — rescue (pure)", () => {
  // Asserts on dialogFor's OWN output, not on a hand-supplied fixture:
  // hydrateDialog's `patch()` only spreads liveOptions/liveState onto
  // whatever field it's given, so a hydrate-dialog.ts test that hardcodes
  // `required`/`noDefault` in its input fixture can't prove dialogFor sets
  // them. This is the load-bearing check — without `noDefault: true` here,
  // `buildControl` auto-selects the first live Glance option and
  // `needsExplicitChoice` skips the field, so Confirm enables with an image
  // the operator never chose (as an auto-selected rescue ISO would in Rebuild).
  it("requires an explicit rescue image with no static default options", () => {
    const cfg = dialogFor("rescue", "i-1");
    const image = cfg?.fields.find((f) => f.key === "image");
    expect(image?.required).toBe(true);
    expect(image?.noDefault).toBe(true);
    expect(image?.options).toEqual([]);
  });
});

/* ========================================================================= *
 * Attach interface names the guest-side step. Attach
 * succeeds at Neutron and Networks shows a fixed IP, but cloud-init/netplan
 * only describe the boot-time interface, so the hot-plugged NIC stays DOWN
 * with no address until the guest is told about it. Renders the REAL
 * `dialogFor("attach-interface", …)` config through the real `ParamDialog`
 * (not a hand-typed config), so this proves the actual dialog shows the note.
 * ========================================================================= */

function renderInstanceDialog(kind: Parameters<typeof dialogFor>[0]) {
  const cfg = dialogFor(kind, "i-1");
  if (!cfg) throw new Error(`dialogFor(${kind}) returned no config`);
  return render(
    <ParamDialog config={cfg} instanceName="i-1" onClose={() => {}} onSubmit={() => {}} />,
  );
}

describe("ParamDialog — attach-interface note", () => {
  it("warns that the guest must bring the new interface up", () => {
    const view = renderInstanceDialog("attach-interface");
    expect(view.getByText(/guest/i)).toBeInTheDocument();
  });
});

describe("imageRebuildCompat (pure)", () => {
  it("marks an image whose min_disk exceeds the boot volume INCOMPATIBLE with a 'needs N GB' hint", () => {
    expect(imageRebuildCompat(10, 6)).toEqual({ compatible: false, hint: "needs 10 GB" });
  });

  it("marks an image whose min_disk fits COMPATIBLE with a 'min disk N GB' hint", () => {
    expect(imageRebuildCompat(5, 6)).toEqual({ compatible: true, hint: "min disk 5 GB" });
    // Exactly equal fits.
    expect(imageRebuildCompat(6, 6)).toEqual({ compatible: true, hint: "min disk 6 GB" });
  });

  it("treats an unknown boot volume (0) as compatible — the check can't be performed, nothing is gated", () => {
    expect(imageRebuildCompat(80, 0)).toEqual({ compatible: true, hint: "min disk 80 GB" });
  });
});

describe("bootVolumeInfo (multi-volume → root device only)", () => {
  const row = (size: string, device: string, role: string) => ({
    name: device,
    size,
    device,
    role,
    volumeType: "ceph",
    onDelete: "Keep" as const,
  });

  it("picks the ROOT boot volume (role 'boot'), ignoring attached data volumes", () => {
    expect(
      bootVolumeInfo([
        row("80 GB", "/dev/vda", "boot"),
        row("100 GB", "/dev/vdb", "data"),
      ]),
    ).toEqual({ gb: 80, device: "/dev/vda" });
  });

  it("returns null when there is no boot volume (compatibility unknown)", () => {
    expect(bootVolumeInfo([row("100 GB", "/dev/vdb", "data")])).toBeNull();
  });

  it("returns null when the boot volume size can't be parsed", () => {
    expect(bootVolumeInfo([row("—", "/dev/vda", "boot")])).toBeNull();
  });
});

/**
 * Rebuild carries a value the operator CHOSE, so it is a FormDialog with a
 * `ChoiceList` field and `gateTarget`, not a confirm. Every user-visible string
 * below is GENERATED (title "Rebuild Instance", submit "Rebuild", gate = the
 * instance's own name); this test only reads them.
 */
describe("ServerConfirm — Rebuild is a destructive form with the image-compatibility treatment", () => {
  function rebuildConfig(): ConfirmConfig {
    return { kind: "rebuild", targets: [{ id: "srv-1", name: "web-01" }] };
  }

  // Boot volume = 20 GB. Ubuntu (10) fits; Windows (80) does not.
  function images(): PickerResult {
    return readyPicker([
      { value: "img-ubuntu", label: "Ubuntu 24.04 LTS", minDisk: 10 },
      { value: "img-win", label: "Windows Server 2022", minDisk: 80 },
    ]);
  }

  function renderRebuild(overrides: Partial<React.ComponentProps<typeof ServerConfirm>> = {}) {
    return render(
      <ServerConfirm
        config={rebuildConfig()}
        rebuildImages={images()}
        bootVolGb={20}
        rootDevice="/dev/vda"
        onClose={() => {}}
        onConfirm={() => {}}
        {...overrides}
      />,
    );
  }

  /** The DS Combobox is a filterable text trigger over a listbox — focus opens it. */
  function openPicker() {
    fireEvent.focus(document.getElementById("rebuild-image") as HTMLInputElement);
  }
  /** …and a mousedown outside its wrapper closes it, so the trigger shows the
   *  selected label again instead of the filter query. */
  function closePicker() {
    fireEvent.mouseDown(document.body);
  }

  it("generates the title and the submit label from the verb and the resource type", () => {
    renderRebuild();
    expect(screen.getByRole("heading", { name: "Rebuild instance" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rebuild" })).toBeInTheDocument();
  });

  it("lists an incompatible image UNSELECTABLE with its reason — never filtered out of the set", () => {
    renderRebuild();
    openPicker();
    // Listbox rows are options; "closed" is aria-disabled, not a disabled button.
    const win = screen.getByRole("option", { name: /Windows Server 2022/ });
    expect(win).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText("Needs a boot volume of at least 80 GB, but /dev/vda is 20 GB"),
    ).toBeInTheDocument();
    const ubuntu = screen.getByRole("option", { name: /Ubuntu 24\.04 LTS/ });
    expect(ubuntu).not.toHaveAttribute("aria-disabled");
    expect(screen.getByText("min disk 10 GB")).toBeInTheDocument();
  });

  it("selects NO image on open and stays disabled even once the gate is satisfied", async () => {
    const user = userEvent.setup();
    renderRebuild();
    // No image is auto-selected: the first compatible image can be a rescue ISO,
    // so an operator who only satisfies the confirmation gate must never be able
    // to submit without choosing an image themselves.
    // DialogShell focuses the first body control, which pops the Combobox open
    // (its trigger then shows the filter query) — close it to read the selection.
    closePicker();
    expect(document.getElementById("rebuild-image")).toHaveValue("");
    const submit = screen.getByRole("button", { name: "Rebuild" });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText(/Type.*to confirm/), "web-01");
    expect(submit).toBeDisabled();
  });

  it("keeps Rebuild disabled when NO image is compatible with the boot volume", async () => {
    const user = userEvent.setup();
    renderRebuild({
      rebuildImages: readyPicker([
        { value: "img-win", label: "Windows Server 2022", minDisk: 80 },
      ]),
    });
    await user.type(screen.getByLabelText(/Type.*to confirm/), "web-01");
    expect(screen.getByRole("button", { name: "Rebuild" })).toBeDisabled();
  });

  it("stands the picker down to its loading / failed / empty states", () => {
    const { rerender } = render(
      <ServerConfirm
        config={rebuildConfig()}
        rebuildImages={{ options: [], isLoading: true, isError: false, isEmpty: false }}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByText("Loading options…")).toBeInTheDocument();
    rerender(
      <ServerConfirm
        config={rebuildConfig()}
        rebuildImages={{ options: [], isLoading: false, isError: false, isEmpty: true }}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByText("Nothing available to select.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rebuild" })).toBeDisabled();
  });

  it("choosing a compatible image + satisfying the gate submits that image", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderRebuild({ onConfirm });
    openPicker();
    await user.click(screen.getByRole("option", { name: /Ubuntu 24\.04 LTS/ }));
    expect(document.getElementById("rebuild-image")).toHaveValue("Ubuntu 24.04 LTS");
    await user.type(screen.getByLabelText(/Type.*to confirm/), "web-01");
    const submit = screen.getByRole("button", { name: "Rebuild" });
    expect(submit).not.toBeDisabled();
    await user.click(submit);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ rebuildImageRef: "img-ubuntu" }),
    );
  });
});

/**
 * Every config that sends nothing the user picked is the canonical
 * `ConfirmDialog`. The gate is derived from the target's own name and only
 * the two flows that destroy the instance's root disk ask for it.
 */
describe("ServerConfirm — the non-rebuild kinds are the canonical ConfirmDialog", () => {
  function renderConfirm(config: ConfirmConfig, onConfirm = vi.fn()) {
    render(
      <ServerConfirm
        config={config}
        rebuildImages={readyPicker([])}
        onClose={() => {}}
        onConfirm={onConfirm}
      />,
    );
    return onConfirm;
  }

  it("Delete instance: generated title + lede, and the gate expects the instance's own name", async () => {
    const user = userEvent.setup();
    const cfg: ConfirmConfig = {
      kind: "delete",
      targets: [{ id: "srv-1", name: "web-01" }],
      consequence: "This action cannot be undone.",
    };
    const onConfirm = renderConfirm(cfg);
    expect(screen.getByRole("heading", { name: "Delete Instance" })).toBeInTheDocument();
    expect(screen.getByText(/Delete instance/)).toHaveTextContent("Delete instance web-01?");
    const commit = screen.getByRole("button", { name: "Delete" });
    expect(commit).toBeDisabled();
    await user.type(screen.getByLabelText("Type web-01 to confirm"), "web-01");
    expect(commit).not.toBeDisabled();
    await user.click(commit);
    expect(onConfirm).toHaveBeenCalledWith(cfg);
  });

  it("Hard reboot carries no gate — it does not destroy the root disk", () => {
    renderConfirm({
      kind: "hardReboot",
      targets: [{ id: "srv-1", name: "web-01" }],
      consequence: "Unsaved in-memory state is lost.",
    });
    expect(screen.queryByLabelText(/to confirm$/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hard reboot" })).not.toBeDisabled();
    expect(screen.getByText("Unsaved in-memory state is lost.")).toBeInTheDocument();
  });

  it("names the row's own resource, not the instance, for the per-row detach / delete kinds", () => {
    const { unmount } = render(
      <ServerConfirm
        config={{ kind: "detachvol", targets: [{ id: "vol-1", name: "data-02" }] }}
        rebuildImages={readyPicker([])}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    // This row is a sub-resource slot (the volume as attached to THIS
    // instance), so the confirm title is sentence case here, even though the
    // same volume reads Title Case ("Delete Volume") from its own /volumes list.
    expect(screen.getByRole("heading", { name: "Detach volume" })).toBeInTheDocument();
    // The lede's full text is IDENTICAL to the heading up through "Detach
    // volume", so match on the <p> itself (via its full textContent, which
    // spans the target-name <span>) rather than a substring regex that would
    // also hit the heading.
    expect(
      screen.getByText((_, el) => el?.tagName.toLowerCase() === "p" && el.textContent === "Detach volume data-02?"),
    ).toBeInTheDocument();
    unmount();

    // delsnap slot: this proves the sentence case renders through the
    // ACTUAL CONFIRM_KINDS→confirmTitle() wiring (resourceType:
    // "instance-snapshot"), not just the direct confirmTitle() unit test in
    // copy.test.ts — that test calls the function in isolation and never
    // exercises CONFIRM_KINDS or ServerConfirm at all.
    const { unmount: unmountSnap } = render(
      <ServerConfirm
        config={{ kind: "delsnap", targets: [{ id: "snap-1", name: "web-01-snap" }] }}
        rebuildImages={readyPicker([])}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByRole("heading", { name: "Delete instance snapshot" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Delete Instance Snapshot" })).not.toBeInTheDocument();
    unmountSnap();

    render(
      <ServerConfirm
        config={{ kind: "detachfip", targets: [{ id: "fip-1", name: "203.0.113.21" }] }}
        rebuildImages={readyPicker([])}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    // Same slot as detachvol/delsnap above: nested on the instance's own detail
    // page, so sentence case, even though the same floating IP reads Title Case
    // from its own /floating-ips list.
    expect(
      screen.getByRole("heading", { name: "Disassociate floating IP" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Disassociate Floating IP" })).not.toBeInTheDocument();
    // Heading and lede share identical text ("Disassociate floating IP"),
    // same as the detachvol/delsnap cases above — match the lede by tag.
    expect(
      screen.getByText((_, el) => el?.tagName.toLowerCase() === "p" && el.textContent === "Disassociate floating IP 203.0.113.21?"),
    ).toBeInTheDocument();
  });
});
