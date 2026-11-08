/**
 * BucketsDetailScreen — folder-navigation reset coverage. The screen is not a
 * dialog: there is no `open` prop and no separable body to key/remount, so the
 * find text is reset by a guarded render update (the same escape hatch
 * `ConfirmDialog` uses) instead of a key. This pins that a folder change
 * clears the find text, with no dialog involved at all.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { BucketsDetailScreen, type BucketsDetailScreenProps } from "./BucketsDetailClient";

const BASE_PROPS: BucketsDetailScreenProps = {
  bucketName: "project-assets",
  bucket: null,
  prefix: "",
  entries: [],
  isLoading: false,
  isNotFound: false,
  isError: false,
  hasMore: false,
  isLoadingMore: false,
  onLoadMore: vi.fn(),
  onRetry: vi.fn(),
  onRefresh: vi.fn(),
  onBack: vi.fn(),
  onNavigate: vi.fn(),
  onUpload: vi.fn(),
  onDeleteEntries: vi.fn(),
  onDeleteBucket: vi.fn(),
  conflict: null,
  conflictKeepName: "",
  onResolveConflict: vi.fn(),
};

function renderScreen(props: BucketsDetailScreenProps) {
  const queryClient = new QueryClient();
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <BucketsDetailScreen {...props} />
    </QueryClientProvider>,
  );
  return {
    ...utils,
    rerenderScreen: (next: BucketsDetailScreenProps) =>
      utils.rerender(
        <QueryClientProvider client={queryClient}>
          <BucketsDetailScreen {...next} />
        </QueryClientProvider>,
      ),
  };
}

describe("BucketsDetailScreen — folder navigation clears find text", () => {
  it("keeps typed find text while the prefix is unchanged", async () => {
    const user = userEvent.setup();
    const { rerenderScreen } = renderScreen(BASE_PROPS);

    const find = screen.getByLabelText("Find by prefix in this folder");
    await user.type(find, "report");
    expect(find).toHaveValue("report");

    // An unrelated re-render (same prefix) must not clear it.
    rerenderScreen({ ...BASE_PROPS });
    expect(screen.getByLabelText("Find by prefix in this folder")).toHaveValue("report");
  });

  it("clears find text once the prefix actually changes", async () => {
    const user = userEvent.setup();
    const { rerenderScreen } = renderScreen(BASE_PROPS);

    const find = screen.getByLabelText("Find by prefix in this folder");
    await user.type(find, "report");
    expect(find).toHaveValue("report");

    rerenderScreen({ ...BASE_PROPS, prefix: "releases/" });
    expect(screen.getByLabelText("Find by prefix in this folder")).toHaveValue("");
  });
});
