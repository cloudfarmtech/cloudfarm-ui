/**
 * @vitest-environment node
 */
/**
 * trove.instances.test.ts — unit tests for `listInstances()`, the paged
 * collection read backing `/databases`.
 *
 * This is the one piece of real control flow in the Trove client, and the one
 * place a silent correctness bug is cheap to introduce. Trove caps every page
 * at `instances_page_size` and `?limit=` can only LOWER that cap, so an
 * unpaged request truncates a large project into a list that looks complete.
 *
 * Three specific traps are pinned below, because each one produces a wrong
 * list that no smoke test would notice:
 *  - the marker must come from the SERVER'S `next` href, not the last array
 *    element — pages are cut on `id` ASC but serialized `created` DESC, so the
 *    last element is an arbitrary point in id order;
 *  - `next` is the ONLY termination signal — inferring the end from a page
 *    shorter than the upstream default 20 truncates any cloud configured
 *    with a smaller page size;
 *  - Trove's own `links[].href` must never be fetched (they drop the proxy
 *    prefix and 404 on the browser origin) — only its `marker` is read.
 *
 * Mocks `apiFetch` and `troveBase` so tests run without a browser or network.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  troveBase: () => "/api/openstack/RegionOne/trove/v1.0/proj-a-0001",
  serviceBase: () => "/api/openstack/RegionOne/trove/v1.0",
}));

import { apiFetch } from "@/lib/api";
import { createInstance, listInstances, type TroveInstance } from "./trove";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/trove/v1.0/proj-a-0001";

beforeEach(() => {
  mockApiFetch.mockReset();
});

function instance(id: string): TroveInstance {
  return {
    id,
    name: `db-${id}`,
    status: "ACTIVE",
    datastore: { type: "MariaDB", version: "10.11" },
    flavor: { id: "flavor-1" },
    created: "2026-06-14T09:12:00Z",
  };
}

/** A full page of 20, as Trove would return when more remain. */
function fullPage(startIndex: number) {
  return Array.from({ length: 20 }, (_, i) => instance(`i-${startIndex + i}`));
}

/** A `next` link in Trove's real shape: right host, WRONG path (the proxy
 *  prefix is gone), with the server-computed marker in the query string.
 *  If the loop ever fetched this href, the assertions below would catch it. */
function nextLink(marker: string) {
  return [
    {
      rel: "next",
      href: `https://openstack.example.com/v1.0/proj-a-0001/instances/detail?marker=${marker}`,
    },
  ];
}

describe("listInstances — single page", () => {
  test("issues one unmarked request and returns its rows when no next link", async () => {
    mockApiFetch.mockResolvedValueOnce({ instances: [instance("i-1"), instance("i-2")] });

    const { instances } = await listInstances();

    expect(instances.map((i) => i.id)).toEqual(["i-1", "i-2"]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/instances/detail`);
  });

  test("an empty project resolves to an empty array, not an error", async () => {
    mockApiFetch.mockResolvedValueOnce({ instances: [] });

    const { instances } = await listInstances();

    expect(instances).toEqual([]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  test("a full page with NO next link terminates — Trove only emits next when more remain", async () => {
    mockApiFetch.mockResolvedValueOnce({ instances: fullPage(0) });

    const { instances } = await listInstances();

    expect(instances).toHaveLength(20);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });
});

describe("listInstances — marker loop", () => {
  test("pages past the 20-row cap and concatenates every page", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ instances: fullPage(0), links: nextLink("i-19") })
      .mockResolvedValueOnce({ instances: [instance("i-20"), instance("i-21")] });

    const { instances } = await listInstances();

    expect(instances).toHaveLength(22);
    expect(instances[20].id).toBe("i-20");
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("pages by the marker Trove computed, and never fetches Trove's href", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ instances: fullPage(0), links: nextLink("i-19") })
      .mockResolvedValueOnce({ instances: [instance("i-20")] });

    await listInstances();

    // Second call = the proxy-prefixed base + the marker lifted out of the
    // href's query string, NOT the bare openstack.example.com href itself.
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/instances/detail?marker=i-19`);
    for (const [url] of mockApiFetch.mock.calls) {
      expect(String(url)).toContain("/api/openstack/RegionOne/trove");
      expect(String(url)).not.toContain("openstack.example.com");
    }
  });

  test("uses the SERVER'S marker, not the last array element, when the page is created-DESC", async () => {
    // The regression this guards: `InstancesView.data()` re-sorts each page by
    // `created` DESC before serializing, while pages are CUT on `id` ASC. So
    // the last element of the array is the page's oldest-created row — an
    // arbitrary point in id order. Paging from it would both skip and
    // duplicate rows.
    const shuffled = [instance("i-05"), instance("i-19"), instance("i-01")];
    mockApiFetch
      .mockResolvedValueOnce({ instances: shuffled, links: nextLink("i-19") })
      .mockResolvedValueOnce({ instances: [] });

    await listInstances();

    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/instances/detail?marker=i-19`);
  });

  test("falls back to the page's MAX id when the next link carries no marker", async () => {
    const shuffled = [instance("i-05"), instance("i-19"), instance("i-01")];
    mockApiFetch
      .mockResolvedValueOnce({
        instances: shuffled,
        links: [{ rel: "next", href: "https://openstack.example.com/v1.0/p/instances/detail" }],
      })
      .mockResolvedValueOnce({ instances: [] });

    await listInstances();

    // i-19, not i-01 (the last element).
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/instances/detail?marker=i-19`);
  });

  test("percent-encodes the marker it sends", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        instances: fullPage(0),
        links: [
          {
            rel: "next",
            href: `https://openstack.example.com/v1.0/p/instances/detail?marker=${encodeURIComponent("i d/19")}`,
          },
        ],
      })
      .mockResolvedValueOnce({ instances: [] });

    await listInstances();

    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      `${BASE}/instances/detail?marker=${encodeURIComponent("i d/19")}`,
    );
  });

  test("keeps paging on a SHORT page that still advertises next — page size is per-deployment", async () => {
    // The regression this guards: inferring "last page" from a page shorter
    // than the upstream default 20 silently truncates any cloud configured
    // with a smaller `instances_page_size`. `next` is the only authority.
    mockApiFetch
      .mockResolvedValueOnce({ instances: [instance("i-1"), instance("i-2")], links: nextLink("i-2") })
      .mockResolvedValueOnce({ instances: [instance("i-3")] });

    const { instances } = await listInstances();

    expect(instances.map((i) => i.id)).toEqual(["i-1", "i-2", "i-3"]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("throws when the marker would not advance, instead of a duplicated list", async () => {
    // Defensive against a server echoing the same marker forever.
    mockApiFetch.mockResolvedValue({ instances: fullPage(0), links: nextLink("i-19") });

    await expect(listInstances()).rejects.toThrow(
      "Couldn’t list every database instance: the next page repeated the previous one.",
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("a links array without a next rel terminates the loop", async () => {
    mockApiFetch.mockResolvedValueOnce({
      instances: fullPage(0),
      links: [{ rel: "self", href: "https://openstack.example.com/v1.0/p/instances/detail" }],
    });

    const { instances } = await listInstances();

    expect(instances).toHaveLength(20);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  test("is bounded — an always-advancing next link THROWS at the page cap instead of truncating", async () => {
    let n = 0;
    mockApiFetch.mockImplementation(async () => {
      n++;
      return { instances: fullPage(n * 20), links: nextLink(`i-${n * 20 + 19}`) };
    });

    await expect(listInstances()).rejects.toThrow(
      "Couldn’t list every database instance: stopped after 1000 pages.",
    );
    expect(mockApiFetch.mock.calls.length).toBe(1000);
  });
});

describe("createInstance", () => {
  test("POSTs to the project-scoped /instances collection, wrapping the body", async () => {
    mockApiFetch.mockResolvedValueOnce({ instance: instance("i-new") });

    const { instance: created } = await createInstance({ name: "buzz", flavorRef: "f-1" });

    expect(created.id).toBe("i-new");
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/instances`, {
      method: "POST",
      body: JSON.stringify({ instance: { name: "buzz", flavorRef: "f-1" } }),
    });
  });

  test("targets the collection root, NOT the /detail read path", async () => {
    // `listInstances` reads `/instances/detail`; a create must not inherit it.
    mockApiFetch.mockResolvedValueOnce({ instance: instance("i-new") });

    await createInstance({ name: "buzz" });

    const [url] = mockApiFetch.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/instances`);
    expect(String(url)).not.toContain("/detail");
  });
});
