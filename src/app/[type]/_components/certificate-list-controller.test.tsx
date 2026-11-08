/**
 * certificate-list-controller.test.tsx — the delete confirm's copy and gate.
 *
 * Delete can't be pre-flighted (Barbican registers no consumer record), so the
 * confirm must say plainly that no check was possible — not imply one passed — and
 * the gate is the whole mitigation.
 * This locks both facts so a future edit can't soften the wording or drop the
 * gate without a test noticing.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { buildCertificateListController } from "./certificate-list-controller";
import { DELETE_CONSEQUENCE, DELETE_PENDING_CONSEQUENCE } from "@/hooks/use-certificate-actions";
import type { HealthyCertificateRow, PendingCertificateRow } from "@/hooks/use-certificate-list";

const ROW: HealthyCertificateRow = {
  kind: "certificate",
  id: "id-1",
  secretRef: "https://barbican/v1/secrets/id-1",
  secretName: "shop-prod",
  added: "2026-06-14T09:20:00",
  role: "server",
  chainCount: 0,
  facts: {
    commonName: "shop.example.com",
    subjectAltNames: [],
    issuer: "Example CA",
    notBefore: new Date("2026-01-01T00:00:00Z"),
    notAfter: new Date("2027-01-01T00:00:00Z"),
    serial: "AA",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "AA:BB:CC",
  },
};

describe("DELETE_CONSEQUENCE — states that nothing could be checked", () => {
  it("says plainly that nothing could be checked, rather than implying a check passed", () => {
    expect(DELETE_CONSEQUENCE).toContain(
      "Nothing records which load balancers use a certificate, so this can’t be checked for you.",
    );
  });
  it("ends with the exact irreversibility string docs/UI-CONVENTIONS.md requires", () => {
    expect(DELETE_CONSEQUENCE.trim().endsWith("This action cannot be undone.")).toBe(true);
  });
});

describe("certificate-list-controller — delete confirm", () => {
  it("renders gated (type-to-confirm) and carries the unconditional consequence", () => {
    const controller = buildCertificateListController({
      byId: { [ROW.id]: ROW },
      del: [{ id: ROW.id, name: "shop.example.com" }],
      setDel: vi.fn(),
      onView: vi.fn(),
      removeCertificates: vi.fn().mockResolvedValue(undefined),
      onCompleteSigning: vi.fn(),
    });
    render(<>{controller.renderDialogs?.()}</>);
    expect(screen.getByText(DELETE_CONSEQUENCE)).toBeInTheDocument();
    // The gate: typing the target's name is required before confirm unlocks.
    expect(screen.getByLabelText(/type/i, { selector: "input" })).toBeInTheDocument();
  });
});

const PENDING_ROW: PendingCertificateRow = {
  kind: "pending",
  id: "container-1",
  secretRef: "https://barbican/v1/containers/container-1",
  secretName: "shop-prod-2027",
  added: "2026-08-27T00:00:00",
  commonName: "shop.example.com",
  subjectAltNames: [],
  csrPem: "-----BEGIN CERTIFICATE REQUEST-----",
};

describe("certificate-list-controller — pending row's \"Complete signing\" action", () => {
  it("is enabled and opens the CSR flow for that row, rather than a disabled placeholder", async () => {
    const onCompleteSigning = vi.fn();
    const controller = buildCertificateListController({
      byId: { [PENDING_ROW.id]: PENDING_ROW },
      del: null,
      setDel: vi.fn(),
      onView: vi.fn(),
      removeCertificates: vi.fn().mockResolvedValue(undefined),
      onCompleteSigning,
    });

    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<>{controller.renderRowActions?.(PENDING_ROW)}</>);

    await user.click(screen.getByRole("button"));
    const item = await screen.findByText("Complete signing");
    expect(item.closest('[aria-disabled="true"]')).toBeNull();
    await user.click(item);
    expect(onCompleteSigning).toHaveBeenCalledWith(PENDING_ROW);
  });
});

/**
 * A pending row's id is a CONTAINER uuid, which must not be handed to the
 * secrets collection: the list hides the request's two member secrets, so a
 * stored private key could not be removed at all. The controller is where the
 * row's kind is read; without it the hook cannot tell the two collections apart.
 */
describe("certificate-list-controller — a pending delete is tagged as one", () => {
  function confirmDelete(row: HealthyCertificateRow | PendingCertificateRow) {
    const removeCertificates = vi.fn().mockResolvedValue(undefined);
    const controller = buildCertificateListController({
      byId: { [row.id]: row },
      del: [{ id: row.id, name: row.secretName }],
      setDel: vi.fn(),
      onView: vi.fn(),
      removeCertificates,
      onCompleteSigning: vi.fn(),
    });
    return { controller, removeCertificates };
  }

  it("sends kind: \"pending\" for a pending row, so the container call is made", async () => {
    const { controller, removeCertificates } = confirmDelete(PENDING_ROW);
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<>{controller.renderDialogs?.()}</>);

    await user.type(screen.getByLabelText(/type/i, { selector: "input" }), PENDING_ROW.secretName);
    await user.click(screen.getByRole("button", { name: /^delete/i }));

    expect(removeCertificates).toHaveBeenCalledWith([
      { id: "container-1", label: PENDING_ROW.secretName, kind: "pending" },
    ]);
  });

  it("sends kind: \"certificate\" for an ordinary row", async () => {
    const { controller, removeCertificates } = confirmDelete(ROW);
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<>{controller.renderDialogs?.()}</>);

    await user.type(screen.getByLabelText(/type/i, { selector: "input" }), ROW.secretName);
    await user.click(screen.getByRole("button", { name: /^delete/i }));

    expect(removeCertificates).toHaveBeenCalledWith([
      { id: "id-1", label: ROW.secretName, kind: "certificate" },
    ]);
  });

  it("warns about the private key, not about a listener that cannot exist", () => {
    // A pending request cannot terminate TLS, so `DELETE_CONSEQUENCE`'s "keeps
    // serving until it next reloads its configuration" warns about an
    // impossible risk while staying silent about the real one.
    const { controller } = confirmDelete(PENDING_ROW);
    render(<>{controller.renderDialogs?.()}</>);

    expect(screen.getByText(DELETE_PENDING_CONSEQUENCE)).toBeInTheDocument();
    expect(screen.queryByText(DELETE_CONSEQUENCE)).toBeNull();
    expect(DELETE_PENDING_CONSEQUENCE).toContain("private key");
    expect(DELETE_PENDING_CONSEQUENCE.trim().endsWith("This action cannot be undone.")).toBe(true);
    // The record literally is a Barbican container; the operator's word for it
    // is never that (`docs/UI-CONVENTIONS.md`).
    expect(DELETE_PENDING_CONSEQUENCE.toLowerCase()).not.toContain("container");
  });
});
