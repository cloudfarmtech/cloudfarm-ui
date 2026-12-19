/**
 * page.test.tsx — `/[type]/[id]` dispatches to a detail client by slug and
 * answers every other slug with a 404: a list-only type and a slug that is no
 * type at all no longer fall through to the instance detail page.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const params = { type: "servers", id: "x" };
vi.mock("next/navigation", () => ({
  useParams: () => params,
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("./_components/ServerDetailClient", () => ({ ServerDetailClient: () => <p>server detail</p> }));
vi.mock("./_components/NetworksDetailClient", () => ({ NetworksDetailClient: () => <p>network detail</p> }));

import ResourceDetailPage from "./page";

describe("ResourceDetailPage", () => {
  beforeEach(() => {
    params.type = "servers";
  });

  it("renders the instance detail for `servers`", () => {
    render(<ResourceDetailPage />);
    expect(screen.getByText("server detail")).toBeInTheDocument();
  });

  it("renders the matching detail client for another registered type", () => {
    params.type = "networks";
    render(<ResourceDetailPage />);
    expect(screen.getByText("network detail")).toBeInTheDocument();
  });

  it.each(["key-pairs", "flavors", "foo", "constructor"])("is a 404 for `%s`", (type) => {
    params.type = type;
    expect(() => render(<ResourceDetailPage />)).toThrow("NEXT_NOT_FOUND");
  });
});
