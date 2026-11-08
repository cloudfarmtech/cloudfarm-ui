/**
 * @vitest-environment node
 */
/**
 * secret-create.test.ts — the pure validation and body shaping behind
 * `CreateSecretDialog` (Barbican `POST /v1/secrets`).
 *
 * Most cases pin a rule Barbican enforces server-side, so the operator is
 * stopped by a field error rather than by a 400 they cannot act on.
 *
 * THE COMPATIBILITY CASES ARE THE OPPOSITE, and they carry the most weight
 * here: Barbican enforces NOTHING about how `algorithm`, `bit_length` and
 * `mode` fit together. Deliberately impossible descriptions are stored with a
 * 201, including `des` at `gcm` and `banana` at bit length 3 with mode
 * `pineapple`. Nothing downstream will ever catch what these assertions
 * catch.
 */

import { describe, expect, test, vi } from "vitest";

import {
  ASYMMETRIC_ALGORITHMS,
  BIT_LENGTH_MAX,
  DEFAULT_SECRET_TYPE,
  MODE_OPTIONS,
  PAYLOAD_MAX_BYTES,
  SECRET_STRING_MAX,
  SECRET_TYPE_VALUES,
  SYMMETRIC_ALGORITHMS,
  applyAlgorithmChange,
  applyModeChange,
  bitLengthOptionsFor,
  buildSecretCreateBody,
  canGenerateSecret,
  emptySecretCreateForm,
  generatePassphrase,
  generateSymmetricKey,
  modeApplies,
  modeOptionsFor,
  payloadShapeWarning,
  secretCreateErrorField,
  toUtcExpiration,
  utf8Bytes,
  validateSecretCreate,
  type SecretCreateForm,
} from "./_lib/secret-create";

const CERT = "-----BEGIN CERTIFICATE-----\nMIIDdzCCAl+g\n-----END CERTIFICATE-----";

function form(overrides: Partial<SecretCreateForm> = {}): SecretCreateForm {
  return { ...emptySecretCreateForm(), payload: "hunter2", ...overrides };
}

/* ------------------------------- validation ------------------------------- */

describe("validateSecretCreate", () => {
  test("a payload alone is enough — every other field is optional", () => {
    const v = validateSecretCreate(form());
    expect(v.formInvalid).toBe(false);
    expect(v.ctaReason).toBe("");
  });

  test("blocks a blank payload, and says what is missing", () => {
    // Barbican would ACCEPT this as a metadata-only secret; the product would
    // not, because such a row reads ACTIVE and can never be completed here.
    const v = validateSecretCreate(form({ payload: "   " }));
    expect(v.payloadBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("Enter the secret to store");
    // Nothing is highlighted for an untouched empty field — the disabled CTA
    // carries the reason instead.
    expect(v.payloadReason).toBe("");
  });

  test("rejects a payload over the 20000-byte ceiling, counting UTF-8 bytes", () => {
    // `String.length` counts UTF-16 code units — a multi-byte payload would
    // pass a naive check and come back a 413.
    const multibyte = "é".repeat(PAYLOAD_MAX_BYTES / 2);
    expect(multibyte.length).toBe(PAYLOAD_MAX_BYTES / 2);
    expect(utf8Bytes(multibyte)).toBe(PAYLOAD_MAX_BYTES);

    expect(validateSecretCreate(form({ payload: multibyte })).payloadBad).toBe(false);
    const over = validateSecretCreate(form({ payload: multibyte + "é" }));
    expect(over.payloadBad).toBe(true);
    expect(over.payloadReason).toContain("20,000");
  });

  test("measures the payload AFTER trimming, because that is what is sent", () => {
    const exact = "a".repeat(PAYLOAD_MAX_BYTES);
    expect(validateSecretCreate(form({ payload: `\n${exact}\n` })).payloadBad).toBe(false);
  });

  test("rejects a name over 255 characters", () => {
    expect(validateSecretCreate(form({ name: "a".repeat(SECRET_STRING_MAX) })).nameBad).toBe(false);
    const v = validateSecretCreate(form({ name: "a".repeat(SECRET_STRING_MAX + 1) }));
    expect(v.nameBad).toBe(true);
    expect(v.nameReason).toContain("255");
  });

  test("rejects an emoji name — every payload-carrying write with one answers 500", () => {
    const v = validateSecretCreate(form({ name: "vt-🚀-emoji" }));
    expect(v.nameBad).toBe(true);
    expect(v.nameReason).toMatch(/can.t contain emoji/i);
    expect(v.formInvalid).toBe(true);
  });

  // The anti-regression guard: these are NOT the failure class, and a charset
  // allow-list here would refuse names the service accepts.
  test.each(["тест-ру", "日本語", "lb-prod-tls"])(
    "still accepts the name %j",
    (name) => {
      expect(validateSecretCreate(form({ name })).nameBad).toBe(false);
    },
  );

  test("a blank expiration is valid — the secret simply never expires", () => {
    expect(validateSecretCreate(form({ expiration: "" })).expirationBad).toBe(false);
  });

  test("rejects an expiration in the past", () => {
    const now = new Date("2026-08-20T12:00:00Z");
    const v = validateSecretCreate(form({ expiration: "2020-01-01T00:00" }), now);
    expect(v.expirationBad).toBe(true);
    expect(v.formInvalid).toBe(true);
  });

  test("rejects an expiration inside the next minute, which would race Barbican", () => {
    // Barbican compares against `utcnow` when it parses the request, not when
    // the operator picked the time. A value 30 seconds out is legal on screen
    // and a 400 by the time it lands.
    const now = new Date("2026-08-20T12:00:00");
    const v = validateSecretCreate(form({ expiration: "2026-08-20T12:00" }), now);
    expect(v.expirationBad).toBe(true);
    expect(v.expirationReason).toBe("Choose a time at least a minute from now");

    const ok = validateSecretCreate(form({ expiration: "2026-08-20T12:05" }), now);
    expect(ok.expirationBad).toBe(false);
  });

  test("rejects an unparseable expiration", () => {
    const v = validateSecretCreate(form({ expiration: "not-a-date" }));
    expect(v.expirationBad).toBe(true);
    expect(v.expirationReason).toBe("Enter a valid date and time");
  });

  test("bit length must be a whole number inside Barbican's SMALLINT bounds", () => {
    expect(validateSecretCreate(form({ bitLength: "" })).bitLengthBad).toBe(false);
    expect(validateSecretCreate(form({ bitLength: "256" })).bitLengthBad).toBe(false);
    expect(validateSecretCreate(form({ bitLength: "0" })).bitLengthBad).toBe(true);
    expect(validateSecretCreate(form({ bitLength: "-1" })).bitLengthBad).toBe(true);
    expect(validateSecretCreate(form({ bitLength: "256.5" })).bitLengthBad).toBe(true);
    expect(validateSecretCreate(form({ bitLength: "abc" })).bitLengthBad).toBe(true);
    expect(
      validateSecretCreate(form({ bitLength: String(BIT_LENGTH_MAX) })).bitLengthBad,
    ).toBe(false);
    expect(
      validateSecretCreate(form({ bitLength: String(BIT_LENGTH_MAX + 1) })).bitLengthBad,
    ).toBe(true);
  });

  test("algorithm and mode are not enum-checked — only their length is", () => {
    // The UI offers pickers, but the VALIDATOR stays permissive on purpose:
    // Barbican has no enum on either field, so a value from outside our list
    // is a 201 there and must not be invented into an error here.
    expect(validateSecretCreate(form({ algorithm: "banana", mode: "sideways" })).formInvalid).toBe(
      false,
    );
    expect(validateSecretCreate(form({ algorithm: "a".repeat(256) })).algorithmBad).toBe(true);
    expect(validateSecretCreate(form({ mode: "a".repeat(256) })).modeBad).toBe(true);
  });

  test("a field error that is not the empty payload gets the generic CTA reason", () => {
    expect(validateSecretCreate(form({ bitLength: "0" })).ctaReason).toBe(
      "Fix the highlighted fields",
    );
  });
});

/* ----------------------------- shape courtesy ----------------------------- */

describe("payloadShapeWarning", () => {
  test("warns when a certificate is filed under another type", () => {
    expect(payloadShapeWarning(CERT, "passphrase")).toBe("certificate");
    expect(payloadShapeWarning(CERT, "certificate")).toBeNull();
  });

  test("recognises a private key with or without its algorithm word", () => {
    expect(payloadShapeWarning("-----BEGIN PRIVATE KEY-----\nabc", "opaque")).toBe("private key");
    expect(payloadShapeWarning("-----BEGIN RSA PRIVATE KEY-----\nabc", "opaque")).toBe( // gitleaks:allow — truncated placeholder PEM body ("abc"), used to assert the payload-shape warning text, not real key material
      "private key", // gitleaks:allow — truncated placeholder PEM body ("abc"), used to assert the payload-shape warning text, not real key material
    );
    expect(payloadShapeWarning("-----BEGIN EC PRIVATE KEY-----\nabc", "private")).toBeNull();
  });

  test("recognises a public key", () => {
    expect(payloadShapeWarning("-----BEGIN PUBLIC KEY-----\nabc", "opaque")).toBe("public key"); // gitleaks:allow — truncated placeholder PEM body ("abc"), not real key material
    expect(payloadShapeWarning("-----BEGIN PUBLIC KEY-----\nabc", "public")).toBeNull();
  });

  test("says nothing about material with no marker — the normal case", () => {
    expect(payloadShapeWarning("hunter2", "passphrase")).toBeNull();
    expect(payloadShapeWarning("hunter2", "certificate")).toBeNull();
    expect(payloadShapeWarning("", "certificate")).toBeNull();
  });
});

/* ------------------------------- expiration ------------------------------- */

describe("toUtcExpiration", () => {
  test("converts a local wall clock to an explicit UTC instant", () => {
    // The whole point: Barbican reads a zone-less datetime as UTC, so posting
    // the picker's value verbatim would move the expiry by the browser's
    // offset — silently, and in the direction nobody checks.
    const iso = toUtcExpiration("2026-12-31T23:59");
    expect(iso).toBe(new Date("2026-12-31T23:59").toISOString());
    expect(iso).toMatch(/Z$/);
  });

  test("is undefined for blank or unparseable input", () => {
    expect(toUtcExpiration("")).toBeUndefined();
    expect(toUtcExpiration("   ")).toBeUndefined();
    expect(toUtcExpiration("whenever")).toBeUndefined();
  });
});

/* --------------------------------- body ---------------------------------- */

describe("buildSecretCreateBody", () => {
  test("sends the payload with the one content type Barbican accepts for text", () => {
    // `payload_content_type` is REQUIRED whenever a payload is present, and
    // `text/plain` must carry NO encoding key — the pair is a 400 otherwise.
    const body = buildSecretCreateBody(form({ payload: "hunter2" }));
    expect(body.payload).toBe("hunter2");
    expect(body.payload_content_type).toBe("text/plain");
    expect("payload_content_encoding" in body).toBe(false);
  });

  test("states the secret type even when it matches Barbican's own default", () => {
    expect(buildSecretCreateBody(form()).secret_type).toBe(DEFAULT_SECRET_TYPE);
    expect(buildSecretCreateBody(form({ secretType: "certificate" })).secret_type).toBe(
      "certificate",
    );
  });

  test("OMITS every blank optional field rather than sending an empty string", () => {
    // Barbican stores `""` as `""` — it does not coerce it to null — so a
    // blanked field would show as an empty value on the row for ever.
    const body = buildSecretCreateBody(form());
    expect("name" in body).toBe(false);
    expect("expiration" in body).toBe(false);
    expect("algorithm" in body).toBe(false);
    expect("bit_length" in body).toBe(false);
    expect("mode" in body).toBe(false);
  });

  test("trims what it sends, so the bytes counted are the bytes posted", () => {
    const body = buildSecretCreateBody(
      form({ name: "  lb-prod-tls  ", payload: `\n${CERT}\n`, algorithm: " aes ", mode: " cbc " }),
    );
    expect(body.name).toBe("lb-prod-tls");
    expect(body.payload).toBe(CERT);
    expect(body.algorithm).toBe("aes");
    expect(body.mode).toBe("cbc");
  });

  test("sends bit length as a JSON number, never a string", () => {
    const body = buildSecretCreateBody(form({ bitLength: "4096" }));
    expect(body.bit_length).toBe(4096);
    expect(typeof body.bit_length).toBe("number");
  });

  test("drops a non-integer bit length rather than posting NaN", () => {
    // Unreachable through the UI (validation blocks submit first); this is the
    // guard that a bad value can never leave as `bit_length: null`.
    expect("bit_length" in buildSecretCreateBody(form({ bitLength: "abc" }))).toBe(false);
  });

  test("expiration goes out as UTC with an explicit Z", () => {
    const body = buildSecretCreateBody(form({ expiration: "2027-06-01T08:30" }));
    expect(body.expiration).toBe(new Date("2027-06-01T08:30").toISOString());
  });
});

/* ---------------------------- server-fault routing ------------------------ */

describe("secretCreateErrorField", () => {
  test("routes a schema fault to the field it names", () => {
    const fault =
      "Provided object does not match schema 'Secret': 'expiration' is before current time. Invalid property: 'expiration'";
    expect(secretCreateErrorField(fault)).toBe("expiration");
  });

  test("maps bit_length to its camelCase form field", () => {
    expect(secretCreateErrorField("… Invalid property: 'bit_length'")).toBe("bitLength");
  });

  test("routes a 413 to the payload — the only thing that can be too big", () => {
    expect(secretCreateErrorField("Provided information too large to process", 413)).toBe(
      "payload",
    );
  });

  test("leaves a derived field's fault at the dialog level", () => {
    // `payload_content_type` is not on screen. Pinning it under the payload
    // textarea would blame the operator's paste for our own derivation.
    expect(secretCreateErrorField("… Invalid property: 'payload_content_type'")).toBeNull();
    expect(secretCreateErrorField("… Invalid property: 'secret_type'")).toBeNull();
  });

  test("leaves an unattributed fault at the dialog level", () => {
    expect(
      secretCreateErrorField("Secret creation failure seen - please contact site administrator."),
    ).toBeNull();
  });
});

/* ------------------------- the descriptive vocabulary --------------------- */

describe("algorithm vocabulary", () => {
  test("uses Barbican's own constants, not skyline-console's spelling", () => {
    // skyline-console offers `3des`; the constant in
    // `KeyAlgorithm` is `desede`. Nothing validates either, so the official
    // word wins and the readable one stays in the label.
    const triple = SYMMETRIC_ALGORITHMS.find((o) => o.label === "3DES");
    expect(triple?.value).toBe("desede");
    expect(SYMMETRIC_ALGORITHMS.map((o) => o.value)).toEqual([
      "aes",
      "des",
      "desede",
      "hmacsha1",
      "hmacsha256",
      "hmacsha384",
      "hmacsha512",
    ]);
    expect(ASYMMETRIC_ALGORITHMS.map((o) => o.value)).toEqual([
      "rsa",
      "dsa",
      "ec",
      "diffie_hellman",
    ]);
  });

  test("offers no mode Barbican would treat as an endorsement", () => {
    // ECB is deliberately absent — see `secret-create.ts`.
    expect(MODE_OPTIONS.map((o) => o.value)).not.toContain("ecb");
  });
});

describe("bitLengthOptionsFor", () => {
  test("narrows to the algorithm's conventional lengths", () => {
    expect(bitLengthOptionsFor("aes")).toEqual([128, 192, 256]);
    expect(bitLengthOptionsFor("rsa")).toEqual([2048, 3072, 4096]);
    // P-521 is not a multiple of 8 — Barbican's ORDER validator would reject
    // it, the secret route accepts it, and P-521 keys are real.
    expect(bitLengthOptionsFor("ec")).toContain(521);
  });

  test("falls back to the union when no algorithm is chosen", () => {
    const all = bitLengthOptionsFor("");
    expect(all).toContain(128);
    expect(all).toContain(4096);
    // Ascending, de-duplicated: 256 belongs to three algorithms.
    expect(all).toEqual([...all].sort((a, b) => a - b));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("modeApplies", () => {
  test("is true for symmetric block ciphers and while nothing is chosen", () => {
    expect(modeApplies("aes")).toBe(true);
    expect(modeApplies("desede")).toBe(true);
    expect(modeApplies("")).toBe(true);
  });

  test("is false where a mode means nothing", () => {
    expect(modeApplies("rsa")).toBe(false);
    expect(modeApplies("ec")).toBe(false);
    expect(modeApplies("hmacsha256")).toBe(false);
  });
});

describe("applyAlgorithmChange", () => {
  test("clears a bit length the new algorithm does not offer", () => {
    // Otherwise the select renders blank while the state still holds 256 —
    // and the form posts a number the operator can no longer see.
    const next = applyAlgorithmChange(form({ algorithm: "aes", bitLength: "256" }), "rsa");
    expect(next.bitLength).toBe("");
    // …and the body then carries no bit length at all, rather than posting a
    // value the operator can no longer see on screen.
    expect("bit_length" in buildSecretCreateBody(next)).toBe(false);
  });

  test("keeps a bit length the new algorithm still offers", () => {
    const next = applyAlgorithmChange(form({ algorithm: "rsa", bitLength: "4096" }), "diffie_hellman");
    expect(next.bitLength).toBe("4096");
  });

  test("keeps a blank bit length blank", () => {
    expect(applyAlgorithmChange(form({ bitLength: "" }), "aes").bitLength).toBe("");
  });

  test("clears a mode the new algorithm cannot carry", () => {
    const next = applyAlgorithmChange(form({ algorithm: "aes", mode: "cbc" }), "rsa");
    expect(next.mode).toBe("");
    // …and the body then carries no mode at all, rather than labelling an RSA
    // key with a block-cipher mode.
    expect("mode" in buildSecretCreateBody(next)).toBe(false);
  });

  test("keeps a mode when the new algorithm is still a block cipher", () => {
    expect(applyAlgorithmChange(form({ algorithm: "aes", mode: "cbc" }), "desede").mode).toBe("cbc");
  });
});

describe("applyAlgorithmChange — the bit-length-cleared hint", () => {
  test("names the algorithm that discarded the bit length", () => {
    const next = applyAlgorithmChange(form({ algorithm: "aes", bitLength: "256" }), "rsa");
    expect(next.bitLength).toBe("");
    expect(next.bitLengthClearedBy).toBe("RSA");
  });

  test("stays null when the new algorithm still offers the bit length", () => {
    const next = applyAlgorithmChange(
      form({ algorithm: "rsa", bitLength: "4096" }),
      "diffie_hellman",
    );
    expect(next.bitLength).toBe("4096");
    expect(next.bitLengthClearedBy).toBeNull();
  });

  test("stays null when there was no bit length to lose", () => {
    const next = applyAlgorithmChange(form({ bitLength: "" }), "aes");
    expect(next.bitLengthClearedBy).toBeNull();
  });

  test("resets on a further switch that discards nothing new, even though bit length is still blank from the earlier switch", () => {
    // Merely NARROWING the option list on a later switch is silent — the hint
    // is a fact about the transition that just happened, not a sticky flag
    // that keeps blaming the first algorithm forever.
    const afterFirst = applyAlgorithmChange(form({ algorithm: "aes", bitLength: "256" }), "rsa");
    expect(afterFirst.bitLengthClearedBy).toBe("RSA");
    const afterSecond = applyAlgorithmChange(afterFirst, "ec");
    expect(afterSecond.bitLength).toBe("");
    expect(afterSecond.bitLengthClearedBy).toBeNull();
  });

  test("clears on reset-on-open", () => {
    expect(emptySecretCreateForm().bitLengthClearedBy).toBeNull();
  });

  test("never reaches the request body", () => {
    const next = applyAlgorithmChange(form({ algorithm: "aes", bitLength: "256" }), "rsa");
    expect(next.bitLengthClearedBy).toBe("RSA");
    const body = buildSecretCreateBody(next);
    expect("bitLengthClearedBy" in body).toBe(false);
    expect("bit_length_cleared_by" in body).toBe(false);
  });
});

test("the type picker offers exactly Barbican's six values", () => {
  // An unlisted value is a hard 400 — the schema enum is closed.
  expect([...SECRET_TYPE_VALUES].sort()).toEqual(
    ["certificate", "opaque", "passphrase", "private", "public", "symmetric"].sort(),
  );
});

/* --------------------------- triple compatibility -------------------------- */
/*
 * The rules Barbican will never enforce. See this file's header: it stores
 * every triple asserted impossible below with a 201.
 */

describe("modeOptionsFor", () => {
  test("keeps every mode for AES — a 128-bit block carries all of them", () => {
    expect(modeOptionsFor("aes")).toEqual(MODE_OPTIONS);
  });

  test("drops GCM and XTS for the 64-bit block ciphers", () => {
    for (const algorithm of ["des", "desede"]) {
      const values = modeOptionsFor(algorithm).map((o) => o.value);
      expect(values).not.toContain("gcm");
      expect(values).not.toContain("xts");
      // …and loses nothing else: a 64-bit block runs CBC, CTR, CFB and OFB.
      expect(values).toEqual(["cbc", "ctr", "cfb", "ofb"]);
    }
  });

  test("keeps every mode while no algorithm is chosen — the question is unanswerable", () => {
    expect(modeOptionsFor("")).toEqual(MODE_OPTIONS);
  });
});

describe("bitLengthOptionsFor — no list may hold exactly one value", () => {
  // `FormDialog`'s field contract: "Never a one-option select" — a field
  // with exactly one legal value renders `locked` instead. A single-entry row
  // in BIT_LENGTHS is the only way this form can produce such a select, so the
  // invariant is asserted here rather than left to review.
  //
  // The four HMAC rows therefore offer a range: an HMAC key is not fixed at the
  // digest length, and a single value would state otherwise about material this
  // console cannot inspect.
  test("every reachable algorithm and mode pair offers at least two", () => {
    const algorithms = [
      "",
      ...SYMMETRIC_ALGORITHMS.map((o) => o.value),
      ...ASYMMETRIC_ALGORITHMS.map((o) => o.value),
    ];
    const singletons: string[] = [];

    for (const algorithm of algorithms) {
      const modes = modeApplies(algorithm)
        ? ["", ...modeOptionsFor(algorithm).map((o) => o.value)]
        : [""];
      for (const mode of modes) {
        const lengths = bitLengthOptionsFor(algorithm, mode);
        if (lengths.length < 2) singletons.push(`${algorithm || "-"}/${mode || "-"}: ${lengths}`);
      }
    }

    expect(singletons).toEqual([]);
  });

  test("each HMAC runs from its digest length to its block size", () => {
    // L is the first value offered — SP 800-107's floor — and B the last: a
    // longer key is hashed back down to L, so offering one would be a lie
    // about the strength gained.
    expect(bitLengthOptionsFor("hmacsha1")[0]).toBe(160);
    expect(bitLengthOptionsFor("hmacsha256")[0]).toBe(256);
    expect(bitLengthOptionsFor("hmacsha384")[0]).toBe(384);
    expect(bitLengthOptionsFor("hmacsha512")[0]).toBe(512);
    expect(bitLengthOptionsFor("hmacsha1").at(-1)).toBe(512);
    expect(bitLengthOptionsFor("hmacsha256").at(-1)).toBe(512);
    expect(bitLengthOptionsFor("hmacsha384").at(-1)).toBe(1024);
    expect(bitLengthOptionsFor("hmacsha512").at(-1)).toBe(1024);
  });

  test("the HMAC rows add nothing to the no-algorithm union", () => {
    // Every HMAC length is also offered by some other algorithm, so the list
    // shown before an algorithm is chosen is the union of the other rows.
    expect(bitLengthOptionsFor("")).toEqual([
      56, 64, 112, 128, 160, 168, 192, 256, 384, 512, 521, 1024, 2048, 3072, 4096,
    ]);
  });
});

describe("bitLengthOptionsFor — narrowed by the mode", () => {
  test("XTS cuts AES to the two key sizes XTS-AES is defined for", () => {
    expect(bitLengthOptionsFor("aes", "xts")).toEqual([128, 256]);
  });

  test("XTS narrows even with no algorithm chosen — this is what unpairs 56 from XTS", () => {
    // The one narrowing that stays answerable without an algorithm, and the
    // reason `bit_length: 56` (a DES length) can no longer sit next to `xts`
    // in a form that names no algorithm at all.
    const lengths = bitLengthOptionsFor("", "xts");
    expect(lengths).toEqual([128, 256]);
    expect(lengths).not.toContain(56);
  });

  test("every other mode leaves the list exactly as the algorithm set it", () => {
    for (const mode of ["", "cbc", "ctr", "gcm", "cfb", "ofb"]) {
      expect(bitLengthOptionsFor("aes", mode)).toEqual([128, 192, 256]);
    }
  });
});

describe("applyModeChange", () => {
  test("clears a bit length the new mode cannot carry, and names the mode", () => {
    // With AES fixed, picking XTS after 192 would leave an impossible pair, so
    // the mode change fans out to its dependants just as the algorithm does.
    const next = applyModeChange(form({ algorithm: "aes", bitLength: "192" }), "xts");
    expect(next.mode).toBe("xts");
    expect(next.bitLength).toBe("");
    expect(next.bitLengthClearedBy).toBe("XTS");
    expect("bit_length" in buildSecretCreateBody(next)).toBe(false);
  });

  test("keeps a bit length the new mode still allows", () => {
    const next = applyModeChange(form({ algorithm: "aes", bitLength: "256" }), "xts");
    expect(next.bitLength).toBe("256");
    expect(next.bitLengthClearedBy).toBeNull();
  });

  test("keeps a blank bit length blank, with no hint", () => {
    const next = applyModeChange(form({ algorithm: "aes" }), "xts");
    expect(next.bitLength).toBe("");
    expect(next.bitLengthClearedBy).toBeNull();
  });

  test("resets the mode-cleared hint — the operator has just set the mode themselves", () => {
    const cleared = applyAlgorithmChange(form({ algorithm: "aes", mode: "gcm" }), "des");
    expect(cleared.modeClearedBy).toBe("DES");
    expect(applyModeChange(cleared, "cbc").modeClearedBy).toBeNull();
  });
});

describe("applyAlgorithmChange — the mode a 64-bit block cipher cannot carry", () => {
  test("clears GCM on the switch to DES, and says so", () => {
    // Otherwise the switch leaves `des` + `gcm` on screen, the bit length
    // announcing its own loss while the mode is carried into an impossible pair
    // in silence.
    const next = applyAlgorithmChange(form({ algorithm: "aes", mode: "gcm" }), "des");
    expect(next.mode).toBe("");
    expect(next.modeClearedBy).toBe("DES");
    expect("mode" in buildSecretCreateBody(next)).toBe(false);
  });

  test("clears XTS on the switch to 3DES", () => {
    const next = applyAlgorithmChange(form({ algorithm: "aes", mode: "xts" }), "desede");
    expect(next.mode).toBe("");
    expect(next.modeClearedBy).toBe("3DES");
  });

  test("keeps a mode both block ciphers carry", () => {
    const next = applyAlgorithmChange(form({ algorithm: "aes", mode: "cbc" }), "des");
    expect(next.mode).toBe("cbc");
    expect(next.modeClearedBy).toBeNull();
  });

  test("stays silent when the field leaves the screen entirely", () => {
    // Switching to RSA drops Mode altogether (`modeApplies`), so there is
    // nowhere to put the hint and nobody to read it.
    const next = applyAlgorithmChange(form({ algorithm: "aes", mode: "cbc" }), "rsa");
    expect(next.mode).toBe("");
    expect(next.modeClearedBy).toBeNull();
  });

  test("settles the mode BEFORE the bit length, so a surviving length is not clipped by the old mode", () => {
    // Resolving the length against the OLD mode would keep XTS's {128, 256}
    // filter and discard 192 — a length 3DES itself offers.
    const next = applyAlgorithmChange(
      form({ algorithm: "aes", bitLength: "192", mode: "xts" }),
      "desede",
    );
    expect(next.mode).toBe("");
    expect(next.bitLength).toBe("192");
    expect(next.bitLengthClearedBy).toBeNull();
  });

  test("never reaches the request body", () => {
    const next = applyAlgorithmChange(form({ algorithm: "aes", mode: "gcm" }), "des");
    const body = buildSecretCreateBody(next);
    expect("modeClearedBy" in body).toBe(false);
    expect("mode_cleared_by" in body).toBe(false);
  });

  test("clears on reset-on-open", () => {
    expect(emptySecretCreateForm().modeClearedBy).toBeNull();
  });
});

describe("validateSecretCreate — the triple, as a contract rather than a control", () => {
  // Unreachable through the pickers by design. The validator still refuses it,
  // because a seeded form or a future free-text field must be stopped by a
  // message rather than stored forever as a cipher that does not exist.
  test("refuses a 64-bit block cipher at GCM", () => {
    const v = validateSecretCreate(form({ algorithm: "des", mode: "gcm" }));
    expect(v.modeBad).toBe(true);
    expect(v.modeReason).toBe("GCM needs a 128-bit block cipher");
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("Fix the highlighted fields");
  });

  test("refuses a mode on an algorithm that has none", () => {
    const v = validateSecretCreate(form({ algorithm: "rsa", mode: "cbc" }));
    expect(v.modeReason).toBe("CBC applies only to a block cipher");
  });

  test("refuses an AES key size XTS is not defined for", () => {
    const v = validateSecretCreate(form({ algorithm: "aes", bitLength: "192", mode: "xts" }));
    expect(v.bitLengthBad).toBe(true);
    expect(v.bitLengthReason).toBe("XTS needs a 128- or 256-bit key");
  });

  test("the range rule still wins over the mode rule — one message at a time", () => {
    const v = validateSecretCreate(form({ algorithm: "aes", bitLength: "0", mode: "xts" }));
    expect(v.bitLengthReason).toContain("Bit length");
    expect(v.bitLengthReason).not.toContain("XTS");
  });

  test("accepts every triple the pickers can actually produce", () => {
    // The exhaustive guard for anything added to SYMMETRIC_ALGORITHMS,
    // ASYMMETRIC_ALGORITHMS, BIT_LENGTHS or MODE_OPTIONS: walk the whole
    // reachable set and assert nothing in it is refused. The validator refuses
    // GCM/XTS on a 64-bit block cipher, `aes`/192/`xts`, and `xts` next to a
    // key size XTS-AES has no use for while no algorithm is chosen.
    const algorithms = [
      "",
      ...SYMMETRIC_ALGORITHMS.map((o) => o.value),
      ...ASYMMETRIC_ALGORITHMS.map((o) => o.value),
    ];
    const offending: string[] = [];
    let checked = 0;

    for (const algorithm of algorithms) {
      const modes = modeApplies(algorithm)
        ? ["", ...modeOptionsFor(algorithm).map((o) => o.value)]
        : [""];
      for (const mode of modes) {
        for (const bits of ["", ...bitLengthOptionsFor(algorithm, mode).map(String)]) {
          checked += 1;
          const v = validateSecretCreate(form({ algorithm, bitLength: bits, mode }));
          if (v.formInvalid) offending.push(`${algorithm || "-"}/${bits || "-"}/${mode || "-"}`);
        }
      }
    }

    expect(offending).toEqual([]);
    // A guard on the guard: a narrowing bug that emptied the pickers would
    // otherwise pass this test by checking almost nothing.
    expect(checked).toBeGreaterThan(150);
  });
});

/* -------------------------------- generation ------------------------------- */
/*
 * Generated secrets: `crypto.getRandomValues` in the browser, revealed once,
 * stored through the SAME `POST /v1/secrets` these other tests already pin.
 */

/** A `Crypto` stand-in whose `getRandomValues` fills the buffer from a fixed
 *  byte sequence rather than the real RNG, so a test can assert an EXACT
 *  encoded output instead of only a length. Cast through `unknown`: it
 *  implements only the one method these functions call, not the whole
 *  `Crypto` interface (`subtle`, `randomUUID`). */
function fakeCrypto(bytes: number[]): Crypto {
  let offset = 0;
  return {
    getRandomValues: (array: ArrayBufferView) => {
      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < view.length; i++) view[i] = bytes[(offset + i) % bytes.length];
      offset += view.length;
      return array;
    },
  } as unknown as Crypto;
}

describe("canGenerateSecret", () => {
  test("only symmetric and passphrase — the two types real random material makes sense for", () => {
    for (const value of SECRET_TYPE_VALUES) {
      expect(canGenerateSecret(value)).toBe(value === "symmetric" || value === "passphrase");
    }
  });
});

describe("generateSymmetricKey", () => {
  test("uses crypto.getRandomValues, never Math.random", () => {
    const getRandomValues = vi.spyOn(globalThis.crypto, "getRandomValues");
    const random = vi.spyOn(Math, "random");
    generateSymmetricKey("");
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(random).not.toHaveBeenCalled();
    getRandomValues.mockRestore();
    random.mockRestore();
  });

  test("defaults to 32 bytes (256 bits) with no bit length set", () => {
    expect(atob(generateSymmetricKey("")).length).toBe(32);
  });

  test("matches an already-picked byte-aligned bit length exactly, rather than a fixed size Barbican could later disagree with", () => {
    expect(atob(generateSymmetricKey("128")).length).toBe(16);
    expect(atob(generateSymmetricKey("192")).length).toBe(24);
    expect(atob(generateSymmetricKey("256")).length).toBe(32);
  });

  test("falls back to the default rather than force a non-byte-aligned or unset bit length", () => {
    // 521 (P-521) is a legal bit length elsewhere in this form but is not a
    // multiple of 8 — a byte count invented from it would be a number nobody
    // chose, permanent on a resource this console can never edit.
    expect(atob(generateSymmetricKey("521")).length).toBe(32);
    expect(atob(generateSymmetricKey("0")).length).toBe(32);
    expect(atob(generateSymmetricKey("abc")).length).toBe(32);
  });

  test("standard base64, WITH padding — the value decodes back to exactly N bytes", () => {
    const source = fakeCrypto([0]);
    // 32 zero bytes: 10 whole groups ("AAAA" x10) plus one padded remainder.
    expect(generateSymmetricKey("", source)).toBe(`${"A".repeat(43)}=`);
  });

  test("carries no astral or non-ASCII character — the emoji-triggered 500 cannot reach it", () => {
    const value = generateSymmetricKey("256");
    expect(value).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});

describe("generatePassphrase", () => {
  test("uses crypto.getRandomValues, never Math.random", () => {
    const getRandomValues = vi.spyOn(globalThis.crypto, "getRandomValues");
    const random = vi.spyOn(Math, "random");
    generatePassphrase();
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(random).not.toHaveBeenCalled();
    getRandomValues.mockRestore();
    random.mockRestore();
  });

  test("strips +, / and = — readable, unlike the symmetric key's byte-exact base64", () => {
    // 24 bytes (`PASSPHRASE_BYTES`), chosen to produce both characters in the
    // raw encoding.
    const source = fakeCrypto([
      0xfb, 0xff, 0xbf, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
    const raw = "+/+/AAECAwQFBgcICQoLDA0ODxAREhMU";
    expect(generatePassphrase(source)).toBe(raw.replace(/[+/=]/g, ""));
  });

  test("carries no astral or non-ASCII character", () => {
    expect(generatePassphrase()).toMatch(/^[A-Za-z0-9]+$/);
  });

  test("two calls never collide", () => {
    // Not a statistical proof, just a guard against a source that was
    // accidentally seeded to a constant.
    expect(generatePassphrase()).not.toBe(generatePassphrase());
  });
});
