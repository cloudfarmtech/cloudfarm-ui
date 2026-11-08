/**
 * AllocateFloatingIpDialog.test.tsx — no implicit external-pool default. With
 * multiple external networks the field renders with nothing preselected and the
 * Allocate action stays disabled until the operator explicitly chooses one, as
 * the `extNet` field in server-detail-dialogs.tsx does (`noDefault: true`).
 *
 * The dialog is fully prop-driven (no data hooks), so it renders offline; the
 * FormDialog body mounts in a Radix portal on document.body.
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

import { AllocateFloatingIpDialog } from "./AllocateFloatingIpDialog";

afterEach(cleanup);

describe("AllocateFloatingIpDialog — explicit external network", () => {
  it("multiple external networks: no option is preselected and Allocate is disabled", () => {
    render(
      <AllocateFloatingIpDialog
        open
        onClose={() => {}}
        externalNetworks={["public-ext", "provider-ext"]}
      />,
    );

    const select = document.querySelector("#cf-fip-extnet") as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    expect(select!.value).toBe("");

    const submit = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Allocate",
    ) as HTMLButtonElement | undefined;
    expect(submit).not.toBeUndefined();
    expect(submit!.disabled).toBe(true);
  });

  it("multiple external networks: shows the placeholder option", () => {
    render(
      <AllocateFloatingIpDialog
        open
        onClose={() => {}}
        externalNetworks={["public-ext", "provider-ext"]}
      />,
    );

    const select = document.querySelector("#cf-fip-extnet") as HTMLSelectElement | null;
    const placeholder = Array.from(select!.options).find((o) => o.value === "");
    expect(placeholder).not.toBeUndefined();
    expect(placeholder!.textContent).toBe("Select an external network…");
  });

  it("multiple external networks: choosing one enables Allocate", () => {
    render(
      <AllocateFloatingIpDialog
        open
        onClose={() => {}}
        externalNetworks={["public-ext", "provider-ext"]}
      />,
    );

    const select = document.querySelector("#cf-fip-extnet") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "provider-ext" } });

    const submit = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Allocate",
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
  });

  it("exactly one external network: still shown read-only and Allocate is enabled", () => {
    render(
      <AllocateFloatingIpDialog
        open
        onClose={() => {}}
        externalNetworks={["public-ext"]}
      />,
    );

    expect(document.querySelector("#cf-fip-extnet")).toBeNull();
    const submit = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Allocate",
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
  });
});
