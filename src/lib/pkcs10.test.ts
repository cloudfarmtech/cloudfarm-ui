/**
 * @vitest-environment node
 */
/**
 * pkcs10 — the DER encoder is asserted BYTE-EXACT against hand-computed
 * expectations, then the assembled request is re-parsed by a generic TLV walker
 * written independently of the encoder (it knows nothing about our constants),
 * so a wrong tag or length cannot pass by agreeing with itself.
 *
 * The end-to-end shape is also checkable outside these tests: a request from
 * `generateClientKeyAndCsr` passes `openssl req -verify` and is accepted by
 * Magnum's certificate-signing endpoint.
 */
import { describe, it, expect } from "vitest";

import {
  assembleCertificationRequest,
  buildCertificationRequestInfo,
  bytesToBase64,
  concatBytes,
  derLength,
  derToPem,
  generateClientKeyAndCsr,
  tlv,
} from "./pkcs10";

/* ---- an independent DER reader, used only to check the encoder's output ---- */

interface Node {
  tag: number;
  content: Uint8Array;
  children?: Node[];
}

function readTlv(bytes: Uint8Array, offset = 0): { node: Node; next: number } {
  const tag = bytes[offset];
  const first = bytes[offset + 1];
  let length = first;
  let headerEnd = offset + 2;
  if (first > 0x80) {
    const count = first & 0x7f;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[offset + 2 + i];
    headerEnd = offset + 2 + count;
  }
  const content = bytes.subarray(headerEnd, headerEnd + length);
  const constructed = (tag & 0x20) !== 0;
  return {
    node: { tag, content, children: constructed ? readSequence(content) : undefined },
    next: headerEnd + length,
  };
}

function readSequence(bytes: Uint8Array): Node[] {
  const out: Node[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const { node, next } = readTlv(bytes, offset);
    out.push(node);
    offset = next;
  }
  return out;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("derLength", () => {
  it("uses the short form below 128", () => {
    expect([...derLength(0)]).toEqual([0x00]);
    expect([...derLength(1)]).toEqual([0x01]);
    expect([...derLength(127)]).toEqual([0x7f]);
  });

  it("switches to the long form at 128 and grows a byte at a time", () => {
    expect([...derLength(128)]).toEqual([0x81, 0x80]);
    expect([...derLength(255)]).toEqual([0x81, 0xff]);
    expect([...derLength(256)]).toEqual([0x82, 0x01, 0x00]);
    expect([...derLength(65535)]).toEqual([0x82, 0xff, 0xff]);
    expect([...derLength(65536)]).toEqual([0x83, 0x01, 0x00, 0x00]);
  });
});

describe("tlv / concatBytes", () => {
  it("writes tag, length and value in order", () => {
    expect([...tlv(0x04, Uint8Array.of(0xaa, 0xbb))]).toEqual([0x04, 0x02, 0xaa, 0xbb]);
  });

  it("carries the long-form length through for a body over 127 bytes", () => {
    const body = new Uint8Array(200).fill(0x41);
    const out = tlv(0x30, body);
    expect([...out.subarray(0, 3)]).toEqual([0x30, 0x81, 0xc8]);
    expect(out).toHaveLength(203);
  });

  it("concatenates in argument order", () => {
    expect([...concatBytes(Uint8Array.of(1, 2), new Uint8Array(0), Uint8Array.of(3))]).toEqual([
      1, 2, 3,
    ]);
  });
});

describe("buildCertificationRequestInfo", () => {
  // A stand-in SubjectPublicKeyInfo: the real one is spliced in verbatim from
  // exportKey, so what matters is that it survives untouched.
  const SPKI = Uint8Array.of(0x30, 0x03, 0x02, 0x01, 0x07);

  it("emits version, subject, the SPKI verbatim and the required empty attributes", () => {
    const info = buildCertificationRequestInfo(SPKI, {
      commonName: "admin",
      organization: "system:masters",
    });

    const { node } = readTlv(info);
    expect(node.tag).toBe(0x30);
    const [version, subject, spki, attributes] = node.children!;

    expect([version.tag, ...version.content]).toEqual([0x02, 0x00]);
    expect(spki.tag).toBe(0x30);
    expect([...spki.content]).toEqual([0x02, 0x01, 0x07]);
    // [0] IMPLICIT SET OF Attribute, present and empty — omitting it is the
    // classic way to produce a CSR every CA rejects.
    expect(attributes.tag).toBe(0xa0);
    expect(attributes.content).toHaveLength(0);

    // Name ::= SEQUENCE OF RDN, each a SET of one AttributeTypeAndValue.
    const [cn, o] = subject.children!;
    expect(cn.tag).toBe(0x31);
    const cnAttr = cn.children![0].children!;
    expect([...cnAttr[0].content]).toEqual([0x55, 0x04, 0x03]); // 2.5.4.3
    expect(cnAttr[1].tag).toBe(0x0c); // UTF8String
    expect(text(cnAttr[1].content)).toBe("admin");

    const oAttr = o.children![0].children!;
    expect([...oAttr[0].content]).toEqual([0x55, 0x04, 0x0a]); // 2.5.4.10
    expect(text(oAttr[1].content)).toBe("system:masters");
  });

  it("omits the organization RDN when no organization is given", () => {
    const info = buildCertificationRequestInfo(SPKI, { commonName: "reader" });
    const subject = readTlv(info).node.children![1];
    expect(subject.children).toHaveLength(1);
    expect(text(subject.children![0].children![0].children![1].content)).toBe("reader");
  });
});

describe("assembleCertificationRequest", () => {
  it("wraps info + sha256WithRSAEncryption + a BIT STRING signature", () => {
    const info = tlv(0x30, Uint8Array.of(0x02, 0x01, 0x00));
    const signature = Uint8Array.of(0xde, 0xad, 0xbe, 0xef);
    const [, algorithm, bits] = readTlv(
      assembleCertificationRequest(info, signature),
    ).node.children!;

    expect([...algorithm.content.subarray(0, 11)]).toEqual([
      0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b,
    ]);
    expect(bits.tag).toBe(0x03);
    // A BIT STRING leads with its "unused bits" octet — zero for a whole-byte
    // signature. Dropping it shifts every following byte and voids the request.
    expect(bits.content[0]).toBe(0x00);
    expect([...bits.content.subarray(1)]).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });
});

describe("bytesToBase64 / derToPem", () => {
  it("base64-encodes raw bytes", () => {
    expect(bytesToBase64(Uint8Array.of(0x68, 0x69))).toBe("aGk=");
  });

  it("survives a body past the String.fromCharCode argument limit", () => {
    const big = new Uint8Array(200_000).fill(0x41);
    expect(bytesToBase64(big)).toBe(btoa("A".repeat(200_000)));
  });

  it("wraps the body at 64 columns between the labelled guards", () => {
    const pem = derToPem(new Uint8Array(100).fill(0x00), "CERTIFICATE REQUEST");
    const lines = pem.trimEnd().split("\n");
    expect(lines[0]).toBe("-----BEGIN CERTIFICATE REQUEST-----");
    expect(lines.at(-1)).toBe("-----END CERTIFICATE REQUEST-----");
    for (const line of lines.slice(1, -1)) expect(line.length).toBeLessThanOrEqual(64);
    expect(lines.slice(1, -1).join("")).toBe(bytesToBase64(new Uint8Array(100)));
  });
});

describe("generateClientKeyAndCsr", () => {
  it("produces a PKCS#8 key and a self-signed request whose signature verifies", async () => {
    const { csrPem, clientKeyPem } = await generateClientKeyAndCsr({
      commonName: "admin",
      organization: "system:masters",
    });

    expect(clientKeyPem.startsWith("-----BEGIN PRIVATE KEY-----")).toBe(true);
    expect(csrPem.startsWith("-----BEGIN CERTIFICATE REQUEST-----")).toBe(true);

    const der = Uint8Array.from(
      atob(csrPem.replace(/-----[^-]+-----|\s/g, "")),
      (c) => c.charCodeAt(0),
    );
    const [requestInfo, , signatureBits] = readTlv(der).node.children!;

    // Re-wrap the parsed CertificationRequestInfo and check the embedded
    // signature over it with the request's OWN public key — the check a CA
    // makes. Importing the SPKI also proves it survived the splice intact.
    const spki = requestInfo.children![2];
    const publicKey = await crypto.subtle.importKey(
      "spki",
      tlv(spki.tag, spki.content) as BufferSource,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      signatureBits.content.subarray(1) as BufferSource,
      tlv(requestInfo.tag, requestInfo.content) as BufferSource,
    );
    expect(verified).toBe(true);
  }, 20_000);

  it("carries the requested subject into the encoded request", async () => {
    const { csrPem } = await generateClientKeyAndCsr({
      commonName: "admin",
      organization: "system:masters",
    });
    const der = Uint8Array.from(
      atob(csrPem.replace(/-----[^-]+-----|\s/g, "")),
      (c) => c.charCodeAt(0),
    );
    const subject = readTlv(der).node.children![0].children![1];
    const values = subject.children!.map((r) => text(r.children![0].children![1].content));
    expect(values).toEqual(["admin", "system:masters"]);
  }, 20_000);
});
