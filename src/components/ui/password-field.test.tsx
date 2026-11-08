import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PasswordField } from "./password-field";

/**
 * The PasswordField contract, pinned. Each assertion below corresponds to a
 * load-bearing rule — a regression on any of them changes what the component
 * IS, not just how it looks.
 */

function setup(props: Partial<React.ComponentProps<typeof PasswordField>> = {}) {
  const onChange = vi.fn();
  const utils = render(
    <PasswordField value="hunter2" onChange={onChange} {...props} />,
  );
  const input = () => utils.container.querySelector("input") as HTMLInputElement;
  return { ...utils, onChange, input };
}

describe("PasswordField", () => {
  it("masks the value by default", () => {
    const { input } = setup();
    expect(input().type).toBe("password");
  });

  it("reveals and re-masks through the toggle — reveal IS the confirm field", async () => {
    const user = userEvent.setup();
    const { input } = setup();
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(input().type).toBe("text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(input().type).toBe("password");
  });

  it("renders exactly ONE field — a confirm input would be a contract violation", () => {
    const { container } = setup();
    expect(container.querySelectorAll("input")).toHaveLength(1);
  });

  it("tells the browser this is a NEW credential, and disables spellcheck", () => {
    const { input } = setup();
    expect(input().getAttribute("autocomplete")).toBe("new-password");
    expect(input().getAttribute("spellcheck")).toBe("false");
    // No `name`: a named password input invites the browser to file the value
    // against the site as an existing credential.
    expect(input().getAttribute("name")).toBeNull();
  });

  it("never reveals while disabled — the toggle is unreachable, so plain text would strand", () => {
    const { input } = setup({ disabled: true });
    expect(input().type).toBe("password");
    expect(screen.getByRole("button", { name: /show password/i })).toBeDisabled();
  });

  it("marks the control invalid without rendering its own message", () => {
    const { input, container } = setup({ invalid: true });
    expect(input().getAttribute("aria-invalid")).toBe("true");
    // The surrounding FormField owns the message, as on every other control.
    expect(container.textContent).toBe("");
  });

  it("reports typing to the caller", async () => {
    // A masked input exposes no `textbox` role, so it is queried directly.
    const user = userEvent.setup();
    const { onChange, input } = setup({ value: "" });
    await user.type(input(), "a");
    expect(onChange).toHaveBeenCalled();
  });

  it("can be permanently masked", () => {
    setup({ revealable: false });
    expect(screen.queryByRole("button", { name: /password/i })).toBeNull();
  });
});
