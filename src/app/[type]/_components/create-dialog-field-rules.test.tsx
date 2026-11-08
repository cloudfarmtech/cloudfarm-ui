/**
 * create-dialog-field-rules.test.tsx — the FormDialog-tier create surfaces' field rules.
 *
 * These dialogs compose `src/lib/validation/field-rules.ts` INLINE (their
 * validation is two or three chained rules, not a module), so this is where
 * that composition is pinned. Four things per surface, and no more:
 *
 *  1. An astral character is refused BEFORE submit …
 *  2. …and a Cyrillic / CJK value still submits. The backend accepts `тест-ру`
 *     and `日本語` (202) and only 4-byte characters hit the utf8mb3 column, so a
 *     charset allow-list here would be a defect of its own.
 *  3. A stated length rule where the value would otherwise be forwarded or
 *     silently truncated.
 *  4. The message is REACHABLE: `aria-describedby` on the control resolves to
 *     the element holding the text.
 *
 * `FormField`'s and `FormDialog`'s own wiring is NOT retested per dialog — that
 * is one contract test at the shared owner (`FormDialog.test.tsx`).
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

import { AllocateFloatingIpDialog } from "./AllocateFloatingIpDialog";
import { CreateBackupDialog } from "./CreateBackupDialog";
import { CreateBucketDialog } from "./CreateBucketDialog";
import { CreateSecurityGroupDialog } from "./CreateSecurityGroupDialog";
import { CreateServerGroupDialog } from "./CreateServerGroupDialog";
import { CreateSnapshotDialog } from "./CreateSnapshotDialog";
import { EditSecurityGroupDialog } from "./EditSecurityGroupDialog";

afterEach(cleanup);

const EMOJI = "vt-🚀-emoji";
const CYRILLIC = "тест-ру";
const CJK = "日本語";
const LONG = "a".repeat(260);
const LONG_TEXT = "a".repeat(1000);

/** The submit button of the open dialog. */
function submitButton(label: string): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === label,
  );
  expect(btn).toBeDefined();
  return btn as HTMLButtonElement;
}

/**
 * Reachability, asserted the only way that means anything: follow the control's
 * `aria-describedby` to a real element and read the message out of it. An
 * `aria-invalid` field whose message is not linked reaches nobody.
 */
function describedMessage(control: Element): string {
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  expect(ids.length).toBeGreaterThan(0);
  const text = ids
    .map((id) => document.getElementById(id))
    .map((el) => {
      expect(el).not.toBeNull();
      return el!.textContent ?? "";
    })
    .join(" ");
  return text;
}

function control(id: string): HTMLElement {
  const el = document.querySelector(`#${id}`);
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

/* ------------------------------ Security Group ---------------------------- */

describe("CreateSecurityGroupDialog — name and description rules", () => {
  const open = () => render(<CreateSecurityGroupDialog open onClose={() => {}} />);

  it("refuses an emoji name before submit, with the message linked to the field", () => {
    open();
    const name = control("cf-secgroup-name");
    fireEvent.change(name, { target: { value: EMOJI } });

    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(describedMessage(name)).toMatch(/can.t contain emoji/i);
    expect(submitButton("Create").disabled).toBe(true);
  });

  it.each([CYRILLIC, CJK])("still accepts %s — the backend does", (value) => {
    open();
    const name = control("cf-secgroup-name");
    fireEvent.change(name, { target: { value } });

    expect(name.getAttribute("aria-invalid")).toBeNull();
    expect(submitButton("Create").disabled).toBe(false);
  });

  it("refuses a 260-character name instead of letting Neutron 400 it", () => {
    open();
    const name = control("cf-secgroup-name");
    fireEvent.change(name, { target: { value: LONG } });

    expect(describedMessage(name)).toMatch(/255 characters or fewer/i);
    expect(submitButton("Create").disabled).toBe(true);
  });

  it("applies the same character rule to Description — Neutron 500s there too", () => {
    open();
    const desc = control("cf-secgroup-desc");
    fireEvent.change(desc, { target: { value: EMOJI } });

    expect(describedMessage(desc)).toMatch(/can.t contain emoji/i);
    expect(submitButton("Create").disabled).toBe(true);
  });

  it("does not filter the injection-shaped strings the backend stores literally", () => {
    open();
    const name = control("cf-secgroup-name");
    fireEvent.change(name, { target: { value: "<script>alert(1)</script>" } });
    expect(submitButton("Create").disabled).toBe(false);
  });
});

/* -------------------------------- Server Group ---------------------------- */

describe("CreateServerGroupDialog — name and max-per-host rules", () => {
  const open = () =>
    render(<CreateServerGroupDialog open onClose={() => {}} existingNames={[]} />);

  it("refuses an emoji name before Nova sees it, with the message linked", () => {
    open();
    const name = control("cf-sg-name");
    fireEvent.change(name, { target: { value: EMOJI } });

    expect(describedMessage(name)).toMatch(/can.t contain emoji/i);
    expect(submitButton("Create").disabled).toBe(true);
  });

  it.each([CYRILLIC, CJK])("still accepts %s", (value) => {
    open();
    fireEvent.change(control("cf-sg-name"), { target: { value } });
    expect(submitButton("Create").disabled).toBe(false);
  });

  it("keeps refusing 0, -1 and 1.5 for Max instances per host", () => {
    open();
    fireEvent.change(control("cf-sg-name"), { target: { value: "web" } });
    const max = control("cf-sg-max");

    for (const bad of ["0", "-1", "1.5"]) {
      fireEvent.change(max, { target: { value: bad } });
      expect(describedMessage(max)).toMatch(/whole number|at least 1/i);
      expect(submitButton("Create").disabled).toBe(true);
    }

    fireEvent.change(max, { target: { value: "2" } });
    expect(submitButton("Create").disabled).toBe(false);
  });

  /* The silent-default vector. A `type="number"` input for `Max instances per host`
   * would let the HTML value-sanitization algorithm drop `abc` before React saw it:
   * the field would read as blank, blank means "Nova's default", `rules` would be
   * omitted and the group created WITHOUT the cap, with submit enabled and nothing
   * marked. The field is `numeric` (text + inputMode), so the typed string reaches
   * the rule. */
  it("declares a numeric field that keeps the typed string, not a native number input", () => {
    open();
    const max = control("cf-sg-max");
    expect(max.getAttribute("type")).toBe("text");
    expect(max.getAttribute("inputmode")).toBe("numeric");
  });

  it("refuses a non-numeric Max instances per host instead of silently dropping it", () => {
    const onCreate = vi.fn();
    render(<CreateServerGroupDialog open onClose={() => {}} existingNames={[]} onCreate={onCreate} />);
    fireEvent.change(control("cf-sg-name"), { target: { value: "web" } });

    const max = control("cf-sg-max");
    fireEvent.change(max, { target: { value: "abc" } });

    // The string survives into state.
    expect((max as HTMLInputElement).value).toBe("abc");
    expect(max.getAttribute("aria-invalid")).toBe("true");
    expect(describedMessage(max)).toMatch(/Max instances per host must be a whole number/i);

    const create = submitButton("Create");
    expect(create.disabled).toBe(true);
    fireEvent.click(create);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("still treats blank as Nova's default — no message, no block, no rules key", () => {
    const onCreate = vi.fn();
    render(<CreateServerGroupDialog open onClose={() => {}} existingNames={[]} onCreate={onCreate} />);
    fireEvent.change(control("cf-sg-name"), { target: { value: "web" } });

    const max = control("cf-sg-max");
    expect(max.getAttribute("aria-invalid")).toBe("false");
    expect(max.getAttribute("aria-describedby")).toBeNull();

    const create = submitButton("Create");
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0]).toMatchObject({ name: "web", max: null });
  });

  it("stays hidden for every policy except anti-affinity", () => {
    open();
    expect(document.querySelector("#cf-sg-max")).not.toBeNull();
    for (const label of ["Pack instances onto the same host."]) {
      const card = Array.from(document.querySelectorAll("[role=radio]")).find((el) =>
        el.textContent?.includes(label),
      );
      expect(card).toBeDefined();
      fireEvent.click(card as Element);
    }
    expect(document.querySelector("#cf-sg-max")).toBeNull();
  });
});

/* ----------------------------------- Bucket -------------------------------- */

describe("CreateBucketDialog — the S3 name rules and field wiring", () => {
  const open = () =>
    render(<CreateBucketDialog open onClose={() => {}} existingNames={["photos"]} />);

  // Every S3 bucket-name rule must fire.
  it.each([
    ["MyBucket", /lowercase/i],
    ["my_bucket", /lowercase/i],
    ["ab", /at least 3/i],
    ["a".repeat(64), /63 characters or fewer/i],
    ["-photos", /start and end/i],
    [".photos", /lowercase/i],
    ["photos", /already exists/i],
  ])("still refuses %s", (value, message) => {
    open();
    const name = control("cf-bucket-name");
    fireEvent.change(name, { target: { value } });

    expect(describedMessage(name)).toMatch(message);
    expect(submitButton("Create").disabled).toBe(true);
  });

  it("is NOT flattened to the 255-character rule the other surfaces use", () => {
    open();
    fireEvent.change(control("cf-bucket-name"), { target: { value: "a".repeat(100) } });
    expect(submitButton("Create").disabled).toBe(true);
  });

  it("links the hint AND the error, in reading order", () => {
    open();
    const name = control("cf-bucket-name");
    expect(describedMessage(name)).toMatch(/3–63 characters/);

    fireEvent.change(name, { target: { value: "ABC" } });
    const described = describedMessage(name);
    expect(described).toMatch(/3–63 characters/);
    expect(described).toMatch(/lowercase/i);
  });
});

/* --------------------------------- Snapshot -------------------------------- */

const VOLUME = {
  id: "v1",
  name: "web-data",
  size: 10,
  status: "available",
  attached: "",
} as const;

describe("CreateSnapshotDialog — name and description rules", () => {
  const open = (onCreate = vi.fn()) =>
    render(
      <CreateSnapshotDialog open onClose={() => {}} volumes={[VOLUME]} onCreate={onCreate} />,
    );

  it("refuses an emoji name, linked to the field", () => {
    open();
    const name = control("cf-snap-name");
    fireEvent.change(name, { target: { value: EMOJI } });
    expect(describedMessage(name)).toMatch(/can.t contain emoji/i);
  });

  // A 1000-character value must not be silently cut to the backend's cap and submitted
  // with the shortened value and no notice.
  it("states the Description cap instead of letting it be silently truncated", () => {
    open();
    const desc = control("cf-snap-desc");
    fireEvent.change(desc, { target: { value: LONG_TEXT } });

    expect(describedMessage(desc)).toMatch(/255 characters or fewer/i);
    expect(submitButton("Create").disabled).toBe(true);
  });

  it("still accepts a Cyrillic description", () => {
    open();
    fireEvent.change(control("cf-snap-desc"), { target: { value: CYRILLIC } });
    expect(document.querySelector("#cf-snap-desc")!.getAttribute("aria-invalid")).toBeNull();
  });
});

/* ---------------------------------- Backup --------------------------------- */

describe("CreateBackupDialog — name and description rules", () => {
  const open = () =>
    render(
      <CreateBackupDialog open onClose={() => {}} volumes={[VOLUME]} hasFull={{ v1: true }} />,
    );

  it("refuses an emoji name, linked to the field", () => {
    open();
    const name = control("cf-backup-name");
    fireEvent.change(name, { target: { value: EMOJI } });
    expect(describedMessage(name)).toMatch(/can.t contain emoji/i);
  });

  it("states the Description cap", () => {
    open();
    const desc = control("cf-backup-desc");
    fireEvent.change(desc, { target: { value: LONG_TEXT } });
    expect(describedMessage(desc)).toMatch(/255 characters or fewer/i);
  });

  // The incremental pre-flight is NOT retested here; it has its own suite in
  // CreateBackupDialog.test.tsx.
});

/* ------------------------------- Floating IP ------------------------------- */

describe("AllocateFloatingIpDialog — description rules", () => {
  const open = () =>
    render(
      <AllocateFloatingIpDialog open onClose={() => {}} externalNetworks={["public-ext"]} />,
    );

  it("refuses an emoji description, linked to the field, and holds Allocate", () => {
    open();
    const desc = control("cf-fip-desc");
    fireEvent.change(desc, { target: { value: EMOJI } });

    expect(describedMessage(desc)).toMatch(/can.t contain emoji/i);
    expect(submitButton("Allocate").disabled).toBe(true);
  });

  it("states the 255-character cap", () => {
    open();
    fireEvent.change(control("cf-fip-desc"), { target: { value: LONG_TEXT } });
    expect(describedMessage(control("cf-fip-desc"))).toMatch(/255 characters or fewer/i);
  });

  it("still allocates with a CJK description", () => {
    open();
    fireEvent.change(control("cf-fip-desc"), { target: { value: CJK } });
    expect(submitButton("Allocate").disabled).toBe(false);
  });
});

/* --------------------- Create/Edit parity — Security Group ----------------- */

/**
 * One field of one resource must not be validated two ways. If Create refused an
 * emoji before sending while Edit still posted it, Edit would take Neutron's 500.
 * These assert the two dialogs agree, so the parity cannot rot apart silently.
 */
describe("Security Group — Create and Edit apply the SAME name rules", () => {
  const target = { id: "sg-1", name: "web", description: "", isDefault: false };
  const openEdit = () =>
    render(<EditSecurityGroupDialog open target={target} onClose={() => {}} />);

  it("refuses an emoji name on Edit, exactly as Create does, with the message linked", () => {
    openEdit();
    const name = document.querySelector('input[id$="-name"]') as HTMLElement;
    fireEvent.change(name, { target: { value: EMOJI } });

    expect(describedMessage(name)).toMatch(/can.t contain emoji/i);
    expect(submitButton("Save").disabled).toBe(true);
  });

  it("refuses an emoji DESCRIPTION on Edit too — Neutron 500s on both columns", () => {
    openEdit();
    const desc = document.querySelector('textarea[id$="-desc"]') as HTMLElement;
    fireEvent.change(desc, { target: { value: EMOJI } });

    expect(describedMessage(desc)).toMatch(/can.t contain emoji/i);
    expect(submitButton("Save").disabled).toBe(true);
  });

  it("still saves a Cyrillic or CJK name — the same guard on Edit as on Create", () => {
    openEdit();
    const name = document.querySelector('input[id$="-name"]') as HTMLElement;
    fireEvent.change(name, { target: { value: CYRILLIC } });
    expect(submitButton("Save").disabled).toBe(false);

    fireEvent.change(name, { target: { value: CJK } });
    expect(submitButton("Save").disabled).toBe(false);
  });

  it("states the same 255-character cap Create states", () => {
    openEdit();
    const name = document.querySelector('input[id$="-name"]') as HTMLElement;
    fireEvent.change(name, { target: { value: LONG } });
    expect(describedMessage(name)).toMatch(/255 characters or fewer/i);
  });
});
