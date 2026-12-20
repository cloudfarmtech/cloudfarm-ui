/**
 * NewCertificateDialog.test.tsx — the signing choice, the authority and
 * self-signed exits, and the complete act.
 *
 * `useCertificateCsr`/`fetchPendingPrivateKey` are mocked so the terminal
 * states can be driven deterministically without a real WebCrypto key
 * generation or network round trip on every run (`csr.test.ts` and
 * `self-signed.test.ts` own that math). `parsePemCertificate` is the REAL
 * implementation, exercised against `CERT_PEM` (copied from
 * `use-import-certificate.test.ts`, common name `lb-tls.fixture.test`) so
 * the complete-act tests run real parsing, not a mock that never inspects what
 * it was handed.
 *
 * `buildPkcs12` (the key/certificate mismatch check) IS mocked: its own
 * cryptographic correctness — including "cannot check never becomes does
 * not match" — is exhaustively covered by `pkcs12.test.ts`, so this file's
 * job is only to prove the DIALOG calls it at the right moment, maps its
 * throw to the dialog's own copy, and disarms submit on it — not to
 * re-verify the crypto.
 *
 * WHAT THIS FILE CANNOT SEE, and where it is proved instead: because the hook
 * is mocked wholesale, no toast is ever raised here. The store-rejection
 * states below therefore assert what the DIALOG owns — that the refusal did
 * NOT become a panel, and that the operator's inputs survived — while the
 * toast's own title and its verbatim Barbican fault are asserted against the
 * real tracked-operation store in `use-certificate-csr.test.ts`. Splitting
 * them this way is deliberate: a test that mocked the toast too would pass
 * against an implementation that toasted nothing at all.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/hooks/use-certificate-csr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-certificate-csr")>();
  return {
    ...actual,
    useCertificateCsr: vi.fn(),
    fetchPendingPrivateKey: vi.fn(),
  };
});

vi.mock("@/lib/certificates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/certificates")>();
  return { ...actual, buildPkcs12: vi.fn() };
});

import {
  fetchPendingPrivateKey,
  KEYGEN_FAILED_MESSAGE,
  LocalCertificateError,
  useCertificateCsr,
} from "@/hooks/use-certificate-csr";
import { buildPkcs12 } from "@/lib/certificates";
import { NewCertificateDialog } from "./NewCertificateDialog";

const mockUseCertificateCsr = vi.mocked(useCertificateCsr);
const mockFetchPendingPrivateKey = vi.mocked(fetchPendingPrivateKey);
const mockBuildPkcs12 = vi.mocked(buildPkcs12);

// Copied from `src/hooks/use-import-certificate.test.ts` — common name
// `lb-tls.fixture.test`.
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

const CSR_PEM = "-----BEGIN CERTIFICATE REQUEST-----\nMIIC...\n-----END CERTIFICATE REQUEST-----";

beforeEach(() => {
  mockFetchPendingPrivateKey.mockReset().mockResolvedValue(
    "-----BEGIN PRIVATE KEY-----\nstub-key\n-----END PRIVATE KEY-----",
  );
  mockBuildPkcs12.mockReset().mockResolvedValue(new Uint8Array());
});

function baseHookReturn(overrides?: Partial<ReturnType<typeof useCertificateCsr>>) {
  return {
    generateSigningRequest: vi.fn(),
    generateSelfSignedCertificate: vi.fn(),
    completeSigningRequest: vi.fn(),
    isGenerating: false,
    isIssuing: false,
    isCompleting: false,
    ...overrides,
  };
}

/** Fill the shared inputs: common name, subject alternative names and name. */
async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/common name/i), "shop.example.com");
  await user.type(screen.getByLabelText(/subject alternative names/i), "www.shop.example.com");
  await user.type(screen.getByLabelText(/^name$/i), "shop-staging");
}

/**
 * The DIALOG-LEVEL error panel — not a field's error line. `FormDialog` gives
 * `role="alert"` to both, and which of the two a failure lands in is the whole
 * point of the two tests below, so asking only for "an alert" would pass
 * against the wrong one. The panel is a `<div>` wrapping a `<p>`; a field
 * error is a `<span>` on that field's own row.
 */
function dialogErrorPanel(): HTMLElement | undefined {
  return screen.queryAllByRole("alert").find((el) => el.tagName === "DIV");
}

/** Pick "Self-signed" in the Signing field. */
async function chooseSelfSigned(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("radio", { name: /self-signed/i }));
}

describe("NewCertificateDialog — the signing choice", () => {
  it("defaults to a certificate authority, titled for that act, submit disabled with its reason", () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);

    expect(screen.getByRole("radio", { name: /certificate authority/i })).toBeChecked();
    expect(screen.getByRole("dialog", { name: "Generate signing request" })).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /generate/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("title", "Enter a common name");
  });

  it("typing a common name arms submit", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/common name/i), "shop.example.com");
    expect(screen.getByRole("button", { name: /generate/i })).toBeEnabled();
  });

  // The title and the verb say self-signed, so the button is never a generic
  // "Generate" for a certificate nothing trusts. The hyphen surviving
  // `typeLabel` is the whole point of this assertion — a title reading
  // "Generate self signed certificate" is a defect, not a typo.
  it("choosing Self-signed renames the act in the title, hyphen intact", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    await chooseSelfSigned(user);

    expect(
      screen.getByRole("dialog", { name: "Generate self-signed certificate" }),
    ).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /generate/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("title", "Enter a common name");
  });

  // The untrusted fact is stated while choosing, as a mechanism rather than
  // as advice. It is not a banner and cannot be dismissed, so its
  // presence in the option's own line is what the product owes the operator.
  it("states the untrusted fact and the fixed validity on the option itself", () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    expect(
      screen.getByText(
        "Issued here, valid for one year. Clients reject it until this certificate is in their trust store.",
      ),
    ).toBeInTheDocument();
    // Validity is not a field — there is nothing to set.
    expect(screen.queryByLabelText(/^(validity|expiry|duration)/i)).not.toBeInTheDocument();
  });

  it("the hints and the footer note follow the choice", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);

    expect(
      screen.getByText(/Most authorities require the common name to appear here too/i),
    ).toBeInTheDocument();
    await chooseSelfSigned(user);

    expect(screen.getByText(/The common name is included automatically/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/Most authorities require the common name to appear here too/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "The key is generated in your browser and stored with the certificate. It is never shown, downloaded or echoed.",
      ),
    ).toBeInTheDocument();
  });

  // There is no "Preserve local private key" option: this dialog offers no
  // checkbox, no openssl command and no permanently disarmed submit. Asserted
  // as an absence so the control cannot drift back in.
  it("offers no local-key escape hatch: no checkbox, no command, one way out", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/common name/i), "shop.example.com");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByText(/openssl/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /generate/i })).toBeEnabled();
  });
});

describe("NewCertificateDialog — the authority exit", () => {
  it("the form is locked while the request is being generated", () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ isGenerating: true }));
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    expect(screen.getByLabelText(/common name/i)).toBeDisabled();
    expect(screen.getByRole("radio", { name: /self-signed/i })).toBeDisabled();
  });

  // The authority exit generates a key in the same browser, by the same call
  // as the self-signed exit, so its refusal takes the same panel — otherwise
  // the operator would press Generate and nothing at all would happen.
  it("a browser refusing to generate the request's key lands in the panel too, rather than nothing at all", async () => {
    const generateSigningRequest = vi
      .fn()
      .mockRejectedValue(new LocalCertificateError(KEYGEN_FAILED_MESSAGE));
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ generateSigningRequest }));
    const onGenerated = vi.fn();
    const user = userEvent.setup();
    render(
      <NewCertificateDialog open mode="request" onClose={vi.fn()} onGenerated={onGenerated} />,
    );
    await user.type(screen.getByLabelText(/common name/i), "shop.example.com");
    await user.click(screen.getByRole("button", { name: /generate/i }));

    await waitFor(() => expect(dialogErrorPanel()).toBeInTheDocument());
    expect(dialogErrorPanel()).toHaveTextContent(KEYGEN_FAILED_MESSAGE);
    expect(onGenerated).not.toHaveBeenCalled();
    // Still the request form: no CSR was produced to show.
    expect(screen.queryByLabelText(/certificate signing request/i)).not.toBeInTheDocument();
  });

  it("shows the produced CSR, copyable, never the private key", async () => {
    const generateSigningRequest = vi.fn().mockResolvedValue({
      containerId: "c1",
      containerRef: "https://b/v1/containers/c1",
      csrPem: CSR_PEM,
    });
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ generateSigningRequest }));
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/common name/i), "shop.example.com");
    await user.click(screen.getByRole("button", { name: /generate/i }));

    await waitFor(() =>
      expect(screen.getByLabelText(/certificate signing request/i)).toHaveValue(CSR_PEM),
    );
    expect(document.body.textContent).not.toMatch(/BEGIN PRIVATE KEY/);
    expect(document.body.querySelector('button[type="submit"]')).toHaveTextContent(/close/i);
  });
});

describe("NewCertificateDialog — the self-signed exit", () => {
  it("the form is locked while the certificate is being issued", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ isIssuing: true }));
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    expect(screen.getByLabelText(/common name/i)).toBeDisabled();
    expect(screen.getByLabelText(/^name$/i)).toBeDisabled();
  });

  it("issues with the collected inputs, hands the secret back, and closes", async () => {
    const generateSelfSignedCertificate = vi
      .fn()
      .mockResolvedValue({ id: "sec-9", secretRef: "https://b/v1/secrets/sec-9" });
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ generateSelfSignedCertificate }));
    const onClose = vi.fn();
    const onIssued = vi.fn();
    const user = userEvent.setup();
    render(
      <NewCertificateDialog open mode="request" onClose={onClose} onIssued={onIssued} />,
    );
    await chooseSelfSigned(user);
    await fill(user);
    await user.click(screen.getByRole("button", { name: /generate/i }));

    await waitFor(() => expect(onIssued).toHaveBeenCalledWith({
      id: "sec-9",
      secretRef: "https://b/v1/secrets/sec-9",
    }));
    expect(generateSelfSignedCertificate).toHaveBeenCalledWith({
      commonName: "shop.example.com",
      sans: ["www.shop.example.com"],
      keyType: "rsa2048",
      name: "shop-staging",
    });
    expect(onClose).toHaveBeenCalled();
    // The certificate is not public material the way a CSR is: nothing about
    // it, least of all its key, is shown on the way out.
    expect(document.body.textContent).not.toMatch(/BEGIN PRIVATE KEY/);
  });

  // FAILURE SHAPE ONE. Nothing was sent, no field is at fault, and the only
  // move is to retry — so it is this dialog's own error panel, NOT a toast
  // and NOT a field message. Paired with the store-failure test below; the
  // two exist to stop the shapes swapping.
  it("a browser that will not generate a key lands in the dialog's panel", async () => {
    const generateSelfSignedCertificate = vi
      .fn()
      .mockRejectedValue(new LocalCertificateError(KEYGEN_FAILED_MESSAGE));
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ generateSelfSignedCertificate }));
    const onClose = vi.fn();
    const onIssued = vi.fn();
    const user = userEvent.setup();
    render(
      <NewCertificateDialog open mode="request" onClose={onClose} onIssued={onIssued} />,
    );
    await chooseSelfSigned(user);
    await fill(user);
    await user.click(screen.getByRole("button", { name: /generate/i }));

    await waitFor(() => expect(dialogErrorPanel()).toBeInTheDocument());
    expect(dialogErrorPanel()).toHaveTextContent(KEYGEN_FAILED_MESSAGE);
    // And nowhere else: no field is at fault, so no field wears the message.
    expect(screen.queryAllByRole("alert")).toHaveLength(1);
    // The dialog stays put, and nothing was issued.
    expect(onIssued).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/common name/i)).toHaveValue("shop.example.com");
  });

  it("clears a keygen refusal when the operator submits again, rather than leaving it up", async () => {
    const generateSelfSignedCertificate = vi
      .fn()
      .mockRejectedValueOnce(new LocalCertificateError(KEYGEN_FAILED_MESSAGE))
      .mockResolvedValueOnce({ id: "sec-9", secretRef: "https://b/v1/secrets/sec-9" });
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ generateSelfSignedCertificate }));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="request" onClose={onClose} />);
    await chooseSelfSigned(user);
    await fill(user);
    await user.click(screen.getByRole("button", { name: /generate/i }));
    await waitFor(() => expect(dialogErrorPanel()).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /generate/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  // FAILURE SHAPE TWO. The store's refusal is the tracked toast's, in
  // Barbican's own words — `use-certificate-csr.test.ts` asserts that
  // sentence. What the DIALOG owes the operator is the opposite of the panel:
  // it stays open with every input still holding what was typed, so the
  // submit button is the retry.
  it("the store's refusal is NOT a panel, and the inputs survive it", async () => {
    const generateSelfSignedCertificate = vi
      .fn()
      .mockRejectedValue(new Error("Secret creation failed: the payload could not be stored."));
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ generateSelfSignedCertificate }));
    const onClose = vi.fn();
    const onIssued = vi.fn();
    const user = userEvent.setup();
    render(
      <NewCertificateDialog open mode="request" onClose={onClose} onIssued={onIssued} />,
    );
    await chooseSelfSigned(user);
    await fill(user);
    await user.click(screen.getByRole("button", { name: /generate/i }));

    await waitFor(() => expect(generateSelfSignedCertificate).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // Still open, still self-signed, still holding every typed value.
    expect(screen.getByRole("dialog", { name: "Generate self-signed certificate" })).toBeInTheDocument();
    expect(screen.getByLabelText(/common name/i)).toHaveValue("shop.example.com");
    expect(screen.getByLabelText(/subject alternative names/i)).toHaveValue("www.shop.example.com");
    expect(screen.getByLabelText(/^name$/i)).toHaveValue("shop-staging");
    expect(screen.getByRole("radio", { name: /self-signed/i })).toBeChecked();
    expect(onClose).not.toHaveBeenCalled();
    expect(onIssued).not.toHaveBeenCalled();
  });
});

const PENDING = {
  containerId: "container-1",
  containerRef: "https://b/v1/containers/container-1",
  name: "shop-prod-2027",
  commonName: "lb-tls.fixture.test",
  csrPem: CSR_PEM,
};

describe("NewCertificateDialog — complete act", () => {
  it("submit is disabled, asking for the certificate", () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    render(<NewCertificateDialog open mode="complete" pending={PENDING} onClose={vi.fn()} />);
    const btn = screen.getByRole("button", { name: /complete/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("title", "Paste the signed certificate");
  });

  it("a certificate matching the request's common name arms submit and previews it", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="complete" pending={PENDING} onClose={vi.fn()} />);
    await user.click(screen.getByLabelText(/signed certificate/i));
    await user.paste(CERT_PEM);
    await waitFor(() => expect(screen.getByRole("button", { name: /complete/i })).toBeEnabled());
    expect(screen.getAllByText("lb-tls.fixture.test").length).toBeGreaterThan(0);
    // The pairing check actually ran (and passed) — not skipped.
    expect(mockBuildPkcs12).toHaveBeenCalledWith({
      certificatePem: CERT_PEM,
      privateKeyPem: "-----BEGIN PRIVATE KEY-----\nstub-key\n-----END PRIVATE KEY-----",
      chainPem: "",
    });
  });

  it("the paste is locked while the completion is in flight", () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ isCompleting: true }));
    render(<NewCertificateDialog open mode="complete" pending={PENDING} onClose={vi.fn()} />);
    expect(screen.getByLabelText(/signed certificate/i)).toBeDisabled();
    expect(screen.getByLabelText(/intermediate certificates/i)).toBeDisabled();
  });

  // The mismatch is CRYPTOGRAPHIC (`buildPkcs12` throwing "The
  // private key does not match the certificate."), never a common-name
  // string comparison — a certificate for a DIFFERENT common name that
  // nonetheless pairs with the stored key must not land here, and this test
  // proves the dialog reads `buildPkcs12`'s own verdict rather than
  // re-deriving one from the parsed facts.
  it("a certificate buildPkcs12 rejects as key-mismatched is refused with the dialog's own copy", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    mockBuildPkcs12.mockRejectedValue(new Error("The private key does not match the certificate."));
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="complete" pending={PENDING} onClose={vi.fn()} />);
    await user.click(screen.getByLabelText(/signed certificate/i));
    await user.paste(CERT_PEM);
    await waitFor(() =>
      expect(screen.getByText(/was not issued for this signing request/i)).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /complete/i })).toBeDisabled();
    expect(mockBuildPkcs12).toHaveBeenCalledWith({
      certificatePem: CERT_PEM,
      privateKeyPem: "-----BEGIN PRIVATE KEY-----\nstub-key\n-----END PRIVATE KEY-----",
      chainPem: "",
    });
  });

  // "Cannot check" must never surface as "does not match" — if the stored
  // key could not be fetched at all, submit still arms rather than blocking
  // on a comparison that never ran.
  it("still arms submit when the stored key cannot be fetched, rather than reporting a false mismatch", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    mockFetchPendingPrivateKey.mockReset().mockRejectedValue(new Error("network blip"));
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="complete" pending={PENDING} onClose={vi.fn()} />);
    await user.click(screen.getByLabelText(/signed certificate/i));
    await user.paste(CERT_PEM);
    await waitFor(() => expect(screen.getByRole("button", { name: /complete/i })).toBeEnabled());
    expect(mockBuildPkcs12).not.toHaveBeenCalled();
  });

  it("pasting the CSR itself is refused with its own message, not a generic parse failure", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="complete" pending={PENDING} onClose={vi.fn()} />);
    await user.click(screen.getByLabelText(/signed certificate/i));
    await user.paste(CSR_PEM);
    await waitFor(() =>
      expect(screen.getByText(/this is a signing request, not a certificate/i)).toBeInTheDocument(),
    );
    expect(mockBuildPkcs12).not.toHaveBeenCalled();
  });
});

describe("NewCertificateDialog — the Name hint states Barbican's length limit", () => {
  it("names the 255-character limit for a signing request and for a self-signed certificate", async () => {
    mockUseCertificateCsr.mockReturnValue(baseHookReturn());
    const user = userEvent.setup();
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);

    expect(screen.getByLabelText(/^name/i)).toHaveAccessibleDescription(
      "Optional, 255 characters or fewer. How this appears in the certificates list while it waits for a signature.",
    );

    await chooseSelfSigned(user);
    expect(screen.getByLabelText(/^name/i)).toHaveAccessibleDescription(
      "Optional, 255 characters or fewer. How this appears in the certificates list.",
    );
  });
});

describe("NewCertificateDialog — the Name length limit is enforced", () => {
  it("refuses 256 characters, holds submit with the reason, and accepts 255", async () => {
    const generateSigningRequest = vi.fn();
    mockUseCertificateCsr.mockReturnValue(baseHookReturn({ generateSigningRequest }));
    render(<NewCertificateDialog open mode="request" onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/common name/i), { target: { value: "shop.example.com" } });

    fireEvent.change(screen.getByLabelText(/^name$/i), { target: { value: "a".repeat(256) } });
    expect(screen.getByRole("alert")).toHaveTextContent("Name must be 255 characters or fewer");
    const btn = screen.getByRole("button", { name: /generate/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("title", "Name must be 255 characters or fewer");
    fireEvent.click(btn);
    expect(generateSigningRequest).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^name$/i), { target: { value: "a".repeat(255) } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /generate/i })).toBeEnabled();
  });
});
