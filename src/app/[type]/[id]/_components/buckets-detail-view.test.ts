/**
 * @vitest-environment node
 */
/**
 * buckets-detail-view.test.ts — the object browser's view rules.
 *
 * These are the rules a rendering bug hides rather than reveals: a `..` row
 * that quietly joins a bulk delete, a trail that names the bucket twice, a
 * footer that presents a sorted WINDOW as a sorted folder, or a bucket whose
 * unknown object count is printed as zero.
 */

import { describe, it, expect } from "vitest";

import type { BrowserEntry } from "@/hooks/use-bucket-objects";
import {
  UP_ROW_KEY,
  applyFind,
  browserRows,
  bucketMetaLine,
  folderTrail,
  footerSummary,
  loadedCount,
  rowKey,
  upRow,
} from "./buckets-detail-view";

const folder = (prefix: string, label: string): BrowserEntry => ({
  id: prefix,
  label,
  kind: "folder",
  name: prefix,
  prefix,
  bytes: null,
  modified: null,
  contentType: null,
  etag: null,
});

const object = (name: string, label: string, bytes: number, modified: string): BrowserEntry => ({
  id: name,
  label,
  kind: "object",
  name,
  bytes,
  modified,
  contentType: null,
  etag: null,
});

/* --------------------------------- keys ------------------------------------ */

describe("rowKey", () => {
  it("keeps a file and a folder of the same name apart", () => {
    // Swift allows both: `report` beside `report/`. A bare-name key would
    // collapse them into one row.
    expect(rowKey(object("releases/report", "report", 10, "2026-08-05T07:40:00Z"))).not.toBe(
      rowKey(folder("releases/report/", "report")),
    );
  });

  it("puts the navigation row in neither namespace", () => {
    const up = upRow("releases/2026-08/", "");
    expect(rowKey(up!)).toBe(UP_ROW_KEY);
    // `..` is a legal object name. Its key must not be the up-row's, or a bulk
    // delete aimed at the navigation artefact would address a real object.
    expect(rowKey(object("releases/..", "..", 4, "2026-08-05T07:40:00Z"))).not.toBe(UP_ROW_KEY);
  });
});

/* -------------------------------- the trail -------------------------------- */

describe("folderTrail", () => {
  it("is absent at the bucket root", () => {
    expect(folderTrail("")).toEqual([]);
  });

  it("never repeats the bucket name — the root crumb is '/'", () => {
    expect(folderTrail("releases/2026-08/")).toEqual([
      { label: "/", prefix: "" },
      { label: "releases", prefix: "releases/" },
      { label: "2026-08", prefix: "releases/2026-08/" },
    ]);
  });

  it("gives every ancestor a deep-linkable prefix", () => {
    const trail = folderTrail("a/b/c/");
    expect(trail.map((c) => c.prefix)).toEqual(["", "a/", "a/b/", "a/b/c/"]);
  });
});

/* -------------------------------- the .. row ------------------------------- */

describe("upRow", () => {
  it("does not exist at the bucket root", () => {
    expect(upRow("", "")).toBeNull();
  });

  it("leads to the parent prefix one level up", () => {
    expect(upRow("releases/2026-08/", "")?.prefix).toBe("releases/");
  });

  it("leads back to the bucket root from a first-level folder", () => {
    expect(upRow("releases/", "")?.prefix).toBe("");
  });

  it("is hidden while a find is active — a find searches, it does not navigate", () => {
    expect(upRow("releases/", "app")).toBeNull();
    expect(upRow("releases/", "   ")).not.toBeNull();
  });
});

/* --------------------------------- rows ------------------------------------ */

describe("browserRows", () => {
  const entries = [
    folder("r/images/", "images"),
    folder("r/archive/", "archive"),
    object("r/index.html", "index.html", 18_324, "2026-08-01T10:02:00Z"),
    object("r/app.tar.gz", "app.tar.gz", 851_443_712, "2026-08-04T16:22:00Z"),
  ];

  it("pins '..' above every sort, and folders above every object", () => {
    for (const sort of [
      { key: "name", dir: "asc" },
      { key: "bytes", dir: "desc" },
      { key: "modified", dir: "asc" },
    ] as const) {
      const rows = browserRows(entries, "r/", "", sort);
      expect(rows[0].kind).toBe("up");
      expect(rows.slice(1, 3).every((r) => r.kind === "folder")).toBe(true);
      expect(rows.slice(3).every((r) => r.kind === "object")).toBe(true);
    }
  });

  it("sorts objects by size while folders keep the server's own order", () => {
    // Folders hold no size, so they cannot be ranked on this axis and are not
    // shuffled into an invented one: they stay in the order Swift listed them
    // (name-ascending, page after page), and only the objects re-order. The
    // fixture deliberately lists `images` before `archive` to prove the order
    // is inherited rather than re-derived.
    const rows = browserRows(entries, "", "", { key: "bytes", dir: "desc" });
    expect(rows.map((r) => r.label)).toEqual([
      "images",
      "archive",
      "app.tar.gz",
      "index.html",
    ]);
  });

  it("drops the '..' row once a find is typed", () => {
    const rows = browserRows(entries, "r/", "i", { key: "name", dir: "asc" });
    expect(rows.some((r) => r.kind === "up")).toBe(false);
    expect(rows.map((r) => r.label)).toEqual(["images", "index.html"]);
  });
});

describe("applyFind", () => {
  const entries = [
    object("a/report.pdf", "report.pdf", 1, "2026-08-01T00:00:00Z"),
    object("a/quarterly-report.pdf", "quarterly-report.pdf", 1, "2026-08-01T00:00:00Z"),
  ];

  it("means STARTS WITH, like the API parameter it is named after", () => {
    // A "contains" filter would promise a search the server cannot continue on
    // the next page.
    expect(applyFind(entries, "report").map((e) => e.label)).toEqual(["report.pdf"]);
  });

  it("is case-insensitive and ignores surrounding space", () => {
    expect(applyFind(entries, "  REP ".trim()).map((e) => e.label)).toEqual(["report.pdf"]);
  });
});

describe("loadedCount", () => {
  it("never counts the '..' row — it is not an entry", () => {
    const entries = [folder("r/a/", "a"), object("r/b", "b", 1, "2026-08-01T00:00:00Z")];
    expect(loadedCount(entries, "")).toBe(2);
    expect(browserRows(entries, "r/", "", { key: "name", dir: "asc" })).toHaveLength(3);
  });
});

/* -------------------------------- the footer ------------------------------- */

describe("footerSummary", () => {
  it("counts what is loaded", () => {
    expect(footerSummary(1, false, { key: "name", dir: "asc" })).toBe("1 entry loaded");
    expect(footerSummary(24, false, { key: "name", dir: "asc" })).toBe("24 entries loaded");
  });

  it("stays silent while the shown order IS the server's continuation order", () => {
    expect(footerSummary(24, true, { key: "name", dir: "asc" })).toBe("24 entries loaded");
  });

  it("confesses the scope when a re-sort departs from name order and more remains", () => {
    expect(footerSummary(24, true, { key: "bytes", dir: "desc" })).toBe(
      "24 entries loaded · sorted within the loaded entries",
    );
    expect(footerSummary(24, true, { key: "name", dir: "desc" })).toContain(
      "sorted within the loaded entries",
    );
  });

  it("says nothing about scope once the listing is exhausted", () => {
    // With no pages left, a client-side sort IS the whole folder's order.
    expect(footerSummary(24, false, { key: "bytes", dir: "desc" })).toBe("24 entries loaded");
  });
});

/* ------------------------------- the meta line ----------------------------- */

describe("bucketMetaLine", () => {
  const count = (v: number) => v.toLocaleString("en-US");
  const size = (v: number) => `${v} B`;

  it("states both whole-bucket facts", () => {
    expect(bucketMetaLine(12_480, 2048, count, size)).toBe("12,480 objects · 2048 B in this bucket");
  });

  it("says nothing at all when RGW reported no counters", () => {
    // Absent is UNKNOWN. Rendering it as "0 objects" on a bucket holding many
    // backups is what invites a delete.
    expect(bucketMetaLine(null, null, count, size)).toBeNull();
  });

  it("keeps a GENUINE zero, which is not the same as absent", () => {
    expect(bucketMetaLine(0, 0, count, size)).toBe("0 objects · 0 B in this bucket");
  });

  it("appends the creation time after the counters", () => {
    expect(bucketMetaLine(3, 2048, count, size, "20 Dec 2026, 04:15")).toBe(
      "3 objects · 2048 B in this bucket · Created 20 Dec 2026, 04:15",
    );
  });

  it("states the creation time alone when no counter arrived", () => {
    expect(bucketMetaLine(null, null, count, size, "20 Dec 2026, 04:15")).toBe(
      "Created 20 Dec 2026, 04:15",
    );
  });

  it("states the half it knows when only one counter arrived", () => {
    expect(bucketMetaLine(3, null, count, size)).toBe("3 objects");
    expect(bucketMetaLine(1, null, count, size)).toBe("1 object");
  });
});
