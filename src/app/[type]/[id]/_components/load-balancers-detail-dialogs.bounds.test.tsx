/**
 * load-balancers-detail-dialogs.bounds.test.tsx — the dialogs refuse what
 * Octavia refuses, and nothing more.
 *
 * Every rejected value below is one Octavia answers with a 400. A dialog that checked
 * only the lower end would catch `0` and negatives while anything above the ceiling
 * sailed through, and a rejected submit would cost the operator the whole form to a
 * typo.
 *
 * The accepted cases matter just as much: a client rule stricter than the
 * backend is its own defect class. `weight: 0` drains a member without removing
 * it.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { HealthMonitorDialog, ListenerDialog, MemberDialog } from "./load-balancers-detail-dialogs";

/* ListenerDialog mounts ImportCertificateDialog unconditionally (its own `open`
   prop gates it), and that reaches for a QueryClient. The certificate flow has
   its own tests; here it is a stub, exactly as in the sibling dialog suite. */
vi.mock("@/app/[type]/_components/ImportCertificateDialog", () => ({
  ImportCertificateDialog: () => null,
}));
vi.mock("@/hooks/use-certificates", () => ({
  useCertificates: () => ({ options: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));

const submitButton = () => screen.getByRole("button", { name: "Add" });

async function setNumber(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  const field = screen.getByLabelText(label, { exact: false });
  await user.clear(field);
  if (value !== "") await user.type(field, value);
}

describe("ListenerDialog — protocol_port bounds", () => {
  async function renderWithPort(port: string) {
    const user = userEvent.setup();
    render(<ListenerDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={vi.fn()} />);
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-listener");
    await setNumber(user, "Port", port);
    return user;
  }

  it.each(["1", "80", "443", "65535"])("accepts port %s", async (port) => {
    await renderWithPort(port);
    expect(submitButton()).toBeEnabled();
  });

  it.each(["0", "65536", "70000", "", "abc", "1.5"])("refuses port %s before it reaches Octavia", async (port) => {
    await renderWithPort(port);
    expect(submitButton()).toBeDisabled();
  });
});

describe("MemberDialog — port and weight bounds", () => {
  async function renderMember(port: string, weight: string) {
    const user = userEvent.setup();
    render(
      <MemberDialog
        isOvn={false}
        vipAddress="10.10.10.5"
        subnetIdsByAddress={{ "10.10.10.21": ["subnet-1"] }}
        subnetOptions={[{ id: "subnet-1", label: "internal · 10.10.10.0/24" }]}
        editing={null}
        open
        onClose={() => {}}
        onSubmit={vi.fn()}
      />,
    );
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-01");
    await user.type(screen.getByLabelText("IP address", { exact: false }), "10.10.10.21");
    await setNumber(user, "Port", port);
    await setNumber(user, "Weight", weight);
    return user;
  }

  it("accepts weight 0 — Octavia's way of draining a member", async () => {
    await renderMember("80", "0");
    expect(submitButton()).toBeEnabled();
  });

  it("accepts the top of both ranges", async () => {
    await renderMember("65535", "256");
    expect(submitButton()).toBeEnabled();
  });

  it("refuses port 65536, which Octavia rejects with a 400", async () => {
    await renderMember("65536", "1");
    expect(submitButton()).toBeDisabled();
  });

  it("refuses weight 257, which Octavia rejects with a 400", async () => {
    await renderMember("80", "257");
    expect(submitButton()).toBeDisabled();
  });

  /* Under `type="number"` the browser turned `abc` into "", `Number("")` is 0, and
     0 is a legal weight — so a typo silently drained the member. */
  it("states the whole-number rule for weight `abc` instead of submitting weight 0", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <MemberDialog
        isOvn={false}
        vipAddress="10.10.10.5"
        subnetIdsByAddress={{ "10.10.10.21": ["subnet-1"] }}
        subnetOptions={[{ id: "subnet-1", label: "internal · 10.10.10.0/24" }]}
        editing={null}
        open
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-01");
    await user.type(screen.getByLabelText("IP address", { exact: false }), "10.10.10.21");
    await setNumber(user, "Weight", "abc");

    expect(screen.getByLabelText("Weight", { exact: false })).toHaveValue("abc");
    expect(document.getElementById("cf-mem-weight-error")).toHaveTextContent(
      "Weight must be an integer",
    );
    expect(submitButton()).toBeDisabled();
    await user.click(submitButton());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("refuses a negative weight", async () => {
    await renderMember("80", "1");
    fireEvent.change(screen.getByLabelText("Weight", { exact: false }), { target: { value: "-5" } });
    expect(submitButton()).toBeDisabled();
  });

  /* Clearing the field yields `Number("") === 0`, and 0 is a legal weight —
     it drains the member. So an emptied Weight is submittable, and that is
     correct rather than a gap; asserting otherwise would make the client
     stricter than Octavia. */
  it("treats an emptied weight as 0, which Octavia accepts", async () => {
    await renderMember("80", "");
    expect(submitButton()).toBeEnabled();
  });
});

/* A rejected submit must not close the dialog and discard every field — that is worst
   exactly when the operator is iterating on a value the client did not catch.
   The toast's Retry does not help there: it re-sends the same rejected payload.
   So the dialog stays open with the input intact and shows Octavia's own
   words. */
describe("a rejected submit keeps the dialog open with the operator's input", () => {
  /* The shape Octavia answers with, carried by the real error class the
     transport throws — a hand-rolled stand-in would not prove the parse. */
  const OCTAVIA_409 = new ApiError(
    "Request failed",
    409,
    "unknown",
    JSON.stringify({
      faultcode: "Client",
      faultstring:
        "Another member on this pool is already using ip 10.10.10.21 on protocol_port 80",
      debuginfo: null,
    }),
  );

  async function submitMember(onSubmit: () => unknown) {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <MemberDialog
        isOvn={false}
        vipAddress="10.10.10.5"
        subnetIdsByAddress={{ "10.10.10.21": ["subnet-1"] }}
        subnetOptions={[{ id: "subnet-1", label: "internal · 10.10.10.0/24" }]}
        editing={null}
        open
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );
    await user.type(screen.getByLabelText("Name", { exact: false }), "web-01");
    await user.type(screen.getByLabelText("IP address", { exact: false }), "10.10.10.21");
    await user.click(submitButton());
    return { onClose };
  }

  it("does not close, and keeps what was typed", async () => {
    const { onClose } = await submitMember(() => Promise.reject(OCTAVIA_409));
    await screen.findByText(/already using ip 10\.10\.10\.21/i);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Name", { exact: false })).toHaveValue("web-01");
    expect(screen.getByLabelText("IP address", { exact: false })).toHaveValue("10.10.10.21");
  });

  it("surfaces the backend's own words, not a generic message", async () => {
    await submitMember(() => Promise.reject(OCTAVIA_409));
    expect(
      await screen.findByText(
        /Another member on this pool is already using ip 10\.10\.10\.21 on protocol_port 80/,
      ),
    ).toBeInTheDocument();
  });

  it("closes on success", async () => {
    const { onClose } = await submitMember(() => Promise.resolve());
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("HealthMonitorDialog — retry counts and HTTP check format", () => {
  async function renderHm(over: { retries?: string; retriesDown?: string; url?: string; codes?: string } = {}) {
    const user = userEvent.setup();
    render(<HealthMonitorDialog isOvn={false} editing={null} open onClose={() => {}} onSubmit={vi.fn()} />);
    if (over.retries !== undefined) await setNumber(user, "Max retries down", over.retriesDown ?? "3");
    if (over.retries !== undefined) {
      const field = screen.getByRole("textbox", { name: "Max retries" });
      await user.clear(field);
      if (over.retries !== "") await user.type(field, over.retries);
    }
    if (over.retriesDown !== undefined && over.retries === undefined) {
      await setNumber(user, "Max retries down", over.retriesDown);
    }
    if (over.url !== undefined) {
      const field = screen.getByLabelText("URL path", { exact: false });
      await user.clear(field);
      if (over.url !== "") await user.type(field, over.url);
    }
    if (over.codes !== undefined) {
      const field = screen.getByLabelText("Expected codes", { exact: false });
      await user.clear(field);
      if (over.codes !== "") await user.type(field, over.codes);
    }
    return user;
  }

  it("is submittable with its defaults", async () => {
    await renderHm();
    expect(submitButton()).toBeEnabled();
  });

  it("refuses max retries 11 — Octavia's ceiling is 10", async () => {
    await renderHm({ retries: "11" });
    expect(submitButton()).toBeDisabled();
  });

  it("refuses max retries down 11 as well", async () => {
    await renderHm({ retriesDown: "11" });
    expect(submitButton()).toBeDisabled();
  });

  it("refuses a url_path with no leading slash — the exact value Octavia rejected", async () => {
    await renderHm({ url: "health" });
    expect(submitButton()).toBeDisabled();
  });

  it("refuses free text in expected codes", async () => {
    await renderHm({ codes: "abc" });
    expect(submitButton()).toBeDisabled();
  });

  it("accepts a code range", async () => {
    await renderHm({ codes: "200-299" });
    expect(submitButton()).toBeEnabled();
  });

  it("offers a Name, so the tree never has to render a UUID as the identity", async () => {
    await renderHm();
    expect(screen.getByLabelText("Name", { exact: false })).toBeInTheDocument();
  });

  it("offers Max retries down, the number that decides how fast a member leaves rotation", async () => {
    await renderHm();
    expect(screen.getByLabelText("Max retries down", { exact: false })).toBeInTheDocument();
  });
});
