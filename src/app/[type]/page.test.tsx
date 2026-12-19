/**
 * page.test.tsx — `/[type]` answers a slug with no list page with a 404,
 * before the session gate, so a server render carries the 404 status.
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const params = { type: "servers" };
vi.mock("next/navigation", () => ({
  useParams: () => params,
  useRouter: () => ({ replace: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/auth", () => ({ getSession: () => null }));

import ResourceListPage from "./page";

describe("ResourceListPage", () => {
  it.each(["foo", "constructor"])("is a 404 for `%s`", (type) => {
    params.type = type;
    expect(() => render(<ResourceListPage />)).toThrow("NEXT_NOT_FOUND");
  });

  it.each(["servers", "networks", "key-pairs", "instance-snapshots"])("is no 404 for `%s`", (type) => {
    params.type = type;
    expect(() => render(<ResourceListPage />)).not.toThrow();
  });
});
