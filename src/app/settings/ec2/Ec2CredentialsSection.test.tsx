/**
 * Ec2CredentialsSection.test.tsx — the visible EC2 credentials surface.
 * The data hook (`useEc2Credentials`) is MOCKED so the component is exercised in
 * isolation (no network / no QueryClient). Asserts:
 *   - a flat DataTable with an Access key cell (always visible, copy-only) and a
 *     Secret key cell (masked → reveal → copy → re-mask) at rest — no accordion;
 *   - the single create button drives the hook's server-generated create, and a
 *     credential returned by the hook renders as a row (create → row appears);
 *   - per-row "Delete access key" opens ConfirmDialog and confirming fans out
 *     remove(access).
 */

import * as React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Ec2Credential } from "@/lib/openstack/keystone";

const h = vi.hoisted(() => ({
  create: vi.fn(),
  remove: vi.fn(),
  refetch: vi.fn(),
  state: {
    credentials: [] as Ec2Credential[],
    isLoading: false,
    isError: false,
    isCreating: false,
    ready: true,
    dataUpdatedAt: 0,
  },
}));

vi.mock("@/hooks/use-ec2-credentials", () => ({
  useEc2Credentials: () => ({
    ...h.state,
    create: h.create,
    remove: h.remove,
    refetch: h.refetch,
  }),
}));

import { Ec2CredentialsSection } from "./Ec2CredentialsSection";

// Invented strings shaped like an EC2 credential pair; "AKIA" + "CLOUDFARM" is
// a hand-written tell, not a real AWS-style access key, and neither value is
// read from an environment variable or a live cloud.
const ACCESS = "AKIA7F3K9QODCLOUDFARM";
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret
const SECRET = "wJ8xY2pQ7rN4bV6mZ0sL9tD3fH1kG5cA8eR2uI7oP"; // gitleaks:allow — invented EC2-shaped string paired with ACCESS above, not a Keystone credential

function cred(over: Partial<Ec2Credential> = {}): Ec2Credential {
  return { access: ACCESS, secret: SECRET, user_id: "u-1", tenant_id: "p-1", ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.remove.mockResolvedValue(undefined);
  h.state.credentials = [];
  h.state.isLoading = false;
  h.state.isError = false;
  h.state.isCreating = false;
});

describe("Ec2CredentialsSection — states", () => {
  // The heading slot is Title Case; running prose about the collection stays
  // sentence case.
  it("titles the section 'EC2 Credentials' (Title Case in the heading slot)", () => {
    render(<Ec2CredentialsSection />);
    expect(screen.getByRole("heading", { name: "EC2 Credentials" })).toBeInTheDocument();
  });

  it("shows the friendly retry line (never a raw service + code) on load error", () => {
    h.state.isError = true;
    render(<Ec2CredentialsSection />);
    // Error title names the COLLECTION (EC2 credentials), curly apostrophe, no period.
    expect(screen.getByText("Couldn’t load EC2 credentials")).toBeInTheDocument();
    expect(
      screen.getByText("The identity service is unavailable. Retry in a moment."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(h.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state with a single create button", () => {
    render(<Ec2CredentialsSection />);
    // Empty title names the COLLECTION (EC2 credentials), not the row noun.
    expect(screen.getByText("No EC2 credentials yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create EC2 credentials/ })).toBeInTheDocument();
  });

  it("renders a table with Access key + Secret key columns (no Project/Name, no accordion)", () => {
    h.state.credentials = [cred()];
    render(<Ec2CredentialsSection />);

    expect(screen.getByRole("columnheader", { name: /Access key/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Secret key/ })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Project/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Name/ })).not.toBeInTheDocument();

    // The access cell is copy-only — no reveal toggle (revealable=false). Column
    // headers label the cells, so SecretField carries no per-cell label; button
    // names are the generic "Copy value" / "Reveal value".
    const accessCell = screen.getByText(ACCESS).closest("td") as HTMLElement;
    expect(within(accessCell).getByRole("button", { name: /^Copy/ })).toBeInTheDocument();
    expect(within(accessCell).queryByRole("button", { name: /^Reveal/ })).not.toBeInTheDocument();
  });
});

describe("Ec2CredentialsSection — reveal-at-rest cell", () => {
  it("keeps the access key always visible and masks → reveals → copies → re-masks the secret", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    h.state.credentials = [cred()];
    render(<Ec2CredentialsSection />);

    // Access key is always shown inline (revealable=false), copy only, no reveal.
    const accessCell = screen.getByText(ACCESS).closest("td") as HTMLElement;
    expect(within(accessCell).getByRole("button", { name: /^Copy/ })).toBeInTheDocument();
    expect(within(accessCell).queryByRole("button", { name: /^Reveal/ })).not.toBeInTheDocument();

    // Secret is masked at rest — the value is not in the DOM until revealed. The
    // row's only reveal toggle belongs to the secret cell.
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Reveal/ })).toHaveLength(1);

    // Reveal the secret (unambiguous — only the secret cell has a reveal toggle).
    fireEvent.click(screen.getByRole("button", { name: /^Reveal/ }));
    expect(screen.getByText(SECRET)).toBeInTheDocument();

    // Copy the secret (scoped to the secret cell; the control confirms with "Copied").
    const secretCell = screen.getByText(SECRET).closest("td") as HTMLElement;
    fireEvent.click(within(secretCell).getByRole("button", { name: /^Copy/ }));
    expect(await within(secretCell).findByRole("button", { name: "Copied" })).toBeInTheDocument();

    // Re-mask (the reveal toggle is now labelled "Hide value").
    fireEvent.click(screen.getByRole("button", { name: /^Hide/ }));
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    // The access key is still shown (never masked).
    expect(screen.getByText(ACCESS)).toBeInTheDocument();
  });
});

describe("Ec2CredentialsSection — create", () => {
  it("drives the server-generated create and the returned credential appears as a row", () => {
    const { rerender } = render(<Ec2CredentialsSection />);

    // Empty → one create button.
    fireEvent.click(screen.getByRole("button", { name: /Create EC2 credentials/ }));
    expect(h.create).toHaveBeenCalledTimes(1);

    // The hook invalidates/refetches; the new credential now renders as a row.
    h.state.credentials = [cred()];
    rerender(<Ec2CredentialsSection />);
    expect(screen.getByText(ACCESS)).toBeInTheDocument();
  });
});

describe("Ec2CredentialsSection — delete", () => {
  it("opens ConfirmDialog and fans out remove by access key on confirm", async () => {
    const user = userEvent.setup();
    h.state.credentials = [cred()];
    render(<Ec2CredentialsSection />);

    // Open the per-row actions menu and pick Delete.
    await user.click(screen.getByRole("button", { name: "Actions" }));
    fireEvent.click(screen.getByText("Delete access key"));

    // ConfirmDialog is open — confirm the destructive action.
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete/ }));

    await waitFor(() => {
      expect(h.remove).toHaveBeenCalledWith([{ access: ACCESS }]);
    });
  });
});
