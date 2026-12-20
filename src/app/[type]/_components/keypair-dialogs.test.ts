/**
 * @vitest-environment node
 */
/**
 * keypair-dialogs.test.ts — unit tests for the pure validation /
 * derivation behind the Create + Import Key Pair dialogs. No render.
 *
 * These import the REAL implementation from `_lib/keypair-validate.ts` — the
 * same module CreateKeyPairDialog.tsx / ImportKeyPairDialog.tsx consume — so the
 * assertions track the shipping code and cannot silently drift. The real
 * `serviceErrorMessage` is imported for the 409-routing test.
 *
 * Covered:
 *  - Name validation: required (trim), charset [A-Za-z0-9 _-] (Nova 2.79), max 255.
 *  - .pem filename derivation: `${name.trim() || "key"}.pem`.
 *  - Import public-key courtesy check (OpenSSH / PEM), NOT a submit gate.
 *  - 409 → Name field, 400 → Public-key field, anything else → no field (the
 *    dialog-level region owns a rejection no field owns).
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import { serviceErrorMessage } from "@/lib/openstack/errors";
import {
  KEYPAIR_NAME_CHARSET_ERROR,
  KEYPAIR_NAME_HINT,
  nameValidity,
  pemFileName,
  importValidity,
  importErrorField,
} from "./_lib/keypair-validate";

/* ------------------------------ name: required ---------------------------- */

describe("name validation — required (after trim)", () => {
  it("rejects an empty name", () => {
    expect(nameValidity("").canSubmit).toBe(false);
  });

  it("rejects a whitespace-only name (trimmed to empty)", () => {
    expect(nameValidity("   ").canSubmit).toBe(false);
    expect(nameValidity("   ").trimmed).toBe("");
  });

  it("accepts a non-empty trimmed name", () => {
    expect(nameValidity("prod-deploy").canSubmit).toBe(true);
  });

  it("trims surrounding whitespace before submit", () => {
    expect(nameValidity("  deploy  ").trimmed).toBe("deploy");
    expect(nameValidity("  deploy  ").canSubmit).toBe(true);
  });
});

/* ------------------------------ name: charset ----------------------------- */

describe("name validation — charset [A-Za-z0-9 space _ -] (Nova 2.79)", () => {
  it("accepts every allowed class together", () => {
    const v = nameValidity("my key_1-a");
    expect(v.badChar).toBe(false);
    expect(v.nameError).toBeUndefined();
    expect(v.canSubmit).toBe(true);
  });

  it.each(["a.b", "me@host", "key/2", "user:host", "tag#1", "café", "emoji😀", "a\tb", "a\nb"])(
    "rejects the disallowed input %j",
    (bad) => {
      expect(nameValidity(bad).badChar).toBe(true);
      expect(nameValidity(bad).nameError).toBe(KEYPAIR_NAME_CHARSET_ERROR);
      expect(nameValidity(bad).canSubmit).toBe(false);
    },
  );

  it("states the rule in one clause and in the hint", () => {
    expect(KEYPAIR_NAME_CHARSET_ERROR).toBe("Use letters, digits, spaces, hyphens and underscores");
    expect(KEYPAIR_NAME_HINT).toBe(
      "Letters, digits, spaces, hyphens and underscores. 255 characters or fewer.",
    );
  });

  it("refuses the same dotted and @ names on Import", () => {
    expect(importValidity("a.b", "ssh-ed25519 AAAA").canSubmit).toBe(false);
    expect(importValidity("me@host", "ssh-ed25519 AAAA").nameError).toBe(
      KEYPAIR_NAME_CHARSET_ERROR,
    );
    expect(importValidity("my key_1-a", "ssh-ed25519 AAAA").canSubmit).toBe(true);
  });
});

/* ------------------------------ name: length ------------------------------ */

describe("name validation — max 255 boundary", () => {
  it("accepts exactly 255 characters", () => {
    const v = nameValidity("a".repeat(255));
    expect(v.tooLong).toBe(false);
    expect(v.canSubmit).toBe(true);
  });

  it("rejects 256 characters", () => {
    const v = nameValidity("a".repeat(256));
    expect(v.tooLong).toBe(true);
    expect(v.canSubmit).toBe(false);
  });
});

/* ------------------------------- .pem filename ---------------------------- */

describe(".pem filename derivation — `${name.trim() || 'key'}.pem`", () => {
  it("derives from a plain name", () => {
    expect(pemFileName("prod-deploy")).toBe("prod-deploy.pem");
  });

  it("trims leading / trailing whitespace from the name", () => {
    expect(pemFileName("  spaced-key  ")).toBe("spaced-key.pem");
  });

  it("preserves allowed special chars (space _ -)", () => {
    expect(pemFileName("a b_c-d")).toBe("a b_c-d.pem");
  });

  it("falls back to 'key.pem' for an empty / whitespace-only name", () => {
    expect(pemFileName("")).toBe("key.pem");
    expect(pemFileName("   ")).toBe("key.pem");
  });
});

/* ------------------------- import: public-key courtesy -------------------- */

describe("import public-key courtesy check (OpenSSH / PEM) — advisory, not a gate", () => {
  it.each([
    "ssh-rsa AAAAB3NzaC1yc2E",
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5",
    "ssh-dss AAAAB3NzaC1kc3M",
    "ecdsa-sha2-nistp256 AAAAE2VjZHNh",
  ])("accepts the OpenSSH key %j (no courtesy warning)", (key) => {
    expect(importValidity("k", key).courtesy).toBe(false);
  });

  it("accepts a PEM block (no courtesy warning)", () => {
    expect(importValidity("k", "-----BEGIN CERTIFICATE-----\nMIIB...").courtesy).toBe(false);
  });

  it("warns (courtesy) on free text that is neither OpenSSH nor PEM", () => {
    expect(importValidity("k", "this is not a key").courtesy).toBe(true);
  });

  it("does NOT block submit on a courtesy warning (Nova is the authority)", () => {
    // A bad-looking key still submits (name + pub present) — Nova decides.
    const v = importValidity("k", "this is not a key");
    expect(v.courtesy).toBe(true);
    expect(v.canSubmit).toBe(true);
  });

  it("blocks submit only when the name or the public key is missing", () => {
    expect(importValidity("", "ssh-rsa AAAA").canSubmit).toBe(false);
    expect(importValidity("k", "").canSubmit).toBe(false);
    expect(importValidity("k", "   ").canSubmit).toBe(false);
  });
});

/* --------------------- import: Nova error field routing ------------------- */

describe("import error routing — 409 → Name, 400 → Public key, else → no field", () => {
  // Exercises the real `importErrorField` against the real `serviceErrorMessage`.
  const routeField = (err: unknown): "name" | "pub" | null =>
    importErrorField(serviceErrorMessage(err).code);
  const apiErr = (status: number, body: string) =>
    new ApiError(`Request failed (${status}).`, status, "unknown", body);

  it("routes a 409 collision to the Name field, surfaced verbatim", () => {
    const body = JSON.stringify({
      conflictingRequest: { message: "Key pair 'k' already exists.", code: 409 },
    });
    const err = apiErr(409, body);
    expect(routeField(err)).toBe("name");
    const { message, code } = serviceErrorMessage(err);
    // The handler renders "<message> (HTTP <code>)"; the form does NOT advance.
    expect(`${message} (HTTP ${code})`).toBe("Key pair 'k' already exists. (HTTP 409)");
  });

  it("routes a 400 bad-key to the Public-key field, surfaced verbatim", () => {
    const body = JSON.stringify({
      badRequest: { message: "Keypair data is invalid: failed to parse public key.", code: 400 },
    });
    const err = apiErr(400, body);
    expect(routeField(err)).toBe("pub");
    expect(serviceErrorMessage(err).message).toBe(
      "Keypair data is invalid: failed to parse public key.",
    );
  });

  it("routes a rejection NO field owns (quota 403 / Nova 503) to the dialog level", () => {
    // The dialog-level region is only for a failure no field owns, and the
    // two never appear for the same error. Neither the Name nor the public key
    // the user typed is what Nova refused here.
    const quota = apiErr(
      403,
      JSON.stringify({ forbidden: { message: "Quota exceeded, too many key pairs.", code: 403 } }),
    );
    expect(routeField(quota)).toBeNull();
    const down = apiErr(503, JSON.stringify({ computeFault: { message: "Service Unavailable", code: 503 } }));
    expect(routeField(down)).toBeNull();
  });
});

/* ------------------ one rule for one field, on BOTH dialogs ---------------- */

describe("Create and Import validate the same Name the same way", () => {
  // Create refuses 260 characters before sending, so Import must refuse them
  // identically — two dialogs never disagree about one field of one resource.
  it.each(["a".repeat(256), "a".repeat(260), "key/2", "emoji😀"])(
    "gives %j the identical message on both",
    (bad) => {
      const create = nameValidity(bad);
      const imported = importValidity(bad, "ssh-ed25519 AAAA");
      expect(create.nameError).toBeDefined();
      expect(imported.nameError).toBe(create.nameError);
      expect(create.canSubmit).toBe(false);
      expect(imported.canSubmit).toBe(false);
    },
  );

  it("agrees on a name both accept", () => {
    expect(nameValidity("laptop-2025").nameError).toBeUndefined();
    expect(importValidity("laptop-2025", "ssh-ed25519 AAAA").nameError).toBeUndefined();
    expect(importValidity("laptop-2025", "ssh-ed25519 AAAA").canSubmit).toBe(true);
  });
});

/* -------------------------- pasted private key is a GATE ----------------- */

describe("importValidity — the pasted-private-key gate", () => {
  it.each([
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIE", // gitleaks:allow — truncated PEM headers used only to prove the paste-a-private-key gate fires, none is valid key material
    "-----BEGIN PRIVATE KEY-----\nMIIE",
    "-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIE",
  ])("refuses %j and holds submit", (material) => {
    const v = importValidity("laptop", material);
    expect(v.privateKeyPasted).toMatch(/must be the public key, not the private key/i);
    expect(v.canSubmit).toBe(false);
  });

  it("does not fire on a public key or a certificate — both are legal here", () => {
    expect(importValidity("laptop", "ssh-ed25519 AAAA").privateKeyPasted).toBeUndefined();
    expect(
      importValidity("laptop", "-----BEGIN CERTIFICATE-----\nMIIB").privateKeyPasted,
    ).toBeUndefined();
    expect(importValidity("laptop", "-----BEGIN CERTIFICATE-----\nMIIB").canSubmit).toBe(true);
  });

  it("replaces the courtesy hint rather than stacking with it", () => {
    // The advisory "this doesn't look like a public key" must not compete with
    // the blocking one for the same field.
    const v = importValidity("laptop", "-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl");
    expect(v.courtesy).toBe(false);
  });
});
