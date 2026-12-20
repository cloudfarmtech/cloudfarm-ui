/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  isValidClusterName,
  validateK8sCreate,
  WORKER_COUNT_MAX,
} from "./k8s-create-validate";
import { isValidCidr } from "@/lib/validation/field-rules";
import type { K8sCreateValidationInput } from "./k8s-create-validate";

const base: K8sCreateValidationInput = {
  name: "k8s-prod-eu", templateId: "00000000-1111-4222-8333-444444444444", masterCount: 3,
  nodeCount: "3", autoscale: false, minNodes: "3", maxNodes: "6",
  cidrs: ["10.0.0.0/8"],
  netMode: "auto", networkId: "", subnetId: "", subnetCidr: "10.0.0.0/24",
  octaviaProvider: "amphora",
  bootSize: "30", etcdDedicated: false, etcdSize: "20",
  touched: true,
};

describe("isValidClusterName", () => {
  // Conservative RFC1123-label: lowercase alnum + hyphen, starts with a letter,
  // ends alphanumeric, <= 30 chars. The CAPI-helm driver truncates the (sanitized)
  // cluster name to exactly 30 chars before deriving the Helm release name
  // (driver.py _generate_release_name, see k8s-create-validate.ts comment).
  it.each(["k8s-prod-eu", "dummy", "a", "web-01", "a".repeat(30)])("accepts %s", (n) => {
    expect(isValidClusterName(n)).toBe(true);
  });
  it.each(["", "K8S", "prod_eu", "-lead", "trail-", "1num", "a".repeat(31), "имя"])(
    "rejects %s", (n) => { expect(isValidClusterName(n)).toBe(false); });
});

describe("isValidCidr", () => {
  it.each(["10.0.0.0/8", "192.168.1.0/24", "0.0.0.0/0"])("accepts %s", (c) => {
    expect(isValidCidr(c, "4")).toBe(true);
  });
  // "" is the fail-open guard: the shared `cidrError` treats blank as
  // acceptable (emptiness is `requiredError`'s message), so this predicate has
  // to keep saying `false` for its own callers.
  it.each(["10.0.0.0", "300.0.0.0/8", "10.0.0.0/33", "abc/8", "", "   "])("rejects %s", (c) => {
    expect(isValidCidr(c, "4")).toBe(false);
  });
});

describe("validateK8sCreate", () => {
  it("passes a sane input", () => {
    const r = validateK8sCreate(base);
    expect(r.ok).toBe(true);
    expect(r.fields).toEqual({});
    expect(r.shown).toEqual({});
  });

  it("requires a valid name, on the NAME field", () => {
    const empty = validateK8sCreate({ ...base, name: "" });
    expect(empty.fields.name).toBe("Cluster name is required");
    expect(empty.cluster).toBe("Cluster name is required");

    // A name that is present but malformed attributes to the name field too, not
    // only to the CTA line.
    const bad = validateK8sCreate({ ...base, name: "Bad_Name" });
    expect(bad.fields.name).toMatch(/lowercase/);
    expect(bad.cluster).toBe(bad.fields.name);
  });

  // A 260-character name: length gets its own precise message rather than the
  // whole charset sentence.
  it("reports an over-long name by length", () => {
    const r = validateK8sCreate({ ...base, name: "a".repeat(260) });
    expect(r.fields.name).toBe("Cluster name must be 30 characters or fewer");
  });

  // The charset rule already excludes emoji (lowercase letters, digits and
  // hyphens only), so no separate astral rule applies here.
  it("refuses an emoji name through the charset rule", () => {
    const r = validateK8sCreate({ ...base, name: "vt-🚀-emoji" });
    expect(r.ok).toBe(false);
    expect(r.fields.name).toBe(
      "Use lowercase letters, digits and hyphens; start with a letter (max 30)",
    );
  });

  it("requires a template, on the version field", () => {
    const r = validateK8sCreate({ ...base, templateId: "" });
    expect(r.fields.templateId).toBe("Select a Kubernetes version");
    expect(r.cluster).toBe("Select a Kubernetes version");
  });

  it("rejects non-1/3 master counts", () => {
    expect(validateK8sCreate({ ...base, masterCount: 2 as never }).controlplane).toBeTruthy();
  });

  /* ---------------------------------------------------------------------- *
   * The worker-count ceiling: `999999999` is refused.                       *
   * ---------------------------------------------------------------------- */
  it("refuses a worker count above the ceiling", () => {
    const r = validateK8sCreate({ ...base, nodeCount: "999999999" });
    expect(r.ok).toBe(false);
    expect(r.fields.nodeCount).toBe(`Worker count must be between 1 and ${WORKER_COUNT_MAX}`);
    expect(r.workers).toBe(r.fields.nodeCount);
  });

  it("accepts a worker count exactly at the ceiling and refuses one above it", () => {
    expect(validateK8sCreate({ ...base, nodeCount: String(WORKER_COUNT_MAX) }).ok).toBe(true);
    expect(validateK8sCreate({ ...base, nodeCount: String(WORKER_COUNT_MAX + 1) }).ok).toBe(false);
  });

  it("applies the same ceiling to the autoscaler bounds", () => {
    const r = validateK8sCreate({
      ...base, autoscale: true, minNodes: "1", maxNodes: "999999999",
    });
    expect(r.ok).toBe(false);
    expect(r.fields.maxNodes).toBe(`Maximum nodes must be between 1 and ${WORKER_COUNT_MAX}`);
  });

  it("requires node count >= 1, on the worker-count field", () => {
    const r = validateK8sCreate({ ...base, nodeCount: "0" });
    expect(r.fields.nodeCount).toBe(`Worker count must be between 1 and ${WORKER_COUNT_MAX}`);
    expect(validateK8sCreate({ ...base, nodeCount: "-1" }).ok).toBe(false);
    expect(validateK8sCreate({ ...base, nodeCount: "abc" }).ok).toBe(false);
    expect(validateK8sCreate({ ...base, nodeCount: "" }).fields.nodeCount).toBe(
      "Worker count is required",
    );
  });

  /* ---------------------------------------------------------------------- *
   * Fractions are refused, not rounded by the client before any rule runs.  *
   * ---------------------------------------------------------------------- */
  it("refuses a fractional worker count instead of rounding it", () => {
    const r = validateK8sCreate({ ...base, nodeCount: "1.5" });
    expect(r.ok).toBe(false);
    expect(r.fields.nodeCount).toBe("Worker count must be an integer");
  });

  it("refuses a fractional boot volume size instead of rounding it", () => {
    const r = validateK8sCreate({ ...base, bootSize: "1.5" });
    expect(r.ok).toBe(false);
    expect(r.fields.bootSize).toBe("Boot volume size (GB) must be an integer");
  });

  // `1.0` IS the integer 1 — the rule is about the value, not the notation.
  it("accepts an integer written with a decimal point", () => {
    expect(validateK8sCreate({ ...base, nodeCount: "3.0", bootSize: "30.0" }).ok).toBe(true);
  });

  it("names the field by the label the operator can see (Desired count under autoscaling)", () => {
    const r = validateK8sCreate({ ...base, autoscale: true, nodeCount: "1.5" });
    expect(r.fields.nodeCount).toBe("Desired count must be an integer");
  });

  it("validates autoscale bounds min<=desired<=max, min>=1", () => {
    expect(validateK8sCreate({ ...base, autoscale: true, minNodes: "0" }).fields.minNodes)
      .toBeTruthy();
    expect(validateK8sCreate({ ...base, autoscale: true, minNodes: "4", maxNodes: "2" }).fields.maxNodes)
      .toBe("Maximum nodes must be greater than or equal to minimum");
    expect(
      validateK8sCreate({ ...base, autoscale: true, minNodes: "4", maxNodes: "8", nodeCount: "3" })
        .fields.nodeCount,
    ).toBe("Desired count must be between the minimum and maximum");
    expect(
      validateK8sCreate({ ...base, autoscale: true, minNodes: "1", maxNodes: "6", nodeCount: "3" }).ok,
    ).toBe(true);
  });

  // The API endpoint is always public, so a chip is always live input — a
  // malformed range is never harmless.
  it("always validates CIDR chips", () => {
    expect(validateK8sCreate({ ...base, cidrs: ["nope"] }).networking).toBe("“nope” is not a valid CIDR");
    expect(validateK8sCreate({ ...base, cidrs: ["nope"] }).ok).toBe(false);
    expect(validateK8sCreate({ ...base, cidrs: [] }).ok).toBe(true);
  });

  // The OVN Octavia driver rejects `allowed_cidrs` outright (UnsupportedOptionError),
  // so the combination is blocked outright rather than left to fail at Magnum.
  it("blocks OVN with any allowed API source range", () => {
    const r = validateK8sCreate({ ...base, octaviaProvider: "ovn", cidrs: ["10.0.0.0/8"] });
    expect(r.ok).toBe(false);
    expect(r.fields.apiCidrs).toBe("OVN doesn't support restricting the API by source range");
    expect(r.networking).toBe(r.fields.apiCidrs);
  });

  it("accepts OVN with no allowed API source ranges", () => {
    expect(validateK8sCreate({ ...base, octaviaProvider: "ovn", cidrs: [] }).ok).toBe(true);
  });

  it("leaves Amphora unaffected by any allowed API source ranges", () => {
    const r = validateK8sCreate({
      ...base, octaviaProvider: "amphora", cidrs: ["10.0.0.0/8", "192.168.0.0/16"],
    });
    expect(r.ok).toBe(true);
    expect(r.fields.apiCidrs).toBeUndefined();
  });

  it("requires network+subnet in existing mode, CIDR in auto mode", () => {
    expect(validateK8sCreate({ ...base, netMode: "existing" }).networking).toBe("Select a network");
    expect(validateK8sCreate({ ...base, netMode: "existing", networkId: "n1" }).networking).toBe("Select a subnet");
    expect(validateK8sCreate({ ...base, netMode: "existing", networkId: "n1", subnetId: "s1" }).ok).toBe(true);
    const bad = validateK8sCreate({ ...base, subnetCidr: "bad" });
    expect(bad.fields.subnetCidr).toBe("Node subnet CIDR must be a valid IPv4 CIDR");
    expect(bad.networking).toBe(bad.fields.subnetCidr);
    // The fail-open case: a blank CIDR in auto mode must still block.
    expect(validateK8sCreate({ ...base, subnetCidr: "" }).fields.subnetCidr).toBe(
      "Node subnet CIDR is required",
    );
  });

  it("validates storage sizes", () => {
    expect(validateK8sCreate({ ...base, bootSize: "0" }).storage)
      .toBe("Boot volume size (GB) must be at least 1");
    expect(validateK8sCreate({ ...base, etcdDedicated: true, etcdSize: "0" }).storage)
      .toBe("etcd volume size (GB) must be at least 1");
  });

  /* ---------------------------------------------------------------------- *
   * Reveal policy — emptiness waits for a blocked submit, a refused input   *
   * never does (docs/UI-CONVENTIONS.md, "Field validation").                *
   * ---------------------------------------------------------------------- */
  describe("reveal policy", () => {
    it("shows nothing on a pristine form, but still reports it invalid", () => {
      const r = validateK8sCreate({ ...base, name: "", touched: false });
      expect(r.ok).toBe(false);
      expect(r.fields.name).toBe("Cluster name is required");
      expect(r.shown).toEqual({});
      expect(r.cluster).toBeUndefined();
    });

    it("marks a refused value immediately, without waiting for a submit", () => {
      const r = validateK8sCreate({ ...base, nodeCount: "999999999", touched: false });
      expect(r.shown.nodeCount).toBe(r.fields.nodeCount);
      expect(r.workers).toBe(r.fields.nodeCount);
    });

    it("reveals the emptiness message once a submit has been blocked", () => {
      const r = validateK8sCreate({ ...base, name: "", touched: true });
      expect(r.shown.name).toBe("Cluster name is required");
    });
  });
});
