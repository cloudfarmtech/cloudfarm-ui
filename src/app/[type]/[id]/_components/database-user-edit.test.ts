import { describe, expect, it } from "vitest";

import { accessDiff, userUpdateBody } from "./database-user-edit";

const row = { name: "reporting_ro", host: "10.20.%" };

describe("userUpdateBody", () => {
  it("sends only changed keys and never re-sends an unchanged name or host", () => {
    expect(userUpdateBody(row, { name: "reporting_rw", host: "10.20.%", password: "" })).toEqual({ name: "reporting_rw" });
    expect(userUpdateBody(row, { name: "reporting_ro", host: "10.30.%", password: "" })).toEqual({ host: "10.30.%" });
    expect(userUpdateBody(row, { name: "reporting_rw", host: "10.30.%", password: "hunter2000" })).toEqual({
      name: "reporting_rw",
      host: "10.30.%",
      password: "hunter2000",
    });
  });

  it("omits a blank password", () => {
    const body = userUpdateBody(row, { name: "reporting_rw", host: "10.20.%", password: "" });
    expect(body).not.toHaveProperty("password");
  });

  it("returns null when nothing changed", () => {
    expect(userUpdateBody(row, { name: "reporting_ro", host: "10.20.%", password: "" })).toBeNull();
    expect(userUpdateBody(row, { name: "  reporting_ro ", host: " 10.20.% ", password: "" })).toBeNull();
  });

  it("reads a blank host as the default %", () => {
    expect(userUpdateBody(row, { name: "reporting_ro", host: "", password: "" })).toEqual({ host: "%" });
    expect(userUpdateBody({ name: "app_rw", host: "%" }, { name: "app_rw", host: "", password: "" })).toBeNull();
  });
});

describe("accessDiff", () => {
  it("splits additions and removals and ignores order", () => {
    expect(accessDiff(["a", "b"], ["c", "a"])).toEqual({ grant: ["c"], revoke: ["b"] });
    expect(accessDiff(["a", "b"], ["b", "a"])).toEqual({ grant: [], revoke: [] });
    expect(accessDiff([], ["x", "y"])).toEqual({ grant: ["x", "y"], revoke: [] });
  });
});
