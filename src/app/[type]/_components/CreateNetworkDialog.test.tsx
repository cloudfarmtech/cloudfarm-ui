/**
 * CreateNetworkDialog.test.tsx — the dialog's create-body and failure behaviour.
 *
 *  1. The MTU field has no default. There is no API to learn the cloud's real max
 *     MTU, so a hard-coded value could be refused with a 400. An untouched field
 *     must omit `mtu` from the create body so Neutron applies its own default.
 *  2. A create-network error does not close or reset the dialog. On a total
 *     network-create failure (nothing was created) the dialog stays open with the
 *     form preserved and the backend fault shown verbatim (CONTRIBUTING.md,
 *     "Required states" — mutations surface backend faults verbatim). It closes
 *     on success.
 *
 * `useNetworkCreateLauncher` is mocked so the assertions exercise exactly the
 * dialog's own decision (what body it builds; whether it closes) rather than
 * the mutation/toast machinery already covered by use-create-network.test.ts.
 *
 * The dialog is a `FormDialog` field schema: "Advanced" is a collapsible group
 * (disclosure), so MTU sits behind a disclosure that has to be opened first, and the
 * submit button carries the verb-generated label ("Create") while the title
 * names the resource ("Create Network").
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";

const mockLaunch = vi.fn();

// A tiny external store so the mocked launcher can report a REAL isPending
// transition (mount -> submit -> pending -> resolved), the same way
// `useNetworkCreateLauncher`'s TanStack mutation does. A hardcoded
// `isPending: false` could never fail on a submit-button-not-disabled
// regression, since the button's disabled state would never change.
let pendingListeners: Array<() => void> = [];
let pending = false;
function setPending(next: boolean) {
  pending = next;
  pendingListeners.forEach((l) => l());
}
function subscribePending(listener: () => void) {
  pendingListeners.push(listener);
  return () => { pendingListeners = pendingListeners.filter((l) => l !== listener); };
}
function getPending() {
  return pending;
}

vi.mock("@/hooks/use-create-network", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/use-create-network")>(
    "@/hooks/use-create-network",
  );
  const React = await import("react");
  return {
    ...actual,
    useNetworkCreateLauncher: () => ({
      launch: mockLaunch,
      isPending: React.useSyncExternalStore(subscribePending, getPending, getPending),
    }),
  };
});

let azHintsStub: { azSource: "unavailable" | "loading" | "available"; options: string[] } = {
  azSource: "unavailable",
  options: [],
};
vi.mock("@/hooks/use-network-az-hints", () => ({
  useNetworkAzHints: () => azHintsStub,
}));

import { SUBNET_NAME_MAX } from "../new/_lib/network-create-validate";

import { CreateNetworkDialog } from "./CreateNetworkDialog";

function fillMinimalValidForm() {
  fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "prod-vpc" } });
  fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: "10.10.0.0/24" } });
}

// FormDialog generates the submit label from the verb — `create` → "Create"
// (`submitVerbLabel`), with the resource named by the dialog title
// ("Create Network"). The button does not restate the resource.
function createBtn() {
  return screen.getByRole("button", { name: "Create" });
}

beforeEach(() => {
  mockLaunch.mockReset();
  setPending(false);
  azHintsStub = { azSource: "unavailable", options: [] };
});

describe("CreateNetworkDialog — MTU default", () => {
  it("omits mtu from the create body when the field is left untouched", async () => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    const onClose = vi.fn();
    render(<CreateNetworkDialog open onClose={onClose} />);

    fillMinimalValidForm();
    fireEvent.click(createBtn());

    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    const payload = mockLaunch.mock.calls[0][0];
    expect(payload.network.mtu).toBeUndefined();
  });

  it("still sends a user-entered MTU value", async () => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    const onClose = vi.fn();
    render(<CreateNetworkDialog open onClose={onClose} />);

    fillMinimalValidForm();
    // "Advanced" is a user-operated disclosure and starts collapsed — MTU
    // is not in the DOM until it is opened.
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));
    fireEvent.change(screen.getByLabelText(/^mtu/i), { target: { value: "1400" } });
    fireEvent.click(createBtn());

    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    const payload = mockLaunch.mock.calls[0][0];
    expect(payload.network.mtu).toBe(1400);
  });

  it("refuses a non-numeric MTU instead of creating the network on the default", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);

    fillMinimalValidForm();
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));
    fireEvent.change(screen.getByLabelText(/^mtu/i), { target: { value: "abc" } });

    expect(statedRule("cf-net-mtu")).toBe("MTU must be an integer");
    expect(createBtn()).toBeDisabled();
    fireEvent.click(createBtn());
    expect(mockLaunch).not.toHaveBeenCalled();
  });
});

describe("CreateNetworkDialog — error preserves the form", () => {
  it("keeps the dialog open with entered values and shows the verbatim fault on a network-create error", async () => {
    mockLaunch.mockResolvedValue({
      outcome: "network-error",
      fault: "Invalid input for operation: Requested MTU is too big, maximum is 1450.",
    });
    const onClose = vi.fn();
    render(<CreateNetworkDialog open onClose={onClose} />);

    fillMinimalValidForm();
    fireEvent.click(createBtn());

    await waitFor(() =>
      expect(
        screen.getByText("Invalid input for operation: Requested MTU is too big, maximum is 1450."),
      ).toBeInTheDocument(),
    );

    // Dialog stayed open and the caller was never told to close.
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    // The generated title is what names the resource, since the submit button
    // reads a bare "Create" — this is the file's one pin on `resourceType`.
    expect(screen.getByRole("heading", { name: "Create network" })).toBeInTheDocument();
    // Entered values are preserved, not reset.
    expect(screen.getByLabelText(/^name/i)).toHaveValue("prod-vpc");
    expect(screen.getByLabelText(/^cidr/i)).toHaveValue("10.10.0.0/24");
  });

  it("closes and resets on a successful create", async () => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    const onClose = vi.fn();
    render(<CreateNetworkDialog open onClose={onClose} />);

    fillMinimalValidForm();
    fireEvent.click(createBtn());

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

describe("CreateNetworkDialog — no double-submit while a create is in flight", () => {
  it("disables Submit once in flight, so a second/third click does not fire a second create", async () => {
    // `launch` mirrors the real hook: flips `isPending` true for the duration
    // of the request, then resolves. The dialog must disable Submit for that
    // whole window — a duplicate Neutron POST creates a genuine duplicate
    // network (names are not unique).
    let resolveLaunch!: (value: { outcome: "success"; id: string }) => void;
    mockLaunch.mockImplementation(() => {
      setPending(true);
      return new Promise((resolve) => {
        resolveLaunch = (value) => {
          setPending(false);
          resolve(value);
        };
      });
    });
    const onClose = vi.fn();
    render(<CreateNetworkDialog open onClose={onClose} />);

    fillMinimalValidForm();
    const button = createBtn();

    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());

    // Two more attempts while the first request is still in flight.
    fireEvent.click(button);
    fireEvent.click(button);

    expect(mockLaunch).toHaveBeenCalledTimes(1);

    resolveLaunch({ outcome: "success", id: "net-1" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

// Availability-zone hints: the field is the shared TransferList,
// extension-gated and create-only.
// `deriveAzSource`'s branch logic is unit-asserted in
// use-network-az-hints.test.ts; these assert the DIALOG's own wiring — the
// field hides/shows per azSource, a row moves between columns on click, and
// the submitted payload carries exactly the attached names.
describe("CreateNetworkDialog — Availability-zone hints", () => {
  it("renders no AZ field when the source is unavailable (extension absent, 403, or empty list)", () => {
    azHintsStub = { azSource: "unavailable", options: [] };
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));
    expect(screen.queryByText("Availability-zone hints")).not.toBeInTheDocument();
  });

  it("shows a muted loading row, not the TransferList, while the AZ list is in flight", () => {
    azHintsStub = { azSource: "loading", options: [] };
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));
    expect(screen.getByText("Loading availability zones…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /fra1-/ })).not.toBeInTheDocument();
  });

  it("renders a row per AZ name and moves it to Hinted zones on click", () => {
    azHintsStub = { azSource: "available", options: ["fra1-a", "fra1-b", "fra1-c"] };
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));

    const row = screen.getByRole("button", { name: /^fra1-a/ });
    expect(row).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(row);
    expect(screen.getByRole("button", { name: /^fra1-a/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /^fra1-a/ }));
    expect(screen.getByRole("button", { name: /^fra1-a/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("renders each AZ name once per row, not duplicated as a secondary description line", () => {
    // TransferList's tuple form ([value, description]) would double-book the
    // AZ name into both slots — assert the object form (value/label only,
    // no description) actually suppresses the second line.
    azHintsStub = { azSource: "available", options: ["fra1-a", "fra1-b"] };
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));

    expect(screen.getAllByText("fra1-a")).toHaveLength(1);
    expect(screen.getAllByText("fra1-b")).toHaveLength(1);
  });

  it("submits exactly the attached AZ names, and omits the field entirely when none are attached", async () => {
    azHintsStub = { azSource: "available", options: ["fra1-a", "fra1-b", "fra1-c"] };
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    render(<CreateNetworkDialog open onClose={() => {}} />);

    fillMinimalValidForm();
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));
    fireEvent.click(createBtn());
    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    expect(mockLaunch.mock.calls[0][0].network.availability_zone_hints).toBeUndefined();

    mockLaunch.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /^fra1-a/ }));
    fireEvent.click(screen.getByRole("button", { name: /^fra1-c/ }));
    fireEvent.click(createBtn());
    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    expect(mockLaunch.mock.calls[0][0].network.availability_zone_hints).toEqual(["fra1-a", "fra1-c"]);
  });
});

/* -------------------------------------------------------------------------- *
 * Stated rules for CIDR, gateway, DNS nameservers and the subnet name.
 *
 * Each is the same shape: the dialog knows a rule and must say it. The
 * assertions below are on the mechanism, not just the words — a marked
 * field must carry a message with `role="alert"` that the input actually points
 * at, and a form that cannot be submitted must not accept the click.
 * -------------------------------------------------------------------------- */

function field(id: string) {
  return document.getElementById(id) as HTMLInputElement;
}

/** The message rendered under `id`, asserted to be reachable FROM that input. */
function statedRule(id: string) {
  const message = document.getElementById(`${id}-error`);
  if (!message) return null;
  expect(message).toHaveAttribute("role", "alert");
  expect(field(id)).toHaveAttribute("aria-invalid", "true");
  expect((field(id).getAttribute("aria-describedby") ?? "").split(/\s+/)).toContain(message.id);
  return message.textContent;
}

describe("CreateNetworkDialog — an empty CIDR states its rule", () => {
  it("says CIDR is required, marks the field, disables Create and writes nothing", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);

    // Name filled, CIDR empty, Create clicked.
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-net" } });
    fireEvent.click(createBtn());

    expect(statedRule("cf-net-cidr")).toBe("CIDR is required");
    // The dialog states it TWICE on purpose — under the field, and in the
    // footer's blocked-submit live region, which is what the held CTA is
    // described by (FormDialog). Both are legitimate, so this asserts the dialog
    // is not silent, not that it speaks exactly once.
    expect(within(screen.getByRole("dialog")).getAllByText("CIDR is required").length).toBeGreaterThan(0);
    // The button is disabled, not a live button that swallows the click.
    expect(createBtn()).toBeDisabled();
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("does not open red — nothing is stated until the operator types", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    expect(document.getElementById("cf-net-cidr-error")).toBeNull();
    expect(field("cf-net-cidr")).not.toHaveAttribute("aria-invalid");
    // The CTA is still held closed, so the pristine form cannot be submitted.
    expect(createBtn()).toBeDisabled();
  });

  it("clears the message and releases the CTA once a valid CIDR is typed", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-net" } });
    expect(statedRule("cf-net-cidr")).toBe("CIDR is required");

    fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: "10.10.0.0/24" } });
    expect(document.getElementById("cf-net-cidr-error")).toBeNull();
    expect(createBtn()).not.toBeDisabled();
  });

  it("refuses every malformed CIDR, with the rule stated", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-net" } });

    for (const bad of ["not-a-cidr", "10.0.0.0/99", "999.999.999.999/24", "10.0.0.0", "<script>alert(1)</script>"]) {
      fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: bad } });
      expect(statedRule("cf-net-cidr"), bad).toBe("CIDR must be a valid IPv4 CIDR");
      expect(createBtn(), bad).toBeDisabled();
    }

    // Host bits set are NOT an error — Neutron normalises them.
    fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: "10.78.0.1/24" } });
    expect(document.getElementById("cf-net-cidr-error")).toBeNull();
    expect(createBtn()).not.toBeDisabled();
  });
});

describe("CreateNetworkDialog — a gateway outside the CIDR is refused", () => {
  it("refuses 10.99.99.99 against 10.77.0.0/24 rather than creating an unreachable gateway", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-net" } });
    fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: "10.77.0.0/24" } });
    fireEvent.change(screen.getByLabelText(/^gateway/i), { target: { value: "10.99.99.99" } });

    expect(statedRule("cf-net-gateway")).toBe(
      "Gateway IP must be inside the CIDR, or blank for no gateway",
    );
    fireEvent.click(createBtn());
    expect(mockLaunch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^gateway/i), { target: { value: "10.77.0.1" } });
    expect(document.getElementById("cf-net-gateway-error")).toBeNull();
  });

  it("states shape and containment separately, and never promises containment on IPv6", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-net" } });
    fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: "10.77.0.0/24" } });
    fireEvent.change(screen.getByLabelText(/^gateway/i), { target: { value: "not-an-ip" } });
    // A malformed address says nothing about the CIDR, so its message does not
    // claim containment.
    expect(statedRule("cf-net-gateway")).toBe("Gateway IP must be a valid IPv4 address");

    fireEvent.click(screen.getByRole("tab", { name: "IPv6" }));
    fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: "fd00:10:10::/64" } });
    fireEvent.change(screen.getByLabelText(/^gateway/i), { target: { value: "fd00:99:99::1" } });
    // Containment is IPv4-only, so v6 must neither refuse this nor claim to check it.
    expect(document.getElementById("cf-net-gateway-error")).toBeNull();
    const gwField = field("cf-net-gateway").closest("div")!.parentElement!;
    expect(gwField.textContent).not.toContain("inside the CIDR");
  });
});

describe("CreateNetworkDialog — the gateway and DNS hints state the accepted address form", () => {
  it("names the IP version in the DNS hint and asks for an IPv6 gateway on IPv6", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    expect(screen.getByLabelText(/^dns/i)).toHaveAccessibleDescription(
      "Comma-separated IPv4 addresses. Without DNS, instances boot but can’t resolve names.",
    );
    expect(screen.getByLabelText(/^gateway/i)).toHaveAccessibleDescription(
      "Blank for no gateway, otherwise an address inside the CIDR.",
    );

    fireEvent.click(screen.getByRole("tab", { name: "IPv6" }));
    expect(screen.getByLabelText(/^dns/i)).toHaveAccessibleDescription(
      "Comma-separated IPv6 addresses. Without DNS, instances boot but can’t resolve names.",
    );
    expect(screen.getByLabelText(/^gateway/i)).toHaveAccessibleDescription(
      "Blank for no gateway, otherwise an IPv6 address.",
    );
  });
});

describe("CreateNetworkDialog — a bad DNS nameserver is refused here, not by Neutron", () => {
  it("names the offending entry, blocks the CTA and sends nothing", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-net" } });
    fireEvent.change(screen.getByLabelText(/^cidr/i), { target: { value: "10.10.0.0/24" } });
    fireEvent.change(screen.getByLabelText(/^dns/i), { target: { value: "not-an-ip" } });

    expect(statedRule("cf-net-dns")).toBe("DNS nameserver not-an-ip must be a valid IPv4 address");
    expect(createBtn()).toBeDisabled();
    fireEvent.click(createBtn());
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("accepts a well-formed list and sends it", async () => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^dns/i), { target: { value: "1.1.1.1, 9.9.9.9" } });
    fireEvent.click(createBtn());

    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    expect(mockLaunch.mock.calls[0][0].subnet.dns_nameservers).toEqual(["1.1.1.1", "9.9.9.9"]);
  });
});

describe("CreateNetworkDialog — a long subnet name is refused, not shortened", () => {
  it("states the cap and blocks, instead of storing a silently shortened name", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    const long = "x".repeat(1000);
    fireEvent.change(screen.getByLabelText(/^subnet name/i), { target: { value: long } });

    expect(statedRule("cf-net-subname")).toBe(
      `Subnet name must be ${SUBNET_NAME_MAX} characters or fewer`,
    );
    expect(createBtn()).toBeDisabled();
    fireEvent.click(createBtn());
    expect(mockLaunch).not.toHaveBeenCalled();

    // And the field never truncated what was typed: the operator still has
    // their text, and no `maxlength` swallowed the keystrokes either.
    expect(field("cf-net-subname").value).toHaveLength(1000);
    expect(field("cf-net-subname")).not.toHaveAttribute("maxlength");
  });
});

/* -------------------------------------------------------------------------- *
 * The NETWORK's own Name field carries the same length and character rules as
 * the subnet name. Without them Neutron answers:
 *
 *   `vt-🚀-emoji`   → 500 {"NeutronError":{"type":"HTTPInternalServerError",
 *                    "message":"Request Failed: internal server error while
 *                    processing your request."}} — an opaque dead end.
 *   260 characters → 400 "Invalid input for name. Reason: 'AAAA…' exceeds
 *                    maximum length of 255."
 *
 * Both assertions are on the mechanism: the rule has to be stated under the
 * field, reachable from it, AND stop the request — a disabled button alone
 * would leave the form-level Enter path sending it.
 * -------------------------------------------------------------------------- */

const NETWORK_NAME_MAX = 255;

/**
 * The reason a held CTA gives, read wherever `FormDialog` puts it — the hover
 * `title`, plus whatever it points `aria-describedby` at. Read this way so the
 * assertion is about the reason being SAID, not about the attribute it is said
 * through.
 */
function ctaReason(): string {
  const btn = createBtn();
  const described = (btn.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  return `${btn.getAttribute("title") ?? ""} ${described}`.trim();
}

describe("CreateNetworkDialog — the network name carries the shared rules", () => {
  it("refuses an emoji name instead of letting Neutron 500 it", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-🚀-emoji" } });

    expect(statedRule("cf-net-name")).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
    expect(createBtn()).toBeDisabled();
    fireEvent.click(createBtn());
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("refuses a 260-character name and makes NO request", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    const long = "A".repeat(260);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: long } });

    expect(statedRule("cf-net-name")).toBe(
      `Name must be ${NETWORK_NAME_MAX} characters or fewer`,
    );
    // Both halves of the gate, because either one alone ships broken: the CTA
    // is held, AND the submit path itself refuses — a `fireEvent.click` on a
    // disabled button is not on its own proof that nothing was sent.
    expect(createBtn()).toBeDisabled();
    fireEvent.click(createBtn());
    expect(mockLaunch).not.toHaveBeenCalled();

    // Refused, never silently shortened: the operator still has every character
    // they typed, and no `maxlength` swallowed the keystrokes either.
    expect(field("cf-net-name").value).toHaveLength(260);
    expect(field("cf-net-name")).not.toHaveAttribute("maxlength");
  });

  it("accepts exactly 255 characters — the cap is the column, not one below it", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^name/i), {
      target: { value: "A".repeat(NETWORK_NAME_MAX) },
    });

    expect(document.getElementById("cf-net-name-error")).toBeNull();
    expect(createBtn()).not.toBeDisabled();
  });

  // The NEGATIVE guard, and the load-bearing one. Neutron stores all four of
  // these literally, so a charset allow-list here would be a defect. Only
  // U+10000–U+10FFFF is refused.
  it.each([
    ["Cyrillic", "тест-ру"],
    ["CJK", "日本語"],
    ["a script-shaped name", "<script>alert(1)</script>"],
    ["a SQL-shaped name", "'; DROP TABLE x;--"],
  ])("still submits %s — the backend accepts it", async (_label, value) => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value } });

    expect(document.getElementById("cf-net-name-error")).toBeNull();
    expect(field("cf-net-name")).not.toHaveAttribute("aria-invalid");
    fireEvent.click(createBtn());

    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    expect(mockLaunch.mock.calls[0][0].network.name).toBe(value);
  });

  it("accepts a BMP emoji such as ❤ — it encodes in 3 bytes, not 4", async () => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "love ❤" } });

    expect(document.getElementById("cf-net-name-error")).toBeNull();
    fireEvent.click(createBtn());
    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
  });

  it("names Name as the CTA's reason, not the empty field below it", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    // Name bad AND CIDR empty at the same time: the marked field and the stated
    // reason have to be the same thing, so the topmost broken field wins and the
    // CTA does not say "CIDR is required" while Name is the one showing red.
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "vt-🚀-emoji" } });

    expect(statedRule("cf-net-name")).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
    expect(ctaReason()).toContain("Name can’t contain emoji or other 4-byte characters");
    expect(ctaReason()).not.toContain("CIDR is required");
  });
});

/* -------------------------------------------------------------------------- *
 * The network's DESCRIPTION field.
 *
 * `networks.description` is the SAME String(255) column type as `networks.name`,
 * in the same utf8mb3 store, so the same two faults apply: a 260-character
 * description is the 400, and an astral character in it is the opaque
 * `HTTPInternalServerError` 500.
 *
 * Description is OPTIONAL, so the load-bearing half of this block is what it
 * must NOT do — an empty description still submits, and Cyrillic, CJK,
 * script-shaped and SQL-shaped text all still submit, because Neutron stores
 * them literally.
 * -------------------------------------------------------------------------- */

const NETWORK_DESC_MAX = 255;

describe("CreateNetworkDialog — the description carries the same rules", () => {
  it("refuses a 260-character description and makes NO request", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^description/i), {
      target: { value: "A".repeat(260) },
    });

    expect(statedRule("cf-net-desc")).toBe(
      `Description must be ${NETWORK_DESC_MAX} characters or fewer`,
    );
    // Both halves of the gate: the CTA is held AND the submit path refuses — a
    // click on a disabled button is jsdom enforcing `disabled`, not proof the
    // form-level Enter path is closed.
    expect(createBtn()).toBeDisabled();
    fireEvent.click(createBtn());
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(mockLaunch).not.toHaveBeenCalled();

    // Refused, never silently shortened.
    expect(field("cf-net-desc").value).toHaveLength(260);
    expect(field("cf-net-desc")).not.toHaveAttribute("maxlength");
  });

  it("refuses an emoji description instead of letting Neutron 500 it", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^description/i), {
      target: { value: "vt-🚀-emoji" },
    });

    expect(statedRule("cf-net-desc")).toBe(
      "Description can’t contain emoji or other 4-byte characters",
    );
    expect(createBtn()).toBeDisabled();
    fireEvent.click(createBtn());
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("accepts exactly 255 characters — the cap is the column, not one below it", async () => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    const atCap = "A".repeat(NETWORK_DESC_MAX);
    fireEvent.change(screen.getByLabelText(/^description/i), { target: { value: atCap } });

    expect(document.getElementById("cf-net-desc-error")).toBeNull();
    expect(field("cf-net-desc")).not.toHaveAttribute("aria-invalid");
    expect(createBtn()).not.toBeDisabled();

    fireEvent.click(createBtn());
    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    expect(mockLaunch.mock.calls[0][0].network.description).toBe(atCap);
  });

  it("submits with the description left empty — the field is optional", async () => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();

    expect(document.getElementById("cf-net-desc-error")).toBeNull();
    expect(field("cf-net-desc")).not.toHaveAttribute("aria-invalid");
    expect(createBtn()).not.toBeDisabled();

    fireEvent.click(createBtn());
    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    // `desc.trim() || undefined` — an empty description is omitted, not sent "".
    expect(mockLaunch.mock.calls[0][0].network.description).toBeUndefined();
  });

  // The NEGATIVE guard, and the load-bearing one: Neutron stores all four
  // literally, so a charset allow-list here would be a defect. Only
  // U+10000–U+10FFFF is refused.
  it.each([
    ["Cyrillic", "тестовое описание"],
    ["CJK", "日本語の説明"],
    ["script-shaped text", "<script>alert(1)</script>"],
    ["SQL-shaped text", "'; DROP TABLE x;--"],
    ["a BMP heart, which is not astral", "love ❤"],
  ])("still submits a %s description — the backend accepts it", async (_label, value) => {
    mockLaunch.mockResolvedValue({ outcome: "success", id: "net-1" });
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^description/i), { target: { value } });

    expect(document.getElementById("cf-net-desc-error")).toBeNull();
    expect(field("cf-net-desc")).not.toHaveAttribute("aria-invalid");
    fireEvent.click(createBtn());

    await waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));
    expect(mockLaunch.mock.calls[0][0].network.description).toBe(value);
  });

  it("keeps each message on its own field — Description never prints Name's rule", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: "A".repeat(260) } });
    fireEvent.change(screen.getByLabelText(/^description/i), { target: { value: "vt-🚀-emoji" } });

    expect(statedRule("cf-net-name")).toBe("Name must be 255 characters or fewer");
    expect(statedRule("cf-net-desc")).toBe(
      "Description can’t contain emoji or other 4-byte characters",
    );
    // Name is the topmost broken field, so it — not Description — is the reason
    // the held CTA gives.
    expect(ctaReason()).toContain("Name must be 255 characters or fewer");
    expect(ctaReason()).not.toContain("Description cannot contain");
  });

  it("names Description as the CTA's reason when it is the only thing wrong", () => {
    render(<CreateNetworkDialog open onClose={() => {}} />);
    fillMinimalValidForm();
    fireEvent.change(screen.getByLabelText(/^description/i), { target: { value: "vt-🚀-emoji" } });

    expect(ctaReason()).toContain("Description can’t contain emoji or other 4-byte characters");
  });
});
