/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  pageInfo,
  cursorForPage,
  PAGE_RESET_CURSOR,
  FREE_FIELDS,
  rowField,
  applyFilterTokens,
  deriveFilterFields,
  fieldAccessor,
  freeFieldKeys,
  resultTone,
  bulkOpSummary,
  orderRows,
} from "./list-logic";
import type { VmRow } from "../resource-config";
import type { FilterToken } from "@/components/ui/filter-bar";
import type { SortState } from "@/components/ui/data-table";
import type { FilterFieldConfig, ListColumnOf } from "./list-config";

/**
 * Resource-list pure logic: pagination math, filter semantics and result tone.
 * Expected values are stated from the documented contract, not derived from the
 * implementation under test.
 */

/* ----------------------------- fixtures ----------------------------------- */

function makeRow(p: Partial<VmRow> & { id: string; name: string }): VmRow {
  return {
    image_name: null,
    az: null,
    flavor: "",
    status: "active",
    taskState: null,
    fixedIps: [],
    floatingIps: [],
    locked: false,
    createdAt: "2026-01-01T00:00:00Z",
    ...p,
  } as VmRow;
}

function tok(field: string, value: string): FilterToken {
  return { field, value, fieldLabel: field };
}

/* ----------------------------- pagination --------------------------------- */

describe("pageInfo", () => {
  it("total=0 → start 0, end 0, pageCount 1", () => {
    // start = total===0?0:cursor+1; end = min(cursor+pageSize,total);
    // pageCount = max(1, ceil(0/10)) = 1
    const info = pageInfo(0, 10, 0);
    expect(info).toEqual({
      safeCursor: 0,
      start: 0,
      end: 0,
      pageNum: 1,
      pageCount: 1,
    });
  });

  it("first full page of a multi-page set", () => {
    // 25 rows, page size 10, cursor 0 → showing 1–10 of 25, page 1 of 3
    const info = pageInfo(25, 10, 0);
    expect(info).toEqual({
      safeCursor: 0,
      start: 1,
      end: 10,
      pageNum: 1,
      pageCount: 3,
    });
  });

  it("last partial page: end clamps to total", () => {
    // 25 rows, page size 10, cursor 20 → showing 21–25 of 25, page 3 of 3
    const info = pageInfo(25, 10, 20);
    expect(info).toEqual({
      safeCursor: 20,
      start: 21,
      end: 25,
      pageNum: 3,
      pageCount: 3,
    });
  });

  it("cursor beyond a shrunken total clamps back to 0", () => {
    // if (cursor >= total) cursor = 0 — e.g. after a filter/delete shrinks the
    // set below the saved cursor. total 4, cursor 20 → page 1.
    const info = pageInfo(4, 10, 20);
    expect(info).toEqual({
      safeCursor: 0,
      start: 1,
      end: 4,
      pageNum: 1,
      pageCount: 1,
    });
  });

  it("cursor exactly at total clamps to 0 (>= boundary)", () => {
    const info = pageInfo(10, 10, 10);
    expect(info.safeCursor).toBe(0);
    expect(info.start).toBe(1);
    expect(info.end).toBe(10);
    expect(info.pageNum).toBe(1);
  });

  it("exact multiple of pageSize yields no trailing empty page", () => {
    // 20 rows / 10 = exactly 2 pages, not 3.
    expect(pageInfo(20, 10, 0).pageCount).toBe(2);
  });

  it("single row → '1–1 of 1', one page", () => {
    expect(pageInfo(1, 10, 0)).toEqual({
      safeCursor: 0,
      start: 1,
      end: 1,
      pageNum: 1,
      pageCount: 1,
    });
  });
});

describe("cursorForPage", () => {
  it("maps a valid page to its zero-based offset", () => {
    // (clamp(p,1,pageCount)-1) * pageSize
    expect(cursorForPage(3, 3, 10)).toBe(20);
    expect(cursorForPage(1, 3, 10)).toBe(0);
    expect(cursorForPage(2, 3, 10)).toBe(10);
  });

  it("clamps a page below 1 up to page 1 (cursor 0)", () => {
    expect(cursorForPage(0, 3, 10)).toBe(0);
    expect(cursorForPage(-5, 3, 10)).toBe(0);
  });

  it("clamps a page above pageCount down to the last page", () => {
    // page 99 of 3 → last page offset = (3-1)*10 = 20
    expect(cursorForPage(99, 3, 10)).toBe(20);
  });
});

describe("PAGE_RESET_CURSOR", () => {
  it("a page-size change resets to the first page (cursor 0)", () => {
    // a page-size change sets { pageSize, cursor: 0 }
    expect(PAGE_RESET_CURSOR).toBe(0);
  });
});

/* ------------------------------ filtering --------------------------------- */

describe("FREE_FIELDS / rowField", () => {
  it("free fields are exactly name, id, ip", () => {
    expect(FREE_FIELDS.has("name")).toBe(true);
    expect(FREE_FIELDS.has("id")).toBe(true);
    expect(FREE_FIELDS.has("ip")).toBe(true);
    expect(FREE_FIELDS.has("status")).toBe(false);
    expect(FREE_FIELDS.has("flavor")).toBe(false);
  });

  it("ip accessor joins floating + fixed IPs", () => {
    const r = makeRow({
      id: "i1",
      name: "n",
      floatingIps: ["10.0.0.5"],
      fixedIps: ["192.168.1.2"],
    });
    expect(rowField(r, "ip")).toBe("10.0.0.5 192.168.1.2");
  });

  it("image accessor falls back to 'Boot volume' when image_name is null", () => {
    expect(rowField(makeRow({ id: "i", name: "n", image_name: null }), "image")).toBe(
      "Boot volume",
    );
    expect(
      rowField(makeRow({ id: "i", name: "n", image_name: "ubuntu-22" }), "image"),
    ).toBe("ubuntu-22");
  });

  it("az accessor falls back to em-dash when null", () => {
    expect(rowField(makeRow({ id: "i", name: "n", az: null }), "az")).toBe("—");
    expect(rowField(makeRow({ id: "i", name: "n", az: "nova" }), "az")).toBe("nova");
  });

  it("unknown key returns empty string", () => {
    expect(rowField(makeRow({ id: "i", name: "n" }), "nope")).toBe("");
  });
});

describe("applyFilterTokens", () => {
  const rows: VmRow[] = [
    makeRow({
      id: "aaa-1",
      name: "web-prod",
      status: "running",
      flavor: "m1.small",
      floatingIps: ["10.0.0.1"],
    }),
    makeRow({
      id: "bbb-2",
      name: "web-stage",
      status: "off",
      flavor: "m1.large",
      floatingIps: ["10.0.0.2"],
    }),
    makeRow({
      id: "ccc-3",
      name: "db-prod",
      status: "running",
      flavor: "m1.large",
      fixedIps: ["192.168.1.9"],
    }),
  ];

  it("no tokens passes all rows through unchanged", () => {
    const out = applyFilterTokens(rows, []);
    expect(out).toBe(rows); // returns the same reference
    expect(out).toHaveLength(3);
  });

  it("free-text matches a case-insensitive substring on name", () => {
    // free → hay.toLowerCase().indexOf(value.toLowerCase()) >= 0
    const out = applyFilterTokens(rows, [tok("name", "WEB")]);
    expect(out.map((r) => r.id)).toEqual(["aaa-1", "bbb-2"]);
  });

  it("free-text matches a substring on id", () => {
    const out = applyFilterTokens(rows, [tok("id", "bbb")]);
    expect(out.map((r) => r.name)).toEqual(["web-stage"]);
  });

  it("free-text matches a substring on ip (floating or fixed)", () => {
    expect(applyFilterTokens(rows, [tok("ip", "10.0.0.2")]).map((r) => r.id)).toEqual(
      ["bbb-2"],
    );
    expect(applyFilterTokens(rows, [tok("ip", "192.168")]).map((r) => r.id)).toEqual(
      ["ccc-3"],
    );
  });

  it("OR within a field: two name tokens widen the match", () => {
    const out = applyFilterTokens(rows, [tok("name", "db"), tok("name", "stage")]);
    expect(out.map((r) => r.id)).toEqual(["bbb-2", "ccc-3"]);
  });

  it("AND across fields: status AND flavor must both hold", () => {
    // status=running (rows 1,3) AND flavor=m1.large (rows 2,3) → only row 3
    const out = applyFilterTokens(rows, [tok("status", "running"), tok("flavor", "m1.large")]);
    expect(out.map((r) => r.id)).toEqual(["ccc-3"]);
  });

  it("option fields match by strict equality, not substring", () => {
    // 'runnin' is a substring of 'running' but option fields are strict
    expect(applyFilterTokens(rows, [tok("status", "runnin")])).toHaveLength(0);
    expect(applyFilterTokens(rows, [tok("status", "running")])).toHaveLength(2);
  });

  it("option flavor: exact value selects matching rows", () => {
    expect(
      applyFilterTokens(rows, [tok("flavor", "m1.large")]).map((r) => r.id),
    ).toEqual(["bbb-2", "ccc-3"]);
  });

  it("returns an empty set when nothing matches", () => {
    expect(applyFilterTokens(rows, [tok("name", "no-such-host")])).toEqual([]);
  });

  it("respects a custom freeFields set (getValue is the 3rd positional arg, freeFields the 4th)", () => {
    // Treat 'status' as free-text → substring 'of' now matches row 2.
    const out = applyFilterTokens(
      rows,
      [tok("status", "of")],
      rowField,
      new Set(["status"]),
    );
    expect(out.map((r) => r.id)).toEqual(["bbb-2"]);
  });

  it("2-arg call (no accessor/freeFields) defaults to VmRow's rowField + FREE_FIELDS", () => {
    // Same assertion as "AND across fields" above, but pinning that omitting
    // both trailing args still resolves to the VmRow defaults.
    const out = applyFilterTokens(rows, [
      tok("status", "running"),
      tok("flavor", "m1.large"),
    ]);
    expect(out.map((r) => r.id)).toEqual(["ccc-3"]);
  });
});

/* ----------------------------- generic filter surface --------------------- */

describe("applyFilterTokens — generic over a non-VmRow Row", () => {
  interface WidgetRow {
    id: string;
    label: string;
    color: string;
  }

  const widgets: WidgetRow[] = [
    { id: "w1", label: "Left Bracket", color: "red" },
    { id: "w2", label: "Right Bracket", color: "blue" },
    { id: "w3", label: "Center Post", color: "red" },
  ];

  function widgetValue(r: WidgetRow, key: string): string {
    switch (key) {
      case "label":
        return r.label;
      case "color":
        return r.color;
      default:
        return "";
    }
  }

  it("free-text substring match via a custom accessor", () => {
    const out = applyFilterTokens(
      widgets,
      [tok("label", "bracket")],
      widgetValue,
      new Set(["label"]),
    );
    expect(out.map((r) => r.id)).toEqual(["w1", "w2"]);
  });

  it("strict-equality option match when the key is absent from freeFields", () => {
    const out = applyFilterTokens(
      widgets,
      [tok("color", "red")],
      widgetValue,
      new Set(["label"]),
    );
    expect(out.map((r) => r.id)).toEqual(["w1", "w3"]);
  });

  it("AND across fields with the custom accessor", () => {
    const out = applyFilterTokens(
      widgets,
      [tok("label", "post"), tok("color", "red")],
      widgetValue,
      new Set(["label"]),
    );
    expect(out.map((r) => r.id)).toEqual(["w3"]);
  });
});

describe("fieldAccessor", () => {
  interface WidgetRow {
    id: string;
    label: string;
    color: string;
  }

  const fields: FilterFieldConfig<WidgetRow>[] = [
    { key: "label", label: "Label", freeText: true, getValue: (r) => r.label },
    { key: "color", label: "Color", getValue: (r) => r.color },
    { key: "noAccessor", label: "No accessor" },
  ];

  const w: WidgetRow = { id: "w1", label: "Left Bracket", color: "red" };

  it("dispatches to the matching field's getValue", () => {
    const accessor = fieldAccessor(fields);
    expect(accessor(w, "label")).toBe("Left Bracket");
    expect(accessor(w, "color")).toBe("red");
  });

  it("returns '' for a key with no matching field", () => {
    expect(fieldAccessor(fields)(w, "nope")).toBe("");
  });

  it("returns '' for a field with no getValue", () => {
    expect(fieldAccessor(fields)(w, "noAccessor")).toBe("");
  });

  it("composes with applyFilterTokens end to end", () => {
    const rows: WidgetRow[] = [
      w,
      { id: "w2", label: "Right Bracket", color: "blue" },
    ];
    const out = applyFilterTokens(
      rows,
      [tok("color", "red")],
      fieldAccessor(fields),
      freeFieldKeys(fields),
    );
    expect(out.map((r) => r.id)).toEqual(["w1"]);
  });
});

describe("fixed-options field getValue contract", () => {
  // list-config.ts documents that getValue is REQUIRED for any field that can be
  // selected as a filter, including a fixed `options` field — fieldAccessor
  // falls back to "" without it, so a working-looking pick-list silently matches
  // zero rows.
  interface WidgetRow {
    id: string;
    status: string;
  }

  const rows: WidgetRow[] = [
    { id: "w1", status: "active" },
    { id: "w2", status: "error" },
  ];

  const fixedOptions = [
    { value: "active", label: "Active" },
    { value: "error", label: "Error" },
  ];

  it("WITH getValue: a fixed-options field flows through fieldAccessor + applyFilterTokens and actually matches a row", () => {
    const fields: FilterFieldConfig<WidgetRow>[] = [
      { key: "status", label: "Status", options: fixedOptions, getValue: (r) => r.status },
    ];
    const out = applyFilterTokens(
      rows,
      [tok("status", "active")],
      fieldAccessor(fields),
      freeFieldKeys(fields),
    );
    expect(out.map((r) => r.id)).toEqual(["w1"]);
  });

  it("WITHOUT getValue: the same fixed-options field silently matches ZERO rows (fieldAccessor falls back to '')", () => {
    const fields: FilterFieldConfig<WidgetRow>[] = [
      { key: "status", label: "Status", options: fixedOptions },
    ];
    const out = applyFilterTokens(
      rows,
      [tok("status", "active")],
      fieldAccessor(fields),
      freeFieldKeys(fields),
    );
    expect(out).toEqual([]);
  });
});

describe("freeFieldKeys", () => {
  it("collects exactly the freeText: true field keys", () => {
    const fields: FilterFieldConfig[] = [
      { key: "name", label: "Name", freeText: true },
      { key: "id", label: "ID", freeText: true },
      { key: "status", label: "Status" },
    ];
    const keys = freeFieldKeys(fields);
    expect(keys.has("name")).toBe(true);
    expect(keys.has("id")).toBe(true);
    expect(keys.has("status")).toBe(false);
  });

  it("empty input yields an empty set", () => {
    expect(freeFieldKeys([]).size).toBe(0);
  });

  it("servers' vmFilterFields shape reproduces the FREE_FIELDS constant", () => {
    // Mirrors resource-config.tsx's vmFilterFields free/option split exactly.
    const fields: FilterFieldConfig[] = [
      { key: "name", label: "Name", freeText: true },
      { key: "id", label: "ID", freeText: true },
      { key: "ip", label: "IP address", freeText: true },
      { key: "image", label: "Image" },
      { key: "az", label: "Availability zone" },
      { key: "flavor", label: "Flavor" },
      { key: "status", label: "Status" },
    ];
    expect(freeFieldKeys(fields)).toEqual(FREE_FIELDS);
  });
});

describe("deriveFilterFields", () => {
  interface WidgetRow {
    id: string;
    color: string;
  }

  const rows: WidgetRow[] = [
    { id: "w1", color: "red" },
    { id: "w2", color: "blue" },
    { id: "w3", color: "red" },
  ];

  it("freeText field → no options, freeText: true passed through", () => {
    const fields: FilterFieldConfig<WidgetRow>[] = [
      { key: "id", label: "ID", freeText: true, getValue: (r) => r.id },
    ];
    expect(deriveFilterFields(fields, rows)).toEqual([
      { key: "id", label: "ID", freeText: true },
    ]);
  });

  it("fixed options field wins over deriving from rows — rows are not scanned", () => {
    const fixed = [{ value: "custom", label: "Custom label" }];
    const fields: FilterFieldConfig<WidgetRow>[] = [
      { key: "color", label: "Color", options: fixed, getValue: (r) => r.color },
    ];
    expect(deriveFilterFields(fields, rows)).toEqual([
      { key: "color", label: "Color", options: fixed },
    ]);
  });

  it("no freeText/options → derives sorted distinct values via getValue, identity labels", () => {
    const fields: FilterFieldConfig<WidgetRow>[] = [
      { key: "color", label: "Color", getValue: (r) => r.color },
    ];
    expect(deriveFilterFields(fields, rows)).toEqual([
      {
        key: "color",
        label: "Color",
        options: [
          { value: "blue", label: "blue" },
          { value: "red", label: "red" },
        ],
      },
    ]);
  });

  it("formatOption relabels derived values without changing their value", () => {
    const fields: FilterFieldConfig<WidgetRow>[] = [
      {
        key: "color",
        label: "Color",
        getValue: (r) => r.color,
        formatOption: (v) => v.toUpperCase(),
      },
    ];
    expect(deriveFilterFields(fields, rows)).toEqual([
      {
        key: "color",
        label: "Color",
        options: [
          { value: "blue", label: "BLUE" },
          { value: "red", label: "RED" },
        ],
      },
    ]);
  });

  it("a field with no getValue and no options/freeText derives NO options (not a fake blank pick)", () => {
    // Every row's accessor falls back to "" (getValue absent), and blank derived
    // values are never offered as a pick. The field is still non-functional (a
    // filterable column with no `getValue` is always broken), but an empty list
    // can never be silently mistaken for "one selectable value that matches
    // nothing" the way `{value:"",label:""}` could.
    const fields: FilterFieldConfig<WidgetRow>[] = [
      { key: "color", label: "Color" },
    ];
    expect(deriveFilterFields(fields, rows)).toEqual([
      { key: "color", label: "Color", options: [] },
    ]);
  });

  it("blank getValue results (real accessor, absent on some rows) are excluded from the derived options, not offered as a blank pick", () => {
    interface OptionalRow {
      id: string;
      tag?: string;
    }
    const rowsWithGaps: OptionalRow[] = [
      { id: "o1", tag: "prod" },
      { id: "o2" }, // no tag → getValue returns ""
      { id: "o3", tag: "dev" },
    ];
    const fields: FilterFieldConfig<OptionalRow>[] = [
      { key: "tag", label: "Tag", getValue: (r) => r.tag ?? "" },
    ];
    expect(deriveFilterFields(fields, rowsWithGaps)).toEqual([
      {
        key: "tag",
        label: "Tag",
        options: [
          { value: "dev", label: "dev" },
          { value: "prod", label: "prod" },
        ],
      },
    ]);
  });

  it("reproduces vmsConfig's status field derivation shape (formatOption via STATUS_LABEL-style map)", () => {
    interface VmLike {
      id: string;
      status: "running" | "off";
    }
    const LABEL: Record<string, string> = { running: "Running", off: "Off" };
    const vmRows: VmLike[] = [
      { id: "a", status: "running" },
      { id: "b", status: "off" },
      { id: "c", status: "running" },
    ];
    const fields: FilterFieldConfig<VmLike>[] = [
      {
        key: "status",
        label: "Status",
        getValue: (r) => r.status,
        formatOption: (v) => LABEL[v],
      },
    ];
    expect(deriveFilterFields(fields, vmRows)).toEqual([
      {
        key: "status",
        label: "Status",
        options: [
          { value: "off", label: "Off" },
          { value: "running", label: "Running" },
        ],
      },
    ]);
  });
});

/* --------------------------- result tone/toast ---------------------------- */

describe("resultTone", () => {
  it("any failure → danger panel + warning toast (partial result)", () => {
    // nFail>0 → danger tone; toast('warning', …partial result)
    expect(resultTone({ nDone: 3, nSkip: 1, nFail: 2 })).toEqual({
      toneKey: "danger",
      toastKind: "warning",
    });
  });

  it("failure dominates even with successes and no skips", () => {
    expect(resultTone({ nDone: 5, nSkip: 0, nFail: 1 })).toEqual({
      toneKey: "danger",
      toastKind: "warning",
    });
  });

  it("no failures but some skipped → warning panel + success toast", () => {
    // nFail==0 && nSkip>0 → warning tone; toast('success', applied)
    expect(resultTone({ nDone: 4, nSkip: 2, nFail: 0 })).toEqual({
      toneKey: "warning",
      toastKind: "success",
    });
  });

  it("all done → success panel + success toast", () => {
    expect(resultTone({ nDone: 6, nSkip: 0, nFail: 0 })).toEqual({
      toneKey: "success",
      toastKind: "success",
    });
  });

  it("all-zero tally → success / success (no failures, no skips)", () => {
    expect(resultTone({ nDone: 0, nSkip: 0, nFail: 0 })).toEqual({
      toneKey: "success",
      toastKind: "success",
    });
  });
});

describe("bulkOpSummary — description tally for a partial batch", () => {
  it("renders the done · skipped · failed tally", () => {
    expect(bulkOpSummary({ nDone: 3, nSkip: 1, nFail: 2 })).toBe(
      "3 done · 1 skipped · 2 failed",
    );
    expect(bulkOpSummary({ nDone: 0, nSkip: 0, nFail: 0 })).toBe(
      "0 done · 0 skipped · 0 failed",
    );
  });
});

/* --------------------------------- orderRows ------------------------------- */

describe("orderRows", () => {
  interface Row {
    id: string;
    name: string;
    size: number | null;
  }

  const cols: ListColumnOf<Row>[] = [
    { key: "name", header: "Name", colClass: "default", sortAccessor: (r) => r.name },
    { key: "size", header: "Size", colClass: "default", sortAccessor: (r) => r.size as number },
  ];

  const rows: Row[] = [
    { id: "1", name: "charlie", size: 30 },
    { id: "2", name: "alpha", size: 10 },
    { id: "3", name: "bravo", size: 20 },
  ];

  function sortState(key: string | null, dir: "asc" | "desc"): SortState {
    return { key, dir };
  }

  it("no active sort key returns the input unchanged (same reference)", () => {
    const out = orderRows(rows, sortState(null, "asc"), cols);
    expect(out).toBe(rows);
  });

  it("string asc — locale compare on the sortAccessor value", () => {
    const out = orderRows(rows, sortState("name", "asc"), cols);
    expect(out.map((r) => r.name)).toEqual(["alpha", "bravo", "charlie"]);
  });

  it("string desc — reverse locale compare", () => {
    const out = orderRows(rows, sortState("name", "desc"), cols);
    expect(out.map((r) => r.name)).toEqual(["charlie", "bravo", "alpha"]);
  });

  it("numeric asc — numeric comparison when the key is declared numeric", () => {
    const out = orderRows(rows, sortState("size", "asc"), cols, new Set(["size"]));
    expect(out.map((r) => r.size)).toEqual([10, 20, 30]);
  });

  it("numeric desc — reverse numeric comparison", () => {
    const out = orderRows(rows, sortState("size", "desc"), cols, new Set(["size"]));
    expect(out.map((r) => r.size)).toEqual([30, 20, 10]);
  });

  it("null values sink last regardless of direction", () => {
    const withNull: Row[] = [
      { id: "1", name: "b", size: 10 },
      { id: "2", name: "a", size: null },
      { id: "3", name: "c", size: 5 },
    ];
    const asc = orderRows(withNull, sortState("size", "asc"), cols, new Set(["size"]));
    expect(asc.map((r) => r.id)).toEqual(["3", "1", "2"]);
    const desc = orderRows(withNull, sortState("size", "desc"), cols, new Set(["size"]));
    expect(desc.map((r) => r.id)).toEqual(["1", "3", "2"]);
  });

  it("a numeric-shaped key falls back to string compare when omitted from numericKeys", () => {
    // "size" values as strings sort lexicographically: "10" < "20" < "30" here
    // still matches numeric order, so use values where string vs numeric order
    // diverge: 2, 10 → numeric asc [2,10]; string asc ["10","2"].
    interface R2 {
      id: string;
      n: number;
    }
    const c2: ListColumnOf<R2>[] = [
      { key: "n", header: "N", colClass: "default", sortAccessor: (r) => r.n },
    ];
    const r2: R2[] = [
      { id: "a", n: 10 },
      { id: "b", n: 2 },
    ];
    const noNumeric = orderRows(r2, sortState("n", "asc"), c2);
    expect(noNumeric.map((r) => r.id)).toEqual(["a", "b"]); // "10" < "2" lexicographically
    const numeric = orderRows(r2, sortState("n", "asc"), c2, new Set(["n"]));
    expect(numeric.map((r) => r.id)).toEqual(["b", "a"]); // 2 < 10 numerically
  });
});

describe("orderRows defaultSort fallback", () => {
  interface SizeRow {
    size: number;
  }

  const cols: ListColumnOf<SizeRow>[] = [
    { key: "size", header: "Size", colClass: "default", sortAccessor: (r) => r.size },
  ];

  const rows: SizeRow[] = [{ size: 3 }, { size: 1 }, { size: 2 }];

  function sortState(key: string | null, dir: "asc" | "desc"): SortState {
    return { key, dir };
  }

  it("applies defaultSort when no column sort is active", () => {
    const out = orderRows(rows, sortState(null, "asc"), cols, undefined, (a, b) => a.size - b.size);
    expect(out.map((r) => r.size)).toEqual([1, 2, 3]);
  });

  it("passes rows through unchanged when no sort and no defaultSort", () => {
    const out = orderRows(rows, sortState(null, "asc"), cols);
    expect(out).toBe(rows); // same reference — no copy
  });

  it("column sort takes precedence over defaultSort", () => {
    const out = orderRows(
      rows,
      sortState("size", "desc"),
      cols,
      new Set(["size"]),
      (a, b) => a.size - b.size,
    );
    expect(out.map((r) => r.size)).toEqual([3, 2, 1]);
  });
});

describe("orderRows — absent values and the tie-break", () => {
  interface Row { name: string; n: number | null }
  const cols = [
    {
      key: "n",
      header: "N",
      colClass: "default" as const,
      sortAccessor: (r: Row) => r.n,
      sortTieBreak: (a: Row, b: Row) => a.name.localeCompare(b.name),
    },
  ];
  const rows: Row[] = [
    { name: "charlie", n: null },
    { name: "alpha", n: 5 },
    { name: "bravo", n: null },
    { name: "delta", n: 1 },
  ];
  const names = (dir: "asc" | "desc") =>
    orderRows(rows, { key: "n", dir }, cols, new Set(["n"])).map((r) => r.name);

  it("sinks absent values LAST in BOTH directions", () => {
    // A row whose number has not arrived is not a small number. Putting it
    // first in an ascending sort reads as "the emptiest".
    expect(names("asc").slice(-2)).toEqual(["bravo", "charlie"]);
    expect(names("desc").slice(-2)).toEqual(["bravo", "charlie"]);
  });

  it("orders the absent rows among themselves by the tie-break", () => {
    expect(names("asc").slice(-2)).toEqual(["bravo", "charlie"]);
  });

  it("still orders the known rows by value", () => {
    expect(names("asc").slice(0, 2)).toEqual(["delta", "alpha"]);
    expect(names("desc").slice(0, 2)).toEqual(["alpha", "delta"]);
  });

  it("breaks a tie between EQUAL values too", () => {
    const tied: Row[] = [
      { name: "zulu", n: 3 },
      { name: "alpha", n: 3 },
    ];
    expect(
      orderRows(tied, { key: "n", dir: "asc" }, cols, new Set(["n"])).map((r) => r.name),
    ).toEqual(["alpha", "zulu"]);
  });
});
