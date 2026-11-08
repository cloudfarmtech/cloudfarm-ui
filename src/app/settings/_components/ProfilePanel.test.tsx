import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";

import { ProfilePanel, type ProfilePanelProps } from "./ProfilePanel";

// Baseline session-derived props (the "floor" that must always render).
const base: ProfilePanelProps = {
  name: "ops.user",
  domain: "Default",
  defaultProject: "engineering",
  projects: [
    { id: "p1", name: "engineering" },
    { id: "p2", name: "platform" },
  ],
  roles: ["member", "admin"],
  email: "ops@example.test",
  enrichState: "ready",
  onRetry: () => {},
};

describe("ProfilePanel", () => {
  it("renders the six session/profile fields when the enrich is ready", () => {
    render(<ProfilePanel {...base} />);

    // Labels (field slots).
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("Email")).toBeInTheDocument();
    expect(screen.getByText("Domain")).toBeInTheDocument();
    expect(screen.getByText("Default project")).toBeInTheDocument();
    expect(screen.getByText("Projects")).toBeInTheDocument();
    expect(screen.getByText("Roles")).toBeInTheDocument();

    // Values.
    expect(screen.getByText("ops.user")).toBeInTheDocument();
    expect(screen.getByText("ops@example.test")).toBeInTheDocument();
    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.getByText("platform")).toBeInTheDocument();
    expect(screen.getByText("member, admin")).toBeInTheDocument();
    // "engineering" is both the default project and a reachable project — appears twice.
    expect(screen.getAllByText("engineering")).toHaveLength(2);
  });

  it("degrades to session data on enrich failure — session fields stay, Email shows a friendly retry (no raw code)", () => {
    const onRetry = vi.fn();
    render(<ProfilePanel {...base} email={null} enrichState="error" onRetry={onRetry} />);

    // Session floor still fully rendered.
    expect(screen.getByText("ops.user")).toBeInTheDocument();
    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.getByText("platform")).toBeInTheDocument();
    expect(screen.getByText("member, admin")).toBeInTheDocument();

    // Email row degrades to a friendly line + Retry — never a raw service/HTTP code.
    expect(screen.getByText("Couldn’t load email")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: /retry/i });
    expect(retry).toBeInTheDocument();
    retry.click();
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.queryByText(/50\d|40\d|http|keystone/i)).not.toBeInTheDocument();
  });

  it("shows a loading placeholder for the Email row while enriching, keeping session fields", () => {
    render(<ProfilePanel {...base} email={null} enrichState="loading" />);

    expect(screen.getByTestId("email-loading")).toBeInTheDocument();
    // Session floor unaffected.
    expect(screen.getByText("ops.user")).toBeInTheDocument();
    expect(screen.getByText("platform")).toBeInTheDocument();
  });

  it("omits the Email row entirely when the enrich resolved with no email", () => {
    render(<ProfilePanel {...base} email={null} enrichState="ready" />);

    expect(screen.queryByText("Email")).not.toBeInTheDocument();
    // Other fields remain.
    expect(screen.getByText("Name")).toBeInTheDocument();
  });

  it("falls back to an em dash for an absent default project and empty roles/projects", () => {
    render(
      <ProfilePanel
        {...base}
        defaultProject={null}
        projects={[]}
        roles={[]}
      />,
    );

    // Three em-dash fallbacks: default project, projects, roles.
    expect(screen.getAllByText("—")).toHaveLength(3);
  });
});
