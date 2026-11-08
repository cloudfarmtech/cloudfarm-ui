/**
 * use-object-mutations.test.tsx — folder create, rename, move and abort-upload
 * refresh the object browser's listing.
 *
 * The listing is a CURSOR-ACCUMULATING hook that keeps its pages in `useState`
 * (`use-bucket-objects.ts`), so `invalidateQueries` cannot reach it however
 * broad the key. Each write therefore calls an explicit `onDone` callback
 * (as upload and delete do), or its result would stay invisible until a reload.
 *
 * These tests drive the REAL `trackOperation` (no mock of `@/lib/notifications`)
 * so the callback is asserted where it actually fires — after the operation
 * resolves — and not merely where it is passed.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/s3/client", () => ({
  createFolder: vi.fn(async () => {}),
  copyObject: vi.fn(async () => {}),
  deleteObject: vi.fn(async () => {}),
  abortMultipartUpload: vi.fn(async () => {}),
}));

vi.mock("@/hooks/use-s3-context", () => ({
  useS3Context: () => ({
    context: {
      origin: "https://gateway.example:8080",
      region: "staging",
      credentials: { accessKey: "AK", secretKey: "SK" },
    },
    readiness: "ready" as const,
  }),
}));

import * as s3 from "@/lib/openstack/s3/client";
import { useObjectMutations } from "./use-object-mutations";

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function setup(onDone: () => void) {
  return renderHook(() => useObjectMutations(onDone), { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useObjectMutations refreshes the listing", () => {
  it("after a folder is created", async () => {
    const onDone = vi.fn();
    const { result } = setup(onDone);

    await act(async () => {
      await result.current.createFolder("photos", "trips/", "japan");
    });

    expect(s3.createFolder).toHaveBeenCalledWith(
      expect.anything(),
      "photos",
      "trips/japan",
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("after a rename", async () => {
    const onDone = vi.fn();
    const { result } = setup(onDone);

    await act(async () => {
      await result.current.renameObject("photos", "trips/old.txt", "new.txt");
    });

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("after a move", async () => {
    const onDone = vi.fn();
    const { result } = setup(onDone);

    await act(async () => {
      await result.current.moveObject("photos", "trips/a.txt", "archive/");
    });

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("after an unfinished upload is discarded", async () => {
    const onDone = vi.fn();
    const { result } = setup(onDone);

    await act(async () => {
      await result.current.abortUpload("photos", "big.iso", "upload-1");
    });

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("does NOT refresh when the write failed — nothing changed to show", async () => {
    vi.mocked(s3.createFolder).mockRejectedValueOnce(new Error("refused"));
    const onDone = vi.fn();
    const { result } = setup(onDone);

    await act(async () => {
      await result.current.createFolder("photos", "", "japan");
    });

    expect(onDone).not.toHaveBeenCalled();
  });
});
