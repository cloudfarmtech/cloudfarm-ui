// @vitest-environment node
import { describe, expect, it, beforeEach, vi } from "vitest";
import { loadFeedbackConfig, readFeedbackConfig, resetFeedbackConfigWarnings } from "./config";

const full = {
  FEEDBACK_ENABLED: "true",
  FEEDBACK_GITLAB_URL: "https://gitlab.example.com/",
  FEEDBACK_GITLAB_PROJECT: "group/cloudfarm-ui",
  FEEDBACK_GITLAB_TOKEN: "glpat-secret",
};

describe("readFeedbackConfig", () => {
  it("is disabled when FEEDBACK_ENABLED is unset or anything but 'true'", () => {
    expect(readFeedbackConfig({})).toEqual({ enabled: false, reason: "disabled" });
    expect(readFeedbackConfig({ ...full, FEEDBACK_ENABLED: "1" })).toEqual({ enabled: false, reason: "disabled" });
    expect(readFeedbackConfig({ ...full, FEEDBACK_ENABLED: "TRUE" })).toEqual({ enabled: false, reason: "disabled" });
  });

  it("names the first missing GitLab variable", () => {
    expect(readFeedbackConfig({ FEEDBACK_ENABLED: "true" })).toEqual({
      enabled: false,
      reason: "missing FEEDBACK_GITLAB_URL",
    });
    expect(readFeedbackConfig({ ...full, FEEDBACK_GITLAB_TOKEN: "  " })).toEqual({
      enabled: false,
      reason: "missing FEEDBACK_GITLAB_TOKEN",
    });
  });

  it("returns trimmed values and strips a trailing slash from the URL", () => {
    expect(readFeedbackConfig(full)).toEqual({
      enabled: true,
      config: { gitlabUrl: "https://gitlab.example.com", project: "group/cloudfarm-ui", token: "glpat-secret" },
    });
  });
});

describe("loadFeedbackConfig", () => {
  beforeEach(() => resetFeedbackConfigWarnings());

  it("warns once per missing variable, naming it, and never for 'disabled'", () => {
    const warn = vi.fn();
    loadFeedbackConfig({ FEEDBACK_ENABLED: "true" }, warn);
    loadFeedbackConfig({ FEEDBACK_ENABLED: "true" }, warn);
    loadFeedbackConfig({}, warn);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("FEEDBACK_GITLAB_URL");
    expect(warn.mock.calls[0][0]).not.toContain("glpat");
  });

  it("reads process.env by default", () => {
    const saved = { ...process.env };
    Object.assign(process.env, full);
    try {
      expect(loadFeedbackConfig().enabled).toBe(true);
    } finally {
      process.env = saved;
    }
  });
});
