/**
 * use-bulk-server-actions.test.tsx — unit tests for the Add-tag bulk fan-out on
 * the `/servers` list.
 *
 * Scope: the runner's DECISIONS for `key === "addtag"` — the per-instance
 * done/failed result objects, the partial-result tallies (nDone/nSkip/nFail via
 * `summarize`), that the dialog-collected tag is threaded to `nova.addServerTag`
 * per target, and that `addtag` is state-independent (locked / transitioning rows
 * are NEVER skipped). The Nova client is MOCKED — no real network here. We
 * assert what the runner does with success / rejection, not the wire.
 *
 * PARTIAL mock (importOriginal): the hook builds its `CALLS` map from the real
 * nova exports at load, so we keep every real function and override only
 * `addServerTag`, the one call the `addtag` path fans out, and `deleteServer`,
 * for the server-directory invalidation.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return {
    ...actual,
    addServerTag: vi.fn(() => Promise.resolve()),
    deleteServer: vi.fn(() => Promise.resolve()),
  };
});

import * as nova from "@/lib/openstack/nova";
import {
  useBulkServerActions,
  tagsFromOpts,
  doneDetail,
} from "./use-bulk-server-actions";
import { summarize } from "@/app/[type]/_components/vm-actions";
import type { VmRow } from "@/app/[type]/_components/resource-config";
import type { StatusBucket } from "@/app/[type]/_components/server-status";

const mockAddTag = vi.mocked(nova.addServerTag);

function mkRow(over: Partial<VmRow> = {}): VmRow {
  return {
    id: "id-1",
    name: "vm-1",
    image_name: "Ubuntu 24.04 LTS",
    image_id: null,
    az: "fra1-a",
    flavor: "m1.small",
    status: "running" as StatusBucket,
    taskState: null,
    fixedIps: ["10.0.0.1"],
    floatingIps: [],
    locked: false,
    createdAt: new Date().toISOString(),
    keypair: null,
    ...over,
  };
}

/** A fresh QueryClient per setup so `invalidateQueries` is observable + isolated. */
function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  function wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }
  const { result } = renderHook(() => useBulkServerActions(), { wrapper });
  return { run: result.current, invalidateSpy };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAddTag.mockImplementation(() => Promise.resolve());
});

/* ========================================================================== *
 * addtag — all succeed
 * ========================================================================== */

describe("addtag fan-out — all instances succeed", () => {
  it("every row is `done` with the `tag “<x>” added` detail and the summary is all-done", async () => {
    const { run } = setup();
    const targets = [mkRow({ id: "a", name: "web-a" }), mkRow({ id: "b", name: "web-b" })];

    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", targets, { tag: "eu-west" });
    });

    expect(out).toEqual([
      { id: "a", name: "web-a", outcome: "done", detail: "tag “eu-west” added" },
      { id: "b", name: "web-b", outcome: "done", detail: "tag “eu-west” added" },
    ]);

    const sum = summarize("Tag", out);
    expect(sum).toMatchObject({ nDone: 2, nSkip: 0, nFail: 0 });
  });

  it("invalidates the [\"vms\",\"list\"] query once at least one row is done", async () => {
    const { run, invalidateSpy } = setup();
    await act(async () => {
      await run("addtag", [mkRow({ id: "a" })], { tag: "eu" });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["vms", "list"] });
  });
});

/* ========================================================================== *
 * addtag — partial failure (one instance rejects)
 * ========================================================================== */

describe("addtag fan-out — mixed outcomes (one rejection)", () => {
  it("the rejecting row is `failed` with the ApiError detail; the rest are `done`", async () => {
    const { run } = setup();
    mockAddTag.mockImplementation((id: string) =>
      id === "b"
        ? Promise.reject(new ApiError("conflict", 409))
        : Promise.resolve(),
    );
    const targets = [
      mkRow({ id: "a", name: "web-a" }),
      mkRow({ id: "b", name: "web-b" }),
      mkRow({ id: "c", name: "web-c" }),
    ];

    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", targets, { tag: "prod" });
    });

    expect(out[0]).toEqual({ id: "a", name: "web-a", outcome: "done", detail: "tag “prod” added" });
    expect(out[1]).toEqual({
      id: "b",
      name: "web-b",
      outcome: "failed",
      detail: "failed — 409 conflict",
    });
    expect(out[2]).toEqual({ id: "c", name: "web-c", outcome: "done", detail: "tag “prod” added" });

    expect(summarize("Tag", out)).toMatchObject({ nDone: 2, nSkip: 0, nFail: 1 });
  });

  it("a non-ApiError rejection maps onto `failed — <message>`", async () => {
    const { run } = setup();
    mockAddTag.mockImplementation((id: string) =>
      id === "b" ? Promise.reject(new Error("socket hang up")) : Promise.resolve(),
    );
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a" }), mkRow({ id: "b" })], { tag: "x" });
    });
    expect(out[1]).toMatchObject({ outcome: "failed", detail: "failed — socket hang up" });
  });

  it("preserves input ORDER and length across the mixed selection", async () => {
    const { run } = setup();
    mockAddTag.mockImplementation((id: string) =>
      id === "b" ? Promise.reject(new ApiError("nope", 409)) : Promise.resolve(),
    );
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run(
        "addtag",
        [mkRow({ id: "a" }), mkRow({ id: "b" }), mkRow({ id: "c" })],
        { tag: "x" },
      );
    });
    expect(out.map((r) => r.outcome)).toEqual(["done", "failed", "done"]);
  });
});

/* ========================================================================== *
 * addtag — the tag value is threaded to nova.addServerTag per target
 * ========================================================================== */

describe("addtag fan-out — tag threading", () => {
  it("calls nova.addServerTag with each row id AND the dialog tag", async () => {
    const { run } = setup();
    const targets = [mkRow({ id: "a" }), mkRow({ id: "b" }), mkRow({ id: "c" })];
    await act(async () => {
      await run("addtag", targets, { tag: "release-2026" });
    });
    expect(mockAddTag).toHaveBeenCalledTimes(3);
    expect(mockAddTag).toHaveBeenCalledWith("a", "release-2026");
    expect(mockAddTag).toHaveBeenCalledWith("b", "release-2026");
    expect(mockAddTag).toHaveBeenCalledWith("c", "release-2026");
  });
});

/* ========================================================================== *
 * addtag — eligibility: always eligible, never skipped for state
 * ========================================================================== */

describe("addtag fan-out — state independence (no row skipped)", () => {
  it("locked AND transitioning rows are still tagged (addtag is unconditionally eligible)", async () => {
    const { run } = setup();
    const targets = [
      mkRow({ id: "a", status: "running", locked: true }),
      mkRow({ id: "b", status: "transitioning" }),
      mkRow({ id: "c", status: "error" }),
    ];
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", targets, { tag: "eu" });
    });

    expect(out.every((r) => r.outcome === "done")).toBe(true);
    expect(summarize("Tag", out)).toMatchObject({ nDone: 3, nSkip: 0, nFail: 0 });
    // No eligibility short-circuit: every row hit the live call.
    expect(mockAddTag).toHaveBeenCalledTimes(3);
    expect(mockAddTag).toHaveBeenCalledWith("a", "eu");
    expect(mockAddTag).toHaveBeenCalledWith("b", "eu");
    expect(mockAddTag).toHaveBeenCalledWith("c", "eu");
  });
});

/* ========================================================================== *
 * tagsFromOpts — opts → tag list normalizer (chips vs legacy single tag)
 * ========================================================================== */

describe("tagsFromOpts — chips tags[] wins; else legacy single tag; else empty", () => {
  it("uses the chips `tags` array when present", () => {
    expect(tagsFromOpts({ tags: ["a", "b"] })).toEqual(["a", "b"]);
  });
  it("the chips array WINS over a legacy single tag", () => {
    expect(tagsFromOpts({ tags: ["a", "b"], tag: "legacy" })).toEqual(["a", "b"]);
  });
  it("falls back to the legacy single `tag` when no chips array", () => {
    expect(tagsFromOpts({ tag: "solo" })).toEqual(["solo"]);
  });
  it("an empty chips array falls through to the legacy tag", () => {
    expect(tagsFromOpts({ tags: [], tag: "solo" })).toEqual(["solo"]);
  });
  it("returns [] for undefined opts or no tag fields", () => {
    expect(tagsFromOpts(undefined)).toEqual([]);
    expect(tagsFromOpts({})).toEqual([]);
    expect(tagsFromOpts({ tags: [] })).toEqual([]);
  });
});

/* ========================================================================== *
 * doneDetail — the done-line copy for the addtag path
 * ========================================================================== */

describe("doneDetail (addtag) — single echoes the tag, many report the count", () => {
  it("one tag → `tag “<x>” added`", () => {
    expect(doneDetail("addtag", { tags: ["prod"] })).toBe("tag “prod” added");
    expect(doneDetail("addtag", { tag: "prod" })).toBe("tag “prod” added");
  });
  it("multiple tags → `<N> tags added`", () => {
    expect(doneDetail("addtag", { tags: ["a", "b", "c"] })).toBe("3 tags added");
  });
});

/* ========================================================================== *
 * addtag CHIPS fan-out — tags × instances, append-only, partial result
 * ========================================================================== */

describe("addtag chips fan-out — one PUT per tag per instance", () => {
  it("calls nova.addServerTag tags × instances times, every (id, tag) pair", async () => {
    const { run } = setup();
    const targets = [mkRow({ id: "a" }), mkRow({ id: "b" })];
    await act(async () => {
      await run("addtag", targets, { tags: ["t1", "t2", "t3"] });
    });
    // 3 tags × 2 instances = 6 PUTs
    expect(mockAddTag).toHaveBeenCalledTimes(6);
    for (const id of ["a", "b"])
      for (const tag of ["t1", "t2", "t3"])
        expect(mockAddTag).toHaveBeenCalledWith(id, tag);
  });

  it("a single chip reports the `tag “x” added` detail per instance", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a" })], {
        tags: ["only"],
      });
    });
    expect(out[0]).toEqual({
      id: "a",
      name: "web-a",
      outcome: "done",
      detail: "tag “only” added",
    });
  });

  it("many chips report the `<N> tags added` detail per instance", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a" })], {
        tags: ["x", "y"],
      });
    });
    expect(out[0].detail).toBe("2 tags added");
  });

  it("a tag rejection marks ONLY that instance failed; others unaffected (per-instance)", async () => {
    const { run } = setup();
    // Instance "b" rejects its SECOND tag; the loop is sequential within a row,
    // so the instance fails — but "a" and "c" still succeed all their tags.
    mockAddTag.mockImplementation((id: string, tag: string) =>
      id === "b" && tag === "t2"
        ? Promise.reject(new ApiError("conflict", 409))
        : Promise.resolve(),
    );
    const targets = [
      mkRow({ id: "a", name: "web-a" }),
      mkRow({ id: "b", name: "web-b" }),
      mkRow({ id: "c", name: "web-c" }),
    ];
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", targets, { tags: ["t1", "t2"] });
    });
    expect(out.map((r) => r.outcome)).toEqual(["done", "failed", "done"]);
    expect(out[1]).toMatchObject({ outcome: "failed", detail: "failed — 409 conflict" });
    expect(summarize("Tag", out)).toMatchObject({ nDone: 2, nSkip: 0, nFail: 1 });
  });

  it("is APPEND-ONLY — never calls the full-set replace (setServerTags)", async () => {
    const { run } = setup();
    const setSpy = vi.spyOn(nova, "setServerTags");
    await act(async () => {
      await run("addtag", [mkRow({ id: "a" }), mkRow({ id: "b" })], {
        tags: ["t1", "t2"],
      });
    });
    // The fan-out uses only addServerTag (idempotent single-tag PUT); it must
    // never clobber an instance's existing tags via the full-array replace.
    expect(setSpy).not.toHaveBeenCalled();
    setSpy.mockRestore();
  });
});

/* ========================================================================== *
 * runAddTag: 50-tag cap pre-check + new-only PUTs + HTTP-honest copy
 * ========================================================================== */

/**
 * SPEC (mirrored from the simulated runner but HTTP-HONEST): per row
 * `existing = r.tags ?? []`, `added = submitted.filter(t => !existing.includes
 * (t))`. If `existing.length + added.length > TAG_MAX (50)` → `failed`,
 * `failed — tag limit reached (50 max)`, with NO PUT issued. Otherwise PUT only
 * the NEW tags (one `nova.addServerTag` each — already-present tags skipped) and
 * report the success copy via `liveAddTagDetail`, which OMITS the (200)/(202)
 * suffixes the simulated runner uses: 0 new → "already tagged — no change", 1 → `tag “<x>”
 * added`, many → "<n> tags added". When `r.tags` is undefined the pre-check is
 * dormant and a thrown Nova 4xx surfaces via `failedDetail`.
 */
const existing49 = Array.from({ length: 49 }, (_, i) => `svc-${i + 1}`);

describe("runAddTag — 50-tag cap pre-check", () => {
  it("49 existing + 2 new → failed / 'failed — tag limit reached (50 max)' with NO PUT issued", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a", tags: existing49 })], {
        tags: ["new-1", "new-2"],
      });
    });
    expect(out[0]).toEqual({
      id: "a",
      name: "web-a",
      outcome: "failed",
      detail: "failed — tag limit reached (50 max)",
    });
    // Pre-flight rejects BEFORE any network write — no PUT may be issued.
    expect(mockAddTag).not.toHaveBeenCalled();
  });

  it("49 existing + EXACTLY 1 new → 50 OK → done, ONE PUT for the new tag only", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a", tags: existing49 })], {
        tags: ["new-1"],
      });
    });
    expect(out[0]).toEqual({
      id: "a",
      name: "web-a",
      outcome: "done",
      detail: "tag “new-1” added", // HTTP-honest: NO (202) suffix
    });
    expect(mockAddTag).toHaveBeenCalledTimes(1);
    expect(mockAddTag).toHaveBeenCalledWith("a", "new-1");
  });

  it("the cap counts only NEW tags — re-submitting present tags does not push over (49 incl 'x' + ['x'])", async () => {
    const { run } = setup();
    const existingWithX = [...existing49.slice(0, 48), "x"]; // 49 incl "x"
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a", tags: existingWithX })], {
        tags: ["x"],
      });
    });
    // soleNew is empty → not over cap → done with the 0-new wording, no PUT.
    expect(out[0]).toMatchObject({ outcome: "done", detail: "already tagged — no change" });
    expect(mockAddTag).not.toHaveBeenCalled();
  });
});

describe("runAddTag — new-only PUTs + HTTP-honest success copy", () => {
  it("PUTs ONLY the tags not already present (append-only, skips existing)", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a", tags: ["prod"] })], {
        tags: ["prod", "eu", "release"],
      });
    });
    // "prod" already present → skipped; only "eu" and "release" are PUT.
    expect(mockAddTag).toHaveBeenCalledTimes(2);
    expect(mockAddTag).toHaveBeenCalledWith("a", "eu");
    expect(mockAddTag).toHaveBeenCalledWith("a", "release");
    expect(mockAddTag).not.toHaveBeenCalledWith("a", "prod");
    expect(out[0].detail).toBe("2 tags added"); // HTTP-honest count, no (202)
  });

  it("all submitted already present → done / 'already tagged — no change', NO PUT", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a", tags: ["prod", "eu"] })], {
        tags: ["prod", "eu"],
      });
    });
    expect(out[0]).toEqual({
      id: "a",
      name: "web-a",
      outcome: "done",
      detail: "already tagged — no change",
    });
    expect(mockAddTag).not.toHaveBeenCalled();
  });

  it("1 new tag → `tag “<x>” added` (no suffix); many → `<n> tags added`", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a", tags: ["prod"] })], {
        tags: ["prod", "only-new"],
      });
    });
    expect(out[0].detail).toBe("tag “only-new” added");
  });
});

describe("runAddTag — unknown tags (r.tags undefined) fall through to the server", () => {
  it("pre-check dormant: a thrown Nova 4xx at the cap surfaces via failedDetail", async () => {
    const { run } = setup();
    // r.tags undefined → existing = [] → pre-check never trips; the server is the
    // sole cap authority and rejects the PUT with a 4xx.
    mockAddTag.mockImplementation(() =>
      Promise.reject(new ApiError("over tag limit", 403)),
    );
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a" })], { tags: ["x"] });
    });
    // The PUT WAS attempted (pre-check dormant) and the 4xx became the failed detail.
    expect(mockAddTag).toHaveBeenCalledWith("a", "x");
    expect(out[0]).toEqual({
      id: "a",
      name: "web-a",
      outcome: "failed",
      detail: "failed — 403 over tag limit",
    });
  });

  it("unknown tags + success → every submitted tag is PUT (existing treated as [])", async () => {
    const { run } = setup();
    let out!: Awaited<ReturnType<typeof run>>;
    await act(async () => {
      out = await run("addtag", [mkRow({ id: "a", name: "web-a" })], {
        tags: ["t1", "t2"],
      });
    });
    expect(mockAddTag).toHaveBeenCalledTimes(2);
    expect(out[0]).toMatchObject({ outcome: "done", detail: "2 tags added" });
  });
});

/* ========================================================================== *
 * Server directory — a delete changes the set of instances
 * ========================================================================== */

describe("server directory invalidation", () => {
  it("a delete invalidates the instance-name directory with the list", async () => {
    const { run, invalidateSpy } = setup();
    await act(async () => {
      await run("delete", [mkRow({ id: "a" })]);
    });
    expect(nova.deleteServer).toHaveBeenCalledWith("a", undefined);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["vms", "list"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["server-directory"] });
  });

  it("an action that keeps every instance leaves the directory alone", async () => {
    const { run, invalidateSpy } = setup();
    await act(async () => {
      await run("addtag", [mkRow({ id: "a" })], { tag: "eu" });
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["server-directory"] });
  });
});
