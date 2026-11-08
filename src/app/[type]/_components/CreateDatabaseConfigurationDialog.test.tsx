/**
 * CreateDatabaseConfigurationDialog.test.tsx — no silent truncation.
 *
 * Neither text field alters what the user typed: a bare `maxLength={64}` on `Name`
 * would keep 64 of 260 characters, and the server cuts `Description` to the column
 * width (1000 typed, ~255 kept), so the group would be created with a shortened
 * value and the user never told. Silently altering what the user typed is worse
 * than refusing it, so both caps are stated rules with a message.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

const launch = vi.fn();
vi.mock("@/hooks/use-create-database-configuration", () => ({
  useCreateDatabaseConfigurationLauncher: () => ({ launch }),
  useConfigurationDatastores: () => ({
    datastores: [{ name: "MariaDB", versions: [{ id: "v-1", name: "11.4" }] }],
    isLoading: false,
  }),
}));

import { CreateDatabaseConfigurationDialog } from "./CreateDatabaseConfigurationDialog";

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

describe("CreateDatabaseConfigurationDialog — stated caps, not silent truncation", () => {
  it("does not cut the Name in the DOM — it states the 64-character rule", () => {
    render(<CreateDatabaseConfigurationDialog open onClose={() => {}} />);
    const name = field("cf-dbconfig-name");

    // No attribute cuts the value.
    expect(name.getAttribute("maxlength")).toBeNull();

    fireEvent.change(name, { target: { value: "a".repeat(260) } });
    expect((name as HTMLInputElement).value).toHaveLength(260);
    expect(describedText(name)).toMatch(/64 characters or fewer/i);
    expect(submit().disabled).toBe(true);
  });

  it("states the Description cap instead of leaving it to the column", () => {
    render(<CreateDatabaseConfigurationDialog open onClose={() => {}} />);
    const desc = field("cf-dbconfig-desc");
    fireEvent.change(desc, { target: { value: "a".repeat(1000) } });

    expect(describedText(desc)).toMatch(/255 characters or fewer/i);
    expect(submit().disabled).toBe(true);
  });

  it("refuses an emoji name and still accepts a Cyrillic one", () => {
    render(<CreateDatabaseConfigurationDialog open onClose={() => {}} />);
    const name = field("cf-dbconfig-name");

    fireEvent.change(name, { target: { value: "vt-🚀-emoji" } });
    expect(describedText(name)).toMatch(/can.t contain emoji/i);

    // Trove's OWN rule additionally requires at least one ASCII alphanumeric
    // (`non_empty_string`), so a purely Cyrillic name is a real 400 and stays
    // refused — that is the backend's rule, not a character-class of ours.
    fireEvent.change(name, { target: { value: "тест-ру-1" } });
    expect(name.getAttribute("aria-invalid")).toBeNull();
    expect(name.getAttribute("aria-describedby")).toBeNull();
  });

  it("creates nothing while a rule is broken", () => {
    render(<CreateDatabaseConfigurationDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-dbconfig-name"), { target: { value: "a".repeat(260) } });
    fireEvent.click(submit());
    expect(launch).not.toHaveBeenCalled();
  });

  it("creates a group whose fields are all within the rules", () => {
    render(<CreateDatabaseConfigurationDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-dbconfig-name"), { target: { value: "slow-query-log" } });
    fireEvent.change(field("cf-dbconfig-datastore"), { target: { value: "MariaDB" } });
    fireEvent.click(submit());

    expect(launch).toHaveBeenCalledWith({
      name: "slow-query-log",
      description: "",
      datastore: "MariaDB",
      versionId: "v-1",
    });
  });
});
