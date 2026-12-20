/**
 * CreateKeyPairDialog.test.tsx — integration seam between the phase-1 form and
 * the phase-2 reveal composed from the shared `SecretReveal` pattern. NOT
 * re-testing SecretReveal's own interlock unit tests (see
 * SecretReveal.test.tsx) — just that this dialog wires into it correctly: the
 * phase transition on submit, and that the ack-gate/Done path flows through to
 * `onCreated`/`onClose` exactly once, end-to-end through the real composed
 * SecretReveal.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";

const mockCreate = vi.fn();
vi.mock("@/hooks/use-keypair-actions", () => ({
  useKeypairActions: () => ({ create: mockCreate }),
}));

import { CreateKeyPairDialog } from "./CreateKeyPairDialog";

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({
    name: "prod-deploy",
    type: "ssh",
    private_key: "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----", // gitleaks:allow — obviously truncated placeholder, not a Nova-issued key
  });
});

describe("CreateKeyPairDialog — form submit → reveal", () => {
  it("opens the reveal (SecretReveal) with the created key's name once the form is submitted", async () => {
    render(<CreateKeyPairDialog open onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "prod-deploy" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: /key pair created/i })).toBeInTheDocument();
    });
    expect(mockCreate).toHaveBeenCalledWith({ name: "prod-deploy", type: "ssh" });
    // Reveal renders through the real composed SecretReveal — meta row shows the name.
    expect(screen.getByText("prod-deploy")).toBeInTheDocument();
    // The Done button is disabled until acknowledgement (SecretReveal's own interlock).
    expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  });
});

describe("CreateKeyPairDialog — submit in flight", () => {
  it("keeps the 'Create' label (no 'Creating…' swap) and locks Cancel + Name while the POST is in flight", async () => {
    let resolveCreate!: (v: { name: string; type: string; private_key: string }) => void;
    mockCreate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );
    render(<CreateKeyPairDialog open onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "prod-deploy" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    // Label unchanged, every control disabled, nothing named "Creating…".
    const submit = screen.getByRole("button", { name: "Create" });
    expect(submit).toBeDisabled();
    expect(screen.queryByText(/Creating…/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByLabelText(/name/i)).toBeDisabled();

    resolveCreate({
      name: "prod-deploy",
      type: "ssh",
      private_key: "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----",
    });
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: /key pair created/i })).toBeInTheDocument();
    });
  });
});

describe("CreateKeyPairDialog — reveal ack-gate integration", () => {
  it("gates Done until acknowledged, then fires onCreated and onClose exactly once", async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<CreateKeyPairDialog open onClose={onClose} onCreated={onCreated} />);

    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "prod-deploy" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => screen.getByRole("dialog", { name: /key pair created/i }));

    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toBeDisabled();
    fireEvent.click(done);
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox"));
    expect(done).toBeEnabled();
    fireEvent.click(done);

    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith("prod-deploy", "ssh");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// This dialog's held CTA needs an on-screen reason: `nameValidity("")` returns
// NO error for the pristine empty field, so the field-level error never renders
// at open, and a hover-only reason would sit on a control the native `disabled`
// has already dropped out of the tab order.
describe("CreateKeyPairDialog — the held Create says why", () => {
  const submit = () => screen.getByRole("button", { name: "Create" });

  it("states the rule on screen and links it to the CTA while the name is empty", () => {
    render(<CreateKeyPairDialog open onClose={() => {}} />);
    expect(submit()).toBeDisabled();
    // There is deliberately no field-level error here — this is exactly the
    // state in which the reason has no other visible carrier.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const reasonId = submit().getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId as string);
    expect(reason).toHaveTextContent("Name is required");
    expect(reason?.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(submit()).toHaveAttribute("title", "Name is required");
  });

  it("drops the reason once the name is valid", () => {
    render(<CreateKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "prod-deploy" } });
    expect(submit()).toBeEnabled();
    expect(submit()).not.toHaveAttribute("aria-describedby");
    expect(submit()).not.toHaveAttribute("title");
  });
});

describe("CreateKeyPairDialog — the name rule Nova enforces", () => {
  const submit = () => screen.getByRole("button", { name: "Create" });

  it("states the rule in the Name hint", () => {
    render(<CreateKeyPairDialog open onClose={() => {}} />);
    expect(screen.getByLabelText(/name/i)).toHaveAccessibleDescription(
      "Letters, digits, spaces, hyphens and underscores. 255 characters or fewer.",
    );
  });

  it.each(["a.b", "me@host"])("shows the error for %j and holds Create", (bad) => {
    render(<CreateKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: bad } });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Use letters, digits, spaces, hyphens and underscores",
    );
    expect(screen.getByLabelText(/name/i)).toHaveAttribute("aria-invalid", "true");
    expect(submit()).toBeDisabled();
    fireEvent.click(submit());
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
