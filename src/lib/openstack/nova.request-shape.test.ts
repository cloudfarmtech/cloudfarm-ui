/**
 * @vitest-environment node
 */
/**
 * nova.request-shape.test.ts — characterization of the exact request each
 * remaining Nova client function sends: path, method, body and headers.
 *
 * `apiFetch` and `serviceBase` are mocked; responses are minimal because only
 * the outgoing request is under test.
 */

import { vi, it, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn(() => "/api/openstack/RegionOne/nova/v2.1"),
}));

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import { resetCoalesceForTests } from "./coalesce";
import {
  addServerTag,
  createServerGroup,
  deleteServerGroup,
  getConsoleOutput,
  getQuotaSetDetail,
  listInstanceActions,
  listInterfaces,
  listServers,
  listVolumeAttachments,
  serverAction,
} from "./nova";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/nova/v2.1";
const MV_279 = { "X-OpenStack-Nova-API-Version": "2.79" };

/** The url and init of the n-th apiFetch call, with the body parsed back. */
function call(n = 0): { url: string; init: Record<string, unknown>; body: unknown } {
  const [url, init] = mockApiFetch.mock.calls[n] as [string, Record<string, unknown>?];
  const { body, ...rest } = init ?? {};
  return {
    url,
    init: rest,
    body: body === undefined ? undefined : JSON.parse(body as string),
  };
}

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
  vi.mocked(serviceBase).mockClear();
  resetCoalesceForTests();
});

describe("getQuotaSetDetail", () => {
  it("GETs /os-quota-sets/{project}/detail with the 2.79 microversion and no body", async () => {
    await getQuotaSetDetail("proj-1");

    expect(serviceBase).toHaveBeenCalledWith("nova");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/os-quota-sets/proj-1/detail`, {
      headers: MV_279,
    });
  });

  it("percent-encodes the project id as one path segment", async () => {
    await getQuotaSetDetail("a b/c");

    expect(call().url).toBe(`${BASE}/os-quota-sets/a%20b%2Fc/detail`);
  });
});

describe("createServerGroup", () => {
  it("POSTs name and policy only when no rules are given", async () => {
    await createServerGroup({ name: "web", policy: "anti-affinity" });

    const { url, init, body } = call();
    expect(url).toBe(`${BASE}/os-server-groups`);
    expect(init).toEqual({ method: "POST", headers: MV_279 });
    expect(body).toEqual({ server_group: { name: "web", policy: "anti-affinity" } });
    expect(Object.keys((body as { server_group: object }).server_group)).toEqual([
      "name",
      "policy",
    ]);
  });

  it("adds rules.max_server_per_host when it is a positive integer", async () => {
    await createServerGroup({
      name: "web",
      policy: "anti-affinity",
      rules: { max_server_per_host: 3 },
    });

    expect(call().body).toEqual({
      server_group: { name: "web", policy: "anti-affinity", rules: { max_server_per_host: 3 } },
    });
  });

  it.each([
    ["zero", 0],
    ["a negative number", -1],
    ["a fraction", 2.5],
    ["NaN", Number.NaN],
  ])("omits rules entirely when max_server_per_host is %s", async (_label, max) => {
    await createServerGroup({
      name: "web",
      policy: "anti-affinity",
      rules: { max_server_per_host: max },
    });

    expect(call().body).toEqual({ server_group: { name: "web", policy: "anti-affinity" } });
  });

  it("omits rules when the rules object carries no max_server_per_host", async () => {
    await createServerGroup({
      name: "web",
      policy: "anti-affinity",
      rules: {} as { max_server_per_host: number },
    });

    expect(call().body).toEqual({ server_group: { name: "web", policy: "anti-affinity" } });
  });

  it("does not forward input keys other than name, policy and rules", async () => {
    await createServerGroup({
      name: "web",
      policy: "soft-affinity",
      extra: "x",
    } as unknown as Parameters<typeof createServerGroup>[0]);

    expect(call().body).toEqual({ server_group: { name: "web", policy: "soft-affinity" } });
  });
});

describe("deleteServerGroup", () => {
  it("DELETEs /os-server-groups/{id} with the 2.79 microversion and no body", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await deleteServerGroup("sg-1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/os-server-groups/sg-1`, {
      method: "DELETE",
      headers: MV_279,
    });
  });

  it("percent-encodes the group id", async () => {
    await deleteServerGroup("a/b c");

    expect(call().url).toBe(`${BASE}/os-server-groups/a%2Fb%20c`);
  });
});

describe("listServers", () => {
  /** A Nova `servers_links` next link: Nova's own host and path, never the proxy's. */
  const nextLink = (marker: string) => [
    { rel: "next", href: `http://nova.internal:8774/v2.1/servers?limit=1000&marker=${marker}` },
  ];

  it("GETs the plain /servers index with the 2.79 microversion and no query string", async () => {
    mockApiFetch.mockResolvedValueOnce({ servers: [{ id: "s1", name: "web" }] });

    await expect(listServers()).resolves.toEqual({ servers: [{ id: "s1", name: "web" }] });

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/servers`, { headers: MV_279 });
  });

  it("follows servers_links rel=next by its marker, rebuilt against the proxied base", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ servers: [{ id: "s1", name: "a" }], servers_links: nextLink("s1") })
      .mockResolvedValueOnce({ servers: [{ id: "s2", name: "b" }], servers_links: nextLink("s2") })
      .mockResolvedValueOnce({ servers: [{ id: "s3", name: "c" }] });

    const { servers } = await listServers();

    expect(servers.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/servers?marker=s1`, { headers: MV_279 });
    expect(mockApiFetch).toHaveBeenNthCalledWith(3, `${BASE}/servers?marker=s2`, { headers: MV_279 });
    for (const [url] of mockApiFetch.mock.calls) expect(String(url)).not.toContain("nova.internal");
  });

  it("stops on an empty page or a next link without a marker", async () => {
    mockApiFetch.mockResolvedValueOnce({ servers: [], servers_links: nextLink("s1") });
    await listServers();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);

    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValueOnce({
      servers: [{ id: "s1", name: "a" }],
      servers_links: [{ rel: "next", href: "http://nova.internal:8774/v2.1/servers" }],
    });
    await listServers();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);

  });

  it("throws when the marker does not advance, instead of a duplicated list", async () => {
    mockApiFetch.mockResolvedValue({ servers: [{ id: "s1", name: "a" }], servers_links: nextLink("s1") });

    await expect(listServers()).rejects.toThrow(
      "Couldn’t list every server: the next page repeated the previous one.",
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  it("throws at the page cap instead of returning a short list", async () => {
    let n = 0;
    mockApiFetch.mockImplementation(async () => {
      n++;
      return { servers: [{ id: `s${n}`, name: `n${n}` }], servers_links: nextLink(`s${n}`) };
    });

    await expect(listServers()).rejects.toThrow("Couldn’t list every server: stopped after 100 pages.");
    expect(mockApiFetch).toHaveBeenCalledTimes(100);
  });

  it("coalesces concurrent calls into one multi-page read", async () => {
    let release!: (v: unknown) => void;
    mockApiFetch
      .mockImplementationOnce(() => new Promise((r) => (release = r)))
      .mockResolvedValueOnce({ servers: [{ id: "s2", name: "b" }] });

    const a = listServers();
    const b = listServers();
    release({ servers: [{ id: "s1", name: "a" }], servers_links: nextLink("s1") });
    const [ra, rb] = await Promise.all([a, b]);

    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(ra).toBe(rb);
    expect(ra.servers.map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("issues a fresh read once the previous one has settled", async () => {
    await listServers();
    await listServers();

    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(call(1).url).toBe(`${BASE}/servers`);
  });
});

describe("serverAction", () => {
  it("POSTs the body verbatim to /servers/{id}/action with the 2.79 microversion by default", async () => {
    await serverAction("srv-1", { "os-start": null });

    const { url, init, body } = call();
    expect(url).toBe(`${BASE}/servers/srv-1/action`);
    expect(init).toEqual({ method: "POST", headers: MV_279 });
    expect(body).toEqual({ "os-start": null });
  });

  it("sends a nested action body unchanged", async () => {
    await serverAction("srv-1", { reboot: { type: "HARD" } });

    expect(call().body).toEqual({ reboot: { type: "HARD" } });
  });

  it("replaces the default headers with the override, not merging them", async () => {
    await serverAction("srv-1", { rebuild: { imageRef: "img" } }, {
      "X-OpenStack-Nova-API-Version": "2.93",
    });

    expect(call().init).toEqual({
      method: "POST",
      headers: { "X-OpenStack-Nova-API-Version": "2.93" },
    });
  });

  it("sends exactly the override headers even when they omit the microversion", async () => {
    await serverAction("srv-1", { pause: null }, { "X-Custom": "1" });

    expect(call().init).toEqual({ method: "POST", headers: { "X-Custom": "1" } });
  });

  it("serializes a null body as the JSON literal null", async () => {
    await serverAction("srv-1", null);

    expect(mockApiFetch.mock.calls[0][1]?.body).toBe("null");
  });

  it("percent-encodes the server id", async () => {
    await serverAction("a/b c", { lock: null });

    expect(call().url).toBe(`${BASE}/servers/a%2Fb%20c/action`);
  });

  it("returns the parsed response body", async () => {
    mockApiFetch.mockResolvedValueOnce({ adminPass: "pw" });

    await expect(serverAction("srv-1", { rescue: null })).resolves.toEqual({ adminPass: "pw" });
  });
});

describe("getConsoleOutput", () => {
  it("POSTs os-getConsoleOutput with length 50 by default, decoded as latin-1", async () => {
    await getConsoleOutput("srv-1");

    const { url, init, body } = call();
    expect(url).toBe(`${BASE}/servers/srv-1/action`);
    expect(init).toEqual({ method: "POST", headers: MV_279, decode: "latin-1" });
    expect(body).toEqual({ "os-getConsoleOutput": { length: 50 } });
  });

  it("sends the requested length", async () => {
    await getConsoleOutput("srv-1", 200);

    expect(call().body).toEqual({ "os-getConsoleOutput": { length: 200 } });
  });

  it("percent-encodes the server id", async () => {
    await getConsoleOutput("a/b");

    expect(call().url).toBe(`${BASE}/servers/a%2Fb/action`);
  });
});

describe("addServerTag", () => {
  it("PUTs /servers/{id}/tags/{tag} with the 2.79 microversion and no body", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await addServerTag("srv-1", "prod");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/servers/srv-1/tags/prod`, {
      method: "PUT",
      headers: MV_279,
    });
  });

  it("percent-encodes both the server id and the tag", async () => {
    await addServerTag("a b", "team/web ü");

    expect(call().url).toBe(`${BASE}/servers/a%20b/tags/team%2Fweb%20%C3%BC`);
  });
});

describe("listInterfaces", () => {
  it("GETs /servers/{id}/os-interface with the 2.79 microversion", async () => {
    await listInterfaces("srv-1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/servers/srv-1/os-interface`, {
      headers: MV_279,
    });
  });

  it("percent-encodes the server id", async () => {
    await listInterfaces("a/b");

    expect(call().url).toBe(`${BASE}/servers/a%2Fb/os-interface`);
  });
});

describe("listVolumeAttachments", () => {
  it("GETs /servers/{id}/os-volume_attachments with the 2.79 microversion", async () => {
    await listVolumeAttachments("srv-1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/servers/srv-1/os-volume_attachments`, {
      headers: MV_279,
    });
  });

  it("percent-encodes the server id", async () => {
    await listVolumeAttachments("a b");

    expect(call().url).toBe(`${BASE}/servers/a%20b/os-volume_attachments`);
  });
});

describe("listInstanceActions", () => {
  it("GETs /servers/{id}/os-instance-actions with the 2.79 microversion", async () => {
    await listInstanceActions("srv-1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/servers/srv-1/os-instance-actions`, {
      headers: MV_279,
    });
  });

  it("percent-encodes the server id", async () => {
    await listInstanceActions("a/b");

    expect(call().url).toBe(`${BASE}/servers/a%2Fb/os-instance-actions`);
  });
});
