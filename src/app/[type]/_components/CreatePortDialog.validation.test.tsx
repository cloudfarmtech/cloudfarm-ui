/**
 * CreatePortDialog.validation.test.tsx — a refused IP must state its reason.
 *
 * With `IP address = not-an-ip` (also `999.1.1.1`, also `10.0.0.0/24`) the
 * field gets `aria-invalid="true"` and Create goes disabled; the dialog's text
 * must also contain a message about it. A reason that lived only in the submit
 * button's `title` attribute would not be on screen and would not be announced.
 *
 * The message goes through `FormField`'s `error` prop, which owns
 * `aria-invalid`, `aria-describedby` and `role="alert"`. These assertions are
 * on that wiring, not on the string alone: a message drawn as loose markup
 * beside the field would satisfy a text query and still reach no one.
 *
 * The same file also covers the two Name-field faults, where a client that
 * forwarded the value would get this back from Neutron:
 *   - `"A".repeat(260)` → 400 "Invalid input for name. Reason: … exceeds
 *     maximum length of 255."
 *   - `vt-🚀-emoji` → an opaque 500 (`HTTPInternalServerError`).
 * Those cases need a SUBMITTABLE form to prove no request is attempted, so they
 * use `renderWithPickers` — the IP cases keep the offline render, whose
 * disabled CTA is part of what they assert.
 *
 * Data hooks are stubbed and the picker queries are disabled (null scope), so
 * the dialog renders offline.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockLaunch = vi.fn();

// Null scope → every picker query is `enabled: false` → offline render.
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: null, region: null }),
}));
// `true` swaps the picker queries for settled, non-empty results so a network
// can actually be chosen and the CTA can go live. Off by default: the IP cases
// assert against the offline render.
let pickersReady = false;

const readyQuery = <T,>(data: T) => ({
  data,
  isError: false,
  isPending: false,
  refetch: vi.fn(),
});

vi.mock("@/hooks/use-create-port", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-create-port")>();
  return {
    ...actual,
    useCreatePortLauncher: () => ({
      launch: mockLaunch,
      isPending: false,
      createError: null,
      clearCreateError: vi.fn(),
    }),
    useCreatePortPickers: (open: boolean) =>
      pickersReady
        ? ({
            networksQ: readyQuery({ networks: [{ id: "net-1", name: "private", shared: false }] }),
            subnetsQ: readyQuery({ subnets: [] }),
            sgQ: readyQuery({ security_groups: [] }),
          } as unknown as ReturnType<typeof actual.useCreatePortPickers>)
        : actual.useCreatePortPickers(open),
  };
});

import { CreatePortDialog } from "./CreatePortDialog";

function renderDialog() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <CreatePortDialog open onClose={() => {}} />
    </QueryClientProvider>,
  );
}

/** Same dialog, but with the network picker settled so Create can go live. */
function renderWithPickers() {
  pickersReady = true;
  const result = renderDialog();
  fireEvent.change(document.getElementById("port-network") as HTMLSelectElement, {
    target: { value: "net-1" },
  });
  return result;
}

function ipField() {
  return document.getElementById("port-ip") as HTMLInputElement;
}

function nameField() {
  return document.getElementById("port-name") as HTMLInputElement;
}

function createButton() {
  return screen.getByRole("button", { name: "Create" });
}

afterEach(() => {
  cleanup();
  mockLaunch.mockReset();
  pickersReady = false;
});

describe("CreatePortDialog — a refused IP states its reason", () => {
  it.each(["not-an-ip", "999.1.1.1", "10.0.0.0/24"])(
    "shows the rule under the field for %s, wired to the input",
    (bad) => {
      renderDialog();
      fireEvent.change(ipField(), { target: { value: bad } });

      // The message exists, and is an alert rather than decorative text.
      const alert = screen
        .getAllByRole("alert")
        .find((el) => el.textContent === "Enter a valid IP address");
      expect(alert).toBeDefined();

      // …and the INPUT points at it, which is what makes it reachable.
      const describedBy = ipField().getAttribute("aria-describedby") ?? "";
      expect(describedBy.split(/\s+/)).toContain(alert!.id);
      expect(ipField()).toHaveAttribute("aria-invalid", "true");
    },
  );

  it("does not merely disable the button in silence — the reason is in the dialog text", () => {
    renderDialog();
    fireEvent.change(ipField(), { target: { value: "not-an-ip" } });

    const dialog = screen.getByRole("dialog");
    // The exact wording must be in the dialog's text.
    expect(within(dialog).getByText("Enter a valid IP address")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
  });

  it("attempts no write while the IP is refused", () => {
    renderDialog();
    fireEvent.change(ipField(), { target: { value: "not-an-ip" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("says nothing while the optional IP is blank, and clears once it parses", () => {
    renderDialog();
    expect(ipField()).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText("Enter a valid IP address")).not.toBeInTheDocument();

    fireEvent.change(ipField(), { target: { value: "not-an-ip" } });
    expect(screen.getByText("Enter a valid IP address")).toBeInTheDocument();

    fireEvent.change(ipField(), { target: { value: "10.0.4.50" } });
    expect(screen.queryByText("Enter a valid IP address")).not.toBeInTheDocument();
    expect(ipField()).not.toHaveAttribute("aria-invalid");
  });
});

// The two Name faults. Both would pass the client, reach Neutron and come back
// as a fault the operator cannot act on — the 500 in particular is an opaque
// dead end. The rules are the shared ones (`src/lib/validation/field-rules.ts`),
// carried by every other Neutron create dialog; this file asserts the WIRING,
// since a rule that blocks the CTA while saying nothing is the failure to avoid.
describe("CreatePortDialog — the Name rules the backend enforces", () => {
  const TOO_LONG = "A".repeat(260);
  const EMOJI = "vt-🚀-emoji";

  it.each([
    [TOO_LONG, "Name must be 255 characters or fewer"],
    [EMOJI, "Name can’t contain emoji or other 4-byte characters"],
  ])("states the rule under the field and wires it to the input", (value, message) => {
    renderDialog();
    fireEvent.change(nameField(), { target: { value } });

    const alert = screen.getAllByRole("alert").find((el) => el.textContent === message);
    expect(alert).toBeDefined();

    const describedBy = nameField().getAttribute("aria-describedby") ?? "";
    expect(describedBy.split(/\s+/)).toContain(alert!.id);
    expect(nameField()).toHaveAttribute("aria-invalid", "true");
  });

  it.each([TOO_LONG, EMOJI])("attempts NO write for a refused name (%#)", (value) => {
    renderWithPickers();
    // The form is otherwise complete — a network is chosen — so nothing but the
    // Name rule can be holding the request back.
    expect(createButton()).toBeEnabled();

    fireEvent.change(nameField(), { target: { value } });
    expect(createButton()).toBeDisabled();

    fireEvent.click(createButton());

    // …and the gate holds on the SUBMIT path too, not only on the button's
    // `disabled` attribute — that is the path an Enter press in a text field
    // takes, and `disabled` alone would be a gate jsdom is enforcing for us.
    const form = screen.getByRole("dialog").querySelector("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("keeps each message on its own field — a refused name never prints the IP's rule", () => {
    renderDialog();
    fireEvent.change(nameField(), { target: { value: EMOJI } });
    fireEvent.change(ipField(), { target: { value: "not-an-ip" } });

    const nameDescribedBy = nameField().getAttribute("aria-describedby") ?? "";
    const nameAlert = document.getElementById(nameDescribedBy.trim());
    expect(nameAlert?.textContent).toBe("Name can’t contain emoji or other 4-byte characters");

    const ipDescribedBy = ipField().getAttribute("aria-describedby") ?? "";
    const ipAlert = document.getElementById(ipDescribedBy.trim());
    expect(ipAlert?.textContent).toBe("Enter a valid IP address");
  });

  // NEGATIVE — the rules must not become a client stricter than Neutron. Every
  // value below creates a port.
  it("says nothing about an untouched optional Name, and submits with it empty", () => {
    renderWithPickers();
    expect(nameField()).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(/^Name /)).not.toBeInTheDocument();

    fireEvent.click(createButton());
    expect(mockLaunch).toHaveBeenCalledTimes(1);
    expect(mockLaunch.mock.calls[0][0]).toMatchObject({ name: "" });
  });

  it.each([
    ["Cyrillic", "тест-порт"],
    ["CJK", "テスト-ポート"],
    ["shell and markup punctuation", "<script>alert(1)</script> <>&\"'`;|\\/"],
    ["a name exactly at the 255 limit", "A".repeat(255)],
    ["a BMP heart, which is not astral", "vt-\u2764-port"],
  ])("still submits a name Neutron accepts: %s", (_label, value) => {
    renderWithPickers();
    fireEvent.change(nameField(), { target: { value } });

    expect(nameField()).not.toHaveAttribute("aria-invalid");
    expect(createButton()).toBeEnabled();

    fireEvent.click(createButton());
    expect(mockLaunch).toHaveBeenCalledTimes(1);
    expect(mockLaunch.mock.calls[0][0]).toMatchObject({ name: value });
  });
});

/* -------------------------------------------------------------------------- *
 * The DESCRIPTION field. `ports.description` is the SAME String(255) column
 * type as `ports.name`, in the same utf8mb3 store, so the same pair of faults
 * applies: 260 characters is the 400, an astral character is the opaque 500.
 *
 * Description is OPTIONAL, so the load-bearing assertions here are the negative
 * ones — an empty description still submits, and Cyrillic, CJK, script-shaped
 * and SQL-shaped text all still submit, because Neutron stores them literally.
 * -------------------------------------------------------------------------- */

function descField() {
  return document.getElementById("port-description") as HTMLTextAreaElement;
}

/** The rule stated under `id`, asserted to be reachable FROM that control. */
function statedRule(id: string) {
  const control = document.getElementById(id)!;
  const message = document.getElementById(`${id}-error`);
  if (!message) return null;
  expect(message).toHaveAttribute("role", "alert");
  expect(control).toHaveAttribute("aria-invalid", "true");
  expect((control.getAttribute("aria-describedby") ?? "").split(/\s+/)).toContain(message.id);
  return message.textContent;
}

describe("CreatePortDialog — the Description rules the backend enforces", () => {
  const TOO_LONG = "A".repeat(260);
  const EMOJI = "vt-🚀-emoji";

  it.each([
    [TOO_LONG, "Description must be 255 characters or fewer"],
    [EMOJI, "Description can’t contain emoji or other 4-byte characters"],
  ])("states the rule under the field and wires it to the control", (value, message) => {
    renderDialog();
    fireEvent.change(descField(), { target: { value } });

    expect(statedRule("port-description")).toBe(message);
    // Refused, never silently shortened.
    expect(descField().value).toBe(value);
    expect(descField()).not.toHaveAttribute("maxlength");
  });

  it.each([TOO_LONG, EMOJI])("attempts NO write for a refused description (%#)", (value) => {
    renderWithPickers();
    // The form is otherwise complete — a network is chosen — so nothing but the
    // Description rule can be holding the request back.
    expect(createButton()).toBeEnabled();

    fireEvent.change(descField(), { target: { value } });
    expect(createButton()).toBeDisabled();

    fireEvent.click(createButton());

    // …and the gate holds on the SUBMIT path too, not only on the button's
    // `disabled` attribute — that is the path a form-level Enter takes, and
    // `disabled` alone would be a gate jsdom is enforcing for us.
    const form = screen.getByRole("dialog").querySelector("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("keeps each message on its own field — Description never prints Name's rule", () => {
    renderDialog();
    fireEvent.change(nameField(), { target: { value: TOO_LONG } });
    fireEvent.change(descField(), { target: { value: EMOJI } });

    expect(statedRule("port-name")).toBe("Name must be 255 characters or fewer");
    expect(statedRule("port-description")).toBe(
      "Description can’t contain emoji or other 4-byte characters",
    );
  });

  // NEGATIVE — the rules must not become a client stricter than Neutron.
  it("says nothing about an untouched optional Description, and submits with it empty", () => {
    renderWithPickers();
    expect(descField()).not.toHaveAttribute("aria-invalid");
    expect(document.getElementById("port-description-error")).toBeNull();

    fireEvent.click(createButton());
    expect(mockLaunch).toHaveBeenCalledTimes(1);
    expect(mockLaunch.mock.calls[0][0]).toMatchObject({ description: "" });
  });

  it.each([
    ["Cyrillic", "тестовое описание"],
    ["CJK", "テスト用の説明"],
    ["script-shaped text", "<script>alert(1)</script>"],
    ["SQL-shaped text", "'; DROP TABLE x;--"],
    ["shell and markup punctuation", "<>&\"'`;|\\/"],
    ["a description exactly at the 255 limit", "A".repeat(255)],
    ["a BMP heart, which is not astral", "vt-❤-port"],
  ])("still submits a description Neutron accepts: %s", (_label, value) => {
    renderWithPickers();
    fireEvent.change(descField(), { target: { value } });

    expect(descField()).not.toHaveAttribute("aria-invalid");
    expect(document.getElementById("port-description-error")).toBeNull();
    expect(createButton()).toBeEnabled();

    fireEvent.click(createButton());
    expect(mockLaunch).toHaveBeenCalledTimes(1);
    expect(mockLaunch.mock.calls[0][0]).toMatchObject({ description: value });
  });
});
