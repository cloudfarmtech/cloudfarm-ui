/**
 * @vitest-environment node
 */
/**
 * barbican.test.ts — unit tests for the Key Manager client.
 *
 * Two things here can be silently wrong, and neither would show up in a smoke
 * test against a small project:
 *
 *  - `secretId()`. Barbican returns NO bare `id`, only a `secret_ref` URL
 *    pointing at its own internal host. Every row's identity, selection and
 *    delete goes through this parse, and it must not assume anything about the
 *    host, port or version prefix — those differ per deployment.
 *  - `listSecrets()` paging. Barbican's DEFAULT limit is 10. An unpaged read
 *    returns the first ten secrets and looks completely healthy. The tests
 *    below pin that we ask for 100, that we keep going while `next` is present,
 *    that we drive `offset` from our own counter rather than following
 *    Barbican's absolute `next` href, and that we send an explicit sort so the
 *    offset windows are disjoint.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a browser or network.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async () => ({})),
    apiRequest: vi.fn(async () => new Response("")),
  };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/barbican/v1",
}));

import { ApiError, apiFetch, apiRequest } from "@/lib/api";
import {
  addContainerSecret,
  containerId,
  createContainer,
  createSecret,
  deleteContainer,
  deleteSecret,
  getContainer,
  getSecret,
  getSecretPayloadBytes,
  getSecretPayloadText,
  listContainers,
  listSecretConsumers,
  listSecrets,
  retireSigningRequest,
  secretId,
  type BarbicanContainer,
  type BarbicanSecret,
} from "./barbican";

const mockApiFetch = vi.mocked(apiFetch);
const mockApiRequest = vi.mocked(apiRequest);
const BASE = "/api/openstack/RegionOne/barbican/v1";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiRequest.mockReset();
});

const secret = (id: string): BarbicanSecret => ({
  secret_ref: `https://openstack.example.com:9311/v1/secrets/${id}`,
  name: id,
  status: "ACTIVE",
  secret_type: "opaque",
  algorithm: null,
  bit_length: null,
  mode: null,
  expiration: null,
  created: "2024-01-15T09:30:00",
  updated: "2024-01-15T09:30:00",
  creator_id: "0123456789abcdef0123456789abcdef",
});

const fullPage = (offset: number): BarbicanSecret[] =>
  Array.from({ length: 100 }, (_, i) => secret(`s-${offset + i}`));

/* -------------------------------- secretId -------------------------------- */

describe("secretId", () => {
  test("parses the uuid out of a real-shaped secret_ref", () => {
    expect(
      secretId("https://openstack.example.com:9311/v1/secrets/11111111-2222-4333-8444-555555555555"),
    ).toBe("11111111-2222-4333-8444-555555555555");
  });

  test("assumes nothing about the host, port or version prefix", () => {
    // Every one of these is a legitimate `secret_ref` from a differently
    // configured deployment. A parse written as `split('/v1/secrets/')[1]`
    // passes the first and silently returns undefined for the rest.
    expect(secretId("http://barbican.internal/v1/secrets/abc")).toBe("abc");
    expect(secretId("https://kms.example.com:9311/key-manager/v1/secrets/abc")).toBe("abc");
    expect(secretId("/v1/secrets/abc")).toBe("abc");
  });

  test("ignores a trailing slash, query string and fragment", () => {
    expect(secretId("https://h:9311/v1/secrets/abc/")).toBe("abc");
    expect(secretId("https://h:9311/v1/secrets/abc?foo=1")).toBe("abc");
    expect(secretId("https://h:9311/v1/secrets/abc#frag")).toBe("abc");
  });

  test("returns empty string rather than throwing on unusable input", () => {
    // One malformed row must never take down the whole list — `useSecretList`
    // filters these out instead.
    expect(secretId(null)).toBe("");
    expect(secretId(undefined)).toBe("");
    expect(secretId("")).toBe("");
    expect(secretId("///")).toBe("");
  });
});

/* ------------------------------- listSecrets ------------------------------ */

describe("listSecrets", () => {
  test("asks for 100 per page and sends an explicit sort", async () => {
    // The default limit is 10. Omitting `limit` silently truncates to ten
    // secrets with no error. Omitting `sort` leaves the query unordered, and
    // offset paging over an unordered query can repeat and skip rows.
    mockApiFetch.mockResolvedValueOnce({ secrets: [secret("a")], total: 1 });

    await listSecrets();

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/secrets?limit=100&offset=0&sort=created:desc`,
    );
  });

  test("stops on the first page when no `next` is returned", async () => {
    // Barbican omits `next` entirely at the last page — it is the ONLY
    // termination signal, and a full-length page without one is the end.
    mockApiFetch.mockResolvedValueOnce({ secrets: fullPage(0), total: 100 });

    const { secrets, total } = await listSecrets();

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(secrets).toHaveLength(100);
    expect(total).toBe(100);
  });

  test("follows `next` by advancing OUR OWN offset, never the returned href", async () => {
    // Barbican's `next` is an absolute URL on its internal host. The browser
    // cannot reach it, and fetching it would bypass both the proxy and the
    // auth header. It is read only as a "there is more" flag.
    mockApiFetch
      .mockResolvedValueOnce({
        secrets: fullPage(0),
        total: 150,
        next: "https://openstack.example.com:9311/v1/secrets?limit=100&offset=100",
      })
      .mockResolvedValueOnce({ secrets: fullPage(100).slice(0, 50), total: 150 });

    const { secrets, total } = await listSecrets();

    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      `${BASE}/secrets?limit=100&offset=100&sort=created:desc`,
    );
    expect(secrets).toHaveLength(150);
    expect(total).toBe(150);
  });

  test("stops on an empty page even when `next` is still present", async () => {
    // Defensive: a server that keeps handing back `next` past the end would
    // otherwise spin to MAX_PAGES.
    mockApiFetch
      .mockResolvedValueOnce({ secrets: fullPage(0), total: 100, next: "https://h/next" })
      .mockResolvedValueOnce({ secrets: [], total: 100, next: "https://h/next" });

    const { secrets } = await listSecrets();

    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(secrets).toHaveLength(100);
  });

  test("throws at the page cap instead of returning a short list", async () => {
    // A server that keeps handing back `next` would otherwise end in a list
    // that looks complete but is not.
    mockApiFetch.mockResolvedValue({ secrets: fullPage(0), total: 9999, next: "https://h/next" });

    await expect(listSecrets()).rejects.toThrow(
      "Couldn’t list every secret: stopped after 1000 pages.",
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(1000);
  });

  test("survives a response with no `secrets` array", async () => {
    mockApiFetch.mockResolvedValueOnce({ total: 0 });
    const { secrets, total } = await listSecrets();
    expect(secrets).toEqual([]);
    expect(total).toBe(0);
  });
});

/* ------------------------------- createSecret ------------------------------ */

describe("createSecret", () => {
  const REF = "https://openstack.example.com:9311/v1/secrets/9a4b1c22-0d3e-4f10-8a55-1b2c3d4e5f60";

  test("POSTs the body to the collection and parses the id out of the ref", async () => {
    // The 201 carries `secret_ref` and NOTHING else — no id, no name, no
    // status — so the identity every other route needs comes from this parse.
    mockApiFetch.mockResolvedValueOnce({ secret_ref: REF });

    const created = await createSecret({
      name: "lb-prod-tls",
      secret_type: "certificate",
      payload: "-----BEGIN CERTIFICATE-----",
      payload_content_type: "text/plain",
    });

    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/secrets`, {
      method: "POST",
      body: JSON.stringify({
        name: "lb-prod-tls",
        secret_type: "certificate",
        payload: "-----BEGIN CERTIFICATE-----",
        payload_content_type: "text/plain",
      }),
    });
    expect(created).toEqual({ id: "9a4b1c22-0d3e-4f10-8a55-1b2c3d4e5f60", secretRef: REF });
  });

  test("returns an empty id rather than throwing on a ref-less response", async () => {
    // Barbican has never done this. The guard exists so a malformed 201 leaves
    // the secret created (it is) and the toast honest, instead of raising an
    // error for a write that succeeded.
    mockApiFetch.mockResolvedValueOnce({});
    await expect(createSecret({ payload: "x", payload_content_type: "text/plain" })).resolves.toEqual(
      { id: "", secretRef: "" },
    );
  });
});

/* ------------------------------- deleteSecret ------------------------------ */

describe("deleteSecret", () => {
  test("DELETEs the id against the un-prefixed service base", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await deleteSecret("11111111-2222-4333-8444-555555555555");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/secrets/11111111-2222-4333-8444-555555555555`,
      { method: "DELETE" },
    );
  });

  test("encodes the id", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await deleteSecret("a/b");
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/secrets/a%2Fb`, { method: "DELETE" });
  });
});

/* ------------------------------- containers ------------------------------- */

const container = (id: string, refs = 2): BarbicanContainer => ({
  container_ref: `https://openstack.example.com:9311/v1/containers/${id}`,
  name: id,
  status: "ACTIVE",
  type: "certificate",
  created: "2024-01-15T10:15:00",
  updated: "2024-01-15T10:15:00",
  creator_id: "0123456789abcdef0123456789abcdef",
  secret_refs: Array.from({ length: refs }, (_, i) => ({
    name: `ref-${i}`,
    secret_ref: `https://openstack.example.com:9311/v1/secrets/s-${i}`,
  })),
  consumers: [],
});

describe("containerId", () => {
  test("parses the uuid out of a real-shaped container_ref", () => {
    expect(
      containerId("https://openstack.example.com:9311/v1/containers/66666666-7777-4888-8999-aaaaaaaaaaaa"),
    ).toBe("66666666-7777-4888-8999-aaaaaaaaaaaa");
  });

  test("is the same parse as secretId — no container-specific assumptions", () => {
    expect(containerId("https://kms.example.com:9311/key-manager/v1/containers/abc")).toBe("abc");
    expect(containerId(null)).toBe("");
  });
});

describe("listContainers", () => {
  test("asks for 100 per page and sends NO sort", async () => {
    // Barbican IGNORES `sort` on this collection — name:asc and
    // name:desc return the identical order and a bogus key returns 200 where
    // the secrets route returns 400. Sending it anyway would look like the
    // pages were pinned when nothing pins them.
    mockApiFetch.mockResolvedValueOnce({ containers: [container("a")], total: 1 });

    await listContainers();

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/containers?limit=100&offset=0`);
  });

  test("pages by advancing our own offset while `next` is present", async () => {
    const fullPageOf = (offset: number) =>
      Array.from({ length: 100 }, (_, i) => container(`c-${offset + i}`));
    mockApiFetch
      .mockResolvedValueOnce({
        containers: fullPageOf(0),
        total: 130,
        next: "https://openstack.example.com:9311/v1/containers?limit=100&offset=100",
      })
      .mockResolvedValueOnce({ containers: fullPageOf(100).slice(0, 30), total: 130 });

    const { containers, total } = await listContainers();

    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/containers?limit=100&offset=100`);
    expect(containers).toHaveLength(130);
    expect(total).toBe(130);
  });

  test("throws at the page cap instead of returning a short list", async () => {
    mockApiFetch.mockResolvedValue({ containers: [container("c")], total: 9999, next: "https://h/next" });

    await expect(listContainers()).rejects.toThrow(
      "Couldn’t list every secret container: stopped after 1000 pages.",
    );
  });

  test("survives a response with no `containers` array", async () => {
    mockApiFetch.mockResolvedValueOnce({ total: 0 });
    const { containers } = await listContainers();
    expect(containers).toEqual([]);
  });
});

describe("getContainer", () => {
  test("GETs the single container by id", async () => {
    mockApiFetch.mockResolvedValueOnce(container("b1c2d3e4-0000-1111-2222-333344445555"));
    const result = await getContainer("b1c2d3e4-0000-1111-2222-333344445555");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/containers/b1c2d3e4-0000-1111-2222-333344445555`,
    );
    expect(result.secret_refs).toHaveLength(2);
  });
});

describe("deleteContainer", () => {
  test("DELETEs the id against the containers route", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await deleteContainer("66666666-7777-4888-8999-aaaaaaaaaaaa");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/containers/66666666-7777-4888-8999-aaaaaaaaaaaa`,
      { method: "DELETE" },
    );
  });
});

/* --------------------------------- getSecret ------------------------------- */

describe("getSecret", () => {
  test("GETs the id against the secrets route with no microversion header", async () => {
    const s = secret("11111111-2222-4333-8444-555555555555");
    mockApiFetch.mockResolvedValueOnce(s);

    const result = await getSecret("11111111-2222-4333-8444-555555555555");

    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/secrets/11111111-2222-4333-8444-555555555555`,
    );
    expect(result).toEqual(s);
  });
});

/* --------------------------------- listSecretConsumers ---------------------- */

describe("listSecretConsumers", () => {
  test("asks for 100 per page against the consumers sub-route", async () => {
    mockApiFetch.mockResolvedValueOnce({ consumers: [], total: 0 });

    await listSecretConsumers("11111111-2222-4333-8444-555555555555");

    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/secrets/11111111-2222-4333-8444-555555555555/consumers?limit=100`,
    );
  });

  test("returns the consumers array", async () => {
    mockApiFetch.mockResolvedValueOnce({
      consumers: [
        {
          service: "cinder",
          resource_type: "volume",
          resource_id: "vol-1",
          status: "ACTIVE",
          created: "2024-01-15T09:30:00",
          updated: "2024-01-15T09:30:00",
        },
      ],
      total: 1,
    });

    const consumers = await listSecretConsumers("s-1");
    expect(consumers).toHaveLength(1);
    expect(consumers[0].service).toBe("cinder");
  });

  test("survives a response with no `consumers` array", async () => {
    mockApiFetch.mockResolvedValueOnce({ total: 0 });
    expect(await listSecretConsumers("s-1")).toEqual([]);
  });
});

/**
 * The payload pair — the one route on this client that is NOT JSON, and the
 * only one split into two wrappers.
 *
 * Every assertion below pins a Barbican behaviour that no type or smoke test
 * would catch (see `getSecretPayloadBytes` for the full `Accept` table):
 *
 *  - `Accept` MUST be sent and MUST equal the secret's own
 *    `content_types.default`. Barbican answers `406 "Wrong payload
 *    content-type."` on a mismatch — `application/json`, the header a JSON
 *    client would naturally send, is exactly the failing case. Each wrapper
 *    hardcodes the one value its return type can carry, so the two tests
 *    below cover both accepted 200 headers between them.
 *  - the body is the material, returned verbatim. Both go through
 *    `apiRequest`, never `apiFetch`, because `JSON.parse` on a raw payload
 *    would throw on anything that is not coincidentally valid JSON.
 */
describe("getSecretPayloadText", () => {
  test("sends `text/plain` as Accept, and never Content-Type", async () => {
    mockApiRequest.mockResolvedValueOnce(new Response("hunter2"));

    await getSecretPayloadText("secret-1");

    expect(mockApiRequest).toHaveBeenCalledTimes(1);
    const [path, options] = mockApiRequest.mock.calls[0];
    expect(path).toBe(`${BASE}/secrets/secret-1/payload`);
    expect((options as { headers: Record<string, string> }).headers).toEqual({
      Accept: "text/plain",
    });
  });

  test("returns the body verbatim — no parse, no trim", async () => {
    // A PEM: newlines, trailing newline, and a body that JSON.parse would
    // throw on. All three must survive.
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n";
    mockApiRequest.mockResolvedValueOnce(new Response(pem));

    expect(await getSecretPayloadText("secret-1")).toBe(pem);
  });

  test("percent-encodes the id into the path", async () => {
    mockApiRequest.mockResolvedValueOnce(new Response(""));

    await getSecretPayloadText("a/b");

    expect(mockApiRequest.mock.calls[0][0]).toBe(`${BASE}/secrets/a%2Fb/payload`);
  });
});

describe("createContainer", () => {
  const REF = "https://openstack.example.com:9311/v1/containers/b1c2d3e4-0000-1111-2222-333344445555";

  test("POSTs a generic container with its secret_refs and parses the id out of the ref", async () => {
    mockApiFetch.mockResolvedValueOnce({ container_ref: REF });

    const created = await createContainer({
      name: "shop-prod-2027",
      type: "generic",
      secret_refs: [
        { name: "private_key", secret_ref: "https://openstack.example.com:9311/v1/secrets/key-1" },
        { name: "certificate_request", secret_ref: "https://openstack.example.com:9311/v1/secrets/csr-1" },
      ],
    });

    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/containers`, {
      method: "POST",
      body: JSON.stringify({
        name: "shop-prod-2027",
        type: "generic",
        secret_refs: [
          { name: "private_key", secret_ref: "https://openstack.example.com:9311/v1/secrets/key-1" },
          { name: "certificate_request", secret_ref: "https://openstack.example.com:9311/v1/secrets/csr-1" },
        ],
      }),
    });
    expect(created).toEqual({ id: "b1c2d3e4-0000-1111-2222-333344445555", containerRef: REF });
  });
});

describe("addContainerSecret", () => {
  test("POSTs the new ref to the container's own secrets route", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await addContainerSecret("b1c2d3e4-0000-1111-2222-333344445555", {
      name: "certificate",
      secret_ref: "https://openstack.example.com:9311/v1/secrets/cert-1",
    });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/containers/b1c2d3e4-0000-1111-2222-333344445555/secrets`,
      {
        method: "POST",
        body: JSON.stringify({ name: "certificate", secret_ref: "https://openstack.example.com:9311/v1/secrets/cert-1" }),
      },
    );
  });
});

describe("getSecretPayloadBytes", () => {
  test("asks Barbican for the raw bytes and returns them unchanged", async () => {
    const bytes = new Uint8Array([0x30, 0x82, 0x01, 0x02]);
    mockApiRequest.mockResolvedValueOnce(
      new Response(bytes, { status: 200, headers: { "Content-Type": "application/octet-stream" } }),
    );

    const out = await getSecretPayloadBytes("abc-123");

    expect(Array.from(out)).toEqual([0x30, 0x82, 0x01, 0x02]);
    const [path, options] = mockApiRequest.mock.calls[0];
    expect(path).toBe(`${BASE}/secrets/abc-123/payload`);
    expect((options as { headers: Record<string, string> }).headers.Accept).toBe(
      "application/octet-stream",
    );
  });

  test("surfaces a permissions failure as an ApiError, not as corrupt bytes", async () => {
    mockApiRequest.mockRejectedValueOnce(
      new ApiError("Forbidden", 403, "unknown", '{"code":403,"description":"Forbidden"}'),
    );

    await expect(getSecretPayloadBytes("abc-123")).rejects.toMatchObject({ status: 403 });
  });
});

/**
 * `retireSigningRequest` — the ONE definition of what removing a pending
 * signing request means, shared by the CSR completion path and the
 * Certificates list's delete. Two callers, two error policies, one order.
 */
describe("retireSigningRequest", () => {
  const record: BarbicanContainer = {
    container_ref: "https://openstack.example.com:9311/v1/containers/req-1",
    name: "shop-renewal",
    status: "ACTIVE",
    type: "generic",
    created: "2024-01-16T00:00:00",
    updated: "2024-01-16T00:00:00",
    creator_id: null,
    secret_refs: [
      { name: "private_key", secret_ref: "https://openstack.example.com:9311/v1/secrets/key-1" },
      { name: "certificate_request", secret_ref: "https://openstack.example.com:9311/v1/secrets/csr-1" },
    ],
    consumers: [],
  };

  const calls = () =>
    mockApiFetch.mock.calls.map(([path, init]) => `${(init as RequestInit)?.method}:${path}`);

  test("deletes both member secrets, then the container", async () => {
    // Members first is load-bearing: Barbican drops a deleted secret from its
    // container's `secret_refs`, so a failed container DELETE still leaves a
    // record that no longer matches `isCsrContainer`. Container first would
    // orphan both secrets instead — deleting a container does not delete them.
    await retireSigningRequest(record);
    expect(calls()).toEqual([
      `DELETE:${BASE}/secrets/key-1`,
      `DELETE:${BASE}/secrets/csr-1`,
      `DELETE:${BASE}/containers/req-1`,
    ]);
  });

  test("deletes only the two named members, never another ref the container holds", async () => {
    // `isCsrContainer` requires both names to be present, not to be the only
    // ones — and an operator can add a reference to a generic container from
    // /secret-containers. Retiring the request must not reach a secret this
    // product never created.
    await retireSigningRequest({
      ...record,
      secret_refs: [
        ...record.secret_refs,
        { name: "something-else", secret_ref: "https://openstack.example.com:9311/v1/secrets/other-1" },
      ],
    });
    expect(calls()).not.toContain(`DELETE:${BASE}/secrets/other-1`);
    expect(calls()).toHaveLength(3);
  });

  test("throws on the first failure by default, so a delete cannot report success", async () => {
    mockApiFetch.mockRejectedValueOnce(new Error("409"));
    await expect(retireSigningRequest(record)).rejects.toThrow("409");
    // And it stops there — the container is not retired over a surviving key.
    expect(calls()).toEqual([`DELETE:${BASE}/secrets/key-1`]);
  });

  test("bestEffort swallows every failure and still tries the rest", async () => {
    // The CSR completion path: the certificate the operator wanted already
    // exists, so cleanup must never fail the operation they are watching.
    mockApiFetch.mockRejectedValue(new Error("boom"));
    await expect(retireSigningRequest(record, { bestEffort: true })).resolves.toBeUndefined();
    expect(calls()).toHaveLength(3);
  });
});
