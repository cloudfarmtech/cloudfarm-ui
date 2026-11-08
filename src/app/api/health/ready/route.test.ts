// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { GET } from "./route";

const saved = { ...process.env };
beforeEach(() => { process.env = { ...saved }; });
afterEach(() => { process.env = saved; vi.restoreAllMocks(); });

/**
 * Spies on every entry point Node offers for reaching the network: the global
 * `fetch`, and the low-level `http`/`https` module functions that `fetch`,
 * every HTTP client library and a hand-rolled probe are all built on. A guard
 * that only watches `fetch` would miss a `node:http` probe entirely.
 */
function spyOnEveryNetworkEntryPoint() {
  return {
    fetch: vi.spyOn(globalThis, "fetch"),
    httpRequest: vi.spyOn(http, "request"),
    httpGet: vi.spyOn(http, "get"),
    httpsRequest: vi.spyOn(https, "request"),
    httpsGet: vi.spyOn(https, "get"),
  };
}

function expectNoneCalled(spies: Record<string, ReturnType<typeof vi.spyOn>>) {
  for (const [name, spy] of Object.entries(spies)) {
    expect(spy, `${name} must not be called`).not.toHaveBeenCalled();
  }
}

describe("GET /api/health/ready", () => {
  it("is ready when the required configuration is present", async () => {
    process.env.SKYLINE_HOST = "http://localhost:9999";
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status: "ready" });
  });

  it("is not ready, and says which variable is missing", async () => {
    delete process.env.SKYLINE_HOST;
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.status).toBe("not_ready");
    expect(body.reason).toContain("SKYLINE_HOST");
  });

  it("treats an empty string as missing, not merely undefined", async () => {
    process.env.SKYLINE_HOST = "";
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.status).toBe("not_ready");
    expect(body.reason).toContain("SKYLINE_HOST");
  });

  it("never reaches the network on the ready branch", async () => {
    process.env.SKYLINE_HOST = "http://localhost:9999";
    const spies = spyOnEveryNetworkEntryPoint();
    await GET();
    expectNoneCalled(spies);
  });

  it("never reaches the network on the not-ready branch", async () => {
    delete process.env.SKYLINE_HOST;
    const spies = spyOnEveryNetworkEntryPoint();
    await GET();
    expectNoneCalled(spies);
  });

  it("imports nothing but the framework — no module capable of reaching the network", () => {
    const source = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
    const importSpecifiers = [
      ...source.matchAll(/^import\s+.*?from\s+["']([^"']+)["'];?\s*$/gm),
    ].map((match) => match[1]);

    expect(importSpecifiers.length).toBeGreaterThan(0);
    for (const specifier of importSpecifiers) {
      expect(specifier).toBe("next/server");
    }
    // Belt and suspenders against a call that doesn't need a top-level import
    // (a dynamic `import("node:http")`, or `fetch` as a bare global).
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\bimport\s*\(/);
  });
});
