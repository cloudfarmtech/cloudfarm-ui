/**
 * port-dialog-width.test.tsx — pins CreatePortDialog to the form-dialog `wide`
 * step (660px), and AttachPortDialog to its explicit `standard` (520px) size.
 *
 * Dialog width is a ROLE-named scale: compact 440 / narrow 480 / standard 520 / wide 660. The
 * width comes from DialogShell's own module class (`--dialog-width-*`), never an inline style
 * or a Tailwind `max-w-[…]` utility. `FormDialog` and `ViewDialog` each default to `wide`, and
 * AttachPortDialog asks for `standard` explicitly through its `size` prop. CreatePortDialog
 * composes `patterns/FormDialog` and passes no `size`, so it inherits the `wide` default.
 *
 * Data hooks are stubbed; the picker queries are disabled (null scope), so no
 * network. The dialog bodies mount in a Radix portal on document.body.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { PortRow } from "./_lib/port-model";

// Null scope → every picker query is `enabled: false` → offline render.
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: null, region: null }),
}));
vi.mock("@/hooks/use-create-port", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-create-port")>()),
  useCreatePortLauncher: () => ({
    launch: vi.fn(),
    isPending: false,
    createError: null,
    clearCreateError: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-routers", () => ({
  useRouterList: () => ({ rows: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));

import { FormDialog } from "@/components/patterns/FormDialog";
import { ViewDialog } from "@/components/patterns/ViewDialog";
import { VERBS } from "@/lib/notifications";
import { CreatePortDialog } from "./CreatePortDialog";
import { AttachPortDialog } from "./AttachPortDialog";

function withClient(node: React.ReactNode) {
  const queryClient = new QueryClient();
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

const port: PortRow = {
  id: "port-1",
  name: "unbound-port",
  networkId: "net-1",
  fixedIps: [],
  status: "DOWN",
  adminStateUp: true,
  macAddress: "fa:16:3e:00:00:01",
  deviceOwner: "",
  deviceId: "",
  securityGroups: [],
  portSecurityEnabled: true,
  tags: [],
};

afterEach(cleanup);

describe("Ports dialog widths", () => {
  it("CreatePortDialog inherits FormDialog's wide default", () => {
    withClient(<CreatePortDialog open onClose={() => {}} />);
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    // No inline width anywhere: 660 comes from --dialog-width-wide, applied by
    // DialogShell's own `wide` class.
    expect(dialog!.style.maxWidth).toBe("");
    expect(dialog!.className).toMatch(/wide/);
  });

  // AttachPortDialog asks for `standard` (520) — an explicit `size`, not the
  // form default.
  it("AttachPortDialog renders at the explicit `standard` size", () => {
    withClient(<AttachPortDialog open port={port} onClose={() => {}} onAttach={() => {}} />);
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog!.style.maxWidth).toBe("");
    expect(dialog!.className).toMatch(/standard/);
  });
});

describe("the size scale applies to FormDialog and ViewDialog", () => {
  it('FormDialog size="standard" renders the 520 step, not the wide default', () => {
    render(
      <FormDialog
        open
        onOpenChange={() => {}}
        verb={VERBS.create}
        resourceType="ports"
        groups={[]}
        size="standard"
        onSubmit={() => {}}
      />,
    );
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog!.style.maxWidth).toBe("");
    expect(dialog!.className).toMatch(/standard/);
    expect(dialog!.className).not.toMatch(/wide/);
  });

  // Size is a property of the ROLE, so the VIEW role's 660 step is declared once
  // and applies to every view dialog in the product, not re-declared at each
  // call site.
  it("ViewDialog defaults to the 660 step", () => {
    render(<ViewDialog open onOpenChange={() => {}} resourceType="ports" />);
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog!.style.maxWidth).toBe("");
    expect(dialog!.className).toMatch(/wide/);
  });
});
