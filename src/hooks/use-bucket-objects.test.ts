/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  folderLabel,
  objectLabel,
  parentPrefix,
  sortEntries,
  type BrowserEntry,
} from "./use-bucket-objects";

/**
 * The pure path/order logic behind the object browser. These are the rules a
 * filesystem-looking UI has to impose on a FLAT key space, so getting them
 * wrong shows up as folders that cannot be left, or rows that reorder oddly.
 */

describe("folderLabel", () => {
  it("shows the last segment of a prefix, without the slash", () => {
    expect(folderLabel("2026/")).toBe("2026");
    expect(folderLabel("2026/08/")).toBe("08");
    expect(folderLabel("a/b/c/")).toBe("c");
  });

  it("tolerates a prefix with no trailing slash", () => {
    expect(folderLabel("2026/08")).toBe("08");
  });
});

describe("objectLabel", () => {
  it("shows the basename", () => {
    expect(objectLabel("notes.txt")).toBe("notes.txt");
    expect(objectLabel("2026/08/notes.txt")).toBe("notes.txt");
  });

  // A file and a folder may share a name, and both must stay addressable.
  it("keeps a name that merely resembles a folder distinct", () => {
    expect(objectLabel("report")).toBe("report");
    expect(folderLabel("report/")).toBe("report");
  });
});

describe("parentPrefix", () => {
  it("climbs one level", () => {
    expect(parentPrefix("2026/08/")).toBe("2026/");
    expect(parentPrefix("2026/")).toBe("");
  });

  // The bucket root is the top: ".." must not be able to climb past it.
  it("stops at the root", () => {
    expect(parentPrefix("")).toBe("");
  });
});

function entry(over: Partial<BrowserEntry> & Pick<BrowserEntry, "label" | "kind">): BrowserEntry {
  return {
    id: over.label,
    name: over.label,
    bytes: null,
    modified: null,
    contentType: null,
    etag: null,
    ...over,
  } as BrowserEntry;
}

describe("sortEntries", () => {
  const rows = [
    entry({ label: "zebra.txt", kind: "object", bytes: 10, modified: "2026-08-01T00:00:00Z", contentType: null, etag: null }),
    entry({ label: "beta", kind: "folder" }),
    entry({ label: "alpha.txt", kind: "object", bytes: 900, modified: "2026-08-05T00:00:00Z", contentType: null, etag: null }),
    entry({ label: "alpha", kind: "folder" }),
  ];

  // Folders and objects are different KINDS of thing, not two values on one
  // axis — so the split survives every sort, including a descending one.
  it("keeps folders first when sorting by name ascending", () => {
    const out = sortEntries(rows, "name", "asc");
    expect(out.map((r) => r.label)).toEqual(["alpha", "beta", "alpha.txt", "zebra.txt"]);
  });

  it("keeps folders first when sorting by name DESCENDING", () => {
    const out = sortEntries(rows, "name", "desc");
    expect(out.map((r) => r.kind)).toEqual(["folder", "folder", "object", "object"]);
    expect(out.map((r) => r.label)).toEqual(["beta", "alpha", "zebra.txt", "alpha.txt"]);
  });

  it("keeps folders first when sorting by size", () => {
    const out = sortEntries(rows, "bytes", "desc");
    expect(out.map((r) => r.kind)).toEqual(["folder", "folder", "object", "object"]);
    expect(out.slice(2).map((r) => r.label)).toEqual(["alpha.txt", "zebra.txt"]);
  });

  it("sorts objects by modified time", () => {
    const out = sortEntries(rows, "modified", "desc");
    expect(out.slice(2).map((r) => r.label)).toEqual(["alpha.txt", "zebra.txt"]);
  });

  it("does not mutate its input", () => {
    const before = rows.map((r) => r.label);
    sortEntries(rows, "name", "desc");
    expect(rows.map((r) => r.label)).toEqual(before);
  });
});
