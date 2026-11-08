/**
 * server-detail-focus.test.tsx — the instance-detail half of the dialog
 * focus-return contract: closing a dialog opened from the "More" menu returns
 * focus to the "More" button.
 *
 * Renders the real `ServerDetailScreen` (not a hand-built stand-in for its
 * `restoreTriggerFocus`/`actionBarRef`/`captureTrigger` wiring — a fake that
 * merely mirrors that logic would prove nothing about the actual screen).
 *
 * Why this needs the real screen and not just `EditTagsDialog` in isolation:
 * every "More" menu item here is a `DropdownMenuItem`, and the menu unmounts
 * its whole content (taking the clicked item with it) once a selection closes
 * it. `ui/dialog.tsx`'s own built-in capture can find a DISCONNECTED trigger by
 * close time and gives up rather than guess (documented there: "let Radix's
 * own fallback stand"), so `ServerDetailClient` supplies its own
 * `restoreTriggerFocus`, falling back to the action bar's "More" button.
 * `dropdown-menu.tsx` moves focus to the trigger BEFORE the item's handler
 * runs (`dropdown-menu.focus.test.tsx`), so the built-in capture records "More"
 * itself and the screen-level fallback is belt-and-braces. `Stop`
 * (→ `ServerConfirm`) is the control: it carries
 * `onCloseAutoFocus={restoreTriggerFocus}` and must land on "More".
 * `Edit tags` (→ `EditTagsDialog`) must match it.
 */
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { ServerDetailScreen } from "./ServerDetailClient";
import { emptyView } from "./server-detail-view";
import type { UseServerParamActionsResult } from "@/hooks/use-server-param-actions";
import type { UseServerMetadataActionsResult } from "@/hooks/use-server-metadata-actions";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

function noopParamActions(): UseServerParamActionsResult {
  return {
    pending: null,
    error: null,
    clearError: vi.fn(),
    resize: vi.fn(),
    confirmResize: vi.fn(),
    revertResize: vi.fn(),
    rescue: vi.fn(),
    rescuePassword: null,
    clearRescuePassword: vi.fn(),
    unrescue: vi.fn(),
    rebuild: vi.fn(),
    snapshot: vi.fn(),
    attachInterface: vi.fn(),
    attachVolume: vi.fn(),
    attachFloatingIp: vi.fn(),
    manageSecurityGroups: vi.fn(),
    setTags: vi.fn(),
    updateDescription: vi.fn(),
    detachVolume: vi.fn(),
    detachInterface: vi.fn(),
    disassociateFloatingIp: vi.fn(),
    deleteSnapshot: vi.fn(),
    fetchConsole: vi.fn(async () => ""),
    openVncConsole: vi.fn(async () => ""),
  };
}

function noopMetadataActions(): UseServerMetadataActionsResult {
  return {
    addMetadata: vi.fn(async () => undefined),
    editMetadata: vi.fn(async () => undefined),
    removeMetadata: vi.fn(),
  };
}

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = { ...emptyView("srv-1"), name: "web-01", status: "running" as const };
  return render(
    <QueryClientProvider client={queryClient}>
      <ServerDetailScreen
        view={view}
        pageState="ready"
        actionsMode="live"
        onAction={vi.fn()}
        paramActions={noopParamActions()}
        metadataActions={noopMetadataActions()}
        onVolumeAction={vi.fn(async () => undefined)}
        onRetryPrimary={vi.fn()}
        session={{ projectId: "proj-1", isAdmin: true }}
        admin
        flavorRow={null}
        flavorTaxonomyAbsent={false}
        keypairRow={null}
        sectionStates={{
          security: { isLoading: false, isError: false, refetch: vi.fn() },
          networks: { isLoading: false, isError: false, refetch: vi.fn() },
          volumes: { isLoading: false, isError: false, refetch: vi.fn() },
          snapshots: { isLoading: false, isError: false, refetch: vi.fn() },
          actionlog: { isLoading: false, isError: false, refetch: vi.fn() },
        }}
      />
    </QueryClientProvider>,
  );
}

/** Opens a "More" menu item and returns the "More" button itself. */
async function pickFromMore(label: string) {
  const user = userEvent.setup();
  const more = screen.getByRole("button", { name: "More" });
  await user.click(more);
  await user.click(await screen.findByText(label));
  return { more, user };
}

describe("Instance detail — dialog close returns focus to the More button", () => {
  it("control: Stop (ServerConfirm, already wired) returns focus to More", async () => {
    renderScreen();
    const { more, user } = await pickFromMore("Stop");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(more).toHaveFocus();
  });

  it("Edit tags (EditTagsDialog) returns focus to More, not <body>", async () => {
    renderScreen();
    const { more, user } = await pickFromMore("Edit tags");
    await screen.findByRole("heading", { name: "Edit tags" });
    await user.keyboard("{Escape}");
    expect(more).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });
});
