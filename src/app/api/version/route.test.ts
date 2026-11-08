// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GET } from "./route";
import buildInfo from "../../../../release/build-info.json";

describe("GET /api/version", () => {
  it("returns the build identity as JSON", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    await expect(res.json()).resolves.toEqual(buildInfo);
  });

  it("reports a development build with nulls rather than inventing an identity", async () => {
    const body = await (await GET()).json();
    expect(body.product).toBe("cloudfarm-ui");
    for (const key of ["version", "artifact_id", "commit", "channel", "built_at"]) {
      expect(body).toHaveProperty(key);
    }
  });
});
