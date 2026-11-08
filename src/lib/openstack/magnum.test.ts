/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { templateKubeVersion, sortTemplatesNewestFirst } from "./magnum";
import type { ClusterTemplate } from "./magnum";

const t = (name: string, kube_tag?: string): ClusterTemplate =>
  ({ uuid: name, name, hidden: false, labels: kube_tag ? { kube_tag } : {} }) as ClusterTemplate;

describe("templateKubeVersion", () => {
  it("prefers the kube_tag label", () => {
    expect(templateKubeVersion(t("anything", "v1.29.3"))).toBe("1.29.3");
  });
  it("falls back to parsing the template name", () => {
    expect(templateKubeVersion(t("Kubernetes v1.31.2"))).toBe("1.31.2");
  });
  it("returns empty string when no version is derivable", () => {
    expect(templateKubeVersion(t("custom-template"))).toBe("");
  });
});

describe("sortTemplatesNewestFirst", () => {
  it("sorts by semantic version descending", () => {
    const sorted = sortTemplatesNewestFirst([
      t("Kubernetes v1.28.9", "v1.28.9"),
      t("Kubernetes v1.31.2", "v1.31.2"),
      t("Kubernetes v1.29.3", "v1.29.3"),
    ]);
    expect(sorted.map((x) => x.name)).toEqual([
      "Kubernetes v1.31.2", "Kubernetes v1.29.3", "Kubernetes v1.28.9",
    ]);
  });
});
