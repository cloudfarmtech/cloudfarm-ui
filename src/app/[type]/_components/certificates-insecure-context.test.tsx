/**
 * certificates-insecure-context.test.tsx — the guard contract, in one place.
 *
 * ONE FILE FOR THE BEHAVIOUR, not one per consumer: the list hook and both
 * certificate dialogs implement the same rule (`@/lib/secure-context`), so the
 * rule is tested once against each of its three seams rather than re-asserted
 * across their own suites.
 *
 * The insecure origin is staged the way a browser presents it on a plain-HTTP
 * LAN address — `crypto` present, `crypto.subtle` absent — rather than by
 * mocking `isWebCryptoAvailable`. Mocking the predicate would pass even if the
 * predicate itself read the wrong thing; removing `subtle` exercises the real
 * feature detection.
 *
 * Each dialog case pins against a MISLEADING message, not merely a missing one:
 * without the guard, a bundle exported with an empty password would be reported
 * "password-protected" and a complete PEM as one that "will not parse". Both
 * assert the absence of that copy as well as the presence of the honest panel.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "proj-1", region: "staging" }),
}));

vi.mock("@/lib/openstack/barbican", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/barbican")>();
  return {
    ...actual,
    createSecret: vi.fn(),
    listSecrets: vi.fn(async () => ({ secrets: [], total: 0 })),
    listContainers: vi.fn(async () => ({ containers: [], total: 0 })),
    getSecretPayloadBytes: vi.fn(),
    getSecretPayloadText: vi.fn(),
  };
});

import * as barbican from "@/lib/openstack/barbican";
import { useCertificateList } from "@/hooks/use-certificate-list";
import {
  CERTIFICATES_INSECURE_DIALOG_MESSAGE,
  CERTIFICATES_INSECURE_SUBMIT_REASON,
} from "./certificate-config";
import { ImportCertificateDialog } from "./ImportCertificateDialog";
import { NewCertificateDialog } from "./NewCertificateDialog";

// A real, self-signed certificate and its matching PKCS8 key — the pair an
// operator would paste. Both parse cleanly in a secure context, which is the
// point: any failure here is the environment's, never the material's.
const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDcDCCAligAwIBAgIUTzRibpKPMeBnMI6IxsT32cTi2nkwDQYJKoZIhvcNAQEL
BQAwLTEZMBcGA1UEAwwQcGFzdGUudGVzdGxhYi5pbzEQMA4GA1UECgwHVGVzdExh
YjAeFw0yNjA4MjkxOTEyNTNaFw0yNzA4MjkxOTEyNTNaMC0xGTAXBgNVBAMMEHBh
c3RlLnRlc3RsYWIuaW8xEDAOBgNVBAoMB1Rlc3RMYWIwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQDdFaS20q0EElu6rQh2FWtUHuZ4nfPy9+qK9Sxvo4vc
2PgNjx2L+bFIDPEUoOOrv1cXp84FhW36WbBw8w9R4EOTAFkEJp94ZFsoMtgUVESy
QOxDUFWP2v1SWg+mLSnNH0vXeya7v1C8kQ2mMa/DLri4dOrPYixPtBoh2WNpnYDx
15BvukrJ0dMCq5dwCYYWHJ8cSWnjvB4B0dJAeC9Oit5PHXC8j4a+lOIBA+3FG7TL
I3Io0VbtcBjkOlhrH1ioPmOwxoWSR8084oANiXtI9C17OdNMNLFFGNvBg3yMYDSk
LkkOUm62E1FHIG82J4LdbCCOSMTCDvKhL7GVpBtpulEFAgMBAAGjgYcwgYQwHQYD
VR0OBBYEFFwi2zhQH8gN5awRSRDECqKjZfliMB8GA1UdIwQYMBaAFFwi2zhQH8gN
5awRSRDECqKjZfliMA8GA1UdEwEB/wQFMAMBAf8wMQYDVR0RBCowKIIQcGFzdGUu
dGVzdGxhYi5pb4IUYXBpLnBhc3RlLnRlc3RsYWIuaW8wDQYJKoZIhvcNAQELBQAD
ggEBAIUgmUicol8nYfP3iQxDWzn1zpWGCzJqOsgiq/jCOfy7xzRt22zPxKELZYFy
mxA4wSfnbIT+YqV5jHRYsTQq2aZ/cYKmIi4KKmcBsnwKrRYS/Q/VFiiWuKog2dbR
1WDvPDB+WexcgWDdFM+IPDp/s6iz7ya6/+f4+8dV6cdlVazHtQrbSJXi6j03MB97
oBVCl+5N1fWZQRHRkuQiMGxORJOa9fn2yT9efqv/Dd1kfal0WoNpSdU0tHkykYqQ
KQkSIexbAYOyRfP6uYHdVsMR4tV4hKi4GBWou5bdJfXY8HJMQfbU9r8j7uPgNe6b
zmL2hzAyf0UuDGMvQTzQnpvFvW0=
-----END CERTIFICATE-----`;

const realCrypto = globalThis.crypto;

/** `crypto` present, `subtle` absent — exactly what a browser exposes on a
 *  plain-HTTP origin that is not localhost. `getRandomValues` stays, because a
 *  real insecure context keeps it. */
function stageInsecureOrigin() {
  Object.defineProperty(globalThis, "crypto", {
    value: { getRandomValues: realCrypto.getRandomValues.bind(realCrypto) },
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  stageInsecureOrigin();
});

afterEach(() => {
  Object.defineProperty(globalThis, "crypto", {
    value: realCrypto,
    configurable: true,
    writable: true,
  });
  cleanup();
  vi.clearAllMocks();
});

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

describe("useCertificateList on an insecure origin", () => {
  it("reports the state, holds no skeleton, and reads NO payload", async () => {
    const { result } = renderHook(() => useCertificateList(), { wrapper });

    await waitFor(() => expect(result.current.isInsecureContext).toBe(true));

    expect(result.current.rows).toEqual([]);
    // Not a load in progress: the query is disabled and never will run, so a
    // skeleton would spin forever where the state block belongs.
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isError).toBe(false);
  });

  it("never requests a secret payload — the private key stays off the wire", async () => {
    renderHook(() => useCertificateList(), { wrapper });

    // Give a fetch that should not happen every chance to happen.
    await new Promise((r) => setTimeout(r, 20));

    // THE POINT OF THE WHOLE GUARD. A `pkcs12` payload carries the private
    // key; over plain HTTP it would cross the network in the clear. The list
    // must not ask for one — nor even list the secrets it would enrich.
    expect(barbican.getSecretPayloadBytes).not.toHaveBeenCalled();
    expect(barbican.getSecretPayloadText).not.toHaveBeenCalled();
    expect(barbican.listSecrets).not.toHaveBeenCalled();
  });
});

describe("ImportCertificateDialog on an insecure origin", () => {
  it("explains the origin instead of blaming the pasted PEM, and disarms Import", async () => {
    render(
      React.createElement(ImportCertificateDialog, {
        open: true,
        role: "ca" as const,
        onClose: vi.fn(),
        onImported: vi.fn(),
      }),
      { wrapper },
    );

    expect(await screen.findByText(CERTIFICATES_INSECURE_DIALOG_MESSAGE)).toBeTruthy();

    // Paste a certificate that is genuinely valid. The preview must stay shut
    // off rather than run and fail.
    const ca = document.querySelector("#cf-cert-import-ca") as HTMLTextAreaElement;
    fireEvent.change(ca, { target: { value: CERT_PEM } });

    await new Promise((r) => setTimeout(r, 20));

    // This copy would accuse the operator of pasting a partial PEM when the PEM was
    // complete and the origin was the problem.
    expect(screen.queryByText(/will not parse/i)).toBeNull();
    expect(screen.queryByText(/password-protected/i)).toBeNull();

    const importButton = screen
      .getAllByRole("button")
      .find((b) => b.textContent?.trim() === "Import") as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);
  });
});

describe("NewCertificateDialog on an insecure origin", () => {
  it("explains the origin up front and disarms Generate before any keygen", async () => {
    render(
      React.createElement(NewCertificateDialog, {
        open: true,
        mode: "request" as const,
        pending: null,
        onClose: vi.fn(),
        onCompleted: vi.fn(),
      }),
      { wrapper },
    );

    expect(await screen.findByText(CERTIFICATES_INSECURE_DIALOG_MESSAGE)).toBeTruthy();

    // A filled-in form still cannot submit, and no copy tells the operator to reload a
    // page whose reload changes nothing.
    const cn = document.querySelector("#cf-csr-cn") as HTMLInputElement | null;
    if (cn) fireEvent.change(cn, { target: { value: "shop.example.com" } });

    const generate = screen
      .getAllByRole("button")
      .find((b) => b.textContent?.trim() === "Generate") as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    expect(screen.queryByText(/reload the page/i)).toBeNull();
  });

  it("names the remedy as the disabled reason once a field is touched", async () => {
    render(
      React.createElement(NewCertificateDialog, {
        open: true,
        mode: "request" as const,
        pending: null,
        onClose: vi.fn(),
        onCompleted: vi.fn(),
      }),
      { wrapper },
    );

    // `FormDialog` reveals `disabledReason` on the first FIELD interaction,
    // never at open (a form that opens red is noise). So the reason is asserted the way
    // an operator would actually meet it, and the insecure reason must outrank "Enter a
    // common name": the name is not what is missing.
    const cn = document.querySelector("#cf-csr-cn") as HTMLInputElement;
    fireEvent.change(cn, { target: { value: "shop.example.com" } });

    expect(await screen.findByText(CERTIFICATES_INSECURE_SUBMIT_REASON)).toBeTruthy();
    expect(screen.queryByText("Enter a common name")).toBeNull();
  });
});
