/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { pemToDer, PrivateKeyFormatError, privateKeyPemToPkcs8Der } from "./index";

// Generated once with:
//   openssl req -x509 -newkey rsa:2048 -keyout k.pem -out c.pem -days 36500 \
//     -nodes -subj "/CN=lb-tls.fixture.test"
// Reused from pkcs12.test.ts's fixture set — already PKCS8. Openssl-generated
// throwaway fixture, subject "/CN=lb-tls.fixture.test".
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const PKCS8_RSA_KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDGD/e7LRH3+06G
/jwlYwrPsGmruJZQG2KuBEnaEKP7SMrnNa8rRmQvWGl/sUbUgicO4sV1wGysV1JN
bBkxUEoFkMX/2XjXffibm+J5tYgg5Lbw8ET9nTxbq7E6/5NI5emS62RmOy3jv04Z
X5ThCI7rXJIwbM/Oi3GnKHakk1SPpAFEEuxUVBxJbvDE+DQcwVYwb2i/dYPqqK2T
e4zrDURDnclu41fm/7JePXxxwSu/6F+hrakAJOJ/rgD4U14VZlEe9cTuSdHv1G8T
O+hvx7rylKwSglf9mTRTe1bx/VAMfURE5OYMxU9Wj67quQmXgO8Tq+jIrjldDIEl
nuEnAtQ7AgMBAAECggEAIWAEc0aTfhGbeHTz5qrrYfcMv3KR5brPpJo1ZakjMM9h
3Zc2xtiMPkwsLufNEzdBZKlC8+YyidIHHOPH1P7+EjUEoGnhipKAJ5ybi73SzBQu
XahnP8NUre/fJB14ELMpamf/GZkEURnmC7GHEWqTRsbpHX7gf6IQy0WuxGnNOIzy
xmmhOjWu3cDlf5CxrlBODWFx1W0VaPO2J3b4TaMesASR006ke7CWwkbhkMNmxJfE
44LJ8lXsdv485aaLX2d1qHx5gaYwrCIWpPT4cRIdi1bkwbkrd4Wv8lH2lQEU5w8w
BtjQacQOdJv5+iI6IC7reflG2nkVxmU3bGwCMpseVQKBgQDz2lCLbZxD++nNV5+G
wYcPo0KCP3cl11r1XP6HzvqnWQ97sHA0/Npz1soT3PMRrrFOTlPiUmUSAuJF/fmd
WCl0oLbH9fOs1cGVrE8nApoawn9HDDiLVU+uAXf2GMNQlLmjIrhly1XYAE9d+Sfs
pyZAta5p4JDgMm2QWatXEHdvjwKBgQDP7bg7ysaES89nl4gNtU8+94qvnDfuCmBG
B8yAaD9YSRgGpocTsz1OsH1YYs3ncKCid5/7HILpKmfYg2ALxwkepzQyksmOUyOs
F/etG3mrJFUMLjI4S03uCEDPdSxen2+8NUpRQRCyZf4k09gQckV6dKTSExUIOvO9
ucF6Jf+6lQKBgQCq+uh+2tw2zuugj0/LrOaGkHKR4O4qGlYstIfDsd0OeePhVlVW
0fRaRMBsLQBB5btsrH8ksaEsf9koOmxLZwWqQQXoLwwso7SYvbjCIZDsMnQL3QXI
rIix+VWjuLk6Rw3i1PV2apxGV/FOcuULiifIN5uToWHz0WgBTt5UrbcRAQKBgQC2
mquIfy1WNAnCjTZj643b26OFU+leeOhRuDmlr2eqDg82j/rily/JMn/yJltz3NqF
tA7ghgqF4MLwR3gK/9IHhIn3vCecgXE7ipTuBsoUPcUe/FcIT0HyQHdCekHsG5MS
M66/qyeRtLa7+vuufdx8jYHOKAn5f2Rdg4vhzQtH/QKBgQC1hWJ04csgRdV3xLQz
8AjZAop4ykQyAH5UQXgBZ5RRPQp8ONasIE/vPk1guPPITk0QsVW5Ib8XIdghgAC1
wZmbEWrey+jdyP4b4kY2lXqn9hiXeTUj5lp8CfR9huuS47SAyWSQQ8stRakbQST8
tAQIJjZ1ZdWoCKVRd+TTA9yctA==
-----END PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, no certificate subject

// Generated once with:
//   openssl genrsa -traditional -out rsa-pkcs1.pem 2048
// Openssl-generated throwaway fixture, no certificate subject (raw `genrsa`
// output).
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const PKCS1_RSA_KEY_PEM = `-----BEGIN RSA PRIVATE KEY-----
MIIEpQIBAAKCAQEAu6aF/I//lzzyS7mYuIYhgfaF8wOH4x/alLCV691n5Aitut8L
Za8g4Oh2ZHhflLxBTFg77zimlRV6JbkmITGkUppZmLcnOf+NODs9uFG6h5wT2gsC
0A3RvgDDPV3Hrqsqvdg5FeQqot7nV3atjY0HrKzqfouWcNHou1ZlbB/2QI6P5YmE
HQM0/S4oza/xE2QgmUM7PYbPzKhvdadCcN4VqtkwENOHpuPk5QUkewrstmWWgsNc
ur1GAnOXZaSUJd46WR0UaiJoTqb6JNVrBU85r0gBbpJ3PqRYJQ6KUbU1UbbJK5YI
rephYktLZmF7ucX3UlNvb2d4mjFlw/SY49QFrQIDAQABAoIBABQwAYkeyr3wAhcQ
c/QiBffP2DBBKHzQP/kwGCjkTFl1b49DkJvTX+OiTp5Xbtz29cVrVqNRQmaWhWoK
haYbi5SRY2MxDQjJy90JToYGUN1m9qHF/nr4iaB5v4daD/HkGziKSvXmconMFjJM
I7avPeyfO6j6hmhDxNhmnomn1Ju0KwBHxYKqK3lbXIXsr73Wdbts0vQ6ivda1hEx
99wu487Wd+KiqRZ/x+QLTGPNDW0Gc4tMv3h/EPUw3iAQ5E+u1lDUplDaKkNnmms8
curkd7QYOryXJr8o69WrfdTZT0kMQztPSllXtYNbEz9vuwBAg0oNVpvaTdHXU20V
VaaByvcCgYEA+0V6JbxMh6l9Gyqx89mjZ+4zgjDzCtxokT+QrV0RisXF53RS4S9b
FAYMuyeIv5ge0IgzpveyR0ee7odgdqyzyPhVVfVGnHnLrL6UXhNB9HRaCWEoc8cs
7YhVsTCHNJS/InynYDjcd0impRJj5YS3HhWID4ImgLiteHZ6rZLXHvsCgYEAvy6L
9D9bVeSJPokBTjHibqMpfSL2Tl+i0G5B+Fww5vxNqUNvCDTNaJQOmVLgC9HU0ENs
hCwjr+kmWDDjPvKripIboberMRiYyi7L0eAxFhR/mCEZEUVoYnBy7yg39wfRUPjg
LtV0NBi2zPqm4ck8iuW84aKtYdOjzAc+hsyfrXcCgYEAh6IJPTVXWiNzFKcHR8nD
GubJhw1FJCe1ijH1tp72SSJYoYd49XTKhRR+6sd8WW+TspzSxN4PrcpLUBZjS6wN
n/3skmnDo9NazfRRwjZC8+GaeFWpsFVjOxTMrMi1MvzX75W6A4at+vWMfq5enhX1
gpe8yiJHBlSpzsyli+wnkuECgYEAnNLSzP03r+JyzlBWOM1kv3qp6tNGFg4PIUiA
ZvlAyAlIr0L4jlO590IUI6M+05NBLcFQ/66xa3gmEwuvLRCktFubvPFLxU827gqq
+LMdsM4JyEHGLUuxD6bMMO/d0I6iHfi49NH1q1JmiQhG4klPl2RSpwfpj6iq4Q9E
NBEgHosCgYEAmRcPI85PzNW5gYWz91sYGSJvFm/1/GjNUqF5kpNmo1AIGm19NVlA
NSnH9LB1QnREgzYPKM0VlYdW8GccXvEg9uxXH4zGQYvr8sNLOR5USl+DOjw4LK8S
DOuAZapjKrdM60+o1L9+iyVNz9HwCv2nX6OhKwKBrdaIbGKFqcQjo8I=
-----END RSA PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, no certificate subject

// Generated once with:
//   openssl ecparam -name prime256v1 -genkey -noout -out ec-sec1.pem
// Openssl-generated throwaway fixture, no certificate subject (raw
// `ecparam -genkey` output).
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const SEC1_EC_KEY_PEM = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIA6MAR+zyrYMgHTQB7BQXQRFyFaJlHE8dvs40iM8+qb0oAoGCCqGSM49
AwEHoUQDQgAEBY94U8HAMeS/i64nE4c3RdCfv8B9NkBMt8YQvo8kfqG3ZCheWLDs
NHZ5Vzg2V76uuijjL5veGUro7aE6PIN+Mg==
-----END EC PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, no certificate subject

// Generated once with:
//   openssl pkcs8 -topk8 -in rsa-pkcs1.pem -out enc.pem -passout pass:secret
// Openssl-generated throwaway fixture, encrypted with a hardcoded "secret"
// passphrase used only in this test.
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const ENCRYPTED_KEY_PEM = `-----BEGIN ENCRYPTED PRIVATE KEY-----
MIIFNTBfBgkqhkiG9w0BBQ0wUjAxBgkqhkiG9w0BBQwwJAQQbZRSAP01CxQRoxwp
Zwt7OwICCAAwDAYIKoZIhvcNAgkFADAdBglghkgBZQMEASoEEGE1kobdyGI2JAy7
y+maiGIEggTQwz6AfO5a6++H2EzY2vUR4121WdEqwPel/urncapXudgd59Fz+OfX
4rSD3oPITvgH0wOeasnYvJb5xhlXTPktKAPcxgre90jibj3suPmOYKxG7tUw3s/6
thgc5renT+iVtOumEsNPYtnVZ33orczcBsqemmJoPu5h3mGuXQUM+9fTp8QqWHkz
9FUXSJJ/+MrLRW3o1ausSKsNoTNOUOzCGeBnwXwdiT/Klmd18IOnFVSnboKBqQyV
7uuw+StUDepyOZkA2vWAXXq4w3Jq9/9oV42l7cXDwfDEoGRwepPAnNTKvas6FxEd
hx3lywopZKfWrCHwt9iSIWPGLBG7qdSHyeoD5RrLdC+TpjlsfcwofVQtUohENuQ8
+Cmz6dNMrdYd1Ai4y+uCVc+wVrhXMDdm9gex8As45XNOLG5d7pMqKNcxCsJwc02c
/70tYIptA7ARtg5YlskDHcC/763rRLTmjxwR+L58JkXhmDeA4d7q5XW3qlq1KNsv
GdpA5ToPxqkqAMrpKqEH48bjydOzl0KA0U18cb3MQvKubzGCYhq2j0eluvkSFPzT
sjpKuqMdhOu8Z0kssPVuukbkh5akWqCRr4DbIb8JygYMUtSpvLek8H5DcrA5xtV/
2TfU7hemrQAaEJ9DWdZeppCqZCqoBU3P3svXe7SXs80fWW0qwUbv4cZ+Ua/iAbWR
OICdOuKLhVIGe/1oK0yzufsP7rOCY27BFnWu0qL8afu1rTYVwpeGo4WZ/QjFhLC9
zf9r4wqRKuSj3o5DLM3C8yKxatLvwAGGuyOX3TSKa9wwRhXkynA94GaxhS0lEYrL
yDzUeTtNNqCDPf+WS8fkXCxFodDxEifkNtHHcgm/Z4ZeI6HsPkl9BFkpmOIa0sl2
ylVYH+hIeN2eaUAQfG4dgsffnueWBDkoJft4WItIhqZqoWWWmxqBGLCtO2pcQrM3
Ex0uPcdbsH5YJXZ3SsyT/k3W8w8/nWZdjYz2FXNBduhWS7bw2TCy8v9oaRD9rBYC
yrmDlZTt+kHtKF0vwifK/JSSn/tHLjjcvLkZtOLvG34Mh9hdpVwqpYFYFVGGev3U
BethYalE+YXSKJsdngGDyFwnPkjymHrkUFG0tCbnGrUFvEgo7GMaFCqbAsWaRAHf
bhiXNpf2ZJebembTPaEIEo+21CHLWXrzgm99em+4C6kHzBxdOISZdr3o0pydCy9g
GOHP7+CvltuPYSpVyJYhtpSFsUqwWbG7XehAMuAuHIiA5KbWA8rL5rOFBFrzVqwb
N3fFt+0iVMoN/gNkCA8L7RBV36ZsSQYNGcLOeS4ONubJb/3VlpE2EMXsp2Ozwk0p
nz7Vov7OsYTAN3osGB+ruQ1PBbuXIf4AZHdMid8I1S9WeVdLchj67hA411rs1fnm
nBKFSQPu3qvW0JGhkFVrbKE/CxlWKgmdoSrdwIqHS8X6enz2gt5OcyO7YZQTXKDB
RCGOVB2nicUThdJKLdsn6jeSdnAaNfYJ6Yo+CP5Yg/OOHWKDTHWmeORcFfPT92c6
xAgagU5ZOEvNttpggcF9XUA7Ra9NZGRKF8/s6gFlg9r2gSu0Jl07QInvz1mQ/wPu
0Y3JYWANjFO/CHYCPylP1k+DkOI82vE+IEUi5xMMfV3lIihBkJ3KnIw=
-----END ENCRYPTED PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, encrypted with a hardcoded test-only passphrase

describe("privateKeyPemToPkcs8Der", () => {
  it("returns PKCS8 DER unchanged for an already-PKCS8 key", async () => {
    const der = await privateKeyPemToPkcs8Der(PKCS8_RSA_KEY_PEM);
    expect(der).toEqual(pemToDer(PKCS8_RSA_KEY_PEM));
  });

  it("converts a PKCS1 RSA key to PKCS8 with the rsaEncryption algorithm", async () => {
    const pkijs = await import("pkijs");
    const der = await privateKeyPemToPkcs8Der(PKCS1_RSA_KEY_PEM);
    const info = pkijs.PrivateKeyInfo.fromBER(der.slice().buffer as ArrayBuffer);
    expect(info.privateKeyAlgorithm.algorithmId).toBe("1.2.840.113549.1.1.1");
  });

  it("converts a SEC1 EC key to PKCS8, preserving its curve", async () => {
    const pkijs = await import("pkijs");
    const asn1js = await import("asn1js");
    const der = await privateKeyPemToPkcs8Der(SEC1_EC_KEY_PEM);
    const info = pkijs.PrivateKeyInfo.fromBER(der.slice().buffer as ArrayBuffer);
    expect(info.privateKeyAlgorithm.algorithmId).toBe("1.2.840.10045.2.1");
    const curve = info.privateKeyAlgorithm.algorithmParams;
    expect(curve).toBeInstanceOf(asn1js.ObjectIdentifier);
    if (curve instanceof asn1js.ObjectIdentifier) {
      expect(curve.valueBlock.toString()).toBe("1.2.840.10045.3.1.7"); // prime256v1
    }
  });

  it("rejects a password-protected key with our own actionable message", async () => {
    await expect(privateKeyPemToPkcs8Der(ENCRYPTED_KEY_PEM)).rejects.toBeInstanceOf(
      PrivateKeyFormatError,
    );
    await expect(privateKeyPemToPkcs8Der(ENCRYPTED_KEY_PEM)).rejects.toThrow(
      /password-protected/i,
    );
  });

  it("rejects a PEM block that is not a private key at all", async () => {
    const certificateBlock =
      "-----BEGIN CERTIFICATE-----\nMIIBIjANBgkq\n-----END CERTIFICATE-----";
    await expect(privateKeyPemToPkcs8Der(certificateBlock)).rejects.toBeInstanceOf(
      PrivateKeyFormatError,
    );
    await expect(privateKeyPemToPkcs8Der(certificateBlock)).rejects.toThrow(
      /does not look like a private key/i,
    );
  });

  it("rejects input with no PEM structure at all", async () => {
    await expect(privateKeyPemToPkcs8Der("hello")).rejects.toBeInstanceOf(PrivateKeyFormatError);
  });
});
