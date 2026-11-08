import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { CreateFootprint, countMetric, gaugeMetric } from "./CreateFootprint";

describe("countMetric", () => {
  it("pluralises on the count and defaults the plural to a trailing s", () => {
    expect(countMetric(1, "node")).toEqual({ value: "1", unit: "node" });
    expect(countMetric(0, "node")).toEqual({ value: "0", unit: "nodes" });
    expect(countMetric(3, "node")).toEqual({ value: "3", unit: "nodes" });
  });

  it("takes an explicit plural for anything a trailing s gets wrong", () => {
    expect(countMetric(2, "policy", "policies").unit).toBe("policies");
  });

  it("separates thousands — a big cluster's node count is still readable", () => {
    expect(countMetric(1240, "node").value).toBe("1,240");
  });
});

describe("gaugeMetric", () => {
  it("keeps the unit fixed and never pluralises it", () => {
    expect(gaugeMetric(1, "vCPU")).toEqual({ value: "1", unit: "vCPU" });
    expect(gaugeMetric(16, "GB RAM")).toEqual({ value: "16", unit: "GB RAM" });
  });

  it("renders 0 rather than an empty slot for an unusable figure", () => {
    expect(gaugeMetric(Number.NaN, "vCPU").value).toBe("0");
  });
});

describe("CreateFootprint", () => {
  it("reads as one phrase per metric — value and unit are separated by a real space", () => {
    // The contract that matters: a CSS-margin gap would produce the
    // textContent "3nodes". Asserted on textContent, not getByText: value and unit are separate
    // elements, and getByText reads an element's own direct text nodes only —
    // it would pass on the broken "3nodes" markup too.
    render(<CreateFootprint metrics={[countMetric(3, "node"), gaugeMetric(12, "vCPU")]} />);
    const metrics = Array.from(document.querySelectorAll('[class*="footprintMetric"]'));
    expect(metrics.map((el) => el.textContent)).toEqual(["3 nodes", "12 vCPU"]);
  });

  it("renders one metric node per entry, in the caller's order", () => {
    render(
      <CreateFootprint
        metrics={[gaugeMetric(2, "vCPU"), gaugeMetric(4, "GB RAM"), gaugeMetric(8, "GB disk")]}
      />,
    );
    const metrics = Array.from(document.querySelectorAll('[class*="footprintMetric"]')).map(
      (el) => el.textContent,
    );
    expect(metrics).toEqual(["2 vCPU", "4 GB RAM", "8 GB disk"]);
  });

  it("renders nothing visible for an empty metric list", () => {
    render(<CreateFootprint metrics={[]} />);
    expect(document.querySelectorAll('[class*="footprintMetric"]')).toHaveLength(0);
  });
});
