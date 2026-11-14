/**
 * @vitest-environment node
 */
/**
 * trove.configurations.test.ts — unit tests for `listConfigurations()`, the
 * paged collection read backing `/database-configurations` (and the create
 * form's / detail dialog's group pickers).
 *
 * Trove caps every page at `configurations_page_size` (20 upstream) and
 * `?limit=` can only LOWER that cap, so a project with more groups than one
 * page needs every page read; the loop reads every page, and these tests pin it.
 *
 * Same three traps as the instances collection, for the same reasons:
 *  - the marker must come from the SERVER'S `next` href;
 *  - `next` is the ONLY termination signal — never a short page;
 *  - Trove's own `links[].href` must never be fetched (they drop the
 *    `/api/openstack/<region>/trove` proxy prefix and 404 on the browser
 *    origin) — only its `marker` is read.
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
import { listConfigurations, type TroveConfiguration } from "./trove";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/trove/v1.0/proj-a-0001";

beforeEach(() => {
  mockApiFetch.mockReset();
});

function configuration(id: string): TroveConfiguration {
  return {
    id,
    name: `cfg-${id}`,
    description: "",
    datastore_name: "MariaDB",
    datastore_version_name: "10.11",
    created: "2024-01-15T08:49:38",
    updated: "2024-01-15T08:59:01",
  };
}

/** A full page of 20, as Trove would return when more remain. */
function fullPage(startIndex: number) {
  return Array.from({ length: 20 }, (_, i) => configuration(`c-${startIndex + i}`));
}

/** A `next` link in Trove's real shape: right host, WRONG path (the proxy
 *  prefix is gone), with the server-computed marker in the query string. */
function nextLink(marker: string) {
  return [
    {
      rel: "next",
      href: `https://openstack.example.com/v1.0/proj-a-0001/configurations?marker=${marker}`,
    },
  ];
}

describe("listConfigurations", () => {
  test("returns the single page when no next link is present", async () => {
    mockApiFetch.mockResolvedValueOnce({ configurations: [configuration("c-1")] });

    const { configurations } = await listConfigurations();

    expect(configurations).toHaveLength(1);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/configurations`);
  });

  test("follows the marker across pages and concatenates every group", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ configurations: fullPage(0), links: nextLink("c-19") })
      .mockResolvedValueOnce({ configurations: fullPage(20), links: nextLink("c-39") })
      .mockResolvedValueOnce({ configurations: [configuration("c-40")] });

    const { configurations } = await listConfigurations();

    expect(configurations).toHaveLength(41);
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    expect(mockApiFetch).toHaveBeenNthCalledWith(1, `${BASE}/configurations`);
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/configurations?marker=c-19`);
    expect(mockApiFetch).toHaveBeenNthCalledWith(3, `${BASE}/configurations?marker=c-39`);
  });

  test("never fetches Trove's own next href — it rebuilds the URL against troveBase()", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ configurations: fullPage(0), links: nextLink("c-19") })
      .mockResolvedValueOnce({ configurations: [configuration("c-20")] });

    await listConfigurations();

    for (const [url] of mockApiFetch.mock.calls) {
      expect(String(url)).toMatch(/^\/api\/openstack\//);
      expect(String(url)).not.toContain("example.com");
      expect(String(url)).not.toContain("https://");
    }
  });

  test("keeps paging on a SHORT page that still carries a next link", async () => {
    // Page length is never the termination signal: `configurations_page_size`
    // is configurable per cloud, so a 3-row page can still have more behind it.
    mockApiFetch
      .mockResolvedValueOnce({
        configurations: [configuration("c-1"), configuration("c-2"), configuration("c-3")],
        links: nextLink("c-3"),
      })
      .mockResolvedValueOnce({ configurations: [configuration("c-4")] });

    const { configurations } = await listConfigurations();

    expect(configurations).toHaveLength(4);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("prefers the server's marker over the page's own maximum id", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        configurations: [configuration("c-05"), configuration("c-99"), configuration("c-40")],
        links: nextLink("c-40"),
      })
      .mockResolvedValueOnce({ configurations: [] });

    await listConfigurations();

    // c-99 is the page's max id; the server said c-40. The server wins.
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/configurations?marker=c-40`);
  });

  test("falls back to the page's maximum id when the next link carries no marker", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        configurations: [configuration("c-05"), configuration("c-99"), configuration("c-40")],
        links: [{ rel: "next", href: "https://openstack.example.com/v1.0/proj-a-0001/configurations" }],
      })
      .mockResolvedValueOnce({ configurations: [] });

    await listConfigurations();

    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/configurations?marker=c-99`);
  });

  test("throws instead of looping or duplicating when the marker does not advance", async () => {
    mockApiFetch.mockResolvedValue({
      configurations: [configuration("c-1")],
      links: nextLink("c-1"),
    });

    // First page accepted, second page's marker repeats -> throw.
    await expect(listConfigurations()).rejects.toThrow(
      "Couldn’t list every configuration group: the next page repeated the previous one.",
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("stops on an empty page even when a next link is present", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ configurations: fullPage(0), links: nextLink("c-19") })
      .mockResolvedValueOnce({ configurations: [], links: nextLink("c-39") });

    const { configurations } = await listConfigurations();

    expect(configurations).toHaveLength(20);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  test("tolerates a response with no configurations key at all", async () => {
    mockApiFetch.mockResolvedValueOnce({});

    const { configurations } = await listConfigurations();

    expect(configurations).toEqual([]);
  });

  test("never sends ?limit= — limit=0 is a hard 500 and limit>default is ignored", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ configurations: fullPage(0), links: nextLink("c-19") })
      .mockResolvedValueOnce({ configurations: [configuration("c-20")] });

    await listConfigurations();

    for (const [url] of mockApiFetch.mock.calls) {
      expect(String(url)).not.toContain("limit");
    }
  });

  test("encodes a marker that needs escaping", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        configurations: [configuration("a b")],
        links: [
          {
            rel: "next",
            href: "https://openstack.example.com/v1.0/proj-a-0001/configurations?marker=a%20b",
          },
        ],
      })
      .mockResolvedValueOnce({ configurations: [] });

    await listConfigurations();

    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/configurations?marker=a%20b`);
  });
});
