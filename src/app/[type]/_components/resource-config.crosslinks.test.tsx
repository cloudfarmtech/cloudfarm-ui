import { readFileSync } from "node:fs";

import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { buildVmColumns, type VmRow } from "./resource-config";
import styles from "./cross-link-cells.module.css";
import type { FlavorRow } from "./flavor-config";

/**
 * The three Instances columns that answer "what was this built from" — Flavor,
 * Image and Key Pair — are reachable from the list.
 * Image has a real detail route and links to it. Flavor and Key Pair have no
 * route anywhere in the product, so they open the shared View dialog and are
 * therefore BUTTONS — and both stay plain text when the resource no longer
 * exists, rather than becoming an affordance that would open an empty dialog.
 */

const ROW: VmRow = {
  id: "srv-1",
  name: "web-01",
  image_name: "Ubuntu 24.04 LTS",
  image_id: "img-1",
  az: "fra1-a",
  flavor: "m1.large",
  status: "running",
  rawStatus: "ACTIVE",
  taskState: null,
  fixedIps: ["10.0.0.1"],
  floatingIps: [],
  locked: false,
  createdAt: new Date(0).toISOString(),
  keypair: "ops@example.test",
};

const FLAVOR = { id: "fl-1", name: "m1.large" } as unknown as FlavorRow;

function cellOf(key: string, row: VmRow, links = {}) {
  const col = buildVmColumns(links).find((c) => c.key === key)!;
  return render(<>{col.cell!(row)}</>);
}

describe("Instances — Image column", () => {
  it("links to the image's detail page, named after the image", () => {
    const { getByRole } = cellOf("image", ROW);
    expect(getByRole("link", { name: "Ubuntu 24.04 LTS" })).toHaveAttribute(
      "href",
      "/images/img-1",
    );
  });

  it("names a deleted image by its SHORT id rather than leaving the link blank", () => {
    const id = "f1e2d3c4-1a2b-4c3d-8e4f-0a1b2c3d4e51";
    const { getByRole } = cellOf("image", { ...ROW, image_id: id, image_name: null });
    expect(getByRole("link", { name: "f1e2d3c4" })).toHaveAttribute("href", `/images/${id}`);
  });

  it("keeps plain 'Boot volume' text for a volume-backed instance — Nova records no image ref", () => {
    const { container, queryByRole } = cellOf("image", {
      ...ROW,
      image_id: null,
      image_name: null,
    });
    expect(container.textContent).toBe("Boot volume");
    expect(queryByRole("link")).toBeNull();
  });
});

describe("Instances — Flavor column", () => {
  it("opens the shared View dialog on the resolved flavor", async () => {
    const openFlavor = vi.fn();
    const { getByRole } = cellOf("flavor", ROW, {
      flavorFor: (n?: string | null) => (n === "m1.large" ? FLAVOR : null),
      openFlavor,
    });
    await userEvent.click(getByRole("button", { name: "m1.large" }));
    expect(openFlavor).toHaveBeenCalledWith(FLAVOR);
  });

  it("stays plain text for a flavor deleted out from under a running instance", () => {
    const { queryByRole, container } = cellOf("flavor", ROW, {
      flavorFor: () => null,
      openFlavor: vi.fn(),
    });
    expect(queryByRole("button")).toBeNull();
    expect(container.textContent).toBe("m1.large");
  });
});

describe("Instances — Key Pair column", () => {
  it("opens the shared View dialog on a key pair the project still holds", async () => {
    const openKeyPair = vi.fn();
    const { getByRole } = cellOf("keypair", ROW, {
      hasKeyPair: (n?: string | null) => n === "ops@example.test",
      openKeyPair,
    });
    await userEvent.click(getByRole("button", { name: "ops@example.test" }));
    expect(openKeyPair).toHaveBeenCalledWith("ops@example.test");
  });

  it("stays plain text for a deleted key pair, and an em-dash for none at all", () => {
    const gone = cellOf("keypair", ROW, { hasKeyPair: () => false, openKeyPair: vi.fn() });
    expect(gone.queryByRole("button")).toBeNull();
    expect(gone.container.textContent).toBe("ops@example.test");

    const none = cellOf("keypair", { ...ROW, keypair: null });
    expect(none.container.textContent).toBe("—");
  });
});

/**
 * The mono weight rule (guarded cross-screen by
 * `e2e/table-mono-weight.spec.ts`): a monospace VALUE inside a data-table cell
 * is --fw-regular; --fw-link belongs to the row IDENTITY link. A flavor and a
 * key pair are values, and a BUTTON does not inherit the cell's weight the way
 * an anchor does, so the module has to state it.
 *
 * The e2e spec measures this on a rendered screen, but its fixtures serve an
 * EMPTY flavor catalogue, so the linked branch never renders there. These two
 * assertions are what holds the rule for it: the cell wears the list tier's own class (never
 * the detail sub-table's 13px `.monoLink`, which would make a linked flavor a size smaller than
 * an unlinked one in the same column), and that class declares the weight.
 */
describe("the list-tier mono dialog link", () => {
  it("wears the shared link treatment and the list tier's own mono class", () => {
    const { getByRole } = cellOf("flavor", ROW, {
      flavorFor: () => FLAVOR,
      openFlavor: vi.fn(),
    });
    const cls = getByRole("button", { name: "m1.large" }).className;
    expect(cls).toContain("cf-resource-link");
    // The module's own local, whatever the bundler hashes it to. NOT
    // SubResourceTable's `monoLink`, the detail tier's 13px mono.
    expect(cls).toContain(styles.monoLinkButton);
    expect(cls).not.toMatch(/monoLink\b/);
  });

  it("declares --fw-regular and the list cell's mono size, not the sub-table's 13px", () => {
    const css = readFileSync(
      "src/app/[type]/_components/cross-link-cells.module.css",
      "utf8",
    );
    expect(css).toMatch(/font-weight:\s*var\(--fw-regular\)/);
    expect(css).toMatch(/font-size:\s*var\(--fs-sm\)/);
    expect(css).toMatch(/font-family:\s*var\(--font-mono\)/);
  });
});
