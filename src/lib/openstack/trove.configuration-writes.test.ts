/**
 * @vitest-environment node
 */
/**
 * trove.configuration-writes.test.ts — contract tests for the configuration-group
 * write verbs and the two reads the detail page adds.
 *
 * These pin the request BODY, not just the URL, because every trap in this
 * resource is a body trap that Trove answers with a 400/422 the user cannot act
 * on:
 *
 *  - `description: ""` / `null` are REJECTED — the key must be omitted;
 *  - a `boolean` parameter takes real `true`/`false`, never `1`;
 *  - a `float` parameter rejects an integer literal, and `JSON.stringify(1.0)`
 *    IS `"1"` — integral floats must be emitted with a decimal point;
 *  - `PATCH` must never carry `name`/`description` (silently ignored);
 *  - `PUT` without `values` WIPES every parameter in the group.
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
import {
  createConfiguration,
  replaceConfiguration,
  patchConfiguration,
  deleteConfiguration,
  listVersionParameters,
  listConfigurationInstances,
  type TroveConfigurationInstanceRef,
} from "./trove";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/trove/v1.0/proj-a-0001";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({} as never);
});

/** The parsed request body of the Nth apiFetch call. */
function bodyOf(call = 0): Record<string, unknown> {
  const init = mockApiFetch.mock.calls[call]?.[1] as { body?: string } | undefined;
  return JSON.parse(init?.body ?? "{}").configuration;
}

/** The RAW body text — the only way to observe an integral float. */
function rawBodyOf(call = 0): string {
  const init = mockApiFetch.mock.calls[call]?.[1] as { body?: string } | undefined;
  return init?.body ?? "";
}

describe("createConfiguration", () => {
  test("binds the datastore by name + version UUID, with an empty values map", async () => {
    await createConfiguration({
      name: "tuned",
      datastore: { type: "MariaDB", version: "dsv-uuid-1" },
      values: {},
    });

    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/configurations`, expect.anything());
    expect(bodyOf()).toEqual({
      name: "tuned",
      datastore: { type: "MariaDB", version: "dsv-uuid-1" },
      values: {},
    });
  });

  test("OMITS description rather than sending an empty string", async () => {
    // `""` and `null` are both rejected by the `non_empty_string` schema, so a
    // blank description must not reach the wire at all.
    await createConfiguration({
      name: "tuned",
      description: undefined,
      datastore: { type: "MariaDB", version: "v1" },
      values: {},
    });

    expect(bodyOf()).not.toHaveProperty("description");
  });

  test("sends a real description when one is given", async () => {
    await createConfiguration({
      name: "tuned",
      description: "read replicas",
      datastore: { type: "MariaDB", version: "v1" },
      values: {},
    });

    expect(bodyOf().description).toBe("read replicas");
  });
});

describe("value serialization", () => {
  test("a boolean parameter is a real JSON boolean, never 1/0", async () => {
    // Trove's check is `isinstance(v, bool)`; `1` is rejected for a boolean.
    await patchConfiguration("cfg-1", { password_encryption: true });

    expect(bodyOf().values).toEqual({ password_encryption: true });
    expect(rawBodyOf()).toContain('"password_encryption":true');
  });

  test("an integral float is emitted with a decimal point", async () => {
    // `isinstance(1, float)` is False in Python, and JSON.stringify(1.0) is
    // "1" — so the serializer has to force the point or Trove 422s.
    await patchConfiguration("cfg-1", { optimizer_disk_read_ratio: 1 }, { float: new Set(["optimizer_disk_read_ratio"]) });

    expect(rawBodyOf()).toContain('"optimizer_disk_read_ratio":1.0');
  });

  test("a non-integral float is left alone", async () => {
    await patchConfiguration("cfg-1", { optimizer_disk_read_ratio: 0.25 }, { float: new Set(["optimizer_disk_read_ratio"]) });

    expect(rawBodyOf()).toContain('"optimizer_disk_read_ratio":0.25');
  });

  test("an integer parameter is NOT given a decimal point", async () => {
    await patchConfiguration("cfg-1", { max_connections: 200 }, { float: new Set(["some_float"]) });

    expect(rawBodyOf()).toContain('"max_connections":200');
    expect(rawBodyOf()).not.toContain("200.0");
  });

  test("an integer carried as digits goes out unquoted, with every digit intact", async () => {
    // JS has no integer wide enough: Number("9223372036854775807") is
    // 9223372036854776000, and Trove refuses that as above its own maximum. The
    // value therefore arrives here as a string and must be emitted as a bare
    // JSON number — quoting it would 422 as "not of type integer".
    await patchConfiguration(
      "cfg-1",
      { innodb_open_files: "9223372036854775807" },
      { integer: new Set(["innodb_open_files"]) },
    );

    expect(rawBodyOf()).toContain('"innodb_open_files":9223372036854775807');
    expect(rawBodyOf()).not.toContain('"9223372036854775807"');
  });

  test("a negative integer carried as digits is emitted unquoted too", async () => {
    await patchConfiguration(
      "cfg-1",
      { max_user_connections: "-1" },
      { integer: new Set(["max_user_connections"]) },
    );

    expect(rawBodyOf()).toContain('"max_user_connections":-1');
  });

  test("a non-literal value on an integer key is quoted rather than injected", async () => {
    // The raw path writes its value into the body verbatim, so anything that is
    // not a plain integer literal MUST fall back to JSON.stringify — otherwise
    // this is an injection point into the request body.
    await patchConfiguration(
      "cfg-1",
      { innodb_open_files: '1,"evil":2' },
      { integer: new Set(["innodb_open_files"]) },
    );

    expect(rawBodyOf()).toContain('"innodb_open_files":"1,\\"evil\\":2"');
    expect(bodyOf().values).toEqual({ innodb_open_files: '1,"evil":2' });
  });
});

describe("patchConfiguration", () => {
  test("carries values ONLY — name and description are silently ignored by Trove", async () => {
    await patchConfiguration("cfg-1", { max_connections: 200 });

    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/configurations/cfg-1`,
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(bodyOf()).toEqual({ values: { max_connections: 200 } });
  });
});

describe("replaceConfiguration", () => {
  test("always carries values — a PUT without them wipes the group", async () => {
    await replaceConfiguration("cfg-1", {
      name: "tuned",
      description: "read replicas",
      values: { max_connections: 200 },
    });

    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/configurations/cfg-1`,
      expect.objectContaining({ method: "PUT" }),
    );
    expect(bodyOf()).toEqual({
      name: "tuned",
      description: "read replicas",
      values: { max_connections: 200 },
    });
  });

  test("omits a blank description instead of clearing it", async () => {
    // Omitting the key leaves the stored description untouched; sending "" is a
    // 400. There is no way to CLEAR a description through this API.
    await replaceConfiguration("cfg-1", { name: "tuned", description: "", values: {} });

    const body = bodyOf();
    expect(body).not.toHaveProperty("description");
    expect(body).toEqual({ name: "tuned", values: {} });
  });
});

describe("deleteConfiguration", () => {
  test("DELETEs the group by id", async () => {
    await deleteConfiguration("cfg-1");

    expect(mockApiFetch).toHaveBeenCalledWith(
      `${BASE}/configurations/cfg-1`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("listVersionParameters", () => {
  test("normalises the HYPHENATED envelope key", async () => {
    // The route answers `configuration-parameters`, not `parameters`. Reading
    // the wrong key yields an empty catalogue and a silently unusable picker.
    mockApiFetch.mockResolvedValue({
      "configuration-parameters": [
        { name: "max_connections", type: "integer", min: 1, max: 100000, restart_required: false },
      ],
    } as never);

    const { parameters } = await listVersionParameters("ver-1");

    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/datastores/versions/ver-1/parameters`);
    expect(parameters).toHaveLength(1);
    expect(parameters[0].name).toBe("max_connections");
  });

  test("returns an empty catalogue rather than undefined when the key is absent", async () => {
    mockApiFetch.mockResolvedValue({} as never);

    await expect(listVersionParameters("ver-1")).resolves.toEqual({ parameters: [] });
  });
});

describe("listConfigurationInstances", () => {
  function ref(id: string): TroveConfigurationInstanceRef {
    return { id, name: `db-${id}` };
  }

  test("pages to exhaustion, terminating on the absent next link", async () => {
    // Capped at `instances_page_size`; a single unpaged request would silently
    // under-report the attachment set — the exact set that blocks a delete.
    mockApiFetch
      .mockResolvedValueOnce({
        instances: [ref("a"), ref("b")],
        links: [{ rel: "next", href: "https://host/v1.0/p/configurations/cfg-1/instances?marker=b" }],
      } as never)
      .mockResolvedValueOnce({ instances: [ref("c")] } as never);

    const { instances } = await listConfigurationInstances("cfg-1");

    expect(instances.map((i) => i.id)).toEqual(["a", "b", "c"]);
    // The marker is read out of the server's href and rebuilt against
    // troveBase() — Trove's own href drops the proxy prefix and 404s.
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/configurations/cfg-1/instances?marker=b`);
  });

  test("falls back to the page's LAST id when the next link carries no marker", async () => {
    // This route serialises rows in id order without re-sorting the page, so
    // the last row's id is the page's maximum.
    mockApiFetch
      .mockResolvedValueOnce({
        instances: [ref("a"), ref("b")],
        links: [{ rel: "next", href: "https://host/v1.0/p/configurations/cfg-1/instances" }],
      } as never)
      .mockResolvedValueOnce({ instances: [ref("c")] } as never);

    const { instances } = await listConfigurationInstances("cfg-1");

    expect(instances.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/configurations/cfg-1/instances?marker=b`);
  });

  test("a single page with no links key terminates immediately", async () => {
    mockApiFetch.mockResolvedValue({ instances: [ref("a")] } as never);

    const { instances } = await listConfigurationInstances("cfg-1");

    expect(instances).toHaveLength(1);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  test("an empty group is an empty list, not an error", async () => {
    mockApiFetch.mockResolvedValue({ instances: [] } as never);

    await expect(listConfigurationInstances("cfg-1")).resolves.toEqual({ instances: [] });
  });
});
