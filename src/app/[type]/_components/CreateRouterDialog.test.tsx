/**
 * CreateRouterDialog.test.tsx — the name and description rules this dialog
 * composes on top of `validateRouterCreate`.
 *
 * `validateRouterCreate` lives with the `/routers/new` screen and owns only the
 * required-and-gateway half; the length and character rules are composed here
 * from `src/lib/validation/field-rules.ts`, so this is where they are pinned.
 * The emptiness message stays the shared validator's, so the inline error and
 * the CTA reason remain the same string.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

const launch = vi.fn();
vi.mock("@/hooks/use-create-router", () => ({
  useCreateRouterLauncher: () => ({
    launch,
    createError: null,
    clearCreateError: () => {},
    isPending: false,
  }),
}));
vi.mock("@/hooks/use-routers", () => ({
  useExternalNetworks: () => ({ options: [], isLoading: false, isError: false }),
}));

import { CreateRouterDialog } from "./CreateRouterDialog";

afterEach(() => {
  launch.mockReset();
  cleanup();
});

function field(id: string): HTMLElement {
  const el = document.querySelector(`#${id}`);
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

function describedText(control: Element): string {
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  expect(ids.length).toBeGreaterThan(0);
  return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
}

function submit(): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Create",
  );
  expect(btn).toBeDefined();
  return btn as HTMLButtonElement;
}

describe("CreateRouterDialog — name and description rules", () => {
  it("refuses an emoji name before Neutron 500s on it, with the message linked", () => {
    render(<CreateRouterDialog open onClose={() => {}} />);
    const name = field("cf-router-name");
    fireEvent.change(name, { target: { value: "vt-🚀-emoji" } });

    expect(describedText(name)).toMatch(/can.t contain emoji/i);
    expect(submit().disabled).toBe(true);
    fireEvent.click(submit());
    expect(launch).not.toHaveBeenCalled();
  });

  it.each(["тест-ру", "日本語"])("still creates a router named %s", (value) => {
    render(<CreateRouterDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-router-name"), { target: { value } });
    expect(submit().disabled).toBe(false);
  });

  it("states the 255-character rule on Name and Description", () => {
    render(<CreateRouterDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-router-name"), { target: { value: "a".repeat(260) } });
    expect(describedText(field("cf-router-name"))).toMatch(/255 characters or fewer/i);

    fireEvent.change(field("cf-router-name"), { target: { value: "prod-router" } });
    fireEvent.change(field("cf-router-desc"), { target: { value: "a".repeat(1000) } });
    expect(describedText(field("cf-router-desc"))).toMatch(/255 characters or fewer/i);
    expect(submit().disabled).toBe(true);
  });

  it("keeps the empty-name idiom: no scolding before the field is engaged", () => {
    render(<CreateRouterDialog open onClose={() => {}} />);
    const name = field("cf-router-name");
    expect(name.getAttribute("aria-invalid")).toBeNull();
    expect(submit().disabled).toBe(true);
  });
});
