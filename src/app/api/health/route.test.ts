// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("GET /api/health", () => {
  it("is 200 and healthy", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status: "healthy" });
  });

  it("does not depend on configuration", async () => {
    const saved = { ...process.env };
    delete process.env.SKYLINE_PROXY_TARGET;
    delete process.env.SKYLINE_HOST;
    try {
      expect((await GET()).status).toBe(200);
    } finally {
      process.env = saved;
    }
  });
});
