/**
 * LoadBalancersCreateClient.test.tsx — the field-validation contract for Create Load Balancer.
 *
 * What is asserted here:
 *   - An emoji `Name` is refused BEFORE any write; Octavia would answer with a database
 *     DataError quoting its own schema. Nothing here asserts anything about the failure toast
 *     (a verbatim backend fault is the correct toast text).
 *   - All three `Name*` fields resolve through `wiredError`: marked AND linked to the message.
 *   - Port, delay and timeout mark the field that is at fault.
 *   - VIP address, expected codes and URL path are checked client-side with patterns that
 *     mirror Octavia's stated patterns EXACTLY — `999` is still a valid expected code and
 *     still submits.
 *   - A VIP outside the subnet is caught on the field, not as a 500 wrapping a 400 that names
 *     no field.
 *
 * Offline — every data hook and the create launcher are stubbed (jsdom,
 * @testing-library/react + user-event, no network).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LoadBalancersCreateClient } from "./LoadBalancersCreateClient";
import type { CertificateOption, CertificateRole } from "@/hooks/use-certificates";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const SUBNET = { id: "sub-1", label: "web-vip-subnet · 10.0.4.0/24", name: "web-vip-subnet", cidr: "10.0.4.0/24" };

vi.mock("@/hooks/use-load-balancer-pickers", () => ({
  useLbVipNetworkPicker: () => ({
    networks: [{ id: "net-1", name: "default-net" }],
    subnetsByNetwork: { "net-1": [SUBNET] },
    state: "ready",
    refetch: vi.fn(),
  }),
  useLbPortPicker: () => ({
    options: [{ id: "port-1", label: "port-web · 10.0.4.9", name: "port-web" }],
    byLabel: {},
    state: "ready",
    refetch: vi.fn(),
  }),
  useLbProviderPicker: () => ({ names: ["amphora", "ovn"], state: "ready", refetch: vi.fn() }),
  useLbFlavorPicker: () => ({ options: [], state: "empty", refetch: vi.fn() }),
  useLbAvailabilityZonePicker: () => ({ names: [], state: "empty", refetch: vi.fn() }),
}));

const launchMock = vi.fn();
vi.mock("@/hooks/use-create-load-balancer", () => ({
  useLoadBalancerCreateLauncher: () => launchMock,
}));

// CertificatePicker (real, unmocked) reads certificates through this hook —
// stubbed with one selectable option per role, the same pattern
// load-balancers-detail-dialogs.test.tsx uses for the listener/pool TLS
// groups this wizard reuses.
const SERVER_CERT: CertificateOption = {
  id: "cert-1",
  secretRef: "https://key-manager/v1/secrets/cert-1",
  secretName: "web-bundle",
  crl: null,
  pending: false,
  facts: {
    commonName: "shop.example.com",
    subjectAltNames: [],
    issuer: "CN=Test CA",
    notBefore: new Date("2025-01-01"),
    notAfter: new Date("2030-01-01"),
    serial: "01",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "AA:BB:CC",
  },
  unreadable: false,
};
const CA_CERT: CertificateOption = {
  id: "ca-1",
  secretRef: "https://key-manager/v1/secrets/ca-1",
  secretName: "ca-bundle",
  crl: null,
  pending: false,
  facts: null,
  unreadable: true,
};
vi.mock("@/hooks/use-certificates", () => ({
  useCertificates: (role: CertificateRole) => ({
    options: [role === "server" ? SERVER_CERT : CA_CERT],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

// The import dialog's own upload/preview flow is exercised by
// ImportCertificateDialog.test.tsx; here it is a thin stand-in proving THIS
// screen wires the callback to the right field.
const IMPORTED_REF = "https://key-manager/v1/secrets/imported";
vi.mock("@/app/[type]/_components/ImportCertificateDialog", () => ({
  ImportCertificateDialog: ({
    open,
    onImported,
  }: {
    open: boolean;
    onImported: (secretRef: string) => void;
  }) =>
    open ? (
      <button type="button" onClick={() => onImported(IMPORTED_REF)}>
        Simulate import
      </button>
    ) : null,
}));

/* --------------------------------- helpers -------------------------------- */

const cta = () => screen.getByRole("button", { name: "Create load balancer" });

/** The message a control is actually WIRED to, resolved the way an assistive
 *  technology would. A message merely rendered NEXT to the field resolves to
 *  `null` here. */
const wiredError = (control: HTMLElement): string | null => {
  if (control.getAttribute("aria-invalid") !== "true") return null;
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  const alert = ids
    .map((id) => document.getElementById(id))
    .find((el) => el?.getAttribute("role") === "alert");
  return alert?.textContent?.trim() ?? null;
};

const ctaReason = (): string | null => {
  const id = cta().getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent?.trim() ?? null) : null;
};

const setValue = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

const lbNameField = () => screen.getAllByLabelText(/^Name/)[0];
const listenerNameField = () => screen.getAllByLabelText(/^Name/)[1];
const poolNameField = () => screen.getAllByLabelText(/^Name/)[2];
const vipAddressField = () => screen.getByLabelText(/^VIP address/);
const listenerPortField = () => screen.getByLabelText(/^Port/);
const delayField = () => screen.getByLabelText(/^Delay \(s\)/);
const timeoutField = () => screen.getByLabelText(/^Timeout \(s\)/);
const codesField = () => screen.getByLabelText(/^Expected codes/);
const urlPathField = () => screen.getByLabelText(/^URL path/);

/** Fill the three required names so only the field under test is at fault. */
const fillNames = () => {
  setValue(lbNameField(), "lb-prod-web");
  setValue(listenerNameField(), "web-listener");
  setValue(poolNameField(), "web-pool");
};

beforeEach(() => {
  launchMock.mockClear();
});

describe("LoadBalancersCreateClient", () => {
  it("shows no upfront validation and an enabled CTA before any interaction", () => {
    render(<LoadBalancersCreateClient />);
    expect(cta()).toBeEnabled();
    expect(wiredError(lbNameField())).toBeNull();
  });

  it("submits a valid form", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);
    fillNames();

    expect(cta()).toBeEnabled();
    await user.click(cta());

    expect(launchMock).toHaveBeenCalledTimes(1);
    expect(launchMock.mock.calls[0][0]).toMatchObject({ name: "lb-prod-web" });
  });

  /* ---------------------------------------------------------------------- *
   * The emoji name never reaches the database, so the SQL disclosure never  *
   * happens. Nothing is asserted about the toast.                           *
   * ---------------------------------------------------------------------- */
  it("refuses an emoji load-balancer name before any write", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(lbNameField(), "vt-🚀-emoji");

    expect(wiredError(lbNameField())).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
    expect(cta()).toBeDisabled();
    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  // The rule is the 4-byte (astral-plane) class only, so BMP characters such as Cyrillic and
  // CJK stay accepted.
  it("still accepts a Cyrillic name", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(lbNameField(), "тест-ру");

    expect(cta()).toBeEnabled();
    await user.click(cta());
    expect(launchMock).toHaveBeenCalledTimes(1);
  });

  /* ---------------------------------------------------------------------- *
   * All three Name fields wired the same way.                               *
   * ---------------------------------------------------------------------- */
  it("marks and announces all three Name fields on an empty submit", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);

    await user.click(cta());

    expect(wiredError(lbNameField())).toBe("Name is required");
    expect(wiredError(listenerNameField())).toBe("Name is required");
    expect(wiredError(poolNameField())).toBe("Name is required");
    expect(launchMock).not.toHaveBeenCalled();
  });

  /* ---------------------------------------------------------------------- *
   * Port, delay and timeout are marked on the field at fault.               *
   * ---------------------------------------------------------------------- */
  it.each(["abc", "0", "-1", "1.5", "65536", "70000"])(
    "marks the listener Port field for %s", (value) => {
      render(<LoadBalancersCreateClient />);
      fillNames();

      setValue(listenerPortField(), value);

      expect(wiredError(listenerPortField())).toBeTruthy();
      expect(ctaReason()).toBe(wiredError(listenerPortField()));
      expect(cta()).toBeDisabled();
    },
  );

  it("marks an emptied listener Port once a submit is blocked", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(listenerPortField(), "");
    await user.click(cta());

    expect(wiredError(listenerPortField())).toBe("Port is required");
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("marks a non-numeric Connection limit instead of creating the listener unlimited", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);
    fillNames();

    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    const limit = screen.getByLabelText(/^Connection limit/);
    setValue(limit, "abc");

    expect(limit).toHaveValue("abc");
    expect(wiredError(limit)).toBe("Connection limit must be an integer");
    expect(cta()).toBeDisabled();
    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("marks Delay and Timeout on their own fields", () => {
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(delayField(), "-1");
    expect(wiredError(delayField())).toBe("Delay must be at least 1");

    setValue(delayField(), "5");
    setValue(timeoutField(), "0");
    expect(wiredError(timeoutField())).toBe("Timeout must be at least 1");
    expect(cta()).toBeDisabled();
  });

  /* ---------------------------------------------------------------------- *
   * Client checks that mirror Octavia's patterns, and no more.              *
   * ---------------------------------------------------------------------- */
  it("marks a malformed VIP address", () => {
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(vipAddressField(), "not-an-ip");

    expect(wiredError(vipAddressField())).toBe(
      "VIP address must be a valid IPv4 or IPv6 address",
    );
    expect(cta()).toBeDisabled();
  });

  it("marks a malformed URL path", () => {
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(urlPathField(), "healthz");

    expect(wiredError(urlPathField())).toBe("URL path must start with /");
    expect(cta()).toBeDisabled();
  });

  it("marks malformed expected codes", () => {
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(codesField(), "abc");

    expect(wiredError(codesField())).toBe(
      "Expected codes must be 200, a list like 200,202, or a range like 200-299",
    );
    expect(cta()).toBeDisabled();
  });

  // `999` matches Octavia's three-digit pattern and Octavia creates the load
  // balancer. Refusing it would be a client rule stricter than the backend.
  it("still submits with expected codes 999", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(codesField(), "999");

    expect(wiredError(codesField())).toBeNull();
    expect(cta()).toBeEnabled();
    await user.click(cta());
    expect(launchMock).toHaveBeenCalledTimes(1);
  });

  /* ---------------------------------------------------------------------- *
   * The VIP outside its subnet, caught on the field instead of as a 500     *
   * wrapping a 400.                                                         *
   * ---------------------------------------------------------------------- */
  it("marks a VIP address outside the chosen subnet", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(vipAddressField(), "10.222.222.222");

    expect(wiredError(vipAddressField())).toBe("VIP address must be inside the VIP subnet");
    expect(cta()).toBeDisabled();
    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("accepts a VIP address inside the chosen subnet", () => {
    render(<LoadBalancersCreateClient />);
    fillNames();

    setValue(vipAddressField(), "10.0.4.11");

    expect(wiredError(vipAddressField())).toBeNull();
    expect(cta()).toBeEnabled();
  });
  /* =========================================================================
   * Row identity in the pool-members editor.
   *
   * Member rows are free-text with no natural id, so they are keyed by a
   * generated row id, not by array index. Keyed by index, removing one from the
   * MIDDLE would shift every later index and React would reuse one row's DOM
   * element for the next row's data. The rendered values would stay correct —
   * the inputs are controlled — which is exactly why a test that only reads
   * values passes either way. What would break is what the element carries and
   * React never rewrites: the caret, and focus.
   *
   * `MemberRow.id` is a render concern only; the payload assertion below pins
   * that it never reaches Octavia.
   * ======================================================================= */
  it("removing a middle member row keeps the surviving rows on their own DOM elements", async () => {
    const user = userEvent.setup();
    render(<LoadBalancersCreateClient />);

    const addMember = screen.getByRole("button", { name: "Add member" });
    await user.click(addMember);
    await user.click(addMember);
    await user.click(addMember);

    const names = () => screen.getAllByLabelText(/^Member \d+ name$/) as HTMLInputElement[];
    await user.type(names()[0], "web-01");
    await user.type(names()[1], "web-02");
    await user.type(names()[2], "web-03");

    const rowC = names()[2];
    rowC.focus();
    rowC.setSelectionRange(3, 3);

    // `fireEvent`, not `user.click` — a real pointer click would move focus to
    // the Remove button first, hiding the thing under test.
    fireEvent.click(screen.getByRole("button", { name: "Remove member 2" }));

    const after = names();
    expect(after).toHaveLength(2);
    expect(after.map((i) => i.value)).toEqual(["web-01", "web-03"]);
    expect(after[1]).toBe(rowC);
    expect(document.activeElement).toBe(rowC);
    expect(rowC.selectionStart).toBe(3);
  });

  /* =========================================================================
   * TLS in the create wizard (listener termination + pool re-encryption).
   * ======================================================================= */
  describe("TLS", () => {
    const protocolSelect = () => screen.getByLabelText("Listener protocol");
    const certField = () => screen.getByLabelText(/^Certificate/);
    const chooseTerminatedHttps = () =>
      fireEvent.change(protocolSelect(), { target: { value: "TERMINATED_HTTPS" } });
    const pickCert = () => {
      fireEvent.click(certField());
      fireEvent.click(screen.getByRole("option", { name: /^shop\.example\.com/ }));
    };

    // The option is LABELLED "HTTPS (with TLS termination)" but VALUED
    // `TERMINATED_HTTPS` — Octavia's token is what travels, only the operator's
    // reading of it differs. Both halves are asserted so a future rename cannot
    // quietly take the value with it.
    it("offers TERMINATED_HTTPS only on amphora, under its spelled-out label", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);

      const option = within(protocolSelect()).getByRole("option", {
        name: "HTTPS (with TLS termination)",
      });
      expect(option).toBeInTheDocument();
      expect(option).toHaveValue("TERMINATED_HTTPS");
      expect(within(protocolSelect()).queryByRole("option", { name: "TERMINATED_HTTPS" })).toBeNull();

      await user.click(screen.getByRole("radio", { name: "OVN" }));

      expect(
        within(protocolSelect()).queryByRole("option", { name: "HTTPS (with TLS termination)" }),
      ).toBeNull();
    });

    // The port follows the protocol so an operator does not have to know that
    // TLS lives on 443 — and comes back to 80 when they change their mind.
    describe("default port follows the protocol", () => {
      const portInput = () => screen.getByLabelText(/^Port/) as HTMLInputElement;

      it("moves to 443 for TERMINATED_HTTPS and back to 80 for HTTP", () => {
        render(<LoadBalancersCreateClient />);
        expect(portInput().value).toBe("80");

        chooseTerminatedHttps();
        expect(portInput().value).toBe("443");

        fireEvent.change(protocolSelect(), { target: { value: "HTTP" } });
        expect(portInput().value).toBe("80");
      });

      it("moves to 443 for plain HTTPS too — it carries TLS as well", () => {
        render(<LoadBalancersCreateClient />);
        fireEvent.change(protocolSelect(), { target: { value: "HTTPS" } });
        expect(portInput().value).toBe("443");
      });

      it("never overwrites a port the operator typed", () => {
        render(<LoadBalancersCreateClient />);

        fireEvent.change(portInput(), { target: { value: "8080" } });
        chooseTerminatedHttps();

        // 8080 is a decision, not a leftover default — the form keeps it.
        expect(portInput().value).toBe("8080");
      });
    });

    describe("the TLS section folds", () => {
      const tlsToggle = () => screen.getByRole("button", { name: "TLS" });

      it("opens by default, because the certificate inside it is required", () => {
        render(<LoadBalancersCreateClient />);
        chooseTerminatedHttps();

        expect(tlsToggle()).toHaveAttribute("aria-expanded", "true");
        expect(certField()).toBeInTheDocument();
      });

      it("collapses and reopens on click", () => {
        render(<LoadBalancersCreateClient />);
        chooseTerminatedHttps();

        fireEvent.click(tlsToggle());
        expect(tlsToggle()).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByLabelText(/^Certificate/)).toBeNull();

        fireEvent.click(tlsToggle());
        expect(tlsToggle()).toHaveAttribute("aria-expanded", "true");
        expect(certField()).toBeInTheDocument();
      });

      it("reopens itself rather than hiding a field error", async () => {
        const user = userEvent.setup();
        render(<LoadBalancersCreateClient />);
        chooseTerminatedHttps();

        // Collapse it, then force the blocked-submit reveal with no
        // certificate chosen. The error belongs to a field inside the fold.
        fireEvent.click(tlsToggle());
        expect(screen.queryByLabelText(/^Certificate/)).toBeNull();

        await user.click(screen.getByRole("button", { name: /create load balancer/i }));

        expect(tlsToggle()).toHaveAttribute("aria-expanded", "true");
        expect(certField()).toBeInTheDocument();
      });
    });

    it("blocks the listener section until a certificate is chosen", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();
      chooseTerminatedHttps();

      await user.click(cta());

      // CertificatePicker is a composed control, not a native input FormField
      // can clone aria-invalid onto — the message renders on the field AND as
      // the CTA's reason, so both places are asserted instead of one wired id.
      expect(screen.getAllByText("Select a certificate, or add one under SNI").length).toBeGreaterThan(0);
      expect(cta()).toBeDisabled();
      await user.click(cta());
      expect(launchMock).not.toHaveBeenCalled();
    });

    it("enables submit once a certificate is chosen and feeds it to the launcher", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();
      chooseTerminatedHttps();
      pickCert();

      expect(cta()).toBeEnabled();
      await user.click(cta());

      expect(launchMock).toHaveBeenCalledTimes(1);
      expect(launchMock.mock.calls[0][0]).toMatchObject({
        listener: expect.objectContaining({
          protocol: "TERMINATED_HTTPS",
          tls: expect.objectContaining({ defaultCertificateRef: SERVER_CERT.secretRef }),
        }),
      });
    });

    it("submits tls: null on the listener for a non-terminating protocol", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();

      await user.click(cta());

      expect(launchMock).toHaveBeenCalledTimes(1);
      expect(launchMock.mock.calls[0][0]).toMatchObject({
        listener: expect.objectContaining({ tls: null }),
      });
    });

    /* ---- summary: the common name leads, the URL never reaches the screen ----
     * The common name is what the summary LEADS with. The full `secret_ref` is a
     * URL on Barbican's own INTERNAL host and means nothing to an operator, so it
     * never appears anywhere on the page, and neither does the parsed id.
     */
    it("summarises the certificate by its common name alone — no identifier, and never the internal secret_ref URL", () => {
      render(<LoadBalancersCreateClient />);
      fillNames();
      chooseTerminatedHttps();
      pickCert();

      // Two independent surfaces show the common name — the picker's own summary
      // and the review step's own summary line — hence `getAll`.
      const leads = screen.getAllByText("shop.example.com");
      expect(leads.length).toBeGreaterThan(0);

      // Neither the ref's internal host and `/v1/secrets/` path, nor the parsed
      // id ("cert-1"), nor a "Copy certificate ID" control appears.
      expect(screen.queryByRole("button", { name: "Copy certificate ID" })).toBeNull();
      expect(screen.queryByText("cert-1")).toBeNull();
      const body = document.body.textContent ?? "";
      expect(body).not.toMatch(/v1\/secrets\//);
      expect(body).not.toMatch(/key-manager/);
    });

    it("shows the Certificate summary row's danger state before a certificate is chosen, and clears it after", () => {
      render(<LoadBalancersCreateClient />);
      fillNames();
      chooseTerminatedHttps();

      // Certificate row exists and reads "None selected" before any pick —
      // never the blank ref — AND carries the row's danger styling, the same
      // treatment the Name/Virtual IP rows give an unset required value.
      // Scoped to the review row itself: the picker's own summary ALSO shows the
      // common name once picked (`shop.example.com`), so a bare `getByText`
      // after the pick matches both.
      const reviewRow = screen
        .getByText("Certificate", { selector: "span" })
        .closest('[class*="reviewRow"]') as HTMLElement;
      const before = within(reviewRow).getByText("None selected");
      expect(before).toBeInTheDocument();
      expect(before.className).toMatch(/reviewValDanger/);

      pickCert();
      expect(within(reviewRow).queryByText("None selected")).toBeNull();
      const after = within(reviewRow).getByText("shop.example.com");
      expect(after).toBeInTheDocument();
      expect(after.className).not.toMatch(/reviewValDanger/);
    });

    /* ---- provider switch clears state, not merely hides it ------------ */
    it("clears the listener's TLS state on a provider switch to OVN, not merely hiding it", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();
      chooseTerminatedHttps();
      pickCert();
      expect(cta()).toBeEnabled();

      await user.click(screen.getByRole("radio", { name: "OVN" }));
      await user.click(screen.getByRole("radio", { name: "Amphora" }));
      chooseTerminatedHttps();

      // The missing certificate is an EMPTINESS error, so — like Name and every
      // other required field here — it stays silent until the first blocked
      // submit rather than marking a pristine field red. The claim under test: if
      // the certificate had merely been HIDDEN rather than cleared, this submit
      // would have gone through.
      await user.click(cta());
      expect(launchMock).not.toHaveBeenCalled();
      expect(screen.getAllByText("Select a certificate, or add one under SNI").length).toBeGreaterThan(0);
    });

    /* ---- pool re-encryption needs neither a cert nor a CA -------------- */
    it("accepts a re-encrypting pool with no certificate and no CA", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();

      await user.click(screen.getByRole("switch", { name: "Encrypt traffic to members" }));

      expect(cta()).toBeEnabled();
      await user.click(cta());

      expect(launchMock).toHaveBeenCalledTimes(1);
      expect(launchMock.mock.calls[0][0]).toMatchObject({
        listener: expect.objectContaining({
          pool: expect.objectContaining({
            tls: expect.objectContaining({ enabled: true, certificateRef: "", caRef: "" }),
          }),
        }),
      });
    });

    it("summarises Encryption to members only once it is on", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();

      // One "Encryption to members" occurrence already exists — the pool
      // group's own field-group heading — before the summary row appears.
      expect(screen.getAllByText("Encryption to members")).toHaveLength(1);

      await user.click(screen.getByRole("switch", { name: "Encrypt traffic to members" }));

      expect(screen.getAllByText("Encryption to members")).toHaveLength(2);
    });

    // ALPN is treated exactly as `tls_versions` is: Octavia's
    // `check_alpn_protocols` (upstream: octavia/common/validate.py) 400s on an
    // empty list, and the edit path sends it raw, so the form must say so at the
    // field.
    it("marks a listener whose ALPN list has been cleared", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();
      chooseTerminatedHttps();

      const alpn = screen.getByRole("group", { name: "ALPN protocols" });
      for (const name of ["h2", "http/1.1", "http/1.0"]) {
        await user.click(within(alpn).getByRole("checkbox", { name }));
      }

      expect(screen.getAllByText("Select at least one ALPN protocol").length).toBeGreaterThan(0);
      expect(cta()).toBeDisabled();
    });

    it("marks a re-encrypting pool whose ALPN list has been cleared", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();
      await user.click(screen.getByRole("switch", { name: "Encrypt traffic to members" }));

      const groups = screen.getAllByRole("group", { name: "ALPN protocols" });
      const alpn = groups[groups.length - 1];
      for (const name of ["h2", "http/1.1", "http/1.0"]) {
        await user.click(within(alpn).getByRole("checkbox", { name }));
      }

      expect(screen.getAllByText("Select at least one ALPN protocol").length).toBeGreaterThan(0);
      expect(cta()).toBeDisabled();
    });

    it("marks a pool revocation list with no CA (mirrors the listener's own rule)", () => {
      render(<LoadBalancersCreateClient />);
      fillNames();
      fireEvent.click(screen.getByRole("switch", { name: "Encrypt traffic to members" }));

      const crlField = screen.getByLabelText(/^Revocation list/);
      fireEvent.click(crlField);
      fireEvent.click(screen.getByRole("option", { name: /^ca-bundle/ }));

      expect(screen.getAllByText("A revocation list needs a certificate authority").length).toBeGreaterThan(0);
      expect(cta()).toBeDisabled();
    });

    /* ---- import path lands the ref in the right field ------------------ */
    it("routes an imported certificate into the listener's default certificate field", async () => {
      const user = userEvent.setup();
      render(<LoadBalancersCreateClient />);
      fillNames();
      chooseTerminatedHttps();

      // Reached through the POPOVER's own import row. The popover footer and the
      // empty state are the two ways in — this asserts the routing works from the
      // one an operator with stored certificates would use.
      await user.click(certField());
      await user.click(screen.getByRole("button", { name: "Import certificate" }));
      fireEvent.click(screen.getByRole("button", { name: "Simulate import" }));

      // `IMPORTED_REF` is absent from the stubbed certificate options, so the
      // summary's LEAD falls back to something human ("Selected certificate")
      // rather than the raw ref standing in for an identity it does not have. The
      // full `secret_ref` URL, on Barbican's internal host, must never reach the
      // screen — that guard is the point of this assertion. Neither the parsed id
      // nor a copy control is rendered.
      // Two independent surfaces read "Selected certificate" here — the picker's
      // own fallback lead, and the review step's fallback label for a ref it
      // cannot resolve either — hence `getAll`.
      expect(screen.getAllByText("Selected certificate").length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: "Copy certificate ID" })).toBeNull();
      const body = document.body.textContent ?? "";
      expect(body).not.toMatch(/v1\/secrets\//);
      expect(body).not.toMatch(/key-manager/);

      await user.click(cta());
      expect(launchMock).toHaveBeenCalledTimes(1);
      expect(launchMock.mock.calls[0][0]).toMatchObject({
        listener: expect.objectContaining({
          tls: expect.objectContaining({ defaultCertificateRef: IMPORTED_REF }),
        }),
      });
    });
  });
});
