/**
 * @vitest-environment node
 */
/**
 * nova-actions.test.ts — Gate 2 unit tests for the Nova lifecycle ACTION body
 * builders used by the Instance detail screen (`/servers/[id]`).
 *
 * Every action is `POST /servers/{id}/action` with a single-key body. These
 * tests mock `apiFetch` + `serviceBase` and assert the exact wire body, HTTP
 * method, and the Nova microversion header — no network, no rendering.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn(async () => undefined) }));
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/RegionOne/nova/v2.1",
}));

import { apiFetch } from "@/lib/api";
import {
  startServer,
  stopServer,
  rebootServer,
  pauseServer,
  unpauseServer,
  suspendServer,
  resumeServer,
  shelveServer,
  unshelveServer,
  lockServer,
  unlockServer,
  confirmResize,
  revertResize,
  unrescueServer,
  resizeServer,
  rescueServer,
  rebuildServer,
  createImage,
  addSecurityGroup,
  removeSecurityGroup,
  setServerTags,
  deleteServer,
} from "./nova";

const mockApiFetch = vi.mocked(apiFetch);
const ID = "srv-1";
const ACTION_URL = "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/action";
const MV = "2.79";

/** Pull the parsed JSON body of the most recent apiFetch call. */
function lastBody(): unknown {
  const call = mockApiFetch.mock.calls.at(-1);
  const opts = call?.[1] as { body?: string } | undefined;
  return opts?.body ? JSON.parse(opts.body) : undefined;
}
function lastOpts(): { method?: string; headers?: Record<string, string> } {
  return (mockApiFetch.mock.calls.at(-1)?.[1] ?? {}) as {
    method?: string;
    headers?: Record<string, string>;
  };
}

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue(undefined);
});

/* ======================================================================== *
 * Microversion — constant 2.79 across the action surface
 * ======================================================================== */

describe("nova action microversion", () => {
  it("every action POST carries X-OpenStack-Nova-API-Version: 2.79", async () => {
    await startServer(ID);
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": MV });
    await resizeServer(ID, "m1.large");
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": MV });
    await deleteServer(ID);
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": MV });
  });

  // Rebuilding a boot-from-volume server with a DIFFERENT image
  // requires compute microversion 2.93 (os-reimage). This is a PER-CALL
  // override — every OTHER Nova action must keep the global 2.79 pin.
  it("rebuildServer negotiates 2.93, without bumping the global pin for other actions", async () => {
    await rebuildServer(ID, "img-base");
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": "2.93" });

    await startServer(ID);
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": MV });
    await resizeServer(ID, "m1.large");
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": MV });
  });

  // Rescuing a BOOT-FROM-VOLUME instance requires compute
  // microversion 2.87. This is its OWN per-call override, distinct from
  // rebuild's 2.93 — rescue must not borrow rebuild's constant, and neither
  // may leak into the global pin used by every other action.
  it("rescueServer negotiates 2.87, distinct from rebuild's 2.93 and the global 2.79 pin", async () => {
    await rescueServer(ID);
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": "2.87" });

    await rebuildServer(ID, "img-base");
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": "2.93" });

    await startServer(ID);
    expect(lastOpts().headers).toMatchObject({ "X-OpenStack-Nova-API-Version": MV });
  });
});

/* ======================================================================== *
 * Parameter-less single-key actions
 * ======================================================================== */

describe("parameter-less lifecycle action bodies", () => {
  const cases: Array<[string, (id: string) => Promise<unknown>, Record<string, unknown>]> = [
    ["start", startServer, { "os-start": null }],
    ["stop", stopServer, { "os-stop": null }],
    ["pause", pauseServer, { pause: null }],
    ["unpause", unpauseServer, { unpause: null }],
    ["suspend", suspendServer, { suspend: null }],
    ["resume", resumeServer, { resume: null }],
    ["shelve", shelveServer, { shelve: null }],
    ["unshelve", unshelveServer, { unshelve: null }],
    ["lock", lockServer, { lock: null }],
    ["unlock", unlockServer, { unlock: null }],
    ["confirmResize", confirmResize, { confirmResize: null }],
    ["revertResize", revertResize, { revertResize: null }],
    ["unrescue", unrescueServer, { unrescue: null }],
  ];

  for (const [name, fn, body] of cases) {
    it(`${name} POSTs ${JSON.stringify(body)} to /servers/{id}/action`, async () => {
      await fn(ID);
      expect(mockApiFetch).toHaveBeenCalledWith(ACTION_URL, expect.objectContaining({ method: "POST" }));
      expect(lastBody()).toEqual(body);
    });
  }
});

/* ======================================================================== *
 * Reboot SOFT / HARD
 * ======================================================================== */

describe("rebootServer", () => {
  it("defaults to a SOFT reboot", async () => {
    await rebootServer(ID);
    expect(lastBody()).toEqual({ reboot: { type: "SOFT" } });
  });
  it("sends a HARD reboot when asked", async () => {
    await rebootServer(ID, "HARD");
    expect(lastBody()).toEqual({ reboot: { type: "HARD" } });
  });
});

/* ======================================================================== *
 * Parameterized actions
 * ======================================================================== */

describe("resizeServer", () => {
  it("carries the target flavorRef", async () => {
    await resizeServer(ID, "m1.large");
    expect(lastBody()).toEqual({ resize: { flavorRef: "m1.large" } });
  });
});

describe("rescueServer", () => {
  it("sends a null body when no options are given (cloud default image)", async () => {
    await rescueServer(ID);
    expect(lastBody()).toEqual({ rescue: null });
  });
  it("passes through a rescue image ref when provided", async () => {
    await rescueServer(ID, { rescue_image_ref: "img-9" });
    expect(lastBody()).toEqual({ rescue: { rescue_image_ref: "img-9" } });
  });

  // Rescue is the ONE action whose response body matters: Nova answers 200 with
  // the password it generated, keeps no copy, and will never send it again.
  it("RETURNS the generated password from the response body", async () => {
    mockApiFetch.mockResolvedValueOnce({ adminPass: "s3cret-pw" });
    await expect(rescueServer(ID)).resolves.toEqual({ adminPass: "s3cret-pw" });
  });

  // A cloud with `[api] enable_instance_password` off answers with no body at
  // all. That is a normal answer, not a failure — the call must still resolve.
  it("resolves to undefined when the cloud returns no password", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await expect(rescueServer(ID)).resolves.toBeUndefined();
  });
});

describe("rebuildServer", () => {
  it("requires an imageRef and includes it", async () => {
    await rebuildServer(ID, "img-base");
    expect(lastBody()).toEqual({ rebuild: { imageRef: "img-base" } });
  });
  it("merges optional name / metadata alongside the required imageRef", async () => {
    await rebuildServer(ID, "img-base", { name: "rebuilt", metadata: { env: "prod" } });
    expect(lastBody()).toEqual({
      rebuild: { imageRef: "img-base", name: "rebuilt", metadata: { env: "prod" } },
    });
  });
});

describe("createImage (snapshot)", () => {
  it("builds the createImage body with name and empty metadata default", async () => {
    await createImage(ID, "snap-1");
    expect(lastBody()).toEqual({ createImage: { name: "snap-1", metadata: {} } });
  });
});

describe("add / removeSecurityGroup — by NAME", () => {
  it("addSecurityGroup references the group name (not id)", async () => {
    await addSecurityGroup(ID, "web-tier");
    expect(lastBody()).toEqual({ addSecurityGroup: { name: "web-tier" } });
  });
  it("removeSecurityGroup references the group name (not id)", async () => {
    await removeSecurityGroup(ID, "web-tier");
    expect(lastBody()).toEqual({ removeSecurityGroup: { name: "web-tier" } });
  });
});

describe("setServerTags", () => {
  it("PUTs the full tag set to /servers/{id}/tags", async () => {
    await setServerTags(ID, ["web", "prod"]);
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/openstack/RegionOne/nova/v2.1/servers/srv-1/tags",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "X-OpenStack-Nova-API-Version": MV }),
        body: JSON.stringify({ tags: ["web", "prod"] }),
      }),
    );
  });
});

describe("deleteServer", () => {
  it("issues a DELETE to /servers/{id} with no body", async () => {
    await deleteServer(ID);
    const call = mockApiFetch.mock.calls.at(-1);
    expect(call?.[0]).toBe("/api/openstack/RegionOne/nova/v2.1/servers/srv-1");
    expect((call?.[1] as { method?: string }).method).toBe("DELETE");
    expect((call?.[1] as { body?: string }).body).toBeUndefined();
  });
});

/* ======================================================================== *
 * Secrets must never be logged
 * ======================================================================== */

describe("createImage — secret hygiene", () => {
  it("createImage never logs its metadata", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await createImage(ID, "snap", { secretTag: "do-not-log" });
    for (const call of log.mock.calls) {
      expect(JSON.stringify(call)).not.toContain("do-not-log");
    }
    log.mockRestore();
  });
});
