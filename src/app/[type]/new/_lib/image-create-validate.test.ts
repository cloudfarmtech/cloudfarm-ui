/**
 * @vitest-environment node
 */
/**
 * image-create-validate.test.ts — unit tests for the Image-create (Glance v2)
 * validators and the `validateImageCreate` resolver.
 *
 * Pure functions only: no render, no API. Asserts the full resolver matrix
 * (name / source-URL / upload-file / disk-format / min disk / min RAM) across
 * both source tabs, the exact `reason` precedence chain, and two rules:
 *   - an internal/link-local source host WARNS and never blocks;
 *   - Min disk / Min RAM refuse a negative or a fraction, while `0` and a
 *     cleared field stay valid.
 *
 * The scheme allow-list itself comes from `httpUrlError`; its rejection cases
 * are re-asserted here so a regression in the shared rule is caught on this
 * surface too.
 */

import { describe, it, expect } from "vitest";

import {
  type ImageCreateForm,
  isValidSourceUrl,
  validateImageCreate,
} from "./image-create-validate";

// ─── isValidSourceUrl (composed from httpUrlError) ───────────────────────

describe("isValidSourceUrl", () => {
  it("accepts canonical http and https URLs", () => {
    expect(isValidSourceUrl("http://example.com/cirros.img")).toBe(true);
    expect(isValidSourceUrl("https://download.example.org/ubuntu.qcow2")).toBe(true);
  });

  it("is case-insensitive on the scheme", () => {
    expect(isValidSourceUrl("HTTP://example.com")).toBe(true);
    expect(isValidSourceUrl("HtTpS://example.com")).toBe(true);
  });

  it("trims surrounding whitespace before validating", () => {
    expect(isValidSourceUrl("  https://example.com/x.img  ")).toBe(true);
  });

  it("rejects empty and whitespace-only input", () => {
    expect(isValidSourceUrl("")).toBe(false);
    expect(isValidSourceUrl("   ")).toBe(false);
  });

  it("rejects a missing scheme", () => {
    expect(isValidSourceUrl("example.com/img.qcow2")).toBe(false);
    expect(isValidSourceUrl("//example.com/img.qcow2")).toBe(false);
  });

  it("rejects non-http(s) schemes (ftp, file, javascript)", () => {
    expect(isValidSourceUrl("ftp://example.com/img.qcow2")).toBe(false);
    expect(isValidSourceUrl("file:///etc/passwd")).toBe(false);
    expect(isValidSourceUrl("javascript:alert(1)")).toBe(false);
  });

  it("rejects a scheme with no body after ://", () => {
    expect(isValidSourceUrl("https://")).toBe(false);
    expect(isValidSourceUrl("http://")).toBe(false);
  });

  it("rejects a URL containing an inner space", () => {
    expect(isValidSourceUrl("https://example.com/a b.img")).toBe(false);
    expect(isValidSourceUrl("not a url at all")).toBe(false);
  });
});

// ─── validateImageCreate resolver ─────────────────────────────────────────────

function form(over: Partial<ImageCreateForm> = {}): ImageCreateForm {
  return {
    name: "ubuntu-24.04",
    isUpload: false,
    sourceUrl: "https://download.example.org/ubuntu.qcow2",
    hasFile: false,
    diskFormat: "qcow2",
    minDisk: "",
    minRam: "",
    ...over,
  };
}

describe("validateImageCreate — From URL tab (isUpload:false)", () => {
  it("a fully valid URL form is not blocked and has no reason", () => {
    const v = validateImageCreate(form());
    expect(v.nameBad).toBe(false);
    expect(v.urlBad).toBe(false);
    expect(v.fileBad).toBe(false);
    expect(v.fmtBad).toBe(false);
    expect(v.formBad).toBe(false);
    expect(v.reason).toBe("");
    expect(v.urlWarning).toBeUndefined();
  });

  it("urlBad is driven by the URL; fileBad is NEVER set on the URL tab", () => {
    const empty = validateImageCreate(form({ sourceUrl: "" }));
    expect(empty.urlBad).toBe(true);
    expect(empty.fileBad).toBe(false);

    const malformed = validateImageCreate(form({ sourceUrl: "ftp://x/y.img" }));
    expect(malformed.urlBad).toBe(true);
    expect(malformed.fileBad).toBe(false);

    // hasFile is irrelevant on the URL tab — never raises fileBad.
    const withFileButBadUrl = validateImageCreate(form({ sourceUrl: "nope", hasFile: true }));
    expect(withFileButBadUrl.urlBad).toBe(true);
    expect(withFileButBadUrl.fileBad).toBe(false);
  });

  it("separates emptiness from shape — one message at a time", () => {
    expect(validateImageCreate(form({ sourceUrl: "   " })).urlError).toBe("Source URL is required");
    expect(validateImageCreate(form({ sourceUrl: "nope" })).urlError).toBe(
      "Source URL must be an http or https URL",
    );
  });

  it("a whitespace-only URL is blocked (urlBad + reason)", () => {
    const v = validateImageCreate(form({ sourceUrl: "   " }));
    expect(v.urlBad).toBe(true);
    expect(v.formBad).toBe(true);
    expect(v.reason).toBe("Source URL is required");
  });
});

describe("validateImageCreate — Upload tab (isUpload:true)", () => {
  it("a fully valid upload form is not blocked and has no reason", () => {
    const v = validateImageCreate(form({ isUpload: true, hasFile: true, sourceUrl: "" }));
    expect(v.nameBad).toBe(false);
    expect(v.urlBad).toBe(false);
    expect(v.fileBad).toBe(false);
    expect(v.fmtBad).toBe(false);
    expect(v.formBad).toBe(false);
    expect(v.reason).toBe("");
  });

  it("fileBad is driven by hasFile; urlBad is NEVER set on the Upload tab", () => {
    const noFile = validateImageCreate(form({ isUpload: true, hasFile: false }));
    expect(noFile.fileBad).toBe(true);
    expect(noFile.urlBad).toBe(false);

    // A garbage sourceUrl is ignored entirely when uploading — no urlBad.
    const garbageUrlIgnored = validateImageCreate(
      form({ isUpload: true, hasFile: true, sourceUrl: "not-a-url" }),
    );
    expect(garbageUrlIgnored.urlBad).toBe(false);
    expect(garbageUrlIgnored.fileBad).toBe(false);
    expect(garbageUrlIgnored.formBad).toBe(false);
  });

  it("missing file → fileBad + 'Select a file to upload'", () => {
    const v = validateImageCreate(form({ isUpload: true, hasFile: false }));
    expect(v.fileBad).toBe(true);
    expect(v.fileError).toBe("Select a file to upload");
    expect(v.formBad).toBe(true);
    expect(v.reason).toBe("Select a file to upload");
  });

  it("no internal-host caution on the upload tab, whatever the stale URL says", () => {
    const v = validateImageCreate(
      form({ isUpload: true, hasFile: true, sourceUrl: "http://169.254.169.254/latest/meta-data/" }),
    );
    expect(v.urlWarning).toBeUndefined();
  });
});

describe("validateImageCreate — per-field flags", () => {
  it("missing name → nameBad + 'Name is required'", () => {
    const v = validateImageCreate(form({ name: "   " }));
    expect(v.nameBad).toBe(true);
    expect(v.nameError).toBe("Name is required");
    expect(v.formBad).toBe(true);
    expect(v.reason).toBe("Name is required");
  });

  it("missing disk format → fmtBad + 'Disk format is required'", () => {
    const v = validateImageCreate(form({ diskFormat: "" }));
    expect(v.fmtBad).toBe(true);
    expect(v.fmtError).toBe("Disk format is required");
    expect(v.formBad).toBe(true);
    expect(v.reason).toBe("Disk format is required");
  });

  it("disk format alone is blocking on the Upload tab too", () => {
    const v = validateImageCreate(form({ isUpload: true, hasFile: true, diskFormat: "" }));
    expect(v.fmtBad).toBe(true);
    expect(v.fileBad).toBe(false);
    expect(v.formBad).toBe(true);
    expect(v.reason).toBe("Disk format is required");
  });
});

/* ===========================================================================
 * Min disk / Min RAM refuse negatives and fractions locally; Glance would
 * otherwise refuse them with a 400.
 * ========================================================================= */

describe("validateImageCreate — Min disk / Min RAM", () => {
  it("refuses a negative value before submit", () => {
    const v = validateImageCreate(form({ minDisk: "-1" }));
    expect(v.minDiskError).toBe("Min disk must be at least 0");
    expect(v.formBad).toBe(true);
    expect(validateImageCreate(form({ minRam: "-1" })).minRamError).toBe(
      "Min RAM must be at least 0",
    );
  });

  it("refuses a fraction before submit", () => {
    const v = validateImageCreate(form({ minDisk: "1.5" }));
    expect(v.minDiskError).toBe("Min disk must be a whole number");
    expect(v.formBad).toBe(true);
    expect(validateImageCreate(form({ minRam: "1.5" })).minRamError).toBe(
      "Min RAM must be a whole number",
    );
  });

  it("refuses a non-numeric value", () => {
    expect(validateImageCreate(form({ minDisk: "abc" })).minDiskError).toBe(
      "Min disk must be a whole number",
    );
  });

  it("keeps 0, a cleared field and a large whole number VALID", () => {
    for (const value of ["", "   ", "0", "999999999", "40"]) {
      const disk = validateImageCreate(form({ minDisk: value }));
      const ram = validateImageCreate(form({ minRam: value }));
      expect(disk.minDiskError).toBeUndefined();
      expect(ram.minRamError).toBeUndefined();
      expect(disk.formBad).toBe(false);
      expect(ram.formBad).toBe(false);
    }
  });

  it("names the field without its unit — the unit stays on the visible label", () => {
    const v = validateImageCreate(form({ minDisk: "-1", minRam: "-1" }));
    expect(v.minDiskError).not.toContain("GiB");
    expect(v.minRamError).not.toContain("MiB");
  });

  it("both numeric messages reach the footer's reason list", () => {
    const v = validateImageCreate(form({ minDisk: "-1", minRam: "1.5" }));
    expect(v.reasons).toEqual(["Min disk must be at least 0", "Min RAM must be a whole number"]);
  });
});

/* ===========================================================================
 * The source URL is checked for scheme and warned about for an internal
 * destination, never blocked (an internal image mirror is legitimate on a
 * single-tenant cloud).
 * ========================================================================= */

describe("validateImageCreate — internal source host", () => {
  const METADATA = "http://169.254.169.254/latest/meta-data/";

  it("WARNS on the cloud metadata address and does NOT block the submit", () => {
    const v = validateImageCreate(form({ sourceUrl: METADATA }));
    expect(v.urlWarning).toBe(
      "This host is on an internal network, so the service may not be able to reach it",
    );
    // A warning only: no error, no CTA gate, no entry in the blocking reason list.
    expect(v.urlError).toBeUndefined();
    expect(v.urlBad).toBe(false);
    expect(v.formBad).toBe(false);
    expect(v.reason).toBe("");
    expect(v.reasons).toEqual([]);
  });

  it("warns on loopback and RFC1918 hosts too", () => {
    for (const url of [
      "http://127.0.0.1/img.qcow2",
      "http://localhost:9292/img.qcow2",
      "https://10.1.2.3/mirror/ubuntu.qcow2",
      "http://192.168.1.10/img.qcow2",
      "http://172.16.0.9/img.qcow2",
    ]) {
      const v = validateImageCreate(form({ sourceUrl: url }));
      expect(v.urlWarning).toBeDefined();
      expect(v.formBad).toBe(false);
    }
  });

  it("stays silent for a public host", () => {
    expect(validateImageCreate(form({ sourceUrl: "https://cloud-images.ubuntu.com/x.qcow2" })).urlWarning).toBeUndefined();
    expect(validateImageCreate(form({ sourceUrl: "http://172.32.0.1/x.img" })).urlWarning).toBeUndefined();
  });

  it("does not stack a caution under a URL that already carries an error", () => {
    const v = validateImageCreate(form({ sourceUrl: "file:///etc/passwd" }));
    expect(v.urlError).toBe("Source URL must be an http or https URL");
    expect(v.urlWarning).toBeUndefined();
  });
});

describe("validateImageCreate — reason precedence (name → file → url → format)", () => {
  it("name wins over every other error (URL tab)", () => {
    const v = validateImageCreate(form({ name: "", sourceUrl: "nope", diskFormat: "" }));
    expect(v.nameBad).toBe(true);
    expect(v.urlBad).toBe(true);
    expect(v.fmtBad).toBe(true);
    expect(v.reason).toBe("Name is required");
  });

  it("name wins over every other error (Upload tab)", () => {
    const v = validateImageCreate(
      form({ name: "", isUpload: true, hasFile: false, diskFormat: "" }),
    );
    expect(v.nameBad).toBe(true);
    expect(v.fileBad).toBe(true);
    expect(v.fmtBad).toBe(true);
    expect(v.reason).toBe("Name is required");
  });

  it("file (Upload tab) wins over disk-format when name is OK", () => {
    const v = validateImageCreate(form({ isUpload: true, hasFile: false, diskFormat: "" }));
    expect(v.fileBad).toBe(true);
    expect(v.fmtBad).toBe(true);
    expect(v.reason).toBe("Select a file to upload");
  });

  it("url (URL tab) wins over disk-format when name is OK", () => {
    const v = validateImageCreate(form({ sourceUrl: "nope", diskFormat: "" }));
    expect(v.urlBad).toBe(true);
    expect(v.fmtBad).toBe(true);
    expect(v.reason).toBe("Source URL must be an http or https URL");
  });

  it("disk-format is the last reason when it is the only error (both tabs)", () => {
    const urlTab = validateImageCreate(form({ diskFormat: "" }));
    expect(urlTab.reason).toBe("Disk format is required");

    const uploadTab = validateImageCreate(form({ isUpload: true, hasFile: true, diskFormat: "" }));
    expect(uploadTab.reason).toBe("Disk format is required");
  });
});

describe("validateImageCreate — the footer's field-level reasons", () => {
  it("lists every open field in form order, so the footer can count them", () => {
    const v = validateImageCreate(
      form({ name: "", sourceUrl: "", diskFormat: "", hasFile: false }),
    );
    expect(v.reasons).toEqual([
      "Name is required",
      "Source URL is required",
      "Disk format is required",
    ]);
  });

  it("names the file rule, not the URL rule, on the upload source", () => {
    const v = validateImageCreate(
      form({ name: "ubuntu", sourceUrl: "", isUpload: true, hasFile: false }),
    );
    expect(v.reasons).toEqual(["Select a file to upload"]);
  });

  it("is empty for a valid form", () => {
    expect(validateImageCreate(form()).reasons).toEqual([]);
  });

  it("every reason is a one-clause message — no trailing full stop", () => {
    const v = validateImageCreate(
      form({ name: "", sourceUrl: "", diskFormat: "", minDisk: "-1", minRam: "1.5" }),
    );
    expect(v.reasons).toHaveLength(5);
    for (const r of v.reasons) {
      expect(r.endsWith(".")).toBe(false);
    }
  });
});

/* ===========================================================================
 * Name length and character rules. Without them Glance answers a 260-character
 * name with `400 Provided object does not match schema 'image'` (naming no
 * field) and an emoji name with `400 Name can't contain 4 byte unicode
 * characters`.
 *
 * The rules compose `maxLengthError` then `astralCharError` after
 * `requiredError`, in that order, so an empty name reports emptiness and nothing
 * else. Deliberately NOT an allow-list: Glance accepts Cyrillic, CJK and markup.
 * ========================================================================= */

describe("validateImageCreate — Name length and character rules", () => {
  it("255 characters is accepted; 256 is not", () => {
    expect(validateImageCreate(form({ name: "v".repeat(255) })).nameError).toBeUndefined();
    expect(validateImageCreate(form({ name: "v".repeat(256) })).nameError).toBe(
      "Name must be 255 characters or fewer",
    );
  });

  it("the cap is counted on the trimmed value", () => {
    const v = validateImageCreate(form({ name: `  ${"v".repeat(255)}  ` }));
    expect(v.nameError).toBeUndefined();
  });

  it("a 260-character name is blocking and names the rule", () => {
    const v = validateImageCreate(form({ name: "v".repeat(260) }));
    expect(v.nameBad).toBe(true);
    expect(v.formBad).toBe(true);
    expect(v.reason).toBe("Name must be 255 characters or fewer");
  });

  it("an emoji name is blocking and names the rule", () => {
    const v = validateImageCreate(form({ name: "vt-🚀-emoji" }));
    expect(v.nameBad).toBe(true);
    expect(v.nameError).toBe("Name can’t contain emoji or other 4-byte characters");
  });

  it.each(["тест-образ", "日本語イメージ", "ubuntu ❤", "<script>alert(1)</script>"])(
    "accepts %s — the rule refuses only U+10000–U+10FFFF",
    (name) => {
      expect(validateImageCreate(form({ name })).nameError).toBeUndefined();
    },
  );

  it("an empty name still reports emptiness only — one message at a time", () => {
    expect(validateImageCreate(form({ name: "   " })).nameError).toBe("Name is required");
  });
});
