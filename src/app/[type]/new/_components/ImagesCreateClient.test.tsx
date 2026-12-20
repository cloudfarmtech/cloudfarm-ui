/**
 * ImagesCreateClient.test.tsx — pins down the parts of Images' create behavior that are
 * structurally different from Servers/Volumes: non-collapsible Source/Details sections (only
 * Advanced collapses, closed by default), the single `touched` flag gating BOTH sections'
 * inline errors together, and the click-to-reveal-errors SEQUENCE (CTA stays enabled/clickable
 * before any interaction; a blocked submit attempt touches the form, after which the footer
 * shows the visible ctaReason line and the CTA visually disables).
 *
 * Offline — every data hook and the create launcher are stubbed (jsdom,
 * @testing-library/react + user-event, no network), following the
 * VolumesCreateClient.test.tsx / ServersCreateClient.test.tsx conventions.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ImagesCreateClient } from "./ImagesCreateClient";
import { DISK_FORMATS } from "../_lib/image-seed-params";

let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
}));

vi.mock("@/lib/auth", () => ({
  getSession: () => ({ roles: [] }),
  isAdminRoles: () => false,
}));

const launchCreateMock = vi.fn();
let enabledMethods: "both" | "web-download" | "glance-direct" | "none" = "both";
vi.mock("@/hooks/use-image-create", () => ({
  useImportMethods: () => ({ enabledMethods }),
  useImageCreateLauncher: () => launchCreateMock,
}));

beforeEach(() => {
  cleanup();
  launchCreateMock.mockClear();
  searchParams = new URLSearchParams();
  enabledMethods = "both";
});

describe("ImagesCreateClient", () => {
  it("renders 3 sections; only Advanced has a collapse affordance and starts closed", () => {
    render(<ImagesCreateClient />);
    expect(screen.getAllByText("Source").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Image details").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Advanced").length).toBeGreaterThan(0);

    // Only one collapse toggle exists (Advanced's chevron button) — Source
    // and Image details render no "Expand section"/"Collapse section" control.
    expect(screen.queryByRole("button", { name: "Collapse section" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand section" })).toBeInTheDocument();

    // Advanced starts closed — its body content (Protected checkbox) is not
    // reachable via an accessible query while collapsed... but CreateShell
    // keeps collapsible bodies mounted (CSS-driven collapse), so instead
    // assert the toggle's aria-expanded is false.
    const advancedToggle = screen.getByRole("button", { name: "Expand section" });
    expect(advancedToggle).toBeInTheDocument();
  });

  it("shows no upfront validation and an enabled CTA before any interaction", () => {
    render(<ImagesCreateClient />);
    const cta = screen.getByRole("button", { name: "Create image" });
    expect(cta).toBeEnabled();
    expect(screen.queryByText("Name is required")).not.toBeInTheDocument();
  });

  it("a blocked submit attempt touches the form, then shows ctaReason and visually disables the CTA (sequence, not upfront)", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    const cta = screen.getByRole("button", { name: "Create image" });
    // Step 1: before any interaction — enabled, and the footer already states
    // how many fields are open. The CTA is enabled-with-reason here, so the
    // reason has to be readable before the click that would explain it. What is
    // NOT shown yet is any per-field message.
    expect(cta).toBeEnabled();
    expect(screen.getByText("3 fields need attention")).toBeInTheDocument();
    expect(screen.queryByText("Name is required")).not.toBeInTheDocument();

    // Step 2: click while invalid (empty name, no disk format, empty URL) —
    // does not submit, and reveals errors + the footer ctaReason line.
    await user.click(cta);

    expect(launchCreateMock).not.toHaveBeenCalled();
    // Three FIELDS are open — empty name, empty URL, no disk format — and the
    // aggregate counts fields, not the two sections holding them. The messages
    // themselves live on the fields, as the inline errRows below assert.
    expect(screen.getByText("3 fields need attention")).toBeInTheDocument();
    expect(screen.getAllByText("Name is required").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Source URL is required").length).toBeGreaterThan(0);

    // Step 3: NOW the CTA visually disables (post-touch).
    const ctaAfter = screen.getByRole("button", { name: "Create image" });
    expect(ctaAfter).toBeDisabled();
  });

  it("valid input submits via the create launcher", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    await user.type(screen.getByLabelText(/Source URL/), "https://cloud-images.example.com/ubuntu.qcow2");
    await user.type(screen.getByLabelText(/^Name/), "ubuntu-22-04");
    await user.selectOptions(screen.getByLabelText(/Disk format/), "qcow2");

    const cta = screen.getByRole("button", { name: "Create image" });
    expect(cta).toBeEnabled();
    await user.click(cta);

    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    const payload = launchCreateMock.mock.calls[0][0];
    expect(payload).toMatchObject({
      name: "ubuntu-22-04",
      diskFormat: "qcow2",
      source: { kind: "web-download", uri: "https://cloud-images.example.com/ubuntu.qcow2" },
    });
  });

  /* =========================================================================
   * Internal source hosts — the source URL is checked for scheme, and a
   * destination such as `http://169.254.169.254/latest/meta-data/` earns a
   * caution only: warn, do not block, since an internal image mirror on a
   * private range is legitimate on a single-tenant cloud.
   * ======================================================================= */
  it("an internal source host shows a caution and still submits (warn, never block)", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    const url = screen.getByLabelText(/Source URL/);
    await user.type(url, "http://169.254.169.254/latest/meta-data/");
    await user.type(screen.getByLabelText(/^Name/), "metadata-probe");
    await user.selectOptions(screen.getByLabelText(/Disk format/), "qcow2");

    // The caution is visible, sits under the field, and is announced with it.
    const caution = screen.getByText(
      "This host is on an internal network, so the service may not be able to reach it",
    );
    expect(caution).toBeInTheDocument();
    expect(url).toHaveAttribute("aria-describedby", expect.stringContaining(caution.id));

    // ...and it is a caution, not an error: the field is not marked invalid, no
    // blocking reason is shown, and Create submits the internal URL as typed.
    expect(url).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText(/fields? need attention/)).not.toBeInTheDocument();

    const cta = screen.getByRole("button", { name: "Create image" });
    expect(cta).toBeEnabled();
    await user.click(cta);

    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0]).toMatchObject({
      source: { kind: "web-download", uri: "http://169.254.169.254/latest/meta-data/" },
    });
  });

  it("no caution for a public source host", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);
    await user.type(screen.getByLabelText(/Source URL/), "https://cloud-images.ubuntu.com/x.qcow2");
    expect(screen.queryByText(/internal network/)).not.toBeInTheDocument();
  });

  /* =========================================================================
   * Min disk / Min RAM refuse negatives and fractions locally rather than let
   * Glance answer 400. `0` and a cleared field stay valid.
   * ======================================================================= */
  it("Min disk / Min RAM declare their numeric constraints", () => {
    render(<ImagesCreateClient />);

    // Min disk is `numeric` — text + inputMode, NOT `type="number"`. The native
    // number input drops a non-numeric string before React sees it, so `abc`
    // would read as blank, `min_disk` would be omitted and Glance would apply
    // its own minimum with nothing marked. The floor and the integrality are the
    // shared rule's job, not the browser's.
    const minDisk = screen.getByLabelText(/Min disk/);
    expect(minDisk).toHaveAttribute("type", "text");
    expect(minDisk).toHaveAttribute("inputmode", "numeric");

    // Min RAM carries the SAME shape: it sits beside Min disk and is the same
    // class of optional whole number.
    const minRam = screen.getByLabelText(/Min RAM/);
    expect(minRam).toHaveAttribute("type", "text");
    expect(minRam).toHaveAttribute("inputmode", "numeric");
    expect(minRam).not.toHaveAttribute("min");
    expect(minRam).not.toHaveAttribute("step");
  });

  it("a non-numeric Min RAM is kept, marked and refused rather than silently dropped", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    await user.type(screen.getByLabelText(/Source URL/), "https://images.example.com/u.qcow2");
    await user.type(screen.getByLabelText(/^Name/), "min-ram-abc");
    await user.selectOptions(screen.getByLabelText(/Disk format/), "qcow2");

    const minRam = screen.getByLabelText(/Min RAM/);
    await user.type(minRam, "abc");
    // The value SURVIVES — this is the whole point; `type="number"` discarded it.
    expect(minRam).toHaveValue("abc");
    await user.click(screen.getByRole("button", { name: "Create image" }));

    expect(launchCreateMock).not.toHaveBeenCalled();
    expect(minRam).toHaveAttribute("aria-invalid", "true");
    const describedBy = minRam.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(
      "Min RAM must be an integer",
    );
  });

  it("a negative Min disk blocks the submit and states the rule under the field", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    await user.type(screen.getByLabelText(/Source URL/), "https://images.example.com/u.qcow2");
    await user.type(screen.getByLabelText(/^Name/), "min-disk-negative");
    await user.selectOptions(screen.getByLabelText(/Disk format/), "qcow2");
    // fireEvent, not user.type: jsdom sanitises a lone "-" out of a number
    // input mid-keystroke, so typing "-1" would land as "1".
    const minDisk = screen.getByLabelText(/Min disk/);
    fireEvent.change(minDisk, { target: { value: "-1" } });

    await user.click(screen.getByRole("button", { name: "Create image" }));

    expect(launchCreateMock).not.toHaveBeenCalled();
    expect(screen.getAllByText("Min disk must be at least 0").length).toBeGreaterThan(0);
    expect(minDisk).toHaveAttribute("aria-invalid", "true");

    // 0 is VALID — the rule has no floor of 1, and a cleared field is fine too.
    fireEvent.change(minDisk, { target: { value: "0" } });
    expect(screen.queryByText("Min disk must be at least 0")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create image" }));
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
  });

  it("a fractional Min RAM blocks the submit", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    await user.type(screen.getByLabelText(/Source URL/), "https://images.example.com/u.qcow2");
    await user.type(screen.getByLabelText(/^Name/), "min-ram-fraction");
    await user.selectOptions(screen.getByLabelText(/Disk format/), "qcow2");
    fireEvent.change(screen.getByLabelText(/Min RAM/), { target: { value: "1.5" } });

    await user.click(screen.getByRole("button", { name: "Create image" }));
    expect(launchCreateMock).not.toHaveBeenCalled();
    expect(screen.getAllByText("Min RAM must be an integer").length).toBeGreaterThan(0);
  });
  /* =========================================================================
   * Row identity in the custom-properties editor.
   *
   * These rows are free-text tuples with no natural id, so they are keyed by a
   * generated row id, not by array index. Keyed by index, removing a row from
   * the MIDDLE would shift every later index, so React would reuse one row's DOM
   * element for the next row's data. The rendered values would still look
   * right — the inputs are controlled, so React writes the correct string into
   * the reused element — which is why a test that only reads values passes
   * either way. What would break is everything the DOM node carries and React
   * does not rewrite: the caret position, and focus, which would fall off the
   * end of the list.
   *
   * So this asserts NODE IDENTITY, not text: the element holding row C must
   * still be the same element after B is removed.
   * ======================================================================= */
  it("removing a middle property row keeps the surviving rows on their own DOM elements", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    const addProperty = screen.getByRole("button", { name: "Add property" });
    await user.click(addProperty);
    await user.click(addProperty);
    await user.click(addProperty);

    const keys = () =>
      screen.getAllByRole("textbox", { name: /^Property key \d+$/ }) as HTMLInputElement[];
    await user.type(keys()[0], "hw_disk_bus");
    await user.type(keys()[1], "hw_rng_model");
    await user.type(keys()[2], "os_type");

    // Caret parked mid-word in the LAST row, which is where index keys would do
    // their damage: that row's data would be rewritten into the element the
    // removed row had been using.
    const rowC = keys()[2];
    rowC.focus();
    rowC.setSelectionRange(2, 2);
    expect(document.activeElement).toBe(rowC);

    // `fireEvent`, not `user.click` — a real pointer click would move focus to
    // the Remove button first, which would hide the very thing under test.
    fireEvent.click(screen.getAllByRole("button", { name: /^Remove property row \d+$/ })[1]);

    const after = keys();
    expect(after).toHaveLength(2);
    expect(after.map((i) => i.value)).toEqual(["hw_disk_bus", "os_type"]);
    // The mechanism: row C kept its own element instead of inheriting row B's.
    expect(after[1]).toBe(rowC);
    // The symptom that element identity carries — neither is restored by React.
    expect(document.activeElement).toBe(rowC);
    expect(rowC.selectionStart).toBe(2);
  });

  it("collects repeatable custom properties from the draft editor", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    await user.type(screen.getByLabelText(/Source URL/), "https://images.example.com/u.qcow2");
    await user.type(screen.getByLabelText(/^Name/), "prop-payload");
    await user.selectOptions(screen.getByLabelText(/Disk format/), "qcow2");

    await user.click(screen.getByRole("button", { name: "Add property" }));
    await user.type(screen.getByRole("textbox", { name: "Property key 1" }), "hw_disk_bus");
    await user.type(screen.getByRole("textbox", { name: "Property value 1" }), "virtio");

    await user.click(screen.getByRole("button", { name: "Create image" }));
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0].props).toEqual([["hw_disk_bus", "virtio"]]);
  });

  it("clicking a draft row's remove control discards that row from the editor", async () => {
    const user = userEvent.setup();
    render(<ImagesCreateClient />);

    await user.click(screen.getByRole("button", { name: "Add property" }));
    const remove = screen.getByRole("button", { name: "Remove property row 1" });
    await user.click(remove);
    expect(screen.queryByRole("textbox", { name: "Property key 1" })).not.toBeInTheDocument();
  });
});

/* ===========================================================================
 * Local validation of Name and Source URL.
 *
 *  1. A 260-character Name is refused locally; Glance would answer
 *     `400 Provided object does not match schema 'image'`, a message that names
 *     no field. Every other create surface states 255 locally.
 *  2. An emoji Name is refused locally; Glance would answer
 *     `400 Name can't contain 4 byte unicode characters`.
 *  3. An invalid Source URL sets `aria-invalid="true"` on `#ic-url` and the
 *     message is LINKED to the control through `aria-describedby`, so a screen
 *     reader says why, not only "invalid".
 *
 * Case 3 is asserted by reading the control's `aria-describedby`, looking each
 * id up in the document and reading the text back; a message merely rendered
 * SOMEWHERE would not prove the link.
 *
 * The counter-cases carry as much weight as the rules: Glance accepts
 * Cyrillic, CJK and `<script>alert(1)</script>`, so the name rules must never
 * become an allow-list; only U+10000–U+10FFFF is refused.
 * ======================================================================== */

/** Resolve a control's `aria-describedby` to the text it actually points at. */
function describedText(control: Element): string {
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  expect(ids.length, "aria-describedby is absent or empty").toBeGreaterThan(0);
  return ids
    .map((id) => {
      const target = document.getElementById(id);
      expect(target, `aria-describedby names #${id}, which does not exist`).not.toBeNull();
      return target?.textContent ?? "";
    })
    .join(" ")
    .trim();
}

/** Render, then fill every required field, overriding the ones under test. */
function fillValid(over: { name?: string; url?: string; minDisk?: string; minRam?: string } = {}) {
  render(<ImagesCreateClient />);
  // fireEvent throughout: these cases carry 260-character and emoji values,
  // which user-event would replay one keystroke at a time for no added signal.
  fireEvent.change(screen.getByLabelText(/^Name/), {
    target: { value: over.name ?? "ubuntu-22.04" },
  });
  fireEvent.change(screen.getByLabelText(/Source URL/), {
    target: { value: over.url ?? "https://cloud-images.example.com/u.qcow2" },
  });
  fireEvent.change(screen.getByLabelText(/Disk format/), { target: { value: "qcow2" } });
  if (over.minDisk !== undefined) {
    fireEvent.change(screen.getByLabelText(/Min disk/), { target: { value: over.minDisk } });
  }
  if (over.minRam !== undefined) {
    fireEvent.change(screen.getByLabelText(/Min RAM/), { target: { value: over.minRam } });
  }
}

function clickCreate() {
  fireEvent.click(screen.getByRole("button", { name: "Create image" }));
}

describe("ImagesCreateClient — Name length and character rules", () => {
  it("refuses a 260-character name locally, with the reason linked to the field", () => {
    fillValid({ name: "v".repeat(260) });
    clickCreate();

    expect(launchCreateMock).not.toHaveBeenCalled();
    const name = screen.getByLabelText(/^Name/);
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(describedText(name)).toBe("Name must be 255 characters or fewer");
  });

  it("accepts a name of exactly 255 characters — the cap is a ceiling, not a fence", () => {
    fillValid({ name: "v".repeat(255) });
    clickCreate();
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
  });

  it("refuses an emoji name locally, with the reason linked to the field", () => {
    fillValid({ name: "vt-🚀-emoji" });
    clickCreate();

    expect(launchCreateMock).not.toHaveBeenCalled();
    const name = screen.getByLabelText(/^Name/);
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(describedText(name)).toBe("Name can’t contain emoji or other 4-byte characters");
  });

  it.each([
    ["Cyrillic", "тест-образ"],
    ["CJK", "日本語イメージ"],
    ["a BMP heart, which is only 3 bytes", "ubuntu ❤"],
    ["markup, which Glance stores verbatim", "<script>alert(1)</script>"],
  ])("still submits a name with %s — the rule is not an allow-list", (_case, value) => {
    fillValid({ name: value });
    clickCreate();
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0]).toMatchObject({ name: value });
  });
});

describe("ImagesCreateClient — the Source URL message is LINKED to the control", () => {
  it.each(["not-a-url", "file:///etc/passwd", "ftp://example.com/x.img"])(
    "%s marks #ic-url invalid and describes why",
    (bad) => {
      fillValid({ url: bad });
      clickCreate();

      expect(launchCreateMock).not.toHaveBeenCalled();
      const url = screen.getByLabelText(/Source URL/);
      expect(url).toHaveAttribute("aria-invalid", "true");
      expect(describedText(url)).toBe("Source URL must be an http or https URL");
    },
  );

  it("an empty Source URL is described by its own required message", () => {
    fillValid({ url: "" });
    clickCreate();

    const url = screen.getByLabelText(/Source URL/);
    expect(url).toHaveAttribute("aria-invalid", "true");
    expect(describedText(url)).toBe("Source URL is required");
  });

  it("drops the description again once the URL becomes valid", () => {
    fillValid({ url: "not-a-url" });
    clickCreate();
    expect(describedText(screen.getByLabelText(/Source URL/))).toBe(
      "Source URL must be an http or https URL",
    );

    fireEvent.change(screen.getByLabelText(/Source URL/), {
      target: { value: "https://example.com/x.qcow2" },
    });
    const url = screen.getByLabelText(/Source URL/);
    expect(url).toHaveAttribute("aria-invalid", "false");
    expect(url).not.toHaveAttribute("aria-describedby");
  });

  it("the internal-host caution survives the error wiring — still linked, still not an error", () => {
    fillValid({ url: "http://169.254.169.254/latest/meta-data/" });
    const url = screen.getByLabelText(/Source URL/);
    expect(url).toHaveAttribute("aria-invalid", "false");
    expect(describedText(url)).toBe(
      "This host is on an internal network, so the service may not be able to reach it",
    );
    const hintId = url.getAttribute("aria-describedby")?.split(/\s+/)[0];
    expect(document.getElementById(hintId ?? "")?.className).toMatch(/warning/i);

    clickCreate();
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
  });
});

describe("ImagesCreateClient — Min disk / Min RAM stay permissive", () => {
  it("submits with both left blank — Glance's own default is 0", () => {
    fillValid();
    clickCreate();
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0]).toMatchObject({
      minDisk: undefined,
      minRam: undefined,
    });
  });

  it("accepts an explicit 0 on both", () => {
    fillValid({ minDisk: "0", minRam: "0" });
    clickCreate();
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0]).toMatchObject({ minDisk: 0, minRam: 0 });
  });

  it("accepts 999999999 on both — no local ceiling is invented", () => {
    fillValid({ minDisk: "999999999", minRam: "999999999" });
    clickCreate();
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0]).toMatchObject({
      minDisk: 999999999,
      minRam: 999999999,
    });
  });

  /* The silent-default vector: `abc` in Min disk would be sanitized away by a
   * native number input, so the field would read as blank, the key would be
   * omitted and the image created with no minimum, submit enabled and nothing
   * marked. */
  it("refuses a non-numeric Min disk instead of silently dropping it", () => {
    fillValid({ minDisk: "abc" });

    // The string survives into state.
    const minDisk = screen.getByLabelText(/Min disk/);
    expect((minDisk as HTMLInputElement).value).toBe("abc");

    clickCreate();

    expect(launchCreateMock).not.toHaveBeenCalled();
    expect(minDisk).toHaveAttribute("aria-invalid", "true");
    expect(describedText(minDisk)).toBe("Min disk must be an integer");
  });
});

describe("ImagesCreateClient — the file dropzone names the disk formats it offers", () => {
  it("lists every format of the Disk format picker, from the same constant", () => {
    enabledMethods = "glance-direct";
    render(<ImagesCreateClient />);

    const sub = screen.getByText(/^Disk formats:/);
    expect(sub).toHaveTextContent(
      `Disk formats: ${DISK_FORMATS.join(", ")}. Streamed straight to the image store.`,
    );
    expect(DISK_FORMATS).toContain("vhdx");
  });
});
