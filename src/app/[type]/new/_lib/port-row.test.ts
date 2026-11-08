/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { fixedIpText, portDisplayName, portRowDescription } from "./port-row";

/**
 * port-row display helpers for the attach picker.
 *
 *  fixedIpText:        0 → "no fixed IP" · 1 → the IP · N → "first +N more"
 *  portRowDescription: "<subnet> (<cidr>) · <ips>" with graceful prefix omission.
 */

describe("fixedIpText", () => {
  it("0 fixed IPs → 'no fixed IP'", () => {
    expect(fixedIpText([])).toBe("no fixed IP");
  });

  it("1 fixed IP → the IP itself", () => {
    expect(fixedIpText(["10.0.0.5"])).toBe("10.0.0.5");
  });

  it("2 fixed IPs → 'first +1 more'", () => {
    expect(fixedIpText(["10.0.0.5", "10.0.0.6"])).toBe("10.0.0.5 +1 more");
  });

  it("many fixed IPs → 'first +N more' counts the remainder", () => {
    expect(fixedIpText(["a", "b", "c", "d"])).toBe("a +3 more");
  });
});

describe("portRowDescription", () => {
  it("joins subnet, cidr, and IP text when all are present", () => {
    expect(
      portRowDescription({
        subnet: "private-subnet",
        cidr: "10.0.0.0/24",
        ips: ["10.0.0.5"],
      }),
    ).toBe("private-subnet (10.0.0.0/24) · 10.0.0.5");
  });

  it("omits the (cidr) when cidr is unknown but subnet is known", () => {
    expect(
      portRowDescription({ subnet: "private-subnet", ips: ["10.0.0.5"] }),
    ).toBe("private-subnet · 10.0.0.5");
  });

  it("omits the whole subnet/cidr prefix when subnet is unknown", () => {
    expect(portRowDescription({ ips: ["10.0.0.5"] })).toBe("10.0.0.5");
  });

  it("omits the prefix when subnet is blank", () => {
    expect(
      portRowDescription({ subnet: "", cidr: "10.0.0.0/24", ips: ["10.0.0.5"] }),
    ).toBe("10.0.0.5");
  });

  it("falls back to 'no fixed IP' with no subnet and no IPs", () => {
    expect(portRowDescription({ ips: [] })).toBe("no fixed IP");
  });

  it("combines a known subnet with the multi-IP summary", () => {
    expect(
      portRowDescription({
        subnet: "private-subnet",
        cidr: "10.0.0.0/24",
        ips: ["10.0.0.5", "10.0.0.6", "10.0.0.7"],
      }),
    ).toBe("private-subnet (10.0.0.0/24) · 10.0.0.5 +2 more");
  });
});

describe("portDisplayName", () => {
  it("uses the port's own name when it has one", () => {
    expect(portDisplayName({ name: "db-vip", id: "00000000-1111-4222-8333-444444444444" })).toEqual({
      text: "db-vip",
      named: true,
    });
  });

  it("falls back to the short id — never the bare UUID — when it has none", () => {
    for (const name of [undefined, null, "", "   "]) {
      expect(portDisplayName({ name, id: "00000000-1111-4222-8333-444444444444" })).toEqual({
        text: "00000000",
        named: false,
      });
    }
  });

  it("trims a padded name rather than treating it as absent", () => {
    expect(portDisplayName({ name: "  db-vip  ", id: "00000000-1111-4222" })).toEqual({
      text: "db-vip",
      named: true,
    });
  });
});
