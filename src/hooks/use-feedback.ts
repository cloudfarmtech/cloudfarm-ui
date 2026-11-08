"use client";

/**
 * Feedback hooks: whether the installation offers feedback, and the tracked
 * send. Mirrors `useCreatePortLauncher` — one tracked operation per attempt,
 * the fault mirrored into a dialog-level error so the form can keep its values.
 */
import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { createErrorBody, opTitle, trackOperation, VERBS } from "@/lib/notifications";
import { fetchFeedbackAvailability, sendFeedback, type FeedbackRequest } from "@/lib/openstack/feedback";

export const FEEDBACK_AVAILABILITY_KEY = ["feedback", "availability"] as const;

export function useFeedbackAvailability() {
  return useQuery({
    queryKey: FEEDBACK_AVAILABILITY_KEY,
    queryFn: fetchFeedbackAvailability,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export interface UseSendFeedbackResult {
  /**
   * Rejects with the same fault that lands in `error` below when the send
   * fails — it does NOT swallow the failure. This is deliberate: the dialog
   * distinguishes success from failure with `.then(close).catch(...)`, so a
   * caller that neither awaits-and-catches nor chains `.catch` gets an
   * unhandled rejection. Catch it (or explicitly ignore it) at every call site.
   */
  send: (body: FeedbackRequest) => Promise<void>;
  isPending: boolean;
  /** `We couldn’t send the feedback. <fault>` for the dialog's error region. */
  error: string | null;
  clearError: () => void;
}

export function useSendFeedback(): UseSendFeedbackResult {
  const [isPending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback(async (body: FeedbackRequest) => {
    setPending(true);
    setError(null);
    const handle = trackOperation<void>({
      title: opTitle("pending", { verb: VERBS.send, type: "feedback" }),
      run: () => sendFeedback(body),
      successTitle: opTitle("success", { verb: VERBS.send, type: "feedback" }),
      errorTitle: opTitle("error", { verb: VERBS.send, type: "feedback" }),
      errorMessage: (err) => {
        const message = err instanceof Error ? err.message : undefined;
        const line = createErrorBody("feedback", message, VERBS.send);
        setError(line);
        return line;
      },
      dropCodeOnOverride: true,
    });
    try {
      await handle.result;
    } finally {
      setPending(false);
    }
  }, []);

  return { send, isPending, error, clearError: () => setError(null) };
}
