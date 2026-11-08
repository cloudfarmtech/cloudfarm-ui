import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SecretRefPicker, secretRefId, secretRefLead, type StoredSecretRef } from "./SecretRefPicker";

const KM = "https://openstack.example.com:9311/v1/secrets/";

const SECRETS: StoredSecretRef[] = [
  { ref: `${KM}2f41db01-0000-4000-8000-000000000001`, name: "db-passphrase", type: "Passphrase" },
  { ref: `${KM}7a03aa02-0000-4000-8000-000000000002`, name: "edge-rsa-private", type: "Private key" },
  // Nullable and non-unique: Barbican enforces neither.
  { ref: `${KM}5d92cc03-0000-4000-8000-000000000003`, type: "Opaque" },
];

const mount = (over: Partial<React.ComponentProps<typeof SecretRefPicker>> = {}) => {
  const onChange = vi.fn();
  const utils = render(
    <SecretRefPicker id="p" value="" onChange={onChange} secrets={SECRETS} {...over} />,
  );
  return { onChange, ...utils };
};

describe("identity", () => {
  it("derives the id from the tail of the ref when none is given", () => {
    expect(secretRefId({ ref: `${KM}abc-123` })).toBe("abc-123");
    expect(secretRefId({ ref: `${KM}abc-123/` })).toBe("abc-123");
    expect(secretRefId({ ref: `${KM}abc-123`, id: "explicit" })).toBe("explicit");
  });

  it("gives a nameless secret something to read as", () => {
    // Hiding it would strand a field whose only candidate happens to be
    // nameless — Barbican requires no name at all.
    expect(secretRefLead({ ref: "x" })).toBe("Unnamed secret");
    expect(secretRefLead({ ref: "x", name: "   " })).toBe("Unnamed secret");
    expect(secretRefLead({ ref: "x", name: "real" })).toBe("real");
  });
});

describe("choosing a secret", () => {
  it("hands back the secret_ref VERBATIM, never an id", () => {
    // The wire value is checked by Barbican against its OWN base URL, so
    // anything this component reconstructed would be rejected.
    const { onChange } = mount();
    fireEvent.click(screen.getByRole("button", { name: /select a secret/i }));
    fireEvent.click(screen.getByRole("option", { name: /db-passphrase/ }));
    expect(onChange).toHaveBeenCalledWith(SECRETS[0].ref);
  });

  it("keeps a nameless secret selectable", () => {
    const { onChange } = mount();
    fireEvent.click(screen.getByRole("button", { name: /select a secret/i }));
    fireEvent.click(screen.getByRole("option", { name: /Unnamed secret/ }));
    expect(onChange).toHaveBeenCalledWith(SECRETS[2].ref);
  });

  it("searches the name, the type and the id — but never the ref", () => {
    // Every ref shares the same host prefix, so matching it would return the
    // whole list for a query that looks like a URL.
    mount();
    fireEvent.click(screen.getByRole("button", { name: /select a secret/i }));
    const search = screen.getByPlaceholderText("Search secrets…");

    fireEvent.change(search, { target: { value: "passphrase" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);

    fireEvent.change(search, { target: { value: "private key" } });
    expect(screen.getByRole("option", { name: /edge-rsa-private/ })).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "5d92cc03" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);

    fireEvent.change(search, { target: { value: "openstack.example.com" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText(/No matches/)).toBeInTheDocument();
  });
});

describe("the selected card", () => {
  it("carries the id and the change/clear cluster by default", () => {
    // Change is a pencil, not the word: three "Change" buttons down a
    // Certificate form read as three identical actions. Unlabelled here, it
    // falls back to its `title`; in the product the caller's `<label htmlFor>`
    // names it after the field, which is why it is a Button and not an
    // IconButton (that would force `aria-label` and silence the label).
    mount({ value: SECRETS[0].ref });
    expect(screen.getByText(SECRETS[0].ref.split("/").pop()!)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear" })).toBeInTheDocument();
  });

  it("drops the id line when the row already carries it", () => {
    mount({ value: SECRETS[0].ref, summaryId: false });
    expect(screen.queryByText(SECRETS[0].ref.split("/").pop()!)).not.toBeInTheDocument();
  });

  it("drops every affordance inside a repeatable row", () => {
    // The row's own remove takes the wrong secret AND the reference name it was
    // picked for, together, and the operator adds the row again. A second,
    // narrower undo of the same mistake is furniture, so nothing is added back.
    mount({ value: SECRETS[0].ref, summaryControls: false });
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change" })).not.toBeInTheDocument();
  });

  it("keeps the id on an element that exists once the controls are off", () => {
    // The caller's `<label htmlFor>` must not point at nothing.
    const { container } = render(
      <SecretRefPicker
        id="p"
        value={SECRETS[0].ref}
        onChange={() => {}}
        secrets={SECRETS}
        summaryControls={false}
      />,
    );
    expect(container.querySelector("#p")).not.toBeNull();
  });

  it("still renders a ref the list no longer carries", () => {
    // Deleted, another project's, or merely expired between the read and now.
    // Collapsing to blank would hide what the operator picked.
    mount({ value: `${KM}gone-0000` });
    expect(screen.getByText("Unnamed secret")).toBeInTheDocument();
  });

  it("clears to the empty string", () => {
    const { onChange } = mount({ value: SECRETS[0].ref });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenCalledWith("");
  });
});

describe("the three load states", () => {
  it("says what it is loading", () => {
    mount({ loading: true });
    expect(screen.getByText("Loading secrets…")).toBeInTheDocument();
  });

  it("names no service and no HTTP code on failure", () => {
    mount({ error: true });
    const message = screen.getByText("Couldn’t load secrets.");
    expect(message).toBeInTheDocument();
    expect(message.textContent).not.toMatch(/barbican|http|40\d|50\d/i);
  });

  it("offers Retry only to a field that owns its own read", () => {
    // A picker sharing one list with its siblings must not offer it: a retry
    // inside one field would reload for that field alone.
    mount({ error: true });
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();

    mount({ error: true, onRetry: vi.fn() });
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("carries the way OUT of an empty project as a real link", () => {
    // A path that leaves the dialog keeps middle-click and open-in-new-tab.
    mount({
      secrets: [],
      empty: {
        text: "No secrets stored yet",
        hint: "Secrets are created in the key manager.",
        action: { label: "Go to Secrets", href: "/key-manager" },
      },
    });
    expect(screen.getByText("No secrets stored yet")).toBeInTheDocument();
    expect(screen.getByText("Secrets are created in the key manager.")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /Go to Secrets/ });
    expect(link).toHaveAttribute("href", "/key-manager");
  });

  it("shows no trigger at all while empty — there is nothing to choose", () => {
    mount({ secrets: [] });
    expect(screen.queryByRole("button", { name: /select a secret/i })).not.toBeInTheDocument();
  });
});

describe("the field contract", () => {
  it("lands the id on the control that stands in for the field", () => {
    // The caller supplies the real <label htmlFor>, so the id must name a
    // control that exists in every shape.
    const { rerender } = render(
      <SecretRefPicker id="p" value="" onChange={() => {}} secrets={SECRETS} />,
    );
    expect(screen.getByRole("button", { name: /select a secret/i })).toHaveAttribute("id", "p");

    rerender(<SecretRefPicker id="p" value={SECRETS[0].ref} onChange={() => {}} secrets={SECRETS} />);
    expect(screen.getByRole("button", { name: "Change" })).toHaveAttribute("id", "p");
    // …and the trigger keeps the shared field recipe, so it stands exactly as
    // tall as the Inputs it sits beside instead of at a button's own height.
    rerender(<SecretRefPicker id="p" value="" onChange={() => {}} secrets={SECRETS} />);
    expect(screen.getByRole("button", { name: /Select a secret/ })).toHaveClass("cf-field");
  });

  it("forwards aria-invalid and aria-describedby onto that same control", () => {
    mount({ "aria-invalid": true, "aria-describedby": "p-error" });
    const trigger = screen.getByRole("button", { name: /select a secret/i });
    expect(trigger).toHaveAttribute("aria-invalid", "true");
    expect(trigger).toHaveAttribute("aria-describedby", "p-error");
  });
});
