import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/** The transport is mocked; the hook's state machine is re-implemented on real
 *  React state so `error` and `isPending` reach the dialog through re-renders,
 *  exactly as the real `useSendFeedback` delivers them. */

/**
 * Required fields are queried with anchored regexes (`/^Title/`, `/^Description/`), not exact
 * strings: FormDialog nests the required `*` mark inside the `<label>`
 * (`src/components/patterns/FormDialog.tsx`'s `Field`). `aria-hidden` on the mark keeps it out
 * of the accessible name, but `@testing-library/dom`'s `getByLabelText` matches on the label's
 * raw `textContent` (`label-helpers.js`'s `getTextContent`), which reads "Title*" and
 * "Description*", so an exact "Title" never matches. Other required-field tests use the same
 * form (CreateNetworkDialog.test.tsx, CreateKeyPairDialog.test.tsx,
 * ServersCreateClient.test.tsx).
 */
const sendState = vi.hoisted(() => ({ send: vi.fn<(body: unknown) => Promise<void>>() }));
vi.mock("@/hooks/use-feedback", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-feedback")>();
  const { useState } = await import("react");
  return {
    ...actual,
    useSendFeedback: () => {
      const [error, setError] = useState<string | null>(null);
      const [isPending, setPending] = useState(false);
      return {
        error,
        isPending,
        clearError: () => setError(null),
        send: async (body: unknown) => {
          setPending(true);
          setError(null);
          try {
            await sendState.send(body);
          } catch (e) {
            setError(`We couldn’t send the feedback. ${(e as Error).message}`);
            throw e;
          } finally {
            setPending(false);
          }
        },
      };
    },
  };
});

import { FEEDBACK_LIMITS } from "@/lib/feedback-contract";
import { FeedbackDialog } from "./FeedbackDialog";

function Harness() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Feedback
      </button>
      <FeedbackDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Harness />
    </QueryClientProvider>,
  );
}

async function openDialog() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Feedback" }));
  return user;
}

beforeEach(() => {
  sendState.send.mockReset();
});

describe("FeedbackDialog", () => {
  it("opens titled Send feedback with Bug report selected and Send disabled until valid", async () => {
    renderDialog();
    const user = await openDialog();
    expect(screen.getByRole("dialog", { name: "Send feedback" })).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Type" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    // The dialog has no footer note about what the report carries.
    expect(screen.queryByText("Sent with your username and project, the UI version, this cluster’s address and your browser.")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Title/), "Volume list does not refresh");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.type(screen.getByLabelText(/^Description/), "Deleted a volume, the row stayed.");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("shows a length error on the field and keeps Send disabled", async () => {
    renderDialog();
    const user = await openDialog();
    // Paste rather than type: 201 keystrokes re-render this controlled field
    // 201 times (repo lint rule `no-restricted-syntax`, eslint.config.mjs) —
    // one input event travels the same change path.
    await user.click(screen.getByLabelText(/^Title/));
    await user.paste("x".repeat(201));
    await user.type(screen.getByLabelText(/^Description/), "d");
    expect(screen.getByRole("alert")).toHaveTextContent("Title must be 200 characters or fewer");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("sends the trimmed body with the browser host and closes on success", async () => {
    expect(window.location.host).toBeTruthy();
    sendState.send.mockResolvedValue(undefined);
    renderDialog();
    const user = await openDialog();
    await user.type(screen.getByLabelText(/^Title/), "  Needs a dark mode  ");
    await user.type(screen.getByLabelText(/^Description/), "Please.");
    await user.click(screen.getByRole("tab", { name: "Feature request" }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    // `window.location` is read, never stubbed: jsdom's location resists
    // redefinition and the dialog only needs the host the browser reports.
    expect(sendState.send).toHaveBeenCalledWith({
      type: "feature",
      title: "Needs a dark mode",
      description: "Please.",
      cluster: window.location.host,
      user_agent: navigator.userAgent.slice(0, FEEDBACK_LIMITS.user_agent),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Feedback" }));
  });

  it("stays open with the dialog-level error and its values on failure", async () => {
    sendState.send.mockRejectedValue(new Error("GitLab did not answer"));
    renderDialog();
    const user = await openDialog();
    await user.type(screen.getByLabelText(/^Title/), "t");
    await user.type(screen.getByLabelText(/^Description/), "d");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("We couldn’t send the feedback. GitLab did not answer"));
    expect(screen.getByRole("dialog", { name: "Send feedback" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Title/)).toHaveValue("t");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("reopens empty with Bug report selected", async () => {
    renderDialog();
    const user = await openDialog();
    await user.type(screen.getByLabelText(/^Title/), "draft");
    await user.click(screen.getByRole("tab", { name: "Feature request" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    expect(screen.getByLabelText(/^Title/)).toHaveValue("");
    expect(screen.getByRole("tab", { name: "Bug report" })).toHaveAttribute("aria-selected", "true");
  });
});
