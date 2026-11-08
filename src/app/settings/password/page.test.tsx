/**
 * page.test.tsx — the /settings → Password change form's five states: pristine,
 * mismatch, rejected-current, rejected-policy, saving.
 *
 * The real `usePasswordChange` hook + TanStack mutation run against a mocked
 * Keystone client (`changePassword`) and session, so the wiring under test is the
 * component ⇄ hook ⇄ field-classification path — not a hand-faked mutation
 * object. The operations store stays REAL so the dual-surface (field message +
 * tracked toast) can be asserted independently.
 */

import * as React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { ApiError } from "@/lib/api";
import { useOperationsStore } from "@/lib/notifications";

vi.mock("@/lib/auth", () => ({
  getSession: () => ({ user: { id: "u-1" } }),
}));

vi.mock("@/lib/openstack/keystone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/keystone")>();
  return { ...actual, changePassword: vi.fn() };
});

import { changePassword } from "@/lib/openstack/keystone";
import SettingsPasswordPage from "./page";

const changePasswordMock = changePassword as unknown as Mock;

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <SettingsPasswordPage />
    </QueryClientProvider>,
  );
}

function fill(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const submitButton = () => screen.getByRole("button", { name: /change password/i });
const currentField = () => screen.getByLabelText(/^current password/i);
const newField = () => screen.getByLabelText(/^new password/i);
const confirmField = () => screen.getByLabelText(/confirm new password/i);

beforeEach(() => {
  changePasswordMock.mockReset();
  useOperationsStore.getState().clear();
});

describe("Password section — pristine", () => {
  it("has no invalid state and no message on any field", () => {
    renderPage();
    for (const field of [currentField(), newField(), confirmField()]) {
      expect(field).not.toHaveAttribute("aria-invalid");
    }
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Password section — mismatch", () => {
  it("marks Confirm invalid with the exact copy, links it via aria-describedby, and disables submit with a hover reason", async () => {
    renderPage();

    fill(/^current password/i, "old-secret");
    fill(/^new password/i, "N3w-Passw0rd!");
    fill(/confirm new password/i, "N3w-Passw0rd?"); // mismatch

    expect(confirmField()).toHaveAttribute("aria-invalid", "true");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This does not match the new password.");
    expect(confirmField().getAttribute("aria-describedby")).toContain(alert.id);

    expect(submitButton()).toBeDisabled();
    // The reason is ON SCREEN and linked to the button — the shared blocked-reason carrier
    // every dialog CTA uses. `title` stays as the mouse-hover affordance, exactly as
    // FormDialog's does, so the rule is not reachable ONLY by hovering a control the native
    // `disabled` has dropped out of the tab order.
    expect(submitButton()).toHaveAttribute(
      "title",
      "Enter your current password and a matching new password",
    );
    const reasonId = submitButton().getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId as string);
    expect(reason).toHaveTextContent("Enter your current password and a matching new password");
    expect(reason?.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");

    fill(/confirm new password/i, "N3w-Passw0rd!"); // now matches
    expect(submitButton()).toBeEnabled();
    expect(screen.queryByText(/does not match/i)).not.toBeInTheDocument();
  });
});

describe("Password section — success", () => {
  it("POSTs original+new password, then clears the form on success", async () => {
    changePasswordMock.mockResolvedValue(undefined);
    renderPage();

    fill(/^current password/i, "old-secret");
    fill(/^new password/i, "N3w-Passw0rd!");
    fill(/confirm new password/i, "N3w-Passw0rd!");
    fireEvent.click(submitButton());

    await waitFor(() => {
      expect(changePasswordMock).toHaveBeenCalledWith("u-1", {
        original_password: "old-secret",
        password: "N3w-Passw0rd!",
      });
    });

    await waitFor(() => {
      expect(currentField()).toHaveValue("");
      expect(newField()).toHaveValue("");
      expect(confirmField()).toHaveValue("");
    });
  });
});

describe("Password section — saving", () => {
  it("disables submit, shows a spinner in the icon slot, and keeps the label 'Change password'", async () => {
    let resolveChange!: () => void;
    changePasswordMock.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveChange = () => resolve();
      }),
    );
    renderPage();

    fill(/^current password/i, "old-secret");
    fill(/^new password/i, "N3w-Passw0rd!");
    fill(/confirm new password/i, "N3w-Passw0rd!");
    fireEvent.click(submitButton());

    await waitFor(() => expect(submitButton()).toBeDisabled());
    expect(submitButton()).toHaveTextContent("Change password");
    // No stale "fields incomplete" reason while genuinely saving — neither in
    // `title` nor in the live region.
    expect(submitButton()).not.toHaveAttribute("title");
    expect(submitButton()).not.toHaveAttribute("aria-describedby");
    expect(document.querySelector('[aria-live="polite"]')).toBeEmptyDOMElement();
    expect(submitButton().querySelector('[aria-hidden="true"]')).toBeInTheDocument();

    // Success clears the form, so the button goes back to disabled — but now
    // because the fields are empty again, not because it's still saving: the
    // spinner is gone and the tooltip is back.
    resolveChange();
    await waitFor(() => {
      expect(submitButton().querySelector('[aria-hidden="true"]')).not.toBeInTheDocument();
    });
    expect(submitButton()).toBeDisabled();
    // Back to "fields incomplete", stated on screen and linked to the button.
    expect(submitButton()).toHaveAttribute(
      "title",
      "Enter your current password and a matching new password",
    );
    expect(
      await screen.findByText("Enter your current password and a matching new password"),
    ).toBeInTheDocument();
  });
});

describe("Password section — rejected-current (401)", () => {
  it("marks Current password invalid with the exact copy, re-enables submit, and toasts Keystone's fault verbatim", async () => {
    changePasswordMock.mockRejectedValue(
      new ApiError("Request failed (401).", 401, "auth", JSON.stringify({
        error: { code: 401, message: "The request you have made requires authentication.", title: "Unauthorized" },
      })),
    );
    renderPage();

    fill(/^current password/i, "wrong-current");
    fill(/^new password/i, "N3w-Passw0rd!");
    fill(/confirm new password/i, "N3w-Passw0rd!");
    fireEvent.click(submitButton());

    await waitFor(() => {
      expect(currentField()).toHaveAttribute("aria-invalid", "true");
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("That is not your current password.");
    expect(currentField().getAttribute("aria-describedby")).toContain(alert.id);
    // The field copy does NOT cross-reference the toast.
    expect(alert).not.toHaveTextContent(/requires authentication/i);

    // Not stuck disabled — a server rejection is retryable once the field is fixed.
    expect(submitButton()).toBeEnabled();

    // The toast is the OTHER surface and carries Keystone's fault VERBATIM.
    const ops = useOperationsStore.getState().operations;
    const toast = ops[ops.length - 1];
    expect(toast.status).toBe("error");
    expect(toast.error).toBe("The request you have made requires authentication.");

    // Editing any field clears the rejection.
    fill(/^current password/i, "wrong-current-2");
    expect(screen.queryByText(/that is not your current password/i)).not.toBeInTheDocument();
  });
});

describe("Password section — rejected-policy (security_compliance)", () => {
  it("marks New password invalid with the exact copy (never Keystone's raw text), re-enables submit, and toasts verbatim", async () => {
    const raw =
      "The password does not meet the requirements: Passwords must contain at least 1 uppercase, 1 lowercase, and 1 digit characters.";
    changePasswordMock.mockRejectedValue(
      new ApiError("Request failed (400).", 400, "validation", JSON.stringify({
        error: { code: 400, message: raw, title: "Bad Request" },
      })),
    );
    renderPage();

    fill(/^current password/i, "old-secret");
    fill(/^new password/i, "weak");
    fill(/confirm new password/i, "weak");
    fireEvent.click(submitButton());

    await waitFor(() => {
      expect(newField()).toHaveAttribute("aria-invalid", "true");
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This password doesn’t meet this cloud’s password policy.");
    expect(newField().getAttribute("aria-describedby")).toContain(alert.id);
    expect(alert).not.toHaveTextContent(raw);

    expect(submitButton()).toBeEnabled();

    const ops = useOperationsStore.getState().operations;
    const toast = ops[ops.length - 1];
    expect(toast.status).toBe("error");
    expect(toast.error).toBe(raw);
    expect(toast.errorCode).toBe(400);
  });
});

describe("Password section — no invented complexity checklist", () => {
  it("shows no password-requirements hint on the New-password field before a rejection", () => {
    renderPage();
    fill(/^new password/i, "x");
    expect(screen.queryByText(/uppercase|lowercase|digit|character/i)).not.toBeInTheDocument();
  });
});
