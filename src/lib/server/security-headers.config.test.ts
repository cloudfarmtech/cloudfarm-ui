/**
 * @vitest-environment node
 *
 * next.config.ts must actually serve the policy. The list being correct in
 * security-headers.ts says nothing about whether anything sends it.
 */
import { describe, it, expect } from "vitest";
import nextConfig from "../../../next.config";
import { BASELINE_HEADERS } from "./security-headers";

describe("next.config.ts headers()", () => {
  it("is configured", () => {
    expect(typeof nextConfig.headers).toBe("function");
  });

  it("applies the baseline to every path", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source === "/(.*)");
    expect(all).toBeDefined();
    expect(all!.headers).toEqual([...BASELINE_HEADERS]);
  });
});
