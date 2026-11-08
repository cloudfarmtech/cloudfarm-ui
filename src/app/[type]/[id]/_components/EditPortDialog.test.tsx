/**
 * EditPortDialog.test.tsx — behavior tests for the Port security toggle and the
 * security-groups field: a TransferList gated on Port security, replaced by one
 * muted line while Port security is OFF. The pending selection survives the
 * toggle, so OFF → ON restores it, and the picker never shows a state that
 * disagrees with what is saved.
 *
 * Offline: the only data hook (useSecurityGroups) is stubbed ready with two
 * groups so the TransferList renders without a network.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PortDetailView } from "@/app/[type]/_components/_lib/port-model";

/** The picker's query state, swapped per test (ready by default). */
const READY_SG_QUERY = {
  data: {
    security_groups: [
      { id: "sg-1", name: "default" },
      { id: "sg-2", name: "web" },
    ],
  },
  isLoading: false,
  isError: false,
};
let sgQuery: { data?: unknown; isLoading: boolean; isError: boolean } = READY_SG_QUERY;

vi.mock("@/hooks/use-create-pickers", () => ({
  useSecurityGroups: () => sgQuery,
}));

beforeEach(() => {
  sgQuery = READY_SG_QUERY;
});

// Import AFTER the mock is registered.
import { EditPortDialog } from "./EditPortDialog";

function baseView(overrides: Partial<PortDetailView> = {}): PortDetailView {
  return {
    id: "port-1",
    name: "web-nic",
    networkId: "net-1",
    networkName: "prod-net",
    fixedIps: [],
    status: "ACTIVE",
    adminStateUp: true,
    macAddress: "fa:16:3e:aa:bb:cc",
    deviceOwner: "",
    deviceId: "",
    securityGroups: [],
    portSecurityEnabled: true,
    projectId: "p",
    tags: [],
    description: "front NIC",
    createdAt: "2025-01-15T09:30:00Z",
    updatedAt: "2025-01-20T16:45:00Z",
    allowedAddressPairs: [],
    ...overrides,
  };
}

describe("EditPortDialog — Port security toggle", () => {
  it("renders an editable Port security switch, reflecting the view state", () => {
    render(<EditPortDialog view={baseView()} open onClose={() => {}} onSubmit={() => {}} />);
    const sw = screen.getByRole("switch", { name: "Port security" });
    expect(sw).toBeInTheDocument();
    expect(sw).toHaveAttribute("aria-checked", "true");
  });

  it("leaving Port security ON submits the selected security groups and port_security_enabled: true", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EditPortDialog view={baseView()} open onClose={() => {}} onSubmit={onSubmit} />);

    // Pick a security group (picker is visible because port security is on).
    await user.click(screen.getByText("web"));
    // Submit label is generated from the verb: edit → "Save".
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ port_security_enabled: true, security_groups: ["sg-2"] }),
    );
  });

  it("turning Port security OFF forces security_groups to [] and port_security_enabled: false", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    // Start with a group already selected so we prove it is cleared, not kept.
    render(
      <EditPortDialog
        view={baseView({ securityGroups: ["sg-1"] })}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "Port security" }));
    // Picker is replaced by the muted line once port security is off.
    expect(screen.getByText("Not applied while port security is off.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ port_security_enabled: false, security_groups: [] }),
    );
  });

  // The selection SURVIVES the gate. Clearing it would turn a
  // reversible-looking toggle into a one-way door — off → on would save an
  // empty set on a port whose security was simply being switched back on. The
  // picker never shows a state that disagrees with what is saved: while port
  // security is off there is no picker on screen at all.
  it("selection SURVIVES the gate: toggling off then back on restores the pending groups", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditPortDialog
        view={baseView({ securityGroups: ["sg-1"] })}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    const toggle = screen.getByRole("switch", { name: "Port security" });
    await user.click(toggle); // off — picker hidden
    await user.click(toggle); // back on — picker returns with the same selection

    expect(screen.queryByText(/^No groups:/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ port_security_enabled: true, security_groups: ["sg-1"] }),
    );
  });

  it("states what an empty set actually means on an existing port, never the create-time default", async () => {
    const user = userEvent.setup();
    render(<EditPortDialog view={baseView()} open onClose={() => {}} onSubmit={() => {}} />);
    // Nothing attached: Neutron applies `default` only when a port is CREATED
    // without the key — on an update an empty set is literally no groups.
    expect(
      screen.getByText("No groups: nothing is allowed in or out while port security is on"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/default security group is applied/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Port security" }));
  });
});

/* ========================================================================== *
 * What the dialog is allowed to say about membership
 * ========================================================================== */

describe("EditPortDialog — security-group membership is never inferred from the fetched list", () => {
  it("submits a group the project list does not contain, because the PORT carries it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    // `sg-service` belongs to a service project: readable on the port, absent
    // from `GET /security-groups`. Filtering the fetched list would drop it.
    render(
      <EditPortDialog
        view={baseView({ securityGroups: ["sg-service"] })}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ security_groups: ["sg-service"] }),
    );
  });

  it("allows a blank name (a port need not be named, and blanking it is the only way back to unnamed)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EditPortDialog view={baseView()} open onClose={() => {}} onSubmit={onSubmit} />);

    await user.clear(screen.getByDisplayValue("web-nic"));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).not.toBeDisabled();
    await user.click(save);

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ name: "" }));
  });
});

/* ========================================================================== *
 * An unknown group list may not be reported as "no groups"
 * ========================================================================== */

describe("EditPortDialog — an unresolved security-group list leaves membership alone", () => {
  it("omits security_groups from the submitted values when the list failed to load", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    sgQuery = { data: undefined, isLoading: false, isError: true };

    render(
      <EditPortDialog
        view={baseView({ securityGroups: ["sg-1"] })}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByText("Couldn’t load security groups.")).toBeInTheDocument();

    // The user edits something else entirely and saves.
    await user.click(screen.getByRole("button", { name: "Save" }));

    const values = onSubmit.mock.calls[0][0];
    expect(values.security_groups).toBeUndefined();
    expect(values.port_security_enabled).toBe(true);
  });

  it("omits security_groups while the list is still loading", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    sgQuery = { data: undefined, isLoading: true, isError: false };

    render(
      <EditPortDialog
        view={baseView({ securityGroups: ["sg-1"] })}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit.mock.calls[0][0].security_groups).toBeUndefined();
  });

  it("still sends [] when port security is turned off, list or no list", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    sgQuery = { data: undefined, isLoading: false, isError: true };

    render(
      <EditPortDialog
        view={baseView({ securityGroups: ["sg-1"] })}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    await user.click(screen.getByRole("switch", { name: "Port security" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ port_security_enabled: false, security_groups: [] }),
    );
  });
});
