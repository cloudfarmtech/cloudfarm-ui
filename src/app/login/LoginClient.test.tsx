import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { ApiError } from "@/lib/api";

// --- Mocks: keep the component fully offline. ---

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    return <img {...props} />;
  },
}));

const loginMutateAsync = vi.fn();
const switchMutateAsync = vi.fn();
let loginPending = false;
let switchPending = false;

vi.mock("@/hooks/use-login", () => ({
  useLoginMutation: () => ({
    mutateAsync: loginMutateAsync,
    isPending: loginPending,
  }),
  useSwitchProjectMutation: () => ({
    mutateAsync: switchMutateAsync,
    isPending: switchPending,
  }),
}));

// useRegions is a TanStack Query hook (needs a QueryClientProvider) and hits the
// pre-auth /contrib/regions endpoint. These tests stay offline, so stub it with a
// ready region catalog — the mapping transform itself is unit-tested in
// use-regions.test.ts. "fra1" is first so the login default falls back to it.
const regionsData: { value: string; label: string }[] = [
  { value: "fra1", label: "fra1" },
  { value: "ams1", label: "ams1" },
];
vi.mock("@/hooks/use-regions", () => ({
  useRegions: () => ({
    data: regionsData,
    isPending: false,
    isError: false,
  }),
}));

// LoginClient must land every fresh identity through establishSession() —
// reset-then-persist — rather than persisting directly. Mocked so these tests
// can assert it is the thing actually called, at both call sites, with the
// session the mutation resolved. establishSession's own reset-before-persist
// ordering is covered behaviourally in session-lifecycle.test.ts.
const establishSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session-lifecycle", () => ({
  establishSession: establishSessionMock,
}));

import { LoginClient } from "./LoginClient";

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("LoginClient — required-field validation", () => {
  beforeEach(() => {
    pushMock.mockClear();
    loginMutateAsync.mockReset();
    switchMutateAsync.mockReset();
    loginPending = false;
    switchPending = false;
  });

  it("blocks submit and shows inline messages when both fields are empty", async () => {
    render(<LoginClient />);
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByText("Username is required")).toBeInTheDocument();
    expect(screen.getByText("Password is required")).toBeInTheDocument();
    expect(loginMutateAsync).not.toHaveBeenCalled();
  });

  it("returns focus to the username field on validation failure", async () => {
    render(<LoginClient />);
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await screen.findByText("Username is required");
    expect(screen.getByLabelText("Username")).toHaveFocus();
  });

  it("blocks submit when only the password is missing", async () => {
    render(<LoginClient />);
    fill("Username", "john");
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByText("Password is required")).toBeInTheDocument();
    expect(screen.queryByText("Username is required")).not.toBeInTheDocument();
    expect(loginMutateAsync).not.toHaveBeenCalled();
  });

  it("treats whitespace-only username as empty", async () => {
    render(<LoginClient />);
    fill("Username", "   ");
    fill("Password", "secret");
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByText("Username is required")).toBeInTheDocument();
    expect(loginMutateAsync).not.toHaveBeenCalled();
  });

  it("calls login once when both fields are present", async () => {
    loginMutateAsync.mockResolvedValueOnce({ projects: {} });
    render(<LoginClient />);
    fill("Username", "john");
    fill("Password", "secret");
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(loginMutateAsync).toHaveBeenCalledTimes(1));
    expect(loginMutateAsync).toHaveBeenCalledWith({
      username: "john",
      password: "secret",
      domain: "Default",
      region: "fra1",
    });
  });
});

describe("LoginClient — error -> copy mapping", () => {
  beforeEach(() => {
    pushMock.mockClear();
    loginMutateAsync.mockReset();
    loginPending = false;
    switchPending = false;
  });

  async function submitValid() {
    render(<LoginClient />);
    fill("Username", "john");
    fill("Password", "secret");
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));
  }

  it("maps code 'auth' to the credentials message, clears password and refocuses username", async () => {
    loginMutateAsync.mockRejectedValueOnce(new ApiError("Request failed (401).", 401, "auth"));
    await submitValid();

    expect(
      await screen.findByText("The username or password is incorrect."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveValue("");
    // Waited, not read once. The refocus runs in an effect gated on
    // `!submitting`, and `isPending` falls in a later update than the one that
    // renders the error text — so `findByText` above can resolve while the
    // focus is still pending. Read synchronously it can report `<body>`, and
    // the same late update surfaces as React's "not wrapped in act(...)"
    // warning for this component.
    await waitFor(() => expect(screen.getByLabelText("Username")).toHaveFocus());
  });

  it("maps code 'unavailable' to the temporarily-unavailable copy", async () => {
    loginMutateAsync.mockRejectedValueOnce(
      new ApiError("The service is temporarily unavailable.", 0, "unavailable"),
    );
    await submitValid();

    expect(
      await screen.findByText(
        "Sign-in is temporarily unavailable. Try again in a moment.",
      ),
    ).toBeInTheDocument();
  });

  it("maps an unknown/validation error to the generic message", async () => {
    loginMutateAsync.mockRejectedValueOnce(
      new ApiError("Request failed (422).", 422, "validation"),
    );
    await submitValid();

    expect(
      await screen.findByText(
        "We couldn’t sign you in. Check your details and try again.",
      ),
    ).toBeInTheDocument();
  });

  it("maps a non-ApiError throwable to the generic message", async () => {
    loginMutateAsync.mockRejectedValueOnce(new Error("boom"));
    await submitValid();

    expect(
      await screen.findByText(
        "We couldn’t sign you in. Check your details and try again.",
      ),
    ).toBeInTheDocument();
  });

  it("never surfaces raw API/stack body text in the error copy", async () => {
    loginMutateAsync.mockRejectedValueOnce(
      new ApiError("Request failed (401).", 401, "auth"),
    );
    await submitValid();

    await screen.findByText("The username or password is incorrect.");
    expect(screen.queryByText(/Request failed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/401/)).not.toBeInTheDocument();
  });

  it("renders the error banner with the circle-alert glyph (not a triangle)", async () => {
    loginMutateAsync.mockRejectedValueOnce(new ApiError("Request failed (401).", 401, "auth"));
    await submitValid();

    const alert = await screen.findByRole("alert");
    const path = alert.querySelector("svg path");
    expect(path).not.toBeNull();
    // An error STATE uses the circle-alert (icons.tsx `alertState`), never the
    // triangle warning glyph (whose path contains the 16.126 vertex).
    expect(path!.getAttribute("d")).toBe(
      "M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z",
    );
    expect(path!.getAttribute("d")).not.toContain("16.126");
  });
});

describe("LoginClient — identity establishment", () => {
  beforeEach(() => {
    pushMock.mockClear();
    loginMutateAsync.mockReset();
    switchMutateAsync.mockReset();
    establishSessionMock.mockClear();
    loginPending = false;
    switchPending = false;
  });

  it("lands a single-project sign-in through establishSession before navigating", async () => {
    const session = { projects: {}, user: { name: "john" } };
    loginMutateAsync.mockResolvedValueOnce(session);

    render(<LoginClient />);
    fill("Username", "john");
    fill("Password", "secret");
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(establishSessionMock).toHaveBeenCalledWith(session));
    expect(pushMock).toHaveBeenCalledWith("/");
    // Not just "both were called" — establishSession must run BEFORE the
    // navigation. `invocationCallOrder` is a global counter shared across all
    // vitest mocks, so it orders across these two different spies.
    expect(establishSessionMock.mock.invocationCallOrder[0]).toBeLessThan(
      pushMock.mock.invocationCallOrder[0],
    );
  });

  it("lands a project-switch through establishSession before navigating", async () => {
    // Two entries in `projects` trips needsProjectSelection(), so the picker
    // renders instead of completing the sign-in directly.
    const loginSession = {
      projects: {
        "proj-1": { name: "Alpha", enabled: true, domain_id: "d1", description: null },
        "proj-2": { name: "Beta", enabled: true, domain_id: "d1", description: null },
      },
    };
    const switchedSession = { projects: {}, user: { name: "john" }, project: { id: "proj-1" } };
    loginMutateAsync.mockResolvedValueOnce(loginSession);
    switchMutateAsync.mockResolvedValueOnce(switchedSession);

    render(<LoginClient />);
    fill("Username", "john");
    fill("Password", "secret");
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    const projectSelect = await screen.findByRole("combobox", { name: "Project" });
    expect(establishSessionMock).not.toHaveBeenCalled();
    // Nothing is preselected, so Continue waits for an explicit choice.
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

    fireEvent.change(projectSelect, { target: { value: "proj-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() =>
      expect(establishSessionMock).toHaveBeenCalledWith(switchedSession),
    );
    expect(switchMutateAsync).toHaveBeenCalledWith("proj-1");
    expect(pushMock).toHaveBeenCalledWith("/");
    expect(establishSessionMock.mock.invocationCallOrder[0]).toBeLessThan(
      pushMock.mock.invocationCallOrder[0],
    );
  });
});
