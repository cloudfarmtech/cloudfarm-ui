import { describe, it, expect } from "vitest";

import {
  buildContainerCreateBody,
  containerCreateErrorField,
  emptyContainerForm,
  formReferences,
  isContainerFormValid,
  slotsFor,
  validateContainerForm,
  CERTIFICATE_SLOTS,
  CONTAINER_STRING_MAX,
  MAX_REFERENCES,
  RSA_SLOTS,
  type ContainerForm,
} from "./secret-container-create";

const REF = (tail: string) => `https://openstack.example.com:9311/v1/secrets/${tail}`;

const form = (over: Partial<ContainerForm> = {}): ContainerForm => ({
  ...emptyContainerForm(),
  name: "app-prod-credentials",
  ...over,
});

const row = (key: string, name: string, ref: string) => ({ key, name, ref });

describe("the per-type slot matrix", () => {
  // upstream: barbican/common/validators.py (`_validate_certificate` / `_validate_rsa`);
  // upstream source; not observed. These two assertions are the whole reason the typed forms
  // are fixed slots rather than operator-named rows.
  it("requires only `certificate` on a certificate container", () => {
    expect(CERTIFICATE_SLOTS.filter((s) => s.required).map((s) => s.key)).toEqual(["certificate"]);
    expect(CERTIFICATE_SLOTS.map((s) => s.key)).toEqual([
      "certificate",
      "private_key",
      "private_key_passphrase",
      "intermediates",
    ]);
  });

  it("requires BOTH keys on an RSA container, and not the passphrase", () => {
    // Two, not the three the official reference's "designed for exactly three
    // secrets" implies.
    expect(RSA_SLOTS.filter((s) => s.required).map((s) => s.key)).toEqual([
      "public_key",
      "private_key",
    ]);
    expect(RSA_SLOTS.find((s) => s.key === "private_key_passphrase")?.required).toBe(false);
  });

  it("gives a generic container no fixed slots at all", () => {
    expect(slotsFor("generic")).toEqual([]);
  });
});

describe("the minimum-one-reference rule", () => {
  // The rule that exists because Barbican does NOT have it: `validate()`
  // early-returns on empty `secret_refs` BEFORE any per-type rule runs, so
  // `{"type":"certificate"}` is a 201 and produces a container that can never
  // be repaired (405 on PATCH/PUT, and the /secrets sub-route refuses a
  // non-generic container).
  it("holds submit on a generic container with no secret chosen", () => {
    const errors = validateContainerForm(form());
    expect(errors.blocked).toBe("Choose at least one secret");
    // No field owns this one — it is about the form, so it has nowhere to go
    // but the submit.
    expect(errors.blockedField).toBeUndefined();
    expect(isContainerFormValid(errors)).toBe(false);
  });

  it("holds submit on a certificate container with no secret chosen", () => {
    const errors = validateContainerForm(form({ type: "certificate" }));
    expect(errors.blocked).toBe("Choose the certificate");
  });

  it("names BOTH missing RSA keys rather than counting them", () => {
    const errors = validateContainerForm(form({ type: "rsa" }));
    expect(errors.blocked).toBe("Choose the public key and the private key");
  });

  it("releases submit once the RSA container has both required keys", () => {
    const errors = validateContainerForm(
      form({ type: "rsa", slots: { public_key: REF("pub"), private_key: REF("priv") } }),
    );
    expect(isContainerFormValid(errors)).toBe(true);
  });

  it("does not require the optional certificate slots", () => {
    const errors = validateContainerForm(
      form({ type: "certificate", slots: { certificate: REF("cert") } }),
    );
    expect(isContainerFormValid(errors)).toBe(true);
  });
});

describe("the container name", () => {
  it("holds submit while blank — the console requires one, Barbican does not", () => {
    const errors = validateContainerForm(form({ name: "   ", rows: [row("r1", "", REF("a"))] }));
    expect(errors.blocked).toBe("Enter a name for the secret container");
    // Owned by the Name field, so the dialog puts it under that field rather
    // than on the submit at the other end of the form.
    expect(errors.blockedField).toBe("name");
  });

  it("reports the length it got, not just the ceiling", () => {
    const long = "x".repeat(CONTAINER_STRING_MAX + 7);
    const errors = validateContainerForm(form({ name: long, rows: [row("r1", "", REF("a"))] }));
    expect(errors.name).toBe(`This name is ${long.length} characters. The limit is 255.`);
    expect(errors.blocked).toBe("Shorten the name to 255 characters");
    expect(errors.blockedField).toBe("name");
  });

  it("accepts a name exactly at the ceiling", () => {
    const errors = validateContainerForm(
      form({ name: "x".repeat(CONTAINER_STRING_MAX), rows: [row("r1", "", REF("a"))] }),
    );
    expect(errors.name).toBeUndefined();
  });
});

describe("generic reference names", () => {
  it("needs no name at all while there is only one reference", () => {
    // Barbican's duplicate check is what forces names, and one reference
    // cannot collide with anything.
    const errors = validateContainerForm(form({ rows: [row("r1", "", REF("a"))] }));
    expect(isContainerFormValid(errors)).toBe(true);
  });

  it("requires a name on every reference from the second onward", () => {
    // An ABSENT name collapses to "" in Barbican's own `set(...)`, so two
    // unnamed references read as a duplicate and the request is rejected.
    const errors = validateContainerForm(
      form({ rows: [row("r1", "passphrase", REF("a")), row("r2", "", REF("b"))] }),
    );
    expect(errors.rows.r2).toBe("Give this reference a name.");
    expect(errors.blocked).toBe("Give every reference a name");
  });

  it("flags the SECOND row that reuses a name, not the first", () => {
    const errors = validateContainerForm(
      form({ rows: [row("r1", "passphrase", REF("a")), row("r2", "passphrase", REF("b"))] }),
    );
    expect(errors.rows.r1).toBeUndefined();
    expect(errors.rows.r2).toBe("Another row already uses this name.");
  });

  it("treats padding as insignificant, because the service strips it", () => {
    const errors = validateContainerForm(
      form({ rows: [row("r1", "passphrase", REF("a")), row("r2", "  passphrase  ", REF("b"))] }),
    );
    expect(errors.rows.r2).toBe("Another row already uses this name.");
  });

  it("treats casing as SIGNIFICANT, because the service does", () => {
    // Barbican strips whitespace and then compares a plain `set()` of the stripped strings, so it
    // is case-sensitive (upstream source; not observed). Refusing `Cert` beside `cert` would
    // refuse what the backend accepts.
    const errors = validateContainerForm(
      form({ rows: [row("r1", "cert", REF("a")), row("r2", "Cert", REF("b"))] }),
    );
    expect(errors.rows.r2).toBeUndefined();
    expect(isContainerFormValid(errors)).toBe(true);
  });

  it("ignores a name typed on a row with no secret chosen yet", () => {
    const errors = validateContainerForm(
      form({ rows: [row("r1", "passphrase", REF("a")), row("r2", "passphrase", "")] }),
    );
    expect(errors.rows.r2).toBeUndefined();
  });
});

describe("the same secret twice", () => {
  it("is refused across two generic rows, even under different names", () => {
    const errors = validateContainerForm(
      form({ rows: [row("r1", "one", REF("a")), row("r2", "two", REF("a"))] }),
    );
    expect(errors.rows.r2).toBe("This secret is already referenced.");
  });

  it("is refused across two typed slots", () => {
    const errors = validateContainerForm(
      form({ type: "rsa", slots: { public_key: REF("k"), private_key: REF("k") } }),
    );
    expect(errors.slots.private_key).toBe("This secret is already referenced.");
    expect(errors.blocked).toBe("Two references use the same secret");
  });
});

describe("the row cap", () => {
  it("is ours, and it holds submit rather than letting the request truncate", () => {
    // Barbican has no `maxItems`; the real ceiling is a 25000-byte request
    // truncation that surfaces as `400 Malformed JSON` and names no size.
    const rows = Array.from({ length: MAX_REFERENCES + 1 }, (_, i) =>
      row(`r${i}`, `ref-${i}`, REF(`s${i}`)),
    );
    expect(validateContainerForm(form({ rows })).blocked).toBe(
      "Remove a secret — the limit is 10",
    );
  });

  it("allows exactly the cap", () => {
    const rows = Array.from({ length: MAX_REFERENCES }, (_, i) =>
      row(`r${i}`, `ref-${i}`, REF(`s${i}`)),
    );
    expect(isContainerFormValid(validateContainerForm(form({ rows })))).toBe(true);
  });
});

describe("the request body", () => {
  it("sends the secret_ref VERBATIM, never one rebuilt from an id", () => {
    const body = buildContainerCreateBody(form({ rows: [row("r1", "passphrase", REF("abc"))] }));
    expect(body.secret_refs).toEqual([{ name: "passphrase", secret_ref: REF("abc") }]);
  });

  it("OMITS a blank name rather than sending an empty string", () => {
    // `""` survives as `""` in Barbican rather than becoming null.
    const body = buildContainerCreateBody(form({ name: "  ", rows: [row("r1", "", REF("a"))] }));
    expect("name" in body).toBe(false);
  });

  it("trims the name it does send", () => {
    const body = buildContainerCreateBody(form({ name: "  padded  ", rows: [row("r1", "", REF("a"))] }));
    expect(body.name).toBe("padded");
  });

  it("sends a lone unnamed generic reference as a null name", () => {
    const body = buildContainerCreateBody(form({ rows: [row("r1", "  ", REF("a"))] }));
    expect(body.secret_refs).toEqual([{ name: null, secret_ref: REF("a") }]);
  });

  it("names a typed container's references by their slot keys", () => {
    const body = buildContainerCreateBody(
      form({ type: "certificate", slots: { certificate: REF("c"), intermediates: REF("i") } }),
    );
    expect(body.type).toBe("certificate");
    expect(body.secret_refs).toEqual([
      { name: "certificate", secret_ref: REF("c") },
      { name: "intermediates", secret_ref: REF("i") },
    ]);
  });

  it("drops rows and slots with nothing chosen", () => {
    expect(
      formReferences(form({ rows: [row("r1", "a", REF("a")), row("r2", "b", "")] })),
    ).toHaveLength(1);
    expect(formReferences(form({ type: "rsa", slots: { public_key: REF("p") } }))).toHaveLength(1);
  });
});

describe("attributing a backend fault to a reference", () => {
  it("reads the reference name out of the stale-reference 404", () => {
    // Deleted, another project's, or merely EXPIRED — Barbican answers all
    // three identically, because the lookup carries the expiration filter.
    expect(containerCreateErrorField("Secret provided for 'passphrase' doesn't exist.")).toEqual({
      refName: "passphrase",
    });
  });

  it("reads the literal 'None' an unnamed reference produces", () => {
    expect(containerCreateErrorField("Secret provided for 'None' doesn't exist.")).toEqual({
      refName: "None",
    });
  });

  it("claims no field for a fault no field owns", () => {
    // A schema fault means our rules and Barbican's have drifted. Pinning it
    // to a field would read as if the operator mistyped something.
    expect(
      containerCreateErrorField("The minimum required reference name is 'certificate' for Certificate type."),
    ).toBeNull();
    expect(containerCreateErrorField("Provided field value is not supported")).toBeNull();
  });
});
