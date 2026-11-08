// @vitest-environment node
import { describe, expect, it } from "vitest";
import { describeBrowser, fenceFor, renderIssue, uiVersion } from "./issue";
import type { FeedbackBody } from "./validate";

const body: FeedbackBody = {
  type: "bug",
  title: "Volume list does not refresh",
  description: "Deleted a volume.\nThe row stayed.",
  cluster: "cloud.example.com",
  user_agent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
};

const reporter = { user: "demo-user", project: "demo" };

describe("uiVersion", () => {
  it("renders version and artifact id, version alone, or development", () => {
    expect(uiVersion({ version: "0.4.2", artifact_id: "main-190-abc1234" })).toBe("0.4.2 (main-190-abc1234)");
    expect(uiVersion({ version: "0.4.2", artifact_id: null })).toBe("0.4.2");
    expect(uiVersion({ version: null, artifact_id: null })).toBe("development");
  });
});

describe("describeBrowser", () => {
  it("names family, major version and OS", () => {
    expect(describeBrowser(body.user_agent)).toBe("Chrome 140 on macOS");
    expect(
      describeBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0"),
    ).toBe("Firefox 128 on Windows");
    expect(
      describeBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15"),
    ).toBe("Safari 17 on macOS");
    expect(
      describeBrowser("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0"),
    ).toBe("Edge 140 on Windows");
  });

  it("falls back to the raw string cut to 120, or unknown", () => {
    expect(describeBrowser("")).toBe("unknown");
    const odd = "SomeBot/1.0 " + "x".repeat(200);
    expect(describeBrowser(odd)).toBe(odd.slice(0, 120));
  });
});

describe("fenceFor", () => {
  it("is three backticks unless the text contains a longer run", () => {
    expect(fenceFor("plain")).toBe("```");
    expect(fenceFor("has ``` inside")).toBe("````");
    expect(fenceFor("has ````` five")).toBe("``````");
  });
});

describe("renderIssue", () => {
  it("builds the title, labels and description, always with the Reporter line", () => {
    const issue = renderIssue(body, { reporter, version: "0.4.2 (main-190-abc1234)" });
    expect(issue.title).toBe("[bug] cloud.example.com: Volume list does not refresh");
    expect(issue.labels).toBe("feedback::bug,from-ui");
    expect(issue.description).toBe(
      [
        "**Type:** Bug report",
        "**Cluster:** cloud.example.com",
        "**UI version:** 0.4.2 (main-190-abc1234)",
        "**Browser:** Chrome 140 on macOS",
        "**Reporter:** demo-user / project demo",
        "",
        "**Description**",
        "",
        " ```text",
        " Deleted a volume.",
        " The row stayed.",
        " ```",
        "",
      ].join("\n"),
    );
  });

  it("labels a feature and keeps the Reporter line", () => {
    const issue = renderIssue({ ...body, type: "feature" }, { reporter, version: "x" });
    expect(issue.title.startsWith("[feature] ")).toBe(true);
    expect(issue.labels).toBe("feedback::feature,from-ui");
    expect(issue.description).toContain("**Type:** Feature request\n");
    expect(issue.description).toContain("**Reporter:** demo-user / project demo\n");
  });

  // `verifySession` falls back to an empty project when the profile carries
  // none; without this the Reporter line would trail a dangling "/ project ".
  it("renders just the user when the project is empty", () => {
    const issue = renderIssue(body, { reporter: { user: "demo-user", project: "" }, version: "x" });
    expect(issue.description).toContain("**Reporter:** demo-user\n");
    expect(issue.description).not.toContain("/ project");
  });

  it("indents the fence and every line of the user's text by one space", () => {
    const hostile = { ...body, description: "/confidential\n@owner look\n```\n/close" };
    const issue = renderIssue(hostile, { reporter, version: "x" });
    expect(issue.description).toContain("\n ````text\n /confidential\n @owner look\n ```\n /close\n ````\n");

    // No line of the user's text begins at column 0 — the property the legacy
    // (pre-16.7) GitLab quick-action extractor depends on the absence of.
    const renderedLines = issue.description.split("\n");
    for (const line of hostile.description.split("\n")) {
      expect(renderedLines).not.toContain(line);
      expect(renderedLines).toContain(` ${line}`);
    }
  });

  it("flattens newlines in the title and cuts the user's part so the line fits 255", () => {
    const long = { ...body, title: "a\nb  c " + "x".repeat(300) };
    const issue = renderIssue(long, { reporter, version: "x" });
    expect(issue.title.length).toBe(255);
    expect(issue.title.startsWith("[bug] cloud.example.com: a b c ")).toBe(true);
    expect(issue.title).not.toContain("\n");
  });

  it("uses the build info when no version is given", () => {
    expect(renderIssue(body, { reporter }).description).toContain("**UI version:** development");
  });
});
