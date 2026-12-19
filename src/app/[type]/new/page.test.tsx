/**
 * page.test.tsx — `/[type]/new` answers a slug with no create client with a
 * 404, before the session gate, so a server render carries the 404 status.
 */
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const params = { type: "networks" };
vi.mock("next/navigation", () => ({
  useParams: () => params,
  useRouter: () => ({ replace: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/auth", () => ({ getSession: () => null }));

import CreateResourcePage from "./page";

describe("CreateResourcePage", () => {
  it.each(["networks", "key-pairs", "foo", "constructor"])("is a 404 for `%s`", (type) => {
    params.type = type;
    expect(() => render(<CreateResourcePage />)).toThrow("NEXT_NOT_FOUND");
  });

  it.each(["servers", "volumes", "images", "load-balancers", "k8s", "databases"])(
    "renders nothing but no 404 for `%s` while the session resolves",
    (type) => {
      params.type = type;
      expect(() => render(<CreateResourcePage />)).not.toThrow();
    },
  );
});
