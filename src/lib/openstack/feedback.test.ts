import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn() };
});

import { apiFetch } from "@/lib/api";
import { feedbackFault, fetchFeedbackAvailability, sendFeedback, type FeedbackRequest } from "./feedback";

const mockApiFetch = vi.mocked(apiFetch);

const body: FeedbackRequest = {
  type: "feature",
  title: "t",
  description: "d",
  cluster: "cloud.test",
  user_agent: "ua",
};

beforeEach(() => mockApiFetch.mockReset());
afterEach(() => vi.clearAllMocks());

describe("fetchFeedbackAvailability", () => {
  it("GETs /api/feedback unauthenticated and returns the flag", async () => {
    mockApiFetch.mockResolvedValueOnce({ enabled: true });
    expect(await fetchFeedbackAvailability()).toBe(true);
    expect(mockApiFetch).toHaveBeenCalledWith("/api/feedback", { authenticated: false });
    mockApiFetch.mockResolvedValueOnce({ enabled: false });
    expect(await fetchFeedbackAvailability()).toBe(false);
    mockApiFetch.mockResolvedValueOnce(undefined);
    expect(await fetchFeedbackAvailability()).toBe(false);
  });
});

describe("sendFeedback", () => {
  it("POSTs the body as JSON", async () => {
    mockApiFetch.mockResolvedValueOnce({ ok: true });
    await sendFeedback(body);
    expect(mockApiFetch).toHaveBeenCalledWith("/api/feedback", { method: "POST", body: JSON.stringify(body) });
  });

  it("rethrows the server's `error` string as the fault", async () => {
    mockApiFetch.mockRejectedValueOnce(new ApiError("Request failed (429).", 429, "unknown", JSON.stringify({ error: "Too many reports, try again in a few minutes" })));
    await expect(sendFeedback(body)).rejects.toThrow("Too many reports, try again in a few minutes");
  });
});

describe("feedbackFault", () => {
  it("prefers the JSON error string, then the ApiError message, then a generic line", () => {
    expect(feedbackFault(new ApiError("m", 502, "unknown", '{"error":"GitLab did not answer"}'))).toBe("GitLab did not answer");
    expect(feedbackFault(new ApiError("Request failed (500).", 500, "unknown", "<html>"))).toBe("Request failed (500).");
    // An HTML error page from something in front of the route reads as its text.
    expect(
      feedbackFault(new ApiError("Request failed (502).", 502, "unknown", "<html><body>Bad Gateway</body></html>")),
    ).toBe("Bad Gateway");
    expect(feedbackFault(new Error("boom"))).toBe("boom");
    expect(feedbackFault("x")).toBe("Please try again.");
  });
});
