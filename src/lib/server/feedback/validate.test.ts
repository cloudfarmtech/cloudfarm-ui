// @vitest-environment node
import { describe, expect, it } from "vitest";
import { validateFeedbackBody, FEEDBACK_LIMITS } from "./validate";

const good = {
  type: "bug",
  title: "  Volume list does not refresh  ",
  description: "Deleted a volume, the row stayed.",
  cluster: "Cloud.Example.com",
  user_agent: "Mozilla/5.0",
};

describe("validateFeedbackBody", () => {
  it("accepts a good body, trims strings and lowercases the cluster", () => {
    const r = validateFeedbackBody(good);
    expect(r).toEqual({
      ok: true,
      body: {
        type: "bug",
        title: "Volume list does not refresh",
        description: "Deleted a volume, the row stayed.",
        cluster: "cloud.example.com",
        user_agent: "Mozilla/5.0",
      },
    });
  });

  it("rejects a non-object", () => {
    expect(validateFeedbackBody(null)).toEqual({ ok: false, error: "body: must be a JSON object" });
    expect(validateFeedbackBody([])).toEqual({ ok: false, error: "body: must be a JSON object" });
  });

  it("names an unknown key", () => {
    expect(validateFeedbackBody({ ...good, page_url: "x" })).toEqual({ ok: false, error: "page_url: unknown field" });
  });

  it("rejects a bad type value", () => {
    expect(validateFeedbackBody({ ...good, type: "question" })).toEqual({ ok: false, error: "type: must be bug or feature" });
  });

  it("requires title and description", () => {
    expect(validateFeedbackBody({ ...good, title: "   " })).toEqual({ ok: false, error: "title: required" });
    expect(validateFeedbackBody({ ...good, description: "" })).toEqual({ ok: false, error: "description: required" });
  });

  it("enforces every length limit on the trimmed value", () => {
    expect(validateFeedbackBody({ ...good, title: "x".repeat(201) })).toEqual({ ok: false, error: "title: must be 200 characters or fewer" });
    expect(validateFeedbackBody({ ...good, title: " " + "x".repeat(200) + " " }).ok).toBe(true);
    expect(validateFeedbackBody({ ...good, description: "x".repeat(5001) })).toEqual({ ok: false, error: "description: must be 5000 characters or fewer" });
    expect(validateFeedbackBody({ ...good, user_agent: "x".repeat(501) })).toEqual({ ok: false, error: "user_agent: must be 500 characters or fewer" });
    expect(FEEDBACK_LIMITS).toEqual({ title: 200, description: 5000, cluster: 253, user_agent: 500 });
  });

  it("requires user_agent to be a string", () => {
    expect(validateFeedbackBody({ ...good, user_agent: 1 })).toEqual({ ok: false, error: "user_agent: must be a string" });
    expect(validateFeedbackBody({ ...good, user_agent: "" }).ok).toBe(true);
  });

  it("checks cluster as a hostname with optional port", () => {
    for (const ok of ["localhost:3000", "10.0.0.7", "cloud.example.com", "[::1]:3000", "a-b.c"]) {
      expect(validateFeedbackBody({ ...good, cluster: ok }).ok, ok).toBe(true);
    }
    for (const bad of ["", "http://x.com", "x.com/path", "-bad.com", "a b", "x.com:99999x", "x".repeat(254)]) {
      const r = validateFeedbackBody({ ...good, cluster: bad });
      expect(r.ok, bad).toBe(false);
      expect((r as { error: string }).error.startsWith("cluster:"), bad).toBe(true);
    }
  });

  it("rejects a missing key", () => {
    const { user_agent: _ua, ...noUa } = good;
    expect(validateFeedbackBody(noUa)).toEqual({ ok: false, error: "user_agent: must be a string" });
  });
});
