/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { buildPkcs12, Pkcs12PasswordProtectedError, parsePkcs12, pemToDer } from "./index";
import { assertKeyMatchesCertificate } from "./pkcs12";

// Generated once with:
//   openssl req -x509 -newkey rsa:2048 -keyout k.pem -out c.pem -days 36500 \
//     -nodes -subj "/CN=lb-tls.fixture.test"
// Committed as a fixture so the test needs no key generation at run time.
const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDHzCCAgegAwIBAgIUeedTXi+sblASlJ683sxk3dSp8HIwDQYJKoZIhvcNAQEL
BQAwHjEcMBoGA1UEAwwTbGItdGxzLmZpeHR1cmUudGVzdDAgFw0yNjA4MjcxMjAx
MDFaGA8yMTI2MDgwMzEyMDEwMVowHjEcMBoGA1UEAwwTbGItdGxzLmZpeHR1cmUu
dGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAMYP97stEff7Tob+
PCVjCs+waau4llAbYq4ESdoQo/tIyuc1rytGZC9YaX+xRtSCJw7ixXXAbKxXUk1s
GTFQSgWQxf/ZeNd9+Jub4nm1iCDktvDwRP2dPFursTr/k0jl6ZLrZGY7LeO/Thlf
lOEIjutckjBsz86LcacodqSTVI+kAUQS7FRUHElu8MT4NBzBVjBvaL91g+qorZN7
jOsNREOdyW7jV+b/sl49fHHBK7/oX6GtqQAk4n+uAPhTXhVmUR71xO5J0e/UbxM7
6G/HuvKUrBKCV/2ZNFN7VvH9UAx9RETk5gzFT1aPruq5CZeA7xOr6MiuOV0MgSWe
4ScC1DsCAwEAAaNTMFEwHQYDVR0OBBYEFI+20k6WoP8fL1t844aRH5m/Ic0bMB8G
A1UdIwQYMBaAFI+20k6WoP8fL1t844aRH5m/Ic0bMA8GA1UdEwEB/wQFMAMBAf8w
DQYJKoZIhvcNAQELBQADggEBAI1UQgeU7L5ZdfTXYelm6RV6nkrMe4bxgxjLjdDo
JQ+Cq2CGsHcMULKMpoTTbMLcx+C5tyG7VhAg7RKYHJfeF9xQfSirZYsyI/ltWlW6
NytT5aA8V2r/1MuY/HabTwK25h4g2y9mtq2ZH4F0TTVzLs5IrO+uazIOdHf7Vuvg
lFrVfsAHJL0iEBjWgtK3kBUdhALiOr4SoFOIzy174jrlmGmyo7SQBiWEe5l2TGCo
576qh4/FgjxW19c96+JPbLFmmxTBuAk+UmhywpGKc0glwFzQcnywyKNuKdv/wvSP
BBXZLFYo/ZDUrYss6w4TTQ92x08NMDzq0WN5BxVATWUBVEY=
-----END CERTIFICATE-----`;

// Openssl-generated throwaway fixture, subject "/CN=lb-tls.fixture.test".
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const KEY_PEM = `-----BEGIN PRIVATE KEY-----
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
-----END PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, subject "/CN=lb-tls.fixture.test"

const CA_PEM = `-----BEGIN CERTIFICATE-----
MIIDGzCCAgOgAwIBAgIUJe1wBaTi7UM2P6kJO8ZLGe64tuUwDQYJKoZIhvcNAQEL
BQAwHDEaMBgGA1UEAwwRbGItdGxzLmZpeHR1cmUuY2EwIBcNMjYwODI3MTIwMTA1
WhgPMjEyNjA4MDMxMjAxMDVaMBwxGjAYBgNVBAMMEWxiLXRscy5maXh0dXJlLmNh
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp0xFAUdxVFhaNggqYf3z
rUdkKxrEP70r6jfE3gSBRMCvH3fvoz28u/XkE8/Vb7z4L/VXt7rBRSvavg2KdhIn
l3HNfQPnwjYqXSF+OhodzjjezcuF5CesuD8JfJgrIgHnBRPB8/u0KDgA1vHCsKnU
KA4SU4fWlrkcctxNi7p3VYsTAYfRcfLG0ye2+TqQIFigTuDVrw4lqb8NzeuZCLJ9
MEwvjaPasFZmCYyqiBeQhdDLRoS/HyaZXRZQ/0IVmFcdJc8dm9MOJcdKbtuI7URr
xBLmbwv8b/C2qXxQXGJsfOCag5RY/0wNl+5978+CA+gnhSDx0Ft9X7N9EgMAlWI/
SQIDAQABo1MwUTAdBgNVHQ4EFgQUYwXEROz6Bs7Ckv0E509GLVCFiM0wHwYDVR0j
BBgwFoAUYwXEROz6Bs7Ckv0E509GLVCFiM0wDwYDVR0TAQH/BAUwAwEB/zANBgkq
hkiG9w0BAQsFAAOCAQEAUEOKafsnu0cVXDB+bb3zGA5CO+qzDUhNfUyPe5umeg+Y
e+0q+YKpnpVHw6D2RnKZzwQLEpL1+GQRlytgA4F8D40B8nb+ksshww0MgAQ3vR0n
sHxWx2IwFGgRBGFSQygfXH5VI+2oudbpNwNefC/9OGro/VG6/gl3h/ya9S5GqTqm
0FCkiuw24Xf1jX5ZkqJEz77t8GAGfqwkDoJipLyAsqbhhUtFsHWjI1HxBrgQdasu
qY3VEBLlvD3w9PVwiv/G4P7XxeHlCYEy76/2qfxoHbGg1OuQWURjQ7ltTwUE8PyY
McAW3oJt9IUpS7L0N/p4UWQ27j/sgMyrgpyVVI1ziQ==
-----END CERTIFICATE-----`;

// Generated once with:
//   openssl pkcs12 -export -in c.pem -inkey k.pem -out enc.p12 -passout pass:secret
// A real password-protected bundle, base64-encoded, so `parsePkcs12` is
// exercised against bytes it can genuinely not read without a password —
// not a hand-rolled ASN.1 shape that only resembles one.
const ENCRYPTED_PKCS12_BASE64 =
  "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";

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Flips the last byte of a PKCS8ShroudedKeyBag's ciphertext inside a real
 * PKCS12 bundle, without changing anything else about it.
 *
 * This exists to prove the shrouded-key-bag branch in `parsePkcs12` is not a
 * no-op, without ever reading the recovered key out through the module's
 * public surface (which deliberately never exposes key material): a bundle
 * whose shrouded key genuinely decrypts must be rejected once that same
 * ciphertext is corrupted, and accepted when it is not. The location of the
 * key's own bag attributes and cert bags is untouched, so any behaviour
 * difference between the intact and corrupted bytes comes from the key
 * decrypt attempt alone.
 *
 * Flipping the LAST byte of a CBC ciphertext corrupts exactly the final
 * plaintext block's PKCS7 padding on decrypt, which WebCrypto's AES-CBC
 * rejects deterministically -- there is no plausible byte value at that
 * position that still forms valid padding by chance in a 1232-byte key body.
 */
async function corruptShroudedKeyCiphertext(bytes: Uint8Array): Promise<Uint8Array> {
  const pkijs = await import("pkijs");
  const OID_CONTENT_DATA_LOCAL = "1.2.840.113549.1.7.1";
  const OID_SHROUDED_KEY_BAG_LOCAL = "1.2.840.113549.1.12.10.1.2";

  const pfx = pkijs.PFX.fromBER(bytes.slice().buffer as ArrayBuffer);
  await pfx.parseInternalValues({ checkIntegrity: false, password: new ArrayBuffer(0) });
  const contents = pfx.parsedValue!.authenticatedSafe!;
  const params = contents.safeContents.map((ci) =>
    ci.contentType === OID_CONTENT_DATA_LOCAL ? {} : { password: new ArrayBuffer(0) },
  );
  await contents.parseInternalValues({ safeContents: params });

  for (const sc of contents.parsedValue?.safeContents ?? []) {
    for (const bag of sc.value.safeBags) {
      if (bag.bagId !== OID_SHROUDED_KEY_BAG_LOCAL) continue;
      const shroudedBag = bag.bagValue as InstanceType<typeof pkijs.PKCS8ShroudedKeyBag>;
      const ciphertext = new Uint8Array(shroudedBag.encryptedData.valueBlock.valueHexView);
      const haystack = Buffer.from(bytes);
      const offset = haystack.indexOf(Buffer.from(ciphertext));
      if (offset === -1) throw new Error("test setup error: ciphertext not found in bundle bytes");
      const corrupted = new Uint8Array(bytes);
      const lastByteOffset = offset + ciphertext.length - 1;
      corrupted[lastByteOffset] ^= 0xff;
      return corrupted;
    }
  }
  throw new Error("test setup error: no shrouded key bag found in this bundle");
}

// Three real bundles covering every shape parsePkcs12 must tell apart --
// all built from the same leaf/key/intermediate as CERT_PEM/KEY_PEM/CA_PEM,
// so any difference in behaviour comes from the encryption shape alone.
//
// Generated with:
//   openssl pkcs12 -export -inkey k.pem -in c.pem -certfile ca-c.pem \
//     -out unencrypted.p12 -passout pass: -keypbe NONE -certpbe NONE -macalg sha256
//   openssl pkcs12 -export -inkey k.pem -in c.pem -certfile ca-c.pem \
//     -out empty-password.p12 -passout pass:
//   openssl pkcs12 -export -inkey k.pem -in c.pem -certfile ca-c.pem \
//     -out real-password.p12 -passout pass:secret
//
// `empty-password.p12` is the one that matters most: it is plain
// `-passout pass:` with no other flags -- the exact command this product's
// own import dialog prints, and OpenSSL 3.x encrypts it by default (the
// certificates' SafeContents as PKCS7 EncryptedData, the key as a shrouded
// PKCS8ShroudedKeyBag) even though the password is empty. Octavia's
// `load_pkcs12(data, None)` opens this bundle without complaint.
const UNENCRYPTED_PKCS12_BASE64 =
  "MIIMYQIBAzCCDA8GCSqGSIb3DQEHAaCCDAAEggv8MIIL+DCCBtoGCSqGSIb3DQEHAaCCBssEggbHMIIGwzCCA3MGCyqGSIb3DQEMCgEDoIIDOzCCAzcGCiqGSIb3DQEJFgGgggMnBIIDIzCCAx8wggIHoAMCAQICFHnnU14vrG5QEpSevN7MZN3UqfByMA0GCSqGSIb3DQEBCwUAMB4xHDAaBgNVBAMME2xiLXRscy5maXh0dXJlLnRlc3QwIBcNMjYwODI3MTIwMTAxWhgPMjEyNjA4MDMxMjAxMDFaMB4xHDAaBgNVBAMME2xiLXRscy5maXh0dXJlLnRlc3QwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDGD/e7LRH3+06G/jwlYwrPsGmruJZQG2KuBEnaEKP7SMrnNa8rRmQvWGl/sUbUgicO4sV1wGysV1JNbBkxUEoFkMX/2XjXffibm+J5tYgg5Lbw8ET9nTxbq7E6/5NI5emS62RmOy3jv04ZX5ThCI7rXJIwbM/Oi3GnKHakk1SPpAFEEuxUVBxJbvDE+DQcwVYwb2i/dYPqqK2Te4zrDURDnclu41fm/7JePXxxwSu/6F+hrakAJOJ/rgD4U14VZlEe9cTuSdHv1G8TO+hvx7rylKwSglf9mTRTe1bx/VAMfURE5OYMxU9Wj67quQmXgO8Tq+jIrjldDIElnuEnAtQ7AgMBAAGjUzBRMB0GA1UdDgQWBBSPttJOlqD/Hy9bfOOGkR+ZvyHNGzAfBgNVHSMEGDAWgBSPttJOlqD/Hy9bfOOGkR+ZvyHNGzAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQCNVEIHlOy+WXX012HpZukVep5KzHuG8YMYy43Q6CUPgqtghrB3DFCyjKaE02zC3Mfgubchu1YQIO0SmByX3hfcUH0oq2WLMiP5bVpVujcrU+WgPFdq/9TLmPx2m08CtuYeINsvZratmR+BdE01cy7OSKzvrmsyDnR3+1br4JRa1X7AByS9IhAY1oLSt5AVHYQC4jq+EqBTiM8te+I65ZhpsqO0kAYlhHuZdkxgqOe+qoePxYI8VtfXPeviT2yxZpsUwbgJPlJocsKRinNIJcBc0HJ8sMijbinb/8L0jwQV2SxWKP2Q1K2LLOsOE00PdsdPDTA86tFjeQcVQE1lAVRGMSUwIwYJKoZIhvcNAQkVMRYEFKaQupn1MQOxjbHtos729SI85HlhMIIDSAYLKoZIhvcNAQwKAQOgggM3MIIDMwYKKoZIhvcNAQkWAaCCAyMEggMfMIIDGzCCAgOgAwIBAgIUJe1wBaTi7UM2P6kJO8ZLGe64tuUwDQYJKoZIhvcNAQELBQAwHDEaMBgGA1UEAwwRbGItdGxzLmZpeHR1cmUuY2EwIBcNMjYwODI3MTIwMTA1WhgPMjEyNjA4MDMxMjAxMDVaMBwxGjAYBgNVBAMMEWxiLXRscy5maXh0dXJlLmNhMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp0xFAUdxVFhaNggqYf3zrUdkKxrEP70r6jfE3gSBRMCvH3fvoz28u/XkE8/Vb7z4L/VXt7rBRSvavg2KdhInl3HNfQPnwjYqXSF+OhodzjjezcuF5CesuD8JfJgrIgHnBRPB8/u0KDgA1vHCsKnUKA4SU4fWlrkcctxNi7p3VYsTAYfRcfLG0ye2+TqQIFigTuDVrw4lqb8NzeuZCLJ9MEwvjaPasFZmCYyqiBeQhdDLRoS/HyaZXRZQ/0IVmFcdJc8dm9MOJcdKbtuI7URrxBLmbwv8b/C2qXxQXGJsfOCag5RY/0wNl+5978+CA+gnhSDx0Ft9X7N9EgMAlWI/SQIDAQABo1MwUTAdBgNVHQ4EFgQUYwXEROz6Bs7Ckv0E509GLVCFiM0wHwYDVR0jBBgwFoAUYwXEROz6Bs7Ckv0E509GLVCFiM0wDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAUEOKafsnu0cVXDB+bb3zGA5CO+qzDUhNfUyPe5umeg+Ye+0q+YKpnpVHw6D2RnKZzwQLEpL1+GQRlytgA4F8D40B8nb+ksshww0MgAQ3vR0nsHxWx2IwFGgRBGFSQygfXH5VI+2oudbpNwNefC/9OGro/VG6/gl3h/ya9S5GqTqm0FCkiuw24Xf1jX5ZkqJEz77t8GAGfqwkDoJipLyAsqbhhUtFsHWjI1HxBrgQdasuqY3VEBLlvD3w9PVwiv/G4P7XxeHlCYEy76/2qfxoHbGg1OuQWURjQ7ltTwUE8PyYMcAW3oJt9IUpS7L0N/p4UWQ27j/sgMyrgpyVVI1ziTCCBRYGCSqGSIb3DQEHAaCCBQcEggUDMIIE/zCCBPsGCyqGSIb3DQEMCgEBoIIEwzCCBL8CAQAwDQYJKoZIhvcNAQEBBQAEggSpMIIEpQIBAAKCAQEAxg/3uy0R9/tOhv48JWMKz7Bpq7iWUBtirgRJ2hCj+0jK5zWvK0ZkL1hpf7FG1IInDuLFdcBsrFdSTWwZMVBKBZDF/9l41334m5viebWIIOS28PBE/Z08W6uxOv+TSOXpkutkZjst479OGV+U4QiO61ySMGzPzotxpyh2pJNUj6QBRBLsVFQcSW7wxPg0HMFWMG9ov3WD6qitk3uM6w1EQ53JbuNX5v+yXj18ccErv+hfoa2pACTif64A+FNeFWZRHvXE7knR79RvEzvob8e68pSsEoJX/Zk0U3tW8f1QDH1EROTmDMVPVo+u6rkJl4DvE6voyK45XQyBJZ7hJwLUOwIDAQABAoIBACFgBHNGk34Rm3h08+aq62H3DL9ykeW6z6SaNWWpIzDPYd2XNsbYjD5MLC7nzRM3QWSpQvPmMonSBxzjx9T+/hI1BKBp4YqSgCecm4u90swULl2oZz/DVK3v3yQdeBCzKWpn/xmZBFEZ5guxhxFqk0bG6R1+4H+iEMtFrsRpzTiM8sZpoTo1rt3A5X+Qsa5QTg1hcdVtFWjztid2+E2jHrAEkdNOpHuwlsJG4ZDDZsSXxOOCyfJV7Hb+POWmi19ndah8eYGmMKwiFqT0+HESHYtW5MG5K3eFr/JR9pUBFOcPMAbY0GnEDnSb+foiOiAu63n5Rtp5FcZlN2xsAjKbHlUCgYEA89pQi22cQ/vpzVefhsGHD6NCgj93Jdda9Vz+h876p1kPe7BwNPzac9bKE9zzEa6xTk5T4lJlEgLiRf35nVgpdKC2x/XzrNXBlaxPJwKaGsJ/Rww4i1VPrgF39hjDUJS5oyK4ZctV2ABPXfkn7KcmQLWuaeCQ4DJtkFmrVxB3b48CgYEAz+24O8rGhEvPZ5eIDbVPPveKr5w37gpgRgfMgGg/WEkYBqaHE7M9TrB9WGLN53Cgonef+xyC6Spn2INgC8cJHqc0MpLJjlMjrBf3rRt5qyRVDC4yOEtN7ghAz3UsXp9vvDVKUUEQsmX+JNPYEHJFenSk0hMVCDrzvbnBeiX/upUCgYEAqvroftrcNs7roI9Py6zmhpBykeDuKhpWLLSHw7HdDnnj4VZVVtH0WkTAbC0AQeW7bKx/JLGhLH/ZKDpsS2cFqkEF6C8MLKO0mL24wiGQ7DJ0C90FyKyIsflVo7i5OkcN4tT1dmqcRlfxTnLlC4onyDebk6Fh89FoAU7eVK23EQECgYEAtpqriH8tVjQJwo02Y+uN29ujhVPpXnjoUbg5pa9nqg4PNo/64pcvyTJ/8iZbc9zahbQO4IYKheDC8Ed4Cv/SB4SJ97wnnIFxO4qU7gbKFD3FHvxXCE9B8kB3QnpB7BuTEjOuv6snkbS2u/r7rn3cfI2BzigJ+X9kXYOL4c0LR/0CgYEAtYVidOHLIEXVd8S0M/AI2QKKeMpEMgB+VEF4AWeUUT0KfDjWrCBP7z5NYLjzyE5NELFVuSG/FyHYIYAAtcGZmxFq3svo3cj+G+JGNpV6p/YYl3k1I+ZafAn0fYbrkuO0gMlkkEPLLUWpG0Ek/LQECCY2dWXVqAilUXfk0wPcnLQxJTAjBgkqhkiG9w0BCRUxFgQUppC6mfUxA7GNse2izvb1IjzkeWEwSTAxMA0GCWCGSAFlAwQCAQUABCCCeV0BPkF2vaux3dtJYLFkDDtRATRmPTxKYeONtH7SzAQQ8LCeLyY5rVeHBMJgEPXpZgICCAA=";

const EMPTY_PASSWORD_PKCS12_BASE64 =
  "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";

const REAL_PASSWORD_PKCS12_BASE64 =
  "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";  // gitleaks:allow — password-protected PKCS12 bundle generated once with openssl for this suite

// Generated once with:
//   openssl ecparam -name prime256v1 -genkey -noout -out ec-key.pem
//   openssl req -x509 -key ec-key.pem -out ec-cert.pem -days 36500 -nodes -subj "/CN=ec.fixture.test"
//   openssl pkcs8 -topk8 -nocrypt -in ec-key.pem -out ec-key-pkcs8.pem
// `pemToDer`/`PrivateKeyInfo.fromBER` expect PKCS8, not SEC1 -- the raw
// `ecparam -genkey` output must be converted first, as the import dialog does
// for a pasted EC key.
// Openssl-generated throwaway fixture, subject "/CN=ec.fixture.test".
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const EC_KEY_PKCS8_PEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgDowBH7PKtgyAdNAH
sFBdBEXIVomUcTx2+zjSIzz6pvShRANCAAQFj3hTwcAx5L+LricThzdF0J+/wH02
QEy3xhC+jyR+obdkKF5YsOw0dnlXODZXvq66KOMvm94ZSujtoTo8g34y
-----END PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, no certificate subject

const EC_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIBizCCATGgAwIBAgIUPhZ7JcfFA3pGfXhcPicfGhgxAN8wCgYIKoZIzj0EAwIw
GjEYMBYGA1UEAwwPZWMuZml4dHVyZS50ZXN0MCAXDTI2MDgyNzEyMzYyMVoYDzIx
MjYwODAzMTIzNjIxWjAaMRgwFgYDVQQDDA9lYy5maXh0dXJlLnRlc3QwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAAQFj3hTwcAx5L+LricThzdF0J+/wH02QEy3xhC+
jyR+obdkKF5YsOw0dnlXODZXvq66KOMvm94ZSujtoTo8g34yo1MwUTAdBgNVHQ4E
FgQUvXFRDZWiid5huVXn8/EYQVT/TcUwHwYDVR0jBBgwFoAUvXFRDZWiid5huVXn
8/EYQVT/TcUwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiEA8q4a
yaPFrfrNBZ4gep1V07d0mp6y5M2AgV92Gr2iNlMCICHCgyabpB8vG1FcJWFB1oML
pgaYFEa4mjxZXmtZ9DeO
-----END CERTIFICATE-----`;

// Generated once with: openssl ecparam -name prime256v1 -genkey -noout -out ec-sec1.pem
// The SEC1 form `ecparam -genkey` produces directly -- what `buildPkcs12`
// must accept without asking the operator to convert it first.
// Openssl-generated throwaway fixture, no certificate subject (raw
// `ecparam -genkey` output).
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const SEC1_EC_KEY_PEM = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIA6MAR+zyrYMgHTQB7BQXQRFyFaJlHE8dvs40iM8+qb0oAoGCCqGSM49
AwEHoUQDQgAEBY94U8HAMeS/i64nE4c3RdCfv8B9NkBMt8YQvo8kfqG3ZCheWLDs
NHZ5Vzg2V76uuijjL5veGUro7aE6PIN+Mg==
-----END EC PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, no certificate subject

// Generated once with: openssl genrsa -traditional -out rsa-pkcs1.pem 2048
// followed by: openssl req -x509 -key rsa-pkcs1.pem -out rsa-pkcs1-cert.pem
//   -days 36500 -nodes -subj "/CN=rsa-pkcs1.fixture.test"
// Openssl-generated throwaway fixture, subject "/CN=rsa-pkcs1.fixture.test".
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
-----END RSA PRIVATE KEY-----`;  // gitleaks:allow — openssl-generated fixture, subject "/CN=rsa-pkcs1.fixture.test"

// The certificate matching PKCS1_RSA_KEY_PEM, generated with:
//   openssl req -x509 -key rsa-pkcs1.pem -out rsa-pkcs1-cert.pem -days 36500 \
//     -nodes -subj "/CN=rsa-pkcs1.fixture.test"
const PKCS1_RSA_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUI9ukYseD4nW0zdYfIQVVO2LwHpowDQYJKoZIhvcNAQEL
BQAwITEfMB0GA1UEAwwWcnNhLXBrY3MxLmZpeHR1cmUudGVzdDAgFw0yNjA4Mjcx
MzEzMjJaGA8yMTI2MDgwMzEzMTMyMlowITEfMB0GA1UEAwwWcnNhLXBrY3MxLmZp
eHR1cmUudGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBALumhfyP
/5c88ku5mLiGIYH2hfMDh+Mf2pSwlevdZ+QIrbrfC2WvIODodmR4X5S8QUxYO+84
ppUVeiW5JiExpFKaWZi3Jzn/jTg7PbhRuoecE9oLAtAN0b4Awz1dx66rKr3YORXk
KqLe51d2rY2NB6ys6n6LlnDR6LtWZWwf9kCOj+WJhB0DNP0uKM2v8RNkIJlDOz2G
z8yob3WnQnDeFarZMBDTh6bj5OUFJHsK7LZlloLDXLq9RgJzl2WklCXeOlkdFGoi
aE6m+iTVawVPOa9IAW6Sdz6kWCUOilG1NVG2ySuWCK3qYWJLS2Zhe7nF91JTb29n
eJoxZcP0mOPUBa0CAwEAAaNTMFEwHQYDVR0OBBYEFOkTdYefQ/5jXsgozX+zRTfr
ZI2TMB8GA1UdIwQYMBaAFOkTdYefQ/5jXsgozX+zRTfrZI2TMA8GA1UdEwEB/wQF
MAMBAf8wDQYJKoZIhvcNAQELBQADggEBAGTxslSyOwD5TijGIc6HujNebGe1hnJT
5WZ+Qp/lakCJdJf9tocdcBE9iz0gFG/er7K8H8rxIYvRxApjZKlNHQTuLRMS3hG+
J+WYSQak4HaTGRgiyUT9iI5xWUO8rspr7ie9ZocgRdnIMqb3XMC5WR6a0zz9xyfo
7VN64W0eyNDLTvCMnP2COI5c4ENbyicz++y0R2LUWuvuQu3H12CsHWmJk8WABzR/
9hl6CXES+5M+KPgovGeDujb8GRE+ILCksh3clgWjj4tj8ZG9HMFQpgSxaaj+6xGy
mXuxJ6JsOFHor2q9CuEyGSZpMAlUpxdVrKWobdu7T/tBPcTZIEIb+5E=
-----END CERTIFICATE-----`;

/**
 * Builds a bare, unencrypted PKCS12 bundle with NO bag attributes at all --
 * `buildPkcs12` always tags the leaf and key with `localKeyID`, so covering
 * the "no bag carries it" fallback in `parsePkcs12` means assembling one by
 * hand rather than through the public API.
 */
async function buildBundleWithoutLocalKeyId(certPem: string, keyPem: string): Promise<Uint8Array> {
  const pkijs = await import("pkijs");
  const leaf = pkijs.Certificate.fromBER(pemToDer(certPem).slice().buffer as ArrayBuffer);
  const key = pkijs.PrivateKeyInfo.fromBER(pemToDer(keyPem).slice().buffer as ArrayBuffer);

  const safeBags = [
    new pkijs.SafeBag({ bagId: "1.2.840.113549.1.12.10.1.1", bagValue: key }),
    new pkijs.SafeBag({
      bagId: "1.2.840.113549.1.12.10.1.3",
      bagValue: new pkijs.CertBag({ parsedValue: leaf }),
    }),
  ];

  const pfx = new pkijs.PFX({
    parsedValue: {
      integrityMode: 0,
      authenticatedSafe: new pkijs.AuthenticatedSafe({
        parsedValue: {
          safeContents: [{ privacyMode: 0, value: new pkijs.SafeContents({ safeBags }) }],
        },
      }),
    },
  });

  await pfx.parsedValue!.authenticatedSafe!.makeInternalValues({ safeContents: [{}] });
  await pfx.makeInternalValues({
    password: new ArrayBuffer(0),
    iterations: 2048,
    pbkdf2HashAlgorithm: "SHA-256",
    hmacHashAlgorithm: "SHA-256",
  });

  return new Uint8Array(pfx.toSchema().toBER(false));
}

describe("buildPkcs12 / parsePkcs12", () => {
  it("round-trips a leaf and its key", async () => {
    const bytes = await buildPkcs12({ certificatePem: CERT_PEM, privateKeyPem: KEY_PEM });
    const parsed = await parsePkcs12(bytes);
    expect(parsed.leaf.commonName).toBe("lb-tls.fixture.test");
    expect(parsed.intermediates).toHaveLength(0);
  });

  it("keeps the chain separate from the leaf", async () => {
    const bytes = await buildPkcs12({
      certificatePem: CERT_PEM,
      privateKeyPem: KEY_PEM,
      chainPem: CA_PEM,
    });
    const parsed = await parsePkcs12(bytes);
    // The leaf is identified by its localKeyID, not by bag order — a chain
    // certificate carrying that attribute is exactly how a bundle ends up with
    // the wrong leaf.
    expect(parsed.leaf.commonName).toBe("lb-tls.fixture.test");
    expect(parsed.intermediates).toHaveLength(1);
  });

  it("accepts a chain holding several certificates", async () => {
    const bytes = await buildPkcs12({
      certificatePem: CERT_PEM,
      privateKeyPem: KEY_PEM,
      chainPem: `${CA_PEM}\n${CA_PEM}`,
    });
    expect((await parsePkcs12(bytes)).intermediates).toHaveLength(2);
  });

  it("rejects a certificate and key that do not belong together", async () => {
    await expect(
      buildPkcs12({ certificatePem: CA_PEM, privateKeyPem: KEY_PEM }),
    ).rejects.toThrow(/does not match/i);
  });

  it("rejects input that is not PEM at all", async () => {
    await expect(
      buildPkcs12({ certificatePem: "hello", privateKeyPem: KEY_PEM }),
    ).rejects.toThrow();
  });

  it("names a real password-protected bundle rather than a generic parse failure", async () => {
    await expect(parsePkcs12(base64ToBytes(ENCRYPTED_PKCS12_BASE64))).rejects.toBeInstanceOf(
      Pkcs12PasswordProtectedError,
    );
  });

  it("falls back to the first certificate bag when none carries a localKeyID", async () => {
    const bytes = await buildBundleWithoutLocalKeyId(CERT_PEM, KEY_PEM);
    const parsed = await parsePkcs12(bytes);
    expect(parsed.leaf.commonName).toBe("lb-tls.fixture.test");
    expect(parsed.intermediates).toHaveLength(0);
  });

  it("accepts an EC key together with its own certificate", async () => {
    const bytes = await buildPkcs12({ certificatePem: EC_CERT_PEM, privateKeyPem: EC_KEY_PKCS8_PEM });
    const parsed = await parsePkcs12(bytes);
    expect(parsed.leaf.commonName).toBe("ec.fixture.test");
  });

  it("rejects an EC key paired with a certificate it does not belong to", async () => {
    await expect(
      buildPkcs12({ certificatePem: CERT_PEM, privateKeyPem: EC_KEY_PKCS8_PEM }),
    ).rejects.toThrow(/does not match/i);
  });

  it("rejects an RSA key paired with an EC certificate (caught cryptographically, not via the fallback)", async () => {
    // The RSA import succeeds against an RSA key regardless of which
    // certificate it is checked against, so this mismatch is caught by the RSA
    // branch of the cryptographic loop in `assertKeyMatchesCertificate` -- it
    // never reaches the algorithm-OID fallback. See the two tests below for
    // coverage of the fallback itself.
    await expect(
      buildPkcs12({ certificatePem: EC_CERT_PEM, privateKeyPem: KEY_PEM }),
    ).rejects.toThrow(/does not match/i);
  });

  // The algorithm-OID fallback in `assertKeyMatchesCertificate` only runs when
  // NO candidate algorithm (RSA, the three EC curves, Ed25519) can even
  // import the key. Every fixture above imports successfully under one of
  // those, so none of them reach it.
  //
  // A real key this pkijs version cannot import at all does exist --
  // `openssl ecparam -name secp256k1 -genkey` produces a perfectly valid
  // PKCS8 key -- but it cannot be used as a fixture here: pkijs's OWN
  // `PrivateKeyInfo.fromBER` throws before `assertKeyMatchesCertificate` is
  // ever reached, because `ECPublicKey.fromSchema` hardcodes a curve
  // whitelist (it throws "Incorrect curve OID: 1.3.132.0.10", wrapped by
  // `PkiObject.fromBER` into "Cannot create 'PrivateKeyInfo' from ASN.1
  // object"). No fixture route exists for the fallback, so
  // `assertKeyMatchesCertificate` is exported and called directly with a
  // hand-built `PrivateKeyInfo` / `PublicKeyInfo` pair under a synthetic
  // algorithm OID that is not shaped like RSA, EC or Ed25519 -- `importKey`
  // rejects it under all five candidate algorithms with "Incorrect keyData",
  // which is exactly the "cannot check" state the fallback exists for.
  const SYNTHETIC_ALGORITHM_OID = "1.2.840.10040.4.1"; // DSA -- not RSA/EC/Ed25519 shaped

  async function makeSyntheticKey(paramsOid?: string) {
    const pkijs = await import("pkijs");
    const asn1js = await import("asn1js");
    const algorithm = new pkijs.AlgorithmIdentifier({
      algorithmId: SYNTHETIC_ALGORITHM_OID,
      ...(paramsOid ? { algorithmParams: new asn1js.ObjectIdentifier({ value: paramsOid }) } : {}),
    });
    return new pkijs.PrivateKeyInfo({
      privateKeyAlgorithm: algorithm,
      privateKey: new asn1js.OctetString({ valueHex: new Uint8Array([1, 2, 3]).buffer }),
    });
  }

  async function makeSyntheticPublicKeyInfo(paramsOid?: string) {
    const pkijs = await import("pkijs");
    const asn1js = await import("asn1js");
    const algorithm = new pkijs.AlgorithmIdentifier({
      algorithmId: SYNTHETIC_ALGORITHM_OID,
      ...(paramsOid ? { algorithmParams: new asn1js.ObjectIdentifier({ value: paramsOid }) } : {}),
    });
    return new pkijs.PublicKeyInfo({
      algorithm,
      subjectPublicKey: new asn1js.BitString({ valueHex: new Uint8Array([4, 5, 6]).buffer }),
    });
  }

  it("passes via the algorithm-OID fallback when no import can confirm the key, but the OIDs agree", async () => {
    const pkijs = await import("pkijs");
    const asn1js = await import("asn1js");
    const key = await makeSyntheticKey("1.2.3.4");
    const certPublicKeyInfo = await makeSyntheticPublicKeyInfo("1.2.3.4");
    await expect(
      assertKeyMatchesCertificate(pkijs, asn1js, certPublicKeyInfo, key),
    ).resolves.toBeUndefined();
  });

  it("rejects via the algorithm-OID fallback when no import can confirm the key, and the OIDs disagree", async () => {
    const pkijs = await import("pkijs");
    const asn1js = await import("asn1js");
    const key = await makeSyntheticKey("1.2.3.4");
    const certPublicKeyInfo = await makeSyntheticPublicKeyInfo("1.2.3.99");
    await expect(
      assertKeyMatchesCertificate(pkijs, asn1js, certPublicKeyInfo, key),
    ).rejects.toThrow(/does not match/i);
  });

  it("accepts a SEC1 EC private key -- the form openssl ecparam -genkey produces directly", async () => {
    const bytes = await buildPkcs12({ certificatePem: EC_CERT_PEM, privateKeyPem: SEC1_EC_KEY_PEM });
    const parsed = await parsePkcs12(bytes);
    expect(parsed.leaf.commonName).toBe("ec.fixture.test");
  });

  it("accepts a PKCS1 RSA private key -- the traditional openssl genrsa format", async () => {
    const bytes = await buildPkcs12({
      certificatePem: PKCS1_RSA_CERT_PEM,
      privateKeyPem: PKCS1_RSA_KEY_PEM,
    });
    const parsed = await parsePkcs12(bytes);
    expect(parsed.leaf.commonName).toBe("rsa-pkcs1.fixture.test");
  });

  describe("real openssl bundles across every encryption shape", () => {
    it("parses a bundle exported unencrypted (-keypbe NONE -certpbe NONE)", async () => {
      const parsed = await parsePkcs12(base64ToBytes(UNENCRYPTED_PKCS12_BASE64));
      expect(parsed.leaf.commonName).toBe("lb-tls.fixture.test");
      expect(parsed.intermediates).toHaveLength(1);
    });

    it("parses a bundle exported with the DEFAULT, EMPTY password (-passout pass:) -- the real-world default", async () => {
      // OpenSSL 3.x encrypts this by default even with an empty password: the
      // certificates' SafeContents as PKCS7 EncryptedData, and the key as a
      // shrouded PKCS8ShroudedKeyBag. This is the exact command the import
      // dialog prints, and Octavia opens it without complaint -- this is the
      // test that matters most.
      const parsed = await parsePkcs12(base64ToBytes(EMPTY_PASSWORD_PKCS12_BASE64));
      expect(parsed.leaf.commonName).toBe("lb-tls.fixture.test");
      expect(parsed.intermediates).toHaveLength(1);
    });

    it("still rejects a bundle exported with a REAL password (-passout pass:secret)", async () => {
      // Same shape as the empty-password bundle above -- PKCS7 EncryptedData
      // plus a shrouded key -- but the empty-password attempt genuinely
      // cannot open it, which is the only thing that should make this throw.
      await expect(
        parsePkcs12(base64ToBytes(REAL_PASSWORD_PKCS12_BASE64)),
      ).rejects.toBeInstanceOf(Pkcs12PasswordProtectedError);
    });

    it("proves the shrouded key was actually recovered, not skipped -- corrupting it alone breaks the parse", async () => {
      // `parsePkcs12` never returns or exposes the private key it decrypts
      // (by design -- see the module header), so the only way to prove the
      // shrouded-key-bag branch actually decrypts something, rather than
      // silently doing nothing, is from its own failure mode: the same
      // bundle with its key ciphertext corrupted must be rejected, where the
      // intact bytes (previous test, same fixture) are accepted.
      const corrupted = await corruptShroudedKeyCiphertext(
        base64ToBytes(EMPTY_PASSWORD_PKCS12_BASE64),
      );
      await expect(parsePkcs12(corrupted)).rejects.toBeInstanceOf(Pkcs12PasswordProtectedError);
    });

    // The unencrypted fixture's key sits in a plain, unshrouded `keyBag` --
    // a completely different bag type that `parsePkcs12` never decrypts (or
    // even reads the bytes of) in the first place, so there is no decrypt
    // branch here that could silently be a no-op. Nothing to corrupt-and-prove.
  });
});
