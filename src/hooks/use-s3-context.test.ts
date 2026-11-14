/**
 * use-s3-context.test.ts — the S3 origin is the object-store endpoint, read
 * once per region and kept outside `qk.buckets.all`.
 *
 *  - `useS3Context` and `useObjectStoreEndpoint` share ONE catalog read;
 *  - a bucket or object mutation's `qk.buckets.all` invalidation does not
 *    re-read it;
 *  - the readiness ladder is unchanged (blocked without a key, ready with one).
 *
 * Swift's catalog lookup and the EC2 credential hook are MOCKED.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "fra1" }),
}));
vi.mock("@/lib/openstack/swift", () => ({ getObjectStoreEndpoint: vi.fn() }));

let credentials: Array<{ access: string; secret: string }> = [];
vi.mock("@/hooks/use-ec2-credentials", () => ({
  useEc2Credentials: () => ({ credentials, isLoading: false }),
}));

import { getObjectStoreEndpoint } from "@/lib/openstack/swift";
import { qk } from "@/lib/query-keys";
import { S3_ORIGIN_RETRY_MS, s3OriginRefetch, useS3Context } from "./use-s3-context";
import { useObjectStoreEndpoint } from "./use-buckets";

const ORIGIN = "https://object.example.test";

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

beforeEach(() => {
  vi.mocked(getObjectStoreEndpoint).mockReset();
  vi.mocked(getObjectStoreEndpoint).mockResolvedValue(ORIGIN);
  credentials = [{ access: "AK", secret: "SK" }];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useS3Context — origin", () => {
  it("shares one catalog read with the bucket list's S3-access endpoint", async () => {
    const { client, wrapper } = setup();
    const { result } = renderHook(
      () => ({ s3: useS3Context(), endpoint: useObjectStoreEndpoint(true) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.s3.readiness).toBe("ready"));

    expect(result.current.s3.context?.origin).toBe(ORIGIN);
    expect(result.current.endpoint.endpoint).toBe(ORIGIN);
    expect(getObjectStoreEndpoint).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(qk.objectStoreEndpoint("fra1"))).toBe(ORIGIN);
  });

  it("is not re-read by a bucket or object mutation's invalidation", async () => {
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useS3Context(), { wrapper });
    await waitFor(() => expect(result.current.readiness).toBe("ready"));

    await act(async () => {
      await client.invalidateQueries({ queryKey: qk.buckets.all });
    });
    expect(getObjectStoreEndpoint).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(qk.objectStoreEndpoint("fra1"))?.isInvalidated).toBe(false);
  });

  it("is blocked, and reads nothing, without an EC2 key", async () => {
    credentials = [];
    const { wrapper } = setup();
    const { result } = renderHook(() => useS3Context(), { wrapper });
    expect(result.current.readiness).toBe("blocked");
    expect(getObjectStoreEndpoint).not.toHaveBeenCalled();
  });

  it("is unavailable when the catalog yields no endpoint", async () => {
    vi.mocked(getObjectStoreEndpoint).mockResolvedValue(null);
    const { wrapper } = setup();
    const { result } = renderHook(() => useS3Context(), { wrapper });
    await waitFor(() => expect(result.current.readiness).toBe("unavailable"));
  });
});

describe("useS3Context — a failed origin read recovers", () => {
  it("re-reads a failed origin while the lane stays open, then stops once resolved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(getObjectStoreEndpoint)
      .mockRejectedValueOnce(new Error("keystone down"))
      .mockResolvedValue(ORIGIN);
    const { wrapper } = setup();
    const { result } = renderHook(() => useS3Context(), { wrapper });
    await waitFor(() => expect(result.current.readiness).toBe("unavailable"));
    expect(getObjectStoreEndpoint).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(S3_ORIGIN_RETRY_MS + 500);
    });
    await waitFor(() => expect(result.current.readiness).toBe("ready"));
    expect(getObjectStoreEndpoint).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(S3_ORIGIN_RETRY_MS * 3);
    });
    expect(getObjectStoreEndpoint).toHaveBeenCalledTimes(2);
  });

  it("re-reads a failed origin on the next mount", async () => {
    vi.mocked(getObjectStoreEndpoint)
      .mockRejectedValueOnce(new Error("keystone down"))
      .mockResolvedValue(ORIGIN);
    const { wrapper } = setup();
    const first = renderHook(() => useS3Context(), { wrapper });
    await waitFor(() => expect(first.result.current.readiness).toBe("unavailable"));
    first.unmount();

    const second = renderHook(() => useS3Context(), { wrapper });
    await waitFor(() => expect(second.result.current.readiness).toBe("ready"));
    expect(getObjectStoreEndpoint).toHaveBeenCalledTimes(2);
  });

  it("keeps a resolved null for good — no poll, no re-read on mount", async () => {
    vi.mocked(getObjectStoreEndpoint).mockResolvedValue(null);
    const { wrapper } = setup();
    const first = renderHook(() => useS3Context(), { wrapper });
    await waitFor(() => expect(first.result.current.readiness).toBe("unavailable"));
    first.unmount();
    const second = renderHook(() => useS3Context(), { wrapper });
    expect(second.result.current.readiness).toBe("unavailable");
    expect(getObjectStoreEndpoint).toHaveBeenCalledTimes(1);
    expect(s3OriginRefetch({ state: { status: "success" } })).toBe(false);
    expect(s3OriginRefetch({ state: { status: "error" } })).toBe(S3_ORIGIN_RETRY_MS);
  });
});
