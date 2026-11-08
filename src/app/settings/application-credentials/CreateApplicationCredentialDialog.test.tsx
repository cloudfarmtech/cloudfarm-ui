/**
 * CreateApplicationCredentialDialog.test.tsx — the two-phase form → one-time
 * reveal flow. The action hook is MOCKED (no network / no QueryClient); the
 * session is stubbed for the role checkboxes. Asserts:
 *   - phase 1 collects name + defaulted roles and calls create with them
 *   - success advances to SecretReveal, which shows the one-time secret
 *   - a create failure keeps the form open and shows the verbatim Keystone error
 *   - submit is gated until a name and ≥1 role are present
 */

import * as React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { ApiError } from "@/lib/api";

const create = vi.fn();
vi.mock("@/hooks/use-application-credentials", () => ({
  useApplicationCredentialActions: () => ({ create, removeCredentials: vi.fn() }),
}));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getSession: () => ({
      region: "fra1",
      user: { id: "user-1", name: "me", domain: { id: "d", name: "Default" } },
      project: { id: "proj-1", name: "Engineering", domain: { id: "d", name: "Default" } },
      roles: ["member", "reader"],
    }),
  };
});

import { CreateApplicationCredentialDialog } from "./CreateApplicationCredentialDialog";

const created = {
  id: "ac-1",
  name: "terraform-ci",
  expires_at: null,
  unrestricted: false,
  project_id: "proj-1",
  roles: [{ name: "member" }, { name: "reader" }],
  secret: "the-one-time-secret-xyz",
};

beforeEach(() => {
  vi.clearAllMocks();
  create.mockResolvedValue(created);
});

describe("CreateApplicationCredentialDialog — form → reveal", () => {
  it("renders the form with all current-scope roles selected by default", () => {
    render(<CreateApplicationCredentialDialog open onClose={() => {}} />);
    expect(screen.getByText("Create application credential")).toBeInTheDocument();
    const member = screen.getByRole("checkbox", { name: "member" });
    const reader = screen.getByRole("checkbox", { name: "reader" });
    expect(member).toHaveAttribute("aria-checked", "true");
    expect(reader).toHaveAttribute("aria-checked", "true");
  });

  it("renders the Unrestricted switch, off by default", () => {
    render(<CreateApplicationCredentialDialog open onClose={() => {}} />);
    const toggle = screen.getByRole("switch", { name: "Unrestricted" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("submits name + defaulted roles and reveals the one-time secret", async () => {
    const onCreated = vi.fn();
    render(<CreateApplicationCredentialDialog open onClose={() => {}} onCreated={onCreated} />);

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "terraform-ci" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "terraform-ci",
          roles: [{ name: "member" }, { name: "reader" }],
          // Unrestricted defaults OFF — the create call sends false.
          unrestricted: false,
        }),
      );
    });

    // Phase 2: the SecretReveal panel with the one-time secret.
    await screen.findByText("Application credential created");
    expect(screen.getByText("the-one-time-secret-xyz")).toBeInTheDocument();
  });

  it("passes unrestricted: true to create when the switch is toggled on", async () => {
    render(<CreateApplicationCredentialDialog open onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "terraform-ci" } });
    fireEvent.click(screen.getByRole("switch", { name: "Unrestricted" }));
    expect(screen.getByRole("switch", { name: "Unrestricted" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ name: "terraform-ci", unrestricted: true }),
      );
    });
  });

  it("keeps the form open and shows the verbatim Keystone error on failure", async () => {
    create.mockRejectedValue(
      new ApiError(
        "Request failed (403).",
        403,
        "unknown",
        JSON.stringify({ error: { message: "Role admin is not in the requested scope.", code: 403 } }),
      ),
    );
    render(<CreateApplicationCredentialDialog open onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await screen.findByText("Role admin is not in the requested scope. (HTTP 403)");
    // Still on the form — the reveal never appeared.
    expect(screen.queryByText("Application credential created")).not.toBeInTheDocument();
  });

  it("keeps the 'Create' label (no 'Creating…' swap) and locks Cancel + Name while the POST is in flight", async () => {
    let resolveCreate!: (v: typeof created) => void;
    create.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );
    render(<CreateApplicationCredentialDialog open onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "terraform-ci" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    const submit = screen.getByRole("button", { name: "Create" });
    expect(submit).toBeDisabled();
    expect(screen.queryByText(/Creating…/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByLabelText(/Name/)).toBeDisabled();

    resolveCreate(created);
    await screen.findByText("Application credential created");
  });

  it("gates submit until a name and at least one role are present", () => {
    render(<CreateApplicationCredentialDialog open onClose={() => {}} />);
    const submit = () => screen.getByRole("button", { name: "Create" });
    expect(submit()).toBeDisabled(); // no name yet

    // The rule is ON SCREEN and linked to the CTA, not carried by a hover
    // affordance alone: neither the name field nor the role list renders a
    // field-level error, so the shared blocked-reason region is the only place
    // a keyboard or touch operator can read the rule.
    const reasonId = submit().getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId as string);
    expect(reason).toHaveTextContent("Enter a name and select at least one role");
    expect(reason?.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(submit()).toHaveAttribute("title", "Enter a name and select at least one role");

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "ci" } });
    expect(submit()).toBeEnabled();
    expect(submit()).not.toHaveAttribute("aria-describedby");
    expect(submit()).not.toHaveAttribute("title");

    // Unchecking every role disables submit again.
    fireEvent.click(screen.getByRole("checkbox", { name: "member" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "reader" }));
    expect(submit()).toBeDisabled();
  });
});
