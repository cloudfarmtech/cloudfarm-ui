import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { CertificateOption, UseCertificatesResult } from "@/hooks/use-certificates";

const mockUseCertificates = vi.fn<() => UseCertificatesResult>();
vi.mock("@/hooks/use-certificates", () => ({
  useCertificates: () => mockUseCertificates(),
}));

import { CertificatePicker, certificateExpiryTone, certificateOptionLabel } from "./CertificatePicker";

const option = (over: Partial<CertificateOption> = {}): CertificateOption => ({
  id: "aaa",
  secretRef: "https://b/v1/secrets/aaa",
  secretName: "web-bundle",
  unreadable: false,
  pending: false,
  crl: null,
  facts: {
    commonName: "shop.example.com",
    subjectAltNames: ["shop.example.com", "www.shop.example.com"],
    issuer: "CN=Example CA",
    notBefore: new Date("2026-01-01T00:00:00Z"),
    notAfter: new Date("2026-12-01T00:00:00Z"),
    serial: "01",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "AA:BB:CC",
  },
  ...over,
});

describe("certificateOptionLabel", () => {
  it("names a certificate by its common name", () => {
    expect(certificateOptionLabel(option())).toBe("shop.example.com");
  });

  it("names a revocation list by its issuer", () => {
    expect(
      certificateOptionLabel(
        option({
          facts: null,
          crl: {
            issuer: "CN=Example Client CA",
            thisUpdate: new Date("2026-08-01T00:00:00Z"),
            nextUpdate: null,
          },
        }),
      ),
    ).toBe("CN=Example Client CA");
  });

  it("falls back to the secret's name when the payload could not be read", () => {
    expect(certificateOptionLabel(option({ facts: null, unreadable: true }))).toBe("web-bundle");
  });
});

describe("certificateExpiryTone", () => {
  it("is danger once the certificate has expired", () => {
    expect(certificateExpiryTone(option(), new Date("2027-01-01T00:00:00Z"))).toBe("danger");
  });

  it("is warning inside the renewal window", () => {
    expect(certificateExpiryTone(option(), new Date("2026-11-20T00:00:00Z"))).toBe("warning");
  });

  it("is neutral well before expiry", () => {
    expect(certificateExpiryTone(option(), new Date("2026-06-01T00:00:00Z"))).toBe("neutral");
  });

  it("is neutral when there is nothing to judge", () => {
    expect(certificateExpiryTone(option({ facts: null, unreadable: true }))).toBe("neutral");
  });
});

/* ---------------------------------------------------------------------------
 * CertificatePicker rendering. The control is a trigger + popover +
 * selected-summary-card, not a `Combobox` — opened by CLICK (not focus), rows
 * are `role="option"` buttons inside a `role="listbox"` popover panel.
 * ------------------------------------------------------------------------ */

const EXPIRED = option({
  id: "exp",
  secretRef: "https://b/v1/secrets/exp",
  secretName: "expired-bundle",
  facts: {
    ...option().facts!,
    commonName: "old.example.com",
    subjectAltNames: ["old.example.com"],
    notAfter: new Date("2020-01-01T00:00:00Z"),
  },
});

const WARNING = option({
  id: "warn",
  secretRef: "https://b/v1/secrets/warn",
  secretName: "renewing-bundle",
  facts: {
    ...option().facts!,
    commonName: "renewing.example.com",
    subjectAltNames: ["renewing.example.com"],
    notAfter: new Date(Date.now() + 10 * 86_400_000),
  },
});

const IN_DATE = option({
  id: "ok",
  secretRef: "https://b/v1/secrets/ok",
  secretName: "ok-bundle",
  facts: {
    ...option().facts!,
    commonName: "ok.example.com",
    subjectAltNames: ["ok.example.com"],
    notAfter: new Date(Date.now() + 365 * 86_400_000),
  },
});

const UNREADABLE = option({
  id: "bad",
  secretRef: "https://b/v1/secrets/bad",
  secretName: "unreadable-bundle",
  facts: null,
  unreadable: true,
});

// A stored PEM CRL: it must list as a revocation list, not as "contents could not
// be read".
const CRL = option({
  id: "crl",
  secretRef: "https://b/v1/secrets/crl",
  secretName: "revocations-2026",
  facts: null,
  unreadable: false,
  pending: false,
  crl: {
    issuer: "CN=Example Client CA",
    thisUpdate: new Date("2026-08-01T00:00:00Z"),
    nextUpdate: new Date("2026-09-01T00:00:00Z"),
  },
});

function ready(options: CertificateOption[]): UseCertificatesResult {
  return { options, isLoading: false, isError: false, refetch: vi.fn() };
}

/**
 * Opens the popover — a click on the field's trigger control.
 *
 * These unit tests mount `CertificatePicker` standalone, without the
 * `FormDialogField`/`FormField` wrapper that supplies the real
 * `<label htmlFor>` in the app — so the trigger's own `id` (not a label
 * association) is what identifies it here.
 */
function openPicker(id: string) {
  fireEvent.click(document.getElementById(id) as HTMLElement);
}

describe("CertificatePicker", () => {
  /* -------------------------------------------------------------------------
   * The `secret_ref` — a URL on Barbican's own internal host, unfetchable from
   * an operator's browser and meaningless outside the deployment — must never
   * reach the screen. Neither does a parsed id or a "Copy certificate ID"
   * control: the field resolves the certificate to its common name, and the
   * identifier behind it belongs on `/certificates`.
   * ---------------------------------------------------------------------- */
  it("renders NO identifier for a resolvable selection — neither the parsed id nor the internal secret_ref URL", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    const { container } = render(
      <CertificatePicker id="cert" role="server" value={IN_DATE.secretRef} onChange={() => {}} />,
    );

    // The common name is what identifies the pick.
    expect(screen.getByText(IN_DATE.facts!.commonName)).toBeInTheDocument();

    // `IN_DATE.secretRef` is "https://b/v1/secrets/ok"; neither the URL nor
    // the "ok" `secretId()` parses out of it appears.
    expect(screen.queryByRole("button", { name: "Copy certificate ID" })).toBeNull();
    expect(screen.queryByText("ok")).toBeNull();
    expect(container.textContent).not.toMatch(/v1\/secrets\//);
    expect(container.textContent).not.toMatch(/https:\/\/b/);
  });

  it("keeps an expired certificate selectable — not disabled, not filtered out", () => {
    mockUseCertificates.mockReturnValue(ready([EXPIRED]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);

    openPicker("cert");
    const row = screen.getByRole("option", { name: /old\.example\.com/ });
    expect(row).toBeInTheDocument();
    expect(row).not.toHaveAttribute("aria-disabled", "true");
  });

  it("keeps an unreadable certificate selectable, named by the secret, with a MUTED (not danger) reason", () => {
    mockUseCertificates.mockReturnValue(ready([UNREADABLE]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);

    openPicker("cert");
    const row = screen.getByRole("option", { name: /unreadable-bundle/ });
    expect(row).toBeInTheDocument();
    expect(row).not.toHaveAttribute("aria-disabled", "true");
    expect(row.textContent).toContain("Contents couldn’t be read");
  });

  it("describes a stored revocation list honestly instead of as unreadable", () => {
    mockUseCertificates.mockReturnValue(ready([CRL]));
    render(<CertificatePicker id="crl" role="ca" value="" onChange={() => {}} />);

    openPicker("crl");
    const row = screen.getByRole("option", { name: /Example Client CA/ });
    expect(row.textContent).toContain("Revocation list");
    expect(row.textContent).toContain("revocations-2026");
    expect(row.textContent).toContain("Next update");
    expect(row.textContent).not.toMatch(/could not be read/);
  });

  it("says so plainly when a revocation list declares no next update", () => {
    mockUseCertificates.mockReturnValue(
      ready([option({ ...CRL, crl: { ...CRL.crl!, nextUpdate: null } })]),
    );
    render(<CertificatePicker id="crl" role="ca" value="" onChange={() => {}} />);

    openPicker("crl");
    expect(screen.getByRole("option", { name: /Example Client CA/ }).textContent).toContain(
      "No next update",
    );
  });

  it("surfaces the standard failure copy with a working retry, no service name or code", () => {
    const refetch = vi.fn();
    mockUseCertificates.mockReturnValue({ options: [], isLoading: false, isError: true, refetch });
    const { container } = render(
      <CertificatePicker id="cert" role="server" value="" onChange={() => {}} />,
    );

    const body = container.textContent ?? "";
    expect(body).toContain("Couldn’t load certificates.");
    expect(body).not.toMatch(/barbican/i);
    expect(body).not.toMatch(/\b\d{3}\b/);

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("renders the empty state with import as the primary way out, not a trip elsewhere", () => {
    const onImport = vi.fn();
    mockUseCertificates.mockReturnValue(ready([]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} onImport={onImport} />);

    expect(screen.getByText("No certificates stored yet")).toBeInTheDocument();
    expect(screen.getByText("Import a certificate here to select it for this field.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /select a certificate/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /import a certificate/i }));
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it("renders an in-date certificate's expiry as plain text, not a toned chip", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);

    openPicker("cert");
    const row = screen.getByRole("option", { name: /ok\.example\.com/ });
    expect(row.textContent).toMatch(/Expires/);
    expect(row.querySelector('[class*="rounded-full"]')).toBeNull();
  });

  it("renders a warning-window certificate's expiry inside a toned chip", () => {
    mockUseCertificates.mockReturnValue(ready([WARNING]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);

    openPicker("cert");
    const row = screen.getByRole("option", { name: /renewing\.example\.com/ });
    expect(row.textContent).toMatch(/Expires in \d+ days?/);
    expect(row.querySelector('[class*="rounded-full"]')).not.toBeNull();
  });

  /* -------------------------------------------------------------------------
   * The meta line is the STORED NAME ALONE: it carries neither a "· Self-signed"
   * suffix nor a "· N names" SAN count. The row stays selectable either way —
   * the field does not police what an operator terminates TLS with, and a
   * suffix would change no decision this picker exists to support.
   *
   * `CertificateFacts.isSelfSigned` is still read on `/certificates`; this
   * asserts only that the PICKER does not repeat it.
   * ---------------------------------------------------------------------- */
  it("shows the stored name alone — no Self-signed suffix, no SAN count", () => {
    const SELF_SIGNED = option({
      id: "self",
      secretRef: "https://b/v1/secrets/self",
      secretName: "shop-staging",
      facts: {
        ...option().facts!,
        commonName: "shop-staging.internal",
        // TWO names, so a "· 2 names" suffix would fire here too.
        subjectAltNames: ["shop-staging.internal", "www.shop-staging.internal"],
        isSelfSigned: true,
      },
    });
    mockUseCertificates.mockReturnValue(ready([SELF_SIGNED]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);

    openPicker("cert");
    const row = screen.getByRole("option", { name: /shop-staging\.internal/ });
    expect(row).not.toHaveAttribute("aria-disabled", "true");
    expect(row.textContent).toContain("shop-staging");
    expect(row.textContent).not.toContain("Self-signed");
    expect(row.textContent).not.toContain("names");
  });

  it("does not add the Self-signed suffix to an option without the flag", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);

    openPicker("cert");
    const row = screen.getByRole("option", { name: /ok\.example\.com/ });
    expect(row.textContent).not.toContain("Self-signed");
  });

  it("keeps a self-signed row selectable — the field does not police what an operator terminates TLS with", () => {
    const SELF_SIGNED = option({
      id: "self",
      secretRef: "https://b/v1/secrets/self",
      secretName: "shop-staging",
      facts: {
        ...option().facts!,
        commonName: "shop-staging.internal",
        subjectAltNames: ["shop-staging.internal"],
        isSelfSigned: true,
      },
    });
    mockUseCertificates.mockReturnValue(ready([SELF_SIGNED]));
    const onChange = vi.fn();
    render(<CertificatePicker id="cert" role="server" value="" onChange={onChange} />);

    openPicker("cert");
    const row = screen.getByRole("option", { name: /shop-staging\.internal/ });
    expect(row).not.toBeDisabled();
    fireEvent.click(row);
    expect(onChange).toHaveBeenCalledWith(SELF_SIGNED.secretRef);
  });

  /* -------------------------------------------------------------------------
   * Every row reads common name, then the stored name, then expiry — search
   * matches the common name and the stored name, never the ref.
   * ---------------------------------------------------------------------- */
  it("search matches the common name and the stored name, never the ref", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);

    openPicker("cert");
    fireEvent.change(screen.getByPlaceholderText(/search by common name/i), {
      target: { value: "ok-bundle" },
    });
    expect(screen.getByRole("option", { name: /ok\.example\.com/ })).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/search by common name/i), {
      target: { value: "v1/secrets" },
    });
    expect(screen.queryByRole("option", { name: /ok\.example\.com/ })).toBeNull();
  });

  /* -------------------------------------------------------------------------
   * `removeDisabledReason` holds Clear closed, with the reason surfaced only
   * through ReasonTooltip (never a native `title`).
   * ---------------------------------------------------------------------- */
  it("holds Clear closed with the reason on the control when removeDisabledReason is set", async () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    const onChange = vi.fn();
    render(
      <CertificatePicker
        id="sni"
        role="server"
        multiple
        value={[IN_DATE.secretRef]}
        onChange={onChange}
        removeDisabledReason="A terminating listener keeps at least one certificate."
      />,
    );

    const remove = screen.getByRole("button", { name: `Remove ${IN_DATE.facts!.commonName}` });
    expect(remove).toBeDisabled();
    expect(remove).not.toHaveAttribute("title");
    // Disabled — the button itself can't receive focus, so ReasonTooltip's
    // own wrapper span is the tab stop that surfaces the reason.
    const trigger = remove.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("A terminating listener keeps at least one certificate."),
    ).toBeInTheDocument();
    fireEvent.click(remove);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("removes freely when removeDisabledReason is not set", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    const onChange = vi.fn();
    render(
      <CertificatePicker id="sni" role="server" multiple value={[IN_DATE.secretRef]} onChange={onChange} />,
    );

    const remove = screen.getByRole("button", { name: `Remove ${IN_DATE.facts!.commonName}` });
    expect(remove).not.toBeDisabled();
    fireEvent.click(remove);
    expect(onChange).toHaveBeenCalledWith([]);
  });

  /* -------------------------------------------------------------------------
   * SINGLE MODE HAS NO CLEAR ✕ — the chevron is the only control beside a
   * chosen certificate, and it CHANGES the pick rather than emptying the
   * field. The popover it opens must stay mounted once something is selected,
   * or the field cannot be changed.
   * ---------------------------------------------------------------------- */
  it("offers Change, not Clear, beside a single selected certificate — and the picker still opens", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE, WARNING]));
    const onChange = vi.fn();
    render(<CertificatePicker id="cert" role="server" value={IN_DATE.secretRef} onChange={onChange} />);

    expect(screen.queryByRole("button", { name: "Clear certificate" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Change certificate" }));
    fireEvent.click(screen.getByRole("option", { name: /renewing\.example\.com/ }));
    expect(onChange).toHaveBeenCalledWith(WARNING.secretRef);
  });

  /* -------------------------------------------------------------------------
   * `multiple` — the SNI list: append and remove.
   * ---------------------------------------------------------------------- */
  describe("multiple (SNI list)", () => {
    it("appends a picked certificate to the ordered list", () => {
      mockUseCertificates.mockReturnValue(ready([IN_DATE, WARNING]));
      const onChange = vi.fn();
      render(
        <CertificatePicker id="sni" role="server" multiple value={[IN_DATE.secretRef]} onChange={onChange} />,
      );

      openPicker("sni");
      fireEvent.click(screen.getByRole("option", { name: /renewing\.example\.com/ }));
      expect(onChange).toHaveBeenCalledWith([IN_DATE.secretRef, WARNING.secretRef]);
    });

    it("does not re-offer an already-selected certificate in the popover", () => {
      mockUseCertificates.mockReturnValue(ready([IN_DATE, WARNING]));
      render(
        <CertificatePicker id="sni" role="server" multiple value={[IN_DATE.secretRef]} onChange={() => {}} />,
      );

      openPicker("sni");
      expect(screen.queryByRole("option", { name: /ok\.example\.com/ })).toBeNull();
      expect(screen.getByRole("option", { name: /renewing\.example\.com/ })).toBeInTheDocument();
    });

    // The amphora does not use the stored order to choose a certificate, so
    // reorder controls would promise a decision the balancer never makes.
    it("offers no reorder controls, for an order the balancer does not act on", () => {
      mockUseCertificates.mockReturnValue(ready([IN_DATE, WARNING]));
      render(
        <CertificatePicker
          id="sni"
          role="server"
          multiple
          value={[IN_DATE.secretRef, WARNING.secretRef]}
          onChange={() => {}}
        />,
      );

      expect(screen.queryByRole("button", { name: "Move up" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Move down" })).toBeNull();
      // The list itself is untouched — both rows still stand, and each can
      // still be removed.
      expect(screen.getAllByRole("button", { name: /^Remove /i })).toHaveLength(2);
    });

    it("holds every row's Remove closed at once when removeDisabledReason is set", async () => {
      mockUseCertificates.mockReturnValue(ready([IN_DATE, WARNING]));
      render(
        <CertificatePicker
          id="sni"
          role="server"
          multiple
          value={[IN_DATE.secretRef, WARNING.secretRef]}
          onChange={() => {}}
          removeDisabledReason="A terminating listener keeps at least one certificate."
        />,
      );

      const removes = screen.getAllByRole("button", { name: /^Remove /i });
      expect(removes).toHaveLength(2);
      for (const btn of removes) {
        expect(btn).toBeDisabled();
        expect(btn).not.toHaveAttribute("title");
      }
      const trigger = removes[0].closest("[tabindex]") as HTMLElement;
      expect(trigger).not.toBeNull();
      fireEvent.focus(trigger);
      expect(
        await screen.findByText("A terminating listener keeps at least one certificate."),
      ).toBeInTheDocument();
    });

    it("falls back to a human label for a selected ref its own options list does not carry, and renders no identifier at all", () => {
      // Non-empty options: a genuinely empty list shows the empty state
      // regardless of `value` — this test is about a STALE/foreign ref, not an
      // empty account.
      mockUseCertificates.mockReturnValue(ready([IN_DATE]));
      const { container } = render(
        <CertificatePicker
          id="sni"
          role="server"
          multiple
          value={["https://b/v1/secrets/elsewhere"]}
          onChange={() => {}}
        />,
      );

      const lead = screen.getByText("Selected certificate");
      expect(lead.textContent).not.toMatch(/v1\/secrets/);
      // The `secret_ref` is a URL on Barbican's OWN INTERNAL host and means
      // nothing outside the deployment — the whole rendered container, not
      // just the lead, must never carry it. Nor does it show the parsed id
      // ("elsewhere"): an unresolvable ref shows a human label and nothing
      // else.
      expect(screen.queryByRole("button", { name: "Copy certificate ID" })).toBeNull();
      expect(screen.queryByText("elsewhere")).toBeNull();
      expect(container.textContent).not.toMatch(/v1\/secrets\//);
      expect(container.textContent).not.toMatch(/https:\/\/b/);
    });
  });

  /* -------------------------------------------------------------------------
   * `FormField`/`FormDialogField` clone `aria-invalid`/`aria-describedby`
   * onto the control that stands in for the field — proven here on both the
   * empty trigger and the selected-summary's Change control.
   * ---------------------------------------------------------------------- */
  it("announces an error to assistive tech via the trigger when nothing is selected", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    render(
      <CertificatePicker
        id="cert"
        role="server"
        value=""
        onChange={() => {}}
        aria-invalid="true"
        aria-describedby="cert-error"
      />,
    );

    const trigger = document.getElementById("cert") as HTMLElement;
    expect(trigger).toHaveAttribute("aria-invalid", "true");
    expect(trigger).toHaveAttribute("aria-describedby", "cert-error");
  });

  it("announces an error to assistive tech via the Change control once a certificate is selected", () => {
    mockUseCertificates.mockReturnValue(ready([IN_DATE]));
    render(
      <CertificatePicker
        id="cert"
        role="server"
        value={IN_DATE.secretRef}
        onChange={() => {}}
        aria-invalid="true"
        aria-describedby="cert-error"
      />,
    );

    const change = document.getElementById("cert") as HTMLElement;
    expect(change).toHaveAttribute("aria-invalid", "true");
    expect(within(change.closest("div") as HTMLElement)).toBeTruthy();
  });
});

/**
 * A pending signing request appears in the list as the one row shape that is
 * genuinely not selectable.
 *
 * The request's member secrets disappear from every option list, while the
 * record they belong to appears as exactly one row. Hiding it instead would
 * read as "it didn't work" to the operator who just generated it.
 */
const PENDING = option({
  id: "req-1",
  // A container ref. It is not a certificate and never reaches Octavia.
  secretRef: "https://b/v1/containers/req-1",
  secretName: "shop-renewal",
  facts: null,
  crl: null,
  unreadable: false,
  pending: true,
});

describe("CertificatePicker — a pending signing request", () => {
  it("is shown, with its own name leading and the awaiting-signature sub-line", () => {
    mockUseCertificates.mockReturnValue(ready([PENDING]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);
    openPicker("cert");

    expect(screen.getByText("shop-renewal")).toBeInTheDocument();
    expect(screen.getByText("Awaiting signature: no certificate yet.")).toBeInTheDocument();
  });

  it("is not an option, and cannot be picked", () => {
    const onChange = vi.fn();
    mockUseCertificates.mockReturnValue(ready([PENDING, IN_DATE]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={onChange} />);
    openPicker("cert");

    // Exactly one selectable option — the real certificate. The pending row
    // is rendered outside the listbox on purpose: a `listbox` may only carry
    // `option` children, and this row is deliberately not one.
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("ok.example.com");
    expect(options[0]).not.toHaveTextContent("shop-renewal");

    // And nothing in the pending row commits a value when clicked.
    fireEvent.click(screen.getByText("shop-renewal"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("offers Complete when the caller wires it, and renders without it when not", () => {
    const onCompletePending = vi.fn();
    mockUseCertificates.mockReturnValue(ready([PENDING]));
    const { unmount } = render(
      <CertificatePicker
        id="cert"
        role="server"
        value=""
        onChange={() => {}}
        onCompletePending={onCompletePending}
      />,
    );
    openPicker("cert");
    fireEvent.click(screen.getByRole("button", { name: "Complete" }));
    expect(onCompletePending).toHaveBeenCalledWith(PENDING);
    unmount();

    // Without the prop the row still renders, minus the affordance.
    render(<CertificatePicker id="cert2" role="server" value="" onChange={() => {}} />);
    openPicker("cert2");
    expect(screen.getByText("shop-renewal")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Complete" })).toBeNull();
  });

  it("says there is nothing to choose when a pending row is the only thing in the popover", () => {
    // A pending row is shown but can never be picked, so a popover holding
    // only one still owes the operator a line. And with no certificates
    // stored, "All certificates added." would claim an addition that never
    // happened.
    mockUseCertificates.mockReturnValue(ready([PENDING]));
    render(<CertificatePicker id="cert" role="server" multiple value={[]} onChange={() => {}} />);
    openPicker("cert");

    expect(screen.getByText("shop-renewal")).toBeInTheDocument();
    expect(screen.getByText("No matches")).toBeInTheDocument();
    expect(screen.queryByText("All certificates added.")).toBeNull();
    // And no empty listbox is left behind for a screen reader to announce.
    expect(screen.queryAllByRole("listbox")).toHaveLength(0);
  });

  it("does not read as an empty field when a pending request is all there is", () => {
    // The operator who just generated it comes looking; "No certificates are
    // available yet." would tell them it did not work.
    mockUseCertificates.mockReturnValue(ready([PENDING]));
    render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);
    expect(screen.queryByText("No certificates are available yet.")).toBeNull();
  });

  /* -------------------------------------------------------------------------
   * The trigger IS a select, so it wears the shared field hover like every
   * other field (src/styles/field-hover.css).
   *
   * The trigger styles itself inline, and an inline `borderColor`/`boxShadow`
   * outranks EVERY stylesheet rule — so adding either one silently kills the
   * hover with no other test failing. jsdom applies no stylesheet, so the hover
   * itself is a browser check; what is pinned here is the opt-in and the
   * absence of the inline declarations that would defeat it.
   * ---------------------------------------------------------------------- */
  describe("the trigger wears the shared field hover", () => {
    it("opts in, and leaves its border and ring to the stylesheet", () => {
      mockUseCertificates.mockReturnValue(ready([IN_DATE]));
      render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);
      const trigger = document.getElementById("cert") as HTMLElement;

      expect(trigger.className).toContain("cf-field");
      // Reads the open border off the `aria-expanded` it already publishes,
      // rather than a second open flag that could disagree with the first.
      expect(trigger.className).toContain("cf-field-expandable");
      expect(trigger).toHaveAttribute("aria-expanded", "false");

      expect(trigger.style.borderColor).toBe("");
      expect(trigger.style.boxShadow).toBe("");
    });

    it("still says it is open in the DOM once opened, so the stylesheet can see it", () => {
      mockUseCertificates.mockReturnValue(ready([IN_DATE]));
      render(<CertificatePicker id="cert" role="server" value="" onChange={() => {}} />);
      openPicker("cert");
      const trigger = document.getElementById("cert") as HTMLElement;

      expect(trigger).toHaveAttribute("aria-expanded", "true");
      // Open is a stylesheet state; nothing inline may pre-empt it.
      expect(trigger.style.borderColor).toBe("");
      expect(trigger.style.boxShadow).toBe("");
    });
  });
});
