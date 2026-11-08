import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";

vi.mock("@/lib/openstack/feedback", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/feedback")>();
  return { ...actual, fetchFeedbackAvailability: vi.fn(), sendFeedback: vi.fn() };
});

// Wraps the REAL useQuery so the hook keeps working end-to-end, while letting
// the "never refetches on focus" test inspect the options object the hook
// actually passed — see the comment on that test for why this is necessary.
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return { ...actual, useQuery: vi.fn(actual.useQuery) };
});

import * as transport from "@/lib/openstack/feedback";
import { useOperationsStore } from "@/lib/notifications";
import { useFeedbackAvailability, useSendFeedback } from "./use-feedback";

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};

const request = { type: "bug" as const, title: "t", description: "d", cluster: "c.test", user_agent: "ua" };

beforeEach(() => {
  vi.mocked(transport.fetchFeedbackAvailability).mockReset();
  vi.mocked(transport.sendFeedback).mockReset();
  useOperationsStore.setState({ operations: [] });
});

describe("useFeedbackAvailability", () => {
  it("resolves the flag once", async () => {
    vi.mocked(transport.fetchFeedbackAvailability).mockResolvedValue(true);
    const { result } = renderHook(() => useFeedbackAvailability(), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(true));
    expect(transport.fetchFeedbackAvailability).toHaveBeenCalledTimes(1);
  });

  // `staleTime: Infinity` alone already means React Query never considers this
  // query stale, so a real `focusManager.setFocused(true)` never triggers a
  // fetch regardless of `refetchOnWindowFocus`. A call-count assertion around
  // a simulated focus event therefore cannot fail for the reason its name would
  // claim, so this asserts the option the hook actually passes to `useQuery`
  // instead: delete the line and this fails.
  it("passes refetchOnWindowFocus: false so a focus event never refetches", () => {
    vi.mocked(transport.fetchFeedbackAvailability).mockResolvedValue(true);
    renderHook(() => useFeedbackAvailability(), { wrapper });
    const options = vi.mocked(useQuery).mock.calls.at(-1)?.[0];
    expect(options?.refetchOnWindowFocus).toBe(false);
  });
});

describe("useSendFeedback", () => {
  it("tracks a Sending → Sent Feedback operation and clears the error", async () => {
    vi.mocked(transport.sendFeedback).mockResolvedValue(undefined);
    const { result } = renderHook(() => useSendFeedback(), { wrapper });
    await act(() => result.current.send(request));
    const ops = useOperationsStore.getState().operations;
    expect(ops.at(-1)?.title).toBe("Sent Feedback");
    expect(ops.at(-1)?.status).toBe("success");
    expect(result.current.error).toBeNull();
  });

  it("surfaces the fault as the dialog-level error and on the toast", async () => {
    vi.mocked(transport.sendFeedback).mockRejectedValue(new Error("The feedback service did not answer"));
    const { result } = renderHook(() => useSendFeedback(), { wrapper });
    await act(async () => {
      await result.current.send(request).catch(() => undefined);
    });
    expect(result.current.error).toBe("We couldn’t send the feedback. The feedback service did not answer");
    const op = useOperationsStore.getState().operations.at(-1);
    expect(op?.status).toBe("error");
    expect(op?.title).toBe("Failed to send Feedback");
    // `Operation.error` is what the toast actually renders as its body — assert
    // it separately from the dialog-level `error` state above so a future split
    // between the two can't drift silently.
    expect(op?.error).toBe("We couldn’t send the feedback. The feedback service did not answer");
    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });
});
