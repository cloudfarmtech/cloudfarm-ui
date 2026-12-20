import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { CertificateOption, CertificateRole } from "@/hooks/use-certificates";

// CertificatePicker (real, unmocked below) reads certificates through this
// hook — mocked with one selectable option per role so the TLS group's
// fields render without a real Barbican/react-query setup.
const CERT_OPTION = (over: Partial<CertificateOption> = {}): CertificateOption => ({
  id: "cert-1",
  secretRef: "https://key-manager/v1/secrets/cert-1",
  secretName: "web-bundle",
  crl: null,
  pending: false,
  facts: null,
  unreadable: true,
  ...over,
});
vi.mock("@/hooks/use-certificates", () => ({
  useCertificates: (role: CertificateRole) => ({
    options: [CERT_OPTION(role === "ca" ? { id: "ca-1", secretName: "ca-bundle" } : {})],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

// The import dialog's own preview/upload flow is exercised by
// ImportCertificateDialog.test.tsx. Here it is a thin stand-in: rendering a
// button that fires `onImported` with a fixed ref proves ListenerDialog wires
// the callback to the RIGHT field, which is this file's concern.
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

import { L7PolicyDialog, L7RuleDialog, ListenerDialog, PoolDialog, MemberDialog } from "./load-balancers-detail-dialogs";
import type { LbL7Policy, LbL7Rule, LbListener, LbPool, LbMember } from "./load-balancers-detail-view";
import type { MemberValues } from "@/hooks/use-load-balancer-detail-actions";

/**
 * Octavia's redirect_http_code (301/302/303/307/308) is valid for both REDIRECT_TO_URL and
 * REDIRECT_PREFIX (API ref "New in version 2.9"), optional, server-defaults to 302. Not valid
 * for REDIRECT_TO_POOL / REJECT.
 */

const POOL_OPTIONS = [{ id: "pl-1", name: "web-pool" }];

describe("L7PolicyDialog — redirect_http_code selector", () => {
  it("does not render the code selector for the default REDIRECT_TO_POOL action", () => {
    render(
      <L7PolicyDialog
        editing={null}
        poolOptions={POOL_OPTIONS}
        open
        onClose={() => {}}
        onSubmit={() => {}}
      />,
    );
    expect(screen.queryByLabelText(/redirect (http )?code/i)).not.toBeInTheDocument();
  });

  it("shows the code selector (defaulting to 302) for REDIRECT_TO_URL, and submits it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <L7PolicyDialog
        editing={null}
        poolOptions={POOL_OPTIONS}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    await user.type(screen.getByLabelText("Name", { exact: false }), "to-external");
    await user.selectOptions(screen.getByLabelText("Action"), "REDIRECT_TO_URL");
    await user.type(screen.getByLabelText("Redirect URL"), "https://example.com");

    const code = screen.getByLabelText(/redirect (http )?code/i) as HTMLSelectElement;
    expect(code.value).toBe("302");

    await user.selectOptions(code, "301");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ redirectUrl: "https://example.com", redirectHttpCode: 301 }),
    );
  });

  it("shows the code selector for REDIRECT_PREFIX too", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <L7PolicyDialog
        editing={null}
        poolOptions={POOL_OPTIONS}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    await user.type(screen.getByLabelText("Name", { exact: false }), "prefix-policy");
    await user.selectOptions(screen.getByLabelText("Action"), "REDIRECT_PREFIX");
    expect(screen.getByLabelText(/redirect (http )?code/i)).toBeInTheDocument();
  });

  it("omits redirectHttpCode from the submitted values for REDIRECT_TO_POOL", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <L7PolicyDialog
        editing={null}
        poolOptions={POOL_OPTIONS}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    await user.type(screen.getByLabelText("Name", { exact: false }), "to-pool");
    await user.click(screen.getByRole("button", { name: "Add" }));
    const submitted = onSubmit.mock.calls[0][0];
    expect(submitted.redirectHttpCode).toBeUndefined();
  });

  it("pre-fills the code from an editing row with an existing redirect_http_code", () => {
    const editing: LbL7Policy = {
      id: "l7-1",
      name: "to-external",
      action: "REDIRECT_TO_URL",
      position: 1,
      redirectUrl: "https://example.com",
      redirectHttpCode: 308,
      rules: [],
      provisioningStatus: "ACTIVE",
    };
    render(
      <L7PolicyDialog
        editing={editing}
        poolOptions={POOL_OPTIONS}
        open
        onClose={() => {}}
        onSubmit={() => {}}
      />,
    );
    const code = screen.getByLabelText(/redirect (http )?code/i) as HTMLSelectElement;
    expect(code.value).toBe("308");
  });
});

function ruleFixture(overrides: Partial<LbL7Rule> = {}): LbL7Rule {
  return {
    id: "r-1",
    type: "PATH",
    compareType: "STARTS_WITH",
    value: "/api",
    key: null,
    invert: false,
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...overrides,
  };
}

describe("L7RuleDialog — conditional fields", () => {
  it("PATH (default): no Key field, all 5 comparisons offered", () => {
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByLabelText(/header name|cookie name|dn field/i)).not.toBeInTheDocument();
    const compare = screen.getByLabelText("Comparison") as HTMLSelectElement;
    expect(compare.options).toHaveLength(5);
  });

  it("HEADER: shows the Key field labelled 'Header name', required", async () => {
    const user = userEvent.setup();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.selectOptions(screen.getByLabelText("Rule type"), "Header");
    const key = screen.getByLabelText("Header name", { exact: false });
    expect(key).toBeInTheDocument();
    expect(key).toHaveAttribute("placeholder", "X-Env");
  });

  it("COOKIE: Key field labelled 'Cookie name'", async () => {
    const user = userEvent.setup();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.selectOptions(screen.getByLabelText("Rule type"), "Cookie");
    expect(screen.getByLabelText("Cookie name", { exact: false })).toBeInTheDocument();
  });

  it("FILE_TYPE: Comparison narrows to Matches regex / Equals only", async () => {
    const user = userEvent.setup();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.selectOptions(screen.getByLabelText("Rule type"), "File type");
    const compare = screen.getByLabelText("Comparison") as HTMLSelectElement;
    expect(Array.from(compare.options).map((o) => o.text)).toEqual(["Equals", "Matches regex"]);
  });

  it("SSL_CONN_HAS_CERT: Comparison AND Value both lock — no select, no free-text input", async () => {
    const user = userEvent.setup();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.selectOptions(screen.getByLabelText("Rule type"), "Client certificate");
    expect(screen.queryByLabelText("Comparison")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Value", { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText("Equals")).toBeInTheDocument();
    expect(screen.getByText("true")).toBeInTheDocument();
  });

  it("submits type/compareType/value/key/invert for a HEADER rule", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.selectOptions(screen.getByLabelText("Rule type"), "Header");
    await user.type(screen.getByLabelText("Header name", { exact: false }), "X-Env");
    await user.type(screen.getByLabelText("Value", { exact: false }), "canary");
    await user.click(screen.getByRole("checkbox", { name: "Match when this condition is not met" }));
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith({
      type: "HEADER",
      compareType: "STARTS_WITH",
      value: "canary",
      key: "X-Env",
      invert: true,
    });
  });

  it("submits value 'true' and the locked compare_type for SSL_CONN_HAS_CERT, without a key", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.selectOptions(screen.getByLabelText("Rule type"), "Client certificate");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith({
      type: "SSL_CONN_HAS_CERT",
      compareType: "EQUAL_TO",
      value: "true",
      key: undefined,
      invert: false,
    });
  });

  it("switching from HEADER to PATH clears the now-inapplicable key before submit", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.selectOptions(screen.getByLabelText("Rule type"), "Header");
    await user.type(screen.getByLabelText("Header name", { exact: false }), "X-Env");
    await user.selectOptions(screen.getByLabelText("Rule type"), "Path");
    await user.type(screen.getByLabelText("Value", { exact: false }), "/api");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ type: "PATH", key: undefined }));
  });

  it("pre-fills every field from an editing rule", () => {
    render(
      <L7RuleDialog
        editing={ruleFixture({ type: "HEADER", compareType: "EQUAL_TO", key: "X-Env", value: "canary", invert: true })}
        open
        onClose={() => {}}
        onSubmit={() => {}}
      />,
    );
    expect((screen.getByLabelText("Rule type") as HTMLSelectElement).value).toBe("HEADER");
    expect((screen.getByLabelText("Header name", { exact: false }) as HTMLInputElement).value).toBe("X-Env");
    expect((screen.getByLabelText("Value", { exact: false }) as HTMLInputElement).value).toBe("canary");
    expect(screen.getByRole("checkbox", { name: "Match when this condition is not met" })).toBeChecked();
  });

  it("Add is disabled until Value is filled; HEADER also requires Key", async () => {
    const user = userEvent.setup();
    render(<L7RuleDialog editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Rule type"), "Header");
    await user.type(screen.getByLabelText("Value", { exact: false }), "canary");
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    await user.type(screen.getByLabelText("Header name", { exact: false }), "X-Env");
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  });
});

// The listener's amphora-only tuning set sits behind the "Advanced" disclosure (collapsed
// by default), so anything in it has to be opened before it exists in the DOM.
async function openAdvanced(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /advanced/i }));
}

/**
 * `ListenerDialog`'s "Client authentication" group is collapsible, collapsed by default
 * because a fresh listener's `clientAuthentication` starts at `"NONE"`. Its fields (the mode
 * select, the client CA and the revocation list pickers) are not in the DOM until this
 * expands it.
 */
async function openClientAuth(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^client authentication$/i }));
}

/**
 * Start an import from a certificate field.
 *
 * The entry point is the picker popover's own import row — the popover is portalled, so it
 * is outside the field's root and must be queried from `screen`.
 */
async function startImportFrom(
  user: ReturnType<typeof userEvent.setup>,
  fieldLabel: string,
) {
  // Open only if it is not already open. A multi-select picker (the SNI list)
  // stays open after a pick, so an unconditional click would toggle it shut
  // and the import row would be gone.
  const control = screen.getByLabelText(fieldLabel);
  if (control.getAttribute("aria-expanded") !== "true") await user.click(control);
  await user.click(screen.getByRole("button", { name: "Import certificate" }));
}

/** Whether the field's picker offers an import at all, asked by opening it. */
function pickerOffersImport(fieldLabel: string): boolean {
  fireEvent.click(screen.getByLabelText(fieldLabel));
  const offered = screen.queryByRole("button", { name: "Import certificate" }) != null;
  // Close again so the next picker's panel is the only one on screen.
  fireEvent.keyDown(document.body, { key: "Escape" });
  return offered;
}

describe("ListenerDialog — Allowed source CIDRs", () => {
  it("submits an empty array (not sent as a restriction) when the field is left blank", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />,
    );
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-listener");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ allowedCidrs: [] }));
  });

  it("parses a comma/whitespace-separated CIDR list into a trimmed string array", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />,
    );
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-listener");
    await openAdvanced(user);
    await user.type(
      screen.getByLabelText("Allowed source CIDRs", { exact: false }),
      "10.0.0.0/8, 192.168.1.0/24  203.0.113.5/32",
    );
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedCidrs: ["10.0.0.0/8", "192.168.1.0/24", "203.0.113.5/32"],
      }),
    );
  });

  it("pre-fills the textarea from an editing listener's current allowed_cidrs, joined with a comma", async () => {
    const user = userEvent.setup();
    const editing: LbListener = {
      id: "l-1",
      name: "web-listener",
      protocol: "HTTPS",
      port: 443,
      connectionLimit: null,
      allowedCidrs: ["10.0.0.0/8", "192.168.1.0/24"],
      timeoutClientData: null,
      timeoutTcpInspect: null,
      timeoutMemberConnect: null,
      timeoutMemberData: null,
      defaultCertificateRef: "",
      sniCertificateRefs: [],
      clientCaRef: "",
      crlRef: "",
      clientAuthentication: "NONE",
      tlsCiphers: "",
      tlsVersions: [],
      alpnProtocols: [],
      defaultPoolId: null,
      pools: [],
      l7policies: [],
      adminStateUp: true,
      operatingStatus: "ONLINE",
      provisioningStatus: "ACTIVE",
    };
    render(
      <ListenerDialog isOvn={false} editing={editing} open onClose={() => {}} onSubmit={() => {}} />,
    );
    await openAdvanced(user);
    expect(screen.getByLabelText("Allowed source CIDRs", { exact: false })).toHaveValue(
      "10.0.0.0/8, 192.168.1.0/24",
    );
  });

  it("submits an empty array when an existing restriction is cleared, so edit can remove it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const editing: LbListener = {
      id: "l-1",
      name: "web-listener",
      protocol: "HTTPS",
      port: 443,
      connectionLimit: null,
      allowedCidrs: ["10.0.0.0/8"],
      timeoutClientData: null,
      timeoutTcpInspect: null,
      timeoutMemberConnect: null,
      timeoutMemberData: null,
      defaultCertificateRef: "",
      sniCertificateRefs: [],
      clientCaRef: "",
      crlRef: "",
      clientAuthentication: "NONE",
      tlsCiphers: "",
      tlsVersions: [],
      alpnProtocols: [],
      defaultPoolId: null,
      pools: [],
      l7policies: [],
      adminStateUp: true,
      operatingStatus: "ONLINE",
      provisioningStatus: "ACTIVE",
    };
    render(
      <ListenerDialog isOvn={false} editing={editing} open onClose={() => {}} onSubmit={onSubmit} />,
    );
    await openAdvanced(user);
    const field = screen.getByLabelText("Allowed source CIDRs", { exact: false });
    await user.clear(field);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ allowedCidrs: [] }));
  });

  // OVN refuses listener tuning in two different ways, and both are reasons to
  // withhold the control rather than let the operator fill it in. `allowed_cidrs`
  // raises UnsupportedOptionError in the driver's `_check_for_allowed_cidrs`,
  // reaching the operator as "OVN provider does not support allowed_cidrs option
  // (HTTP 501)" only once the whole submit has failed. `connection_limit` and the
  // timeouts never appear in the driver at all — `listener_create` forwards
  // protocol, port, default pool and admin state, and drops the rest — so the API
  // accepts a limit that is not in force anywhere. (Upstream source:
  // ovn-octavia-provider; not observed.)
  it("offers no Advanced disclosure at all under OVN", () => {
    render(<ListenerDialog isOvn editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    // Not merely collapsed — an OVN listener's schema never carries the group,
    // so there is no disclosure to open.
    expect(screen.queryByRole("button", { name: /advanced/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Allowed source CIDRs", { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Connection limit", { exact: false })).not.toBeInTheDocument();
  });

  // The amphora set: connection limit, the four timeouts and the CIDR
  // allow-list, all inside one disclosure. insert_headers is deliberately not
  // here — it is HTTP-family and a create-screen concern.
  it("offers the whole tuning set on amphora, behind the Advanced disclosure", async () => {
    const user = userEvent.setup();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    // Collapsed by default: the dialog opens on the fields a listener needs.
    expect(screen.queryByLabelText("Allowed source CIDRs", { exact: false })).not.toBeInTheDocument();
    await openAdvanced(user);
    for (const label of [
      "Connection limit",
      "Client data timeout (ms)",
      "TCP inspect timeout (ms)",
      "Member connect timeout (ms)",
      "Member data timeout (ms)",
      "Allowed source CIDRs",
    ]) {
      expect(screen.getByLabelText(label, { exact: false })).toBeInTheDocument();
    }
    expect(screen.queryByLabelText(/insert headers/i)).not.toBeInTheDocument();
  });

  it("submits each timeout as a number, and null for one left empty", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-listener");
    await openAdvanced(user);
    await user.type(screen.getByLabelText("Client data timeout (ms)", { exact: false }), "60000");
    await user.type(screen.getByLabelText("Member connect timeout (ms)", { exact: false }), "5000");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        timeoutClientData: 60000,
        timeoutMemberConnect: 5000,
        // Untouched: "use Octavia's configured default", which is not 0 ms.
        timeoutTcpInspect: null,
        timeoutMemberData: null,
      }),
    );
  });

  // Withholding the control must not silently start sending a restriction: an
  // OVN listener still submits an empty list, which `_check_for_allowed_cidrs`
  // passes (it only raises on a non-empty one).
  it("an OVN listener still submits an empty allowedCidrs list, never a restriction", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "ovn-listener");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ allowedCidrs: [], connectionLimit: null }),
    );
  });
});

describe("ListenerDialog — TLS termination", () => {
  /* The option is labelled as the create form labels it — showing the raw
     `TERMINATED_HTTPS` enum here would make one option read as two different things
     across two surfaces. Its value is the enum, which is what the payload carries. */
  it("offers TLS termination on amphora and not on OVN", () => {
    const { rerender } = render(
      <ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />,
    );
    const option = within(screen.getByLabelText("Protocol")).getByRole("option", {
      name: "HTTPS (with TLS termination)",
    });
    expect(option).toBeInTheDocument();
    expect(option).toHaveValue("TERMINATED_HTTPS");

    rerender(<ListenerDialog isOvn editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(
      within(screen.getByLabelText("Protocol")).queryByRole("option", {
        name: "HTTPS (with TLS termination)",
      }),
    ).toBeNull();
  });

  /* A protocol choosable at creation can also be added to an existing load balancer. */
  it("offers SCTP on both providers, matching the create form", () => {
    const { rerender } = render(
      <ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />,
    );
    expect(
      within(screen.getByLabelText("Protocol")).getByRole("option", { name: "SCTP" }),
    ).toBeInTheDocument();

    rerender(<ListenerDialog isOvn editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(
      within(screen.getByLabelText("Protocol")).getByRole("option", { name: "SCTP" }),
    ).toBeInTheDocument();
  });

  it("shows the TLS group only for a terminating listener", async () => {
    const user = userEvent.setup();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByRole("group", { name: "TLS" })).toBeNull();

    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");
    expect(screen.getByRole("group", { name: "TLS" })).toBeInTheDocument();
  });

  it("blocks submit until a certificate is chosen", async () => {
    const user = userEvent.setup();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web");
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("never says the word container", () => {
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(document.body.textContent).not.toMatch(/container/i);
  });

  it("enables submit and includes the TLS payload once a certificate is chosen", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web");
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");

    fireEvent.click(screen.getByLabelText(/^Certificate\b/));
    fireEvent.click(screen.getByRole("option", { name: /^web-bundle/ }));

    const submit = screen.getByRole("button", { name: "Add" });
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: "TERMINATED_HTTPS",
        tls: expect.objectContaining({
          defaultCertificateRef: CERT_OPTION().secretRef,
          tlsVersions: ["TLSv1.2", "TLSv1.3"],
        }),
      }),
    );
  });

  it("submits tls: null for a non-terminating listener", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ tls: null }));
  });

  // The SNI field uses `CertificatePicker`'s `multiple` mode — one list the picker itself
  // owns, not a `RepeatRows` of one-certificate-each rows. Importing from the SNI field
  // always appends, same as picking one from its popover would.
  it("appends an imported SNI certificate to the ordered SNI list", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web");
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");

    // Pick the one mocked SNI certificate first, so the import's append lands
    // as the second entry — proving order, not just presence.
    fireEvent.click(screen.getByLabelText("SNI certificates"));
    fireEvent.click(screen.getByRole("option", { name: /^web-bundle/ }));

    await startImportFrom(user, "SNI certificates");
    // The mocked ImportCertificateDialog stands in for a real, separately-
    // portalled Radix dialog; unlike the genuine one, this stand-in is not
    // portalled, so the still-open ListenerDialog (itself a Radix Dialog)
    // marks it `aria-hidden` / `pointer-events: none`, same as it would any
    // other non-portalled sibling. A real stacked dialog is reachable through
    // its own un-hidden portal; `fireEvent` (unlike `userEvent`, which
    // enforces pointer-events) reaches this stand-in the same way.
    fireEvent.click(screen.getByRole("button", { name: "Simulate import", hidden: true }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tls: expect.objectContaining({
          sniCertificateRefs: [CERT_OPTION().secretRef, IMPORTED_REF],
        }),
      }),
    );
  });

  // Three more picker fields share the same hazard as the SNI rows above: a
  // copy-paste swap between two adjacent `else if` branches would go
  // undetected on values that feed mTLS trust decisions. Each is proven to
  // land in its own key — matches PoolDialog's equivalent three tests.
  it("routes an imported default certificate into defaultCertificateRef, not clientCaRef or crlRef", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web");
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");

    await user.click(screen.getByLabelText(/^Certificate\b/));
    await user.click(screen.getByRole("button", { name: "Import certificate" }));
    fireEvent.click(screen.getByRole("button", { name: "Simulate import", hidden: true }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tls: expect.objectContaining({
          defaultCertificateRef: IMPORTED_REF,
          clientCaRef: "",
          crlRef: "",
        }),
      }),
    );
  });

  it("routes an imported client CA into clientCaRef, not defaultCertificateRef or crlRef", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web");
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");
    // A certificate is required to submit at all; pick the default directly
    // so this test is about where the CA import lands, not that prerequisite.
    fireEvent.click(screen.getByLabelText(/^Certificate\b/));
    fireEvent.click(screen.getByRole("option", { name: /^web-bundle/ }));

    await openClientAuth(user);
    await startImportFrom(user, "Client certificate authority");
    fireEvent.click(screen.getByRole("button", { name: "Simulate import", hidden: true }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tls: expect.objectContaining({
          defaultCertificateRef: CERT_OPTION().secretRef,
          clientCaRef: IMPORTED_REF,
          crlRef: "",
        }),
      }),
    );
  });

  // The import dialog's `"ca"` mode identifies a certificate or a revocation list by
  // parsing, so this field offers import and carries no hint routing the operator to the
  // Key Manager instead.
  it("offers import on the revocation list, with no hint sending the operator elsewhere", async () => {
    const user = userEvent.setup();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");
    await openClientAuth(user);

    expect(pickerOffersImport("Revocation list")).toBe(true);
    expect(pickerOffersImport("Client certificate authority")).toBe(true);

    expect(screen.queryByText("Add one under Secrets.")).not.toBeInTheDocument();
  });

  // TLSv1.2/1.3 are the only versions a new listener can choose. The three
  // obsolete ones are absent from the form entirely, and so is any opt-in that
  // would reveal them.
  it("offers no obsolete TLS version, and no control to reveal one, on a new listener", async () => {
    const user = userEvent.setup();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");

    expect(screen.getByRole("checkbox", { name: "TLSv1.2" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "TLSv1.3" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "SSLv3" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "TLSv1" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "TLSv1.1" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show obsolete versions/i })).not.toBeInTheDocument();
  });

  // Editing a listener whose protocol is immutable (Octavia has no way to
  // change it), so Protocol/Port stay disabled while the TLS group loads the
  // listener's current values — including an obsolete version already in
  // effect, which is shown so it can be cleared even though it can no longer
  // be chosen.
  it("edit: disables Protocol/Port and loads existing TLS values, showing an obsolete version already in effect", () => {
    const editing: LbListener = {
      id: "l-tls",
      name: "secure-listener",
      protocol: "TERMINATED_HTTPS",
      port: 443,
      connectionLimit: null,
      allowedCidrs: [],
      timeoutClientData: null,
      timeoutTcpInspect: null,
      timeoutMemberConnect: null,
      timeoutMemberData: null,
      defaultCertificateRef: "https://key-manager/v1/secrets/existing",
      sniCertificateRefs: [],
      clientCaRef: "",
      crlRef: "",
      clientAuthentication: "NONE",
      tlsCiphers: "",
      tlsVersions: ["TLSv1", "TLSv1.2"],
      alpnProtocols: [],
      defaultPoolId: null,
      pools: [],
      l7policies: [],
      adminStateUp: true,
      operatingStatus: "ONLINE",
      provisioningStatus: "ACTIVE",
    };
    render(<ListenerDialog isOvn={false} editing={editing} open onClose={() => {}} onSubmit={() => {}} />);

    // A terminating listener being edited draws Protocol as a `locked` field — the value
    // that will be sent, on the muted surface, never a disabled `<select>` (no toggle
    // exists, because one would promise what the service refuses).
    expect(document.getElementById("cf-lsn-proto")).toBeNull();
    expect(screen.getByText("HTTPS with TLS termination")).toBeInTheDocument();
    expect(
      screen.getByText(
        "A listener keeps the protocol it was created with. To stop terminating TLS, delete this listener and create another.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Port")).toBeDisabled();
    expect(screen.getByRole("group", { name: "TLS" })).toBeInTheDocument();
    // The obsolete version in effect is drawn — hiding an active value the
    // operator cannot then clear would be worse than showing a bad one.
    expect(screen.getByRole("checkbox", { name: "TLSv1" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "TLSv1.2" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "TLSv1.3" })).not.toBeChecked();
    // SSLv3 and TLSv1.1 are NOT in effect here, so they are not offered.
    expect(screen.queryByRole("checkbox", { name: "SSLv3" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "TLSv1.1" })).not.toBeInTheDocument();

    // Footer note: editing a terminating listener's TLS group must say the replaced
    // certificate stays put — nothing else in the dialog carries that fact.
    expect(
      screen.getByText("Replacing or removing a certificate here doesn’t delete it. It stays under Secrets."),
    ).toBeInTheDocument();
  });

  it("shows no certificate-replacement footer note on a brand-new listener, which has nothing yet to imply is gone", () => {
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByText(/stays under Secrets/)).toBeNull();
  });
});

describe("PoolDialog — App-cookie session persistence", () => {
  it("hides the cookie-name field unless persistence is APP_COOKIE", () => {
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByLabelText(/app cookie name/i)).not.toBeInTheDocument();
  });

  // Session persistence rides the same `fieldVisibility` contract as the
  // listener's tuning and the member's Weight/Backup, so its OVN behaviour is
  // held here rather than left to the gate expression.
  it("offers no Session persistence under OVN", () => {
    render(<PoolDialog isOvn editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByLabelText("Session persistence", { exact: false })).not.toBeInTheDocument();
  });

  it("requires a cookie name before Add pool is enabled when APP_COOKIE is selected", async () => {
    const user = userEvent.setup();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.selectOptions(screen.getByLabelText("Session persistence"), "APP_COOKIE");
    const submit = screen.getByRole("button", { name: "Add" });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText(/app cookie name/i), "SESSIONID");
    expect(submit).toBeEnabled();
  });

  it("submits type + cookie_name-bearing sessionPersistence for APP_COOKIE", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.selectOptions(screen.getByLabelText("Session persistence"), "APP_COOKIE");
    await user.type(screen.getByLabelText(/app cookie name/i), "SESSIONID");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ sessionPersistence: "APP_COOKIE", cookieName: "SESSIONID" }),
    );
  });

  it("does not require or submit a cookie name for HTTP_COOKIE persistence", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.selectOptions(screen.getByLabelText("Session persistence"), "HTTP_COOKIE");
    expect(screen.queryByLabelText(/app cookie name/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ sessionPersistence: "HTTP_COOKIE", cookieName: "" }),
    );
  });

  it("pre-fills the cookie name from an editing pool's current session_persistence.cookie_name", () => {
    const editing: LbPool = {
      id: "p-1",
      name: "web-pool",
      protocol: "HTTP",
      algorithm: "ROUND_ROBIN",
      sessionPersistence: "APP_COOKIE",
      sessionPersistenceCookieName: "SESSIONID",
      members: [],
      healthMonitor: null,
      tlsEnabled: false,
      tlsCertificateRef: "",
      caRef: "",
      crlRef: "",
      tlsCiphers: "",
      tlsVersions: [],
      alpnProtocols: [],
      adminStateUp: true,
      operatingStatus: "ONLINE",
      provisioningStatus: "ACTIVE",
    };
    render(<PoolDialog isOvn={false} editing={editing} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByLabelText(/app cookie name/i)).toHaveValue("SESSIONID");
  });
});

function poolFixture(over: Partial<LbPool> = {}): LbPool {
  return {
    id: "p-tls",
    name: "secure-pool",
    protocol: "HTTP",
    algorithm: "ROUND_ROBIN",
    sessionPersistence: null,
    sessionPersistenceCookieName: null,
    members: [],
    healthMonitor: null,
    tlsEnabled: false,
    tlsCertificateRef: "",
    caRef: "",
    crlRef: "",
    tlsCiphers: "",
    tlsVersions: [],
    alpnProtocols: [],
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...over,
  };
}

describe("PoolDialog — backend re-encryption", () => {
  it("hides the re-encryption fields until the switch is on", async () => {
    const user = userEvent.setup();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByLabelText("Client certificate")).toBeNull();
    await user.click(screen.getByLabelText("Encrypt traffic to members"));
    expect(screen.getByLabelText("Client certificate")).toBeInTheDocument();
  });

  it("never offers re-encryption on OVN", () => {
    render(<PoolDialog isOvn editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByLabelText("Encrypt traffic to members")).toBeNull();
  });

  it("the whole group is absent on OVN, not merely emptied", () => {
    render(<PoolDialog isOvn editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByText("Encryption to members")).toBeNull();
  });

  it("every field below the switch stays hidden while it is off", () => {
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByLabelText("Client certificate")).toBeNull();
    expect(screen.queryByLabelText("Member certificate authority")).toBeNull();
    expect(screen.queryByLabelText("Revocation list")).toBeNull();
    expect(screen.queryByRole("group", { name: "TLS versions" })).toBeNull();
    expect(screen.queryByRole("group", { name: "ALPN protocols" })).toBeNull();
    expect(screen.queryByLabelText("Cipher list")).toBeNull();
  });

  it("edit: loads an existing re-encrypting pool's values", () => {
    const editing = poolFixture({
      tlsEnabled: true,
      tlsCertificateRef: "https://key-manager/v1/secrets/pool-cert",
      caRef: "https://key-manager/v1/secrets/pool-ca",
      crlRef: "https://key-manager/v1/secrets/pool-crl",
      tlsCiphers: "ECDHE-RSA-AES128-GCM-SHA256",
      tlsVersions: ["TLSv1.2"],
      alpnProtocols: ["h2"],
    });
    render(<PoolDialog isOvn={false} editing={editing} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByLabelText("Encrypt traffic to members")).toBeChecked();
    expect(screen.getByLabelText("Cipher list")).toHaveValue("ECDHE-RSA-AES128-GCM-SHA256");
    expect(screen.getByRole("checkbox", { name: "TLSv1.2" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "TLSv1.3" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "h2" })).toBeChecked();
  });

  it("shows an obsolete version a pool already carries, and offers none it does not", () => {
    const editing = poolFixture({ tlsEnabled: true, tlsVersions: ["TLSv1", "TLSv1.2"] });
    render(<PoolDialog isOvn={false} editing={editing} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByRole("checkbox", { name: "TLSv1" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "SSLv3" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show obsolete versions/i })).not.toBeInTheDocument();
  });

  it("accepts tlsEnabled: true with no certificate and no CA — Octavia requires neither", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.click(screen.getByLabelText("Encrypt traffic to members"));
    const submit = screen.getByRole("button", { name: "Add" });
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tls: expect.objectContaining({ enabled: true, certificateRef: "", caRef: "" }),
      }),
    );
  });

  it("refuses a revocation list with no certificate authority", async () => {
    const user = userEvent.setup();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.click(screen.getByLabelText("Encrypt traffic to members"));

    fireEvent.click(screen.getByLabelText("Revocation list"));
    fireEvent.click(screen.getByRole("option", { name: /^ca-bundle/ }));

    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("submits tls: null for OVN, where re-encryption is never offered", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ tls: null }));
  });

  it("submits tls.enabled: false (not null) when re-encryption stays off on amphora — so an edit clears any prior config", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ tls: expect.objectContaining({ enabled: false }) }),
    );
  });

  it("never says the word container", () => {
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(document.body.textContent).not.toMatch(/container/i);
  });

  // Three picker fields share the same hazard as the listener's SNI rows: a
  // copy-paste swap between two ref fields would go undetected on values
  // that feed mTLS trust decisions. Each is proven to land in its own key.
  it("routes an imported client certificate into certificateRef, not caRef or crlRef", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.click(screen.getByLabelText("Encrypt traffic to members"));

    await startImportFrom(user, "Client certificate");
    fireEvent.click(screen.getByRole("button", { name: "Simulate import", hidden: true }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tls: expect.objectContaining({ certificateRef: IMPORTED_REF, caRef: "", crlRef: "" }),
      }),
    );
  });

  it("routes an imported member CA into caRef, not certificateRef or crlRef", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.click(screen.getByLabelText("Encrypt traffic to members"));

    await startImportFrom(user, "Member certificate authority");
    fireEvent.click(screen.getByRole("button", { name: "Simulate import", hidden: true }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tls: expect.objectContaining({ certificateRef: "", caRef: IMPORTED_REF, crlRef: "" }),
      }),
    );
  });

  it("offers import on the revocation list, with no hint sending the operator elsewhere", async () => {
    const user = userEvent.setup();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={vi.fn()} />);
    await user.click(screen.getByLabelText("Encrypt traffic to members"));

    expect(pickerOffersImport("Revocation list")).toBe(true);
    expect(pickerOffersImport("Member certificate authority")).toBe(true);

    expect(screen.queryByText("Add one under Secrets.")).not.toBeInTheDocument();
  });
});

/**
 * The binding between these two dialogs and `lb-tls-rules.ts`.
 *
 * Every other TLS test in this file is a shape assertion — "submit stays
 * disabled until a certificate is chosen". Shape assertions do not bind: if
 * both dialogs deleted their `listenerTlsErrors`/`poolTlsErrors` calls and
 * hand-rolled `if (!certRef) disable`, every one of them would still pass,
 * and the shared module would silently stop being what defines a valid TLS
 * listener on the two surfaces most likely to drift. The create wizard is
 * bound the same way (`LoadBalancersCreateClient.test.tsx` asserts the exact
 * strings).
 *
 * So each `TlsFieldKey` is asserted here by the verbatim string `lb-tls-rules.ts`
 * produces, and by that string being rendered. Change a message in the module
 * without changing it here and these fail; hand-roll a check in place of the
 * module call and they fail too.
 */
describe("ListenerDialog / PoolDialog are bound to lb-tls-rules", () => {
  async function openTerminatingListener() {
    const user = userEvent.setup();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={vi.fn()} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web");
    await user.selectOptions(screen.getByLabelText("Protocol"), "TERMINATED_HTTPS");
    return user;
  }

  /** Picks the one mocked `"ca"` option in the named picker. */
  function pickCa(label: string) {
    fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(screen.getByRole("option", { name: /^ca-bundle/ }));
  }

  it("renders the certificate rule's own message", async () => {
    await openTerminatingListener();
    expect(screen.getByText("Select a certificate, or add one under SNI")).toBeInTheDocument();
  });

  it("renders the client-CA rule's own message", async () => {
    const user = await openTerminatingListener();
    await openClientAuth(user);
    await user.selectOptions(screen.getByLabelText("Client authentication"), "MANDATORY");
    expect(
      screen.getByText("Client authentication needs a certificate authority"),
    ).toBeInTheDocument();
  });

  it("renders the revocation-list rule's own message", async () => {
    const user = await openTerminatingListener();
    await openClientAuth(user);
    pickCa("Revocation list");
    expect(screen.getByText("A revocation list needs a certificate authority")).toBeInTheDocument();
  });

  it("renders the TLS-version rule's own message", async () => {
    const user = await openTerminatingListener();
    const versions = screen.getByRole("group", { name: "TLS versions" });
    await user.click(within(versions).getByRole("checkbox", { name: "TLSv1.2" }));
    await user.click(within(versions).getByRole("checkbox", { name: "TLSv1.3" }));
    expect(screen.getByText("Select at least one TLS version")).toBeInTheDocument();
  });

  it("renders the ALPN rule's own message", async () => {
    const user = await openTerminatingListener();
    const alpn = screen.getByRole("group", { name: "ALPN protocols" });
    for (const name of ["h2", "http/1.1", "http/1.0"]) {
      await user.click(within(alpn).getByRole("checkbox", { name }));
    }
    expect(screen.getByText("Select at least one ALPN protocol")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("renders the cipher-length rule's own message", async () => {
    await openTerminatingListener();
    fireEvent.change(screen.getByLabelText("Cipher list"), { target: { value: "A".repeat(2049) } });
    expect(screen.getByText("Cipher list must be 2048 characters or fewer")).toBeInTheDocument();
  });

  it("states the cipher list's shape and length in its hint", async () => {
    await openTerminatingListener();
    expect(screen.getByLabelText("Cipher list")).toHaveAccessibleDescription(
      "Colon-separated cipher names, 2048 characters or fewer. Blank uses the deployment’s default suite.",
    );
  });

  async function openReEncryptingPool() {
    const user = userEvent.setup();
    render(<PoolDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={vi.fn()} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-pool");
    await user.click(screen.getByLabelText("Encrypt traffic to members"));
    return user;
  }

  it("pool: renders the revocation-list rule's own message", async () => {
    await openReEncryptingPool();
    pickCa("Revocation list");
    expect(screen.getByText("A revocation list needs a certificate authority")).toBeInTheDocument();
  });

  it("pool: renders the TLS-version rule's own message", async () => {
    const user = await openReEncryptingPool();
    const versions = screen.getByRole("group", { name: "TLS versions" });
    await user.click(within(versions).getByRole("checkbox", { name: "TLSv1.2" }));
    await user.click(within(versions).getByRole("checkbox", { name: "TLSv1.3" }));
    expect(screen.getByText("Select at least one TLS version")).toBeInTheDocument();
  });

  it("pool: renders the ALPN rule's own message", async () => {
    const user = await openReEncryptingPool();
    const alpn = screen.getByRole("group", { name: "ALPN protocols" });
    for (const name of ["h2", "http/1.1", "http/1.0"]) {
      await user.click(within(alpn).getByRole("checkbox", { name }));
    }
    expect(screen.getByText("Select at least one ALPN protocol")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("pool: states the cipher list's shape and length in its hint", async () => {
    await openReEncryptingPool();
    expect(screen.getByLabelText("Cipher list")).toHaveAccessibleDescription(
      "Colon-separated cipher names, 2048 characters or fewer. Blank uses the deployment’s default suite.",
    );
  });

  it("pool: renders the cipher-length rule's own message", async () => {
    await openReEncryptingPool();
    fireEvent.change(screen.getByLabelText("Cipher list"), { target: { value: "A".repeat(2049) } });
    expect(screen.getByText("Cipher list must be 2048 characters or fewer")).toBeInTheDocument();
  });
});

describe("Admin state — Listener/Pool/Member edit dialogs", () => {
  const editingListener: LbListener = {
    id: "l-1",
    name: "web-listener",
    protocol: "HTTPS",
    port: 443,
    connectionLimit: null,
    allowedCidrs: [],
    timeoutClientData: null,
    timeoutTcpInspect: null,
    timeoutMemberConnect: null,
    timeoutMemberData: null,
    defaultCertificateRef: "",
    sniCertificateRefs: [],
    clientCaRef: "",
    crlRef: "",
    clientAuthentication: "NONE",
    tlsCiphers: "",
    tlsVersions: [],
    alpnProtocols: [],
    defaultPoolId: null,
    pools: [],
    l7policies: [],
    adminStateUp: false,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
  };
  const editingPool: LbPool = {
    id: "p-1",
    name: "web-pool",
    protocol: "HTTP",
    algorithm: "ROUND_ROBIN",
    sessionPersistence: null,
    sessionPersistenceCookieName: null,
    members: [],
    healthMonitor: null,
    tlsEnabled: false,
    tlsCertificateRef: "",
    caRef: "",
    crlRef: "",
    tlsCiphers: "",
    tlsVersions: [],
    alpnProtocols: [],
    adminStateUp: false,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
  };
  const editingMember: LbMember = {
    id: "m-1",
    name: "web-1",
    address: "10.0.0.5",
    port: 80,
    weight: 1,
    backup: false,
    adminStateUp: false,
    instanceId: null,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
  };

  it("hides the Admin state control on Add (no editing row)", () => {
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByLabelText("Admin state")).not.toBeInTheDocument();
  });

  it("Listener: pre-fills from editing.adminStateUp and submits the toggled value", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ListenerDialog isOvn={false} editing={editingListener} open onClose={() => {}} onSubmit={onSubmit} />);
    const toggle = screen.getByLabelText("Admin state");
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ adminStateUp: true }));
  });

  it("Pool: pre-fills from editing.adminStateUp and submits the toggled value", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<PoolDialog isOvn={false} editing={editingPool} open onClose={() => {}} onSubmit={onSubmit} />);
    const toggle = screen.getByLabelText("Admin state");
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ adminStateUp: true }));
  });

  it("Member: pre-fills from editing.adminStateUp and submits the toggled value", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <MemberDialog
        isOvn={false}
        vipAddress="10.0.0.10"
        subnetIdsByAddress={{}}
        subnetOptions={[]}
        editing={editingMember}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    const toggle = screen.getByLabelText("Admin state");
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ adminStateUp: true }));
  });
});

/**
 * The OVN provider answers 501 without a `subnet_id`, so the member create must carry the
 * address's own `subnet_id`, and a member whose IP family differs from the VIP's must never
 * reach the API at all. Derivation logic itself is unit-tested in
 * `_lib/lb-member-subnet.test.ts`; these pin the dialog's use of it.
 */
const SUBNETS_BY_ADDRESS = {
  "10.0.0.5": ["sub-a"],
  "192.168.9.7": ["sub-far"],
  "10.0.0.6": ["sub-a", "sub-b"],
};

const SUBNET_OPTIONS = [
  { id: "sub-a", label: "subnet-a · 10.0.0.0/24" },
  { id: "sub-b", label: "subnet-b · 10.0.0.0/24" },
  { id: "sub-far", label: "subnet-far · 192.168.9.0/24" },
];

function renderAddMember(onSubmit: (v: MemberValues) => void, vipAddress = "10.0.0.10", isOvn = false) {
  render(
    <MemberDialog
      isOvn={isOvn}
      vipAddress={vipAddress}
      subnetIdsByAddress={SUBNETS_BY_ADDRESS}
      subnetOptions={SUBNET_OPTIONS}
      editing={null}
      open
      onClose={() => {}}
      onSubmit={onSubmit}
    />,
  );
}

async function fillMember(user: ReturnType<typeof userEvent.setup>, address: string) {
  await user.type(screen.getByLabelText("Name", { exact: false }), "web-1");
  await user.type(screen.getByLabelText("IP address", { exact: false }), address);
}

describe("MemberDialog — OVN subnet derivation + IP-family gate", () => {
  it("sends the derived subnetId for an address outside the VIP subnet, and stays hidden (unique match)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "192.168.9.7");
    expect(screen.queryByLabelText("Subnet", { exact: false })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ subnetId: "sub-far" }));
  });

  it("sends it for a same-subnet member too — the driver never has to guess", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "10.0.0.5");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ subnetId: "sub-a" }));
  });

  it("blocks a mismatched IP family before any submit and says which family to use", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "2001:db8::5");
    expect(
      screen.getByText("Enter an IPv4 address. This load balancer\u2019s VIP is IPv4."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("allows a matching family on a v6 VIP — the fallback picker is IPv4-shaped only, so it never reveals for it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit, "2001:db8::10");
    await fillMember(user, "2001:db8::5");
    expect(screen.queryByLabelText("Subnet", { exact: false })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  });
});

/**
 * The Add Member Subnet fallback. Pure state-selection logic is
 * unit-tested in `_lib/lb-member-subnet.test.ts`; these pin the dialog's own
 * wiring: reveal/hide, hint vs error, touched, submit-blocking, and re-derive
 * on typing.
 */
describe("MemberDialog — the Subnet fallback picker", () => {
  it("reveals required and blocks submit when no port carries the address, with a fact-only hint", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "172.16.4.4");
    expect(
      screen.getByText(
        "No port in this project uses 172.16.4.4, so its subnet can’t be determined.",
      ),
    ).toBeInTheDocument();
    const addBtn = screen.getByRole("button", { name: "Add" });
    expect(addBtn).toBeDisabled();
    // untouched — no error yet (an unanswered required field isn't yet a mistake)
    expect(screen.queryByText("Choose the subnet this member is on.")).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("clears the block once a subnet is chosen, and submits it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "172.16.4.4");
    await user.selectOptions(screen.getByLabelText("Subnet", { exact: false }), "sub-a");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ subnetId: "sub-a" }));
  });

  it("shows the error (not the hint) once touched and left empty, then re-shows it after clearing back", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "172.16.4.4");
    await user.selectOptions(screen.getByLabelText("Subnet", { exact: false }), "sub-a");
    await user.selectOptions(screen.getByLabelText("Subnet", { exact: false }), "");
    expect(screen.getByText("Choose the subnet this member is on.")).toBeInTheDocument();
    // error replaces the hint — never both at once
    expect(
      screen.queryByText(
        "No port in this project uses 172.16.4.4, so its subnet can’t be determined.",
      ),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("prefills the best candidate when the address is ambiguous across subnets, and submits it unchanged", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "10.0.0.6");
    expect(
      screen.getByText(
        "10.0.0.6 belongs to more than one subnet in this project. Select the subnet for this member.",
      ),
    ).toBeInTheDocument();
    expect((screen.getByLabelText("Subnet", { exact: false }) as HTMLSelectElement).value).toBe("sub-a");
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ subnetId: "sub-a" }));
  });

  it("re-derives on a new address, resetting any prior selection and touched state", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    const addr = screen.getByLabelText("IP address", { exact: false });
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-1");
    await user.type(addr, "172.16.4.4");
    await user.selectOptions(screen.getByLabelText("Subnet", { exact: false }), "sub-a");
    await user.clear(addr);
    await user.type(addr, "10.0.0.6");
    // ambiguous prefill for the new address, not the stale "sub-a" choice carried over
    expect((screen.getByLabelText("Subnet", { exact: false }) as HTMLSelectElement).value).toBe("sub-a");
    expect(
      screen.getByText(
        "10.0.0.6 belongs to more than one subnet in this project. Select the subnet for this member.",
      ),
    ).toBeInTheDocument();
  });

  it("labels options name · CIDR", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "172.16.4.4");
    expect(screen.getByText("subnet-a · 10.0.0.0/24")).toBeInTheDocument();
    expect(screen.getByText("subnet-far · 192.168.9.0/24")).toBeInTheDocument();
  });

  it("never reveals on Edit — subnet_id is immutable after creation", () => {
    const onSubmit = vi.fn();
    render(
      <MemberDialog
        isOvn={false}
        vipAddress="10.0.0.10"
        subnetIdsByAddress={SUBNETS_BY_ADDRESS}
        subnetOptions={SUBNET_OPTIONS}
        editing={{
          id: "m-1",
          name: "web-1",
          address: "172.16.4.4",
          port: 80,
          weight: 1,
          backup: false,
          adminStateUp: true,
          instanceId: null,
          operatingStatus: "ONLINE",
          provisioningStatus: "ACTIVE",
        }}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.queryByLabelText("Subnet", { exact: false })).not.toBeInTheDocument();
  });
});

describe("MemberDialog — the Backup member check field", () => {
  it("renders the explanatory sentence as the checkbox's own label, and submits it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderAddMember(onSubmit);
    await fillMember(user, "192.168.9.7");
    const backup = screen.getByRole("checkbox", {
      name: "Backup member — only receives traffic when all primary members are down",
    });
    expect(backup).not.toBeChecked();
    await user.click(backup);
    expect(backup).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ backup: true }));
  });

  // The OVN provider has nowhere to record a standby rank: a pool becomes one
  // flat backend list picked by a 5-tuple hash, so `backup` is accepted by the
  // Octavia API and then ignored by the driver (upstream source; not observed). The
  // label states a guarantee, so offering it under OVN is worse than offering a dead
  // toggle.
  it("offers no Backup check under OVN — the flag is inert there", () => {
    renderAddMember(vi.fn(), "10.0.0.10", true);
    expect(
      screen.queryByRole("checkbox", {
        name: "Backup member — only receives traffic when all primary members are down",
      }),
    ).not.toBeInTheDocument();
  });

  // Weight and Backup ride the same `fieldVisibility` gate, so this holds the
  // pair together: if one is ever re-added to OVN without the other, the shared
  // rule has been bypassed rather than changed.
  it("offers no Weight field under OVN either — both ride one shared gate", () => {
    renderAddMember(vi.fn(), "10.0.0.10", true);
    expect(screen.queryByLabelText("Weight", { exact: false })).not.toBeInTheDocument();
  });

  it("still offers both on amphora", () => {
    renderAddMember(vi.fn());
    expect(
      screen.getByRole("checkbox", {
        name: "Backup member — only receives traffic when all primary members are down",
      }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Weight", { exact: false })).toBeInTheDocument();
  });
});
