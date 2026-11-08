import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient } from "@tanstack/react-query";

const logout = vi.hoisted(() => vi.fn<() => Promise<void>>());
const client = vi.hoisted(() => ({ current: null as QueryClient | null }));

// `persistSession` keeps its real implementation (wrapped in a spy) so
// establishSession's tests below can assert on its actual storage
// side-effect, not just that something called it.
vi.mock("./auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth")>();
  return { ...actual, logout, persistSession: vi.fn(actual.persistSession) };
});
vi.mock("./query-client", () => ({
  getQueryClient: () => client.current,
}));

import { endSession, establishSession, resetClientCache } from "./session-lifecycle";
import { persistSession } from "./auth";
import type { Profile } from "./auth";
import { useOperationsStore } from "./notifications/operations-store";
import { markReconciling, useK8sReconcileStore } from "./k8s-reconcile";
import { subscribeTransfers, transfersSnapshot, transfersStore } from "@/lib/transfers-store";

const persistSessionMock = vi.mocked(persistSession);

beforeEach(() => {
  logout.mockReset();
  logout.mockResolvedValue(undefined);
  persistSessionMock.mockClear();
  client.current = new QueryClient();
  window.localStorage.clear();
  window.sessionStorage.clear();
  transfersStore.__reset();
});

/** Seed both caches with material a signed-out user must not keep. */
function seedCaches(qc: QueryClient) {
  qc.setQueryData(["vms", "list", "p1", "staging"], [{ id: "srv-1", name: "web-01" }]);
  // query-core's `Mutation` has no `.setState()` — the cache's `build()` takes
  // the initial state as its third argument instead.
  qc.getMutationCache().build(
    qc,
    { mutationKey: ["login"] },
    {
      status: "success",
      // The shape the login mutation actually holds: credentials (the
      // password the user typed) in `variables`, the scoped profile in
      // `data`. No keystone token in either — the `/api/auth/*` mounts strip
      // it from the body and set it as an HttpOnly cookie instead — but the
      // password is still sensitive material this cache must not outlive a
      // sign-out, which is what this test guards.
      variables: { username: "someone", password: "the-password", domain: "Default", region: "staging" },
      data: { region: "staging", user: { id: "u-1", name: "someone" } },
      error: null,
      failureCount: 0,
      failureReason: null,
      isPaused: false,
      submittedAt: Date.now(),
      context: undefined,
    },
  );
}

describe("resetClientCache", () => {
  it("removes cached query data", () => {
    const qc = client.current!;
    seedCaches(qc);
    expect(qc.getQueryData(["vms", "list", "p1", "staging"])).toBeDefined();

    resetClientCache();

    expect(qc.getQueryData(["vms", "list", "p1", "staging"])).toBeUndefined();
  });

  it("removes the login mutation, so the password and token do not survive", () => {
    const qc = client.current!;
    seedCaches(qc);
    expect(qc.getMutationCache().getAll()).toHaveLength(1);

    resetClientCache();

    expect(qc.getMutationCache().getAll()).toHaveLength(0);
    const serialised = JSON.stringify(qc.getMutationCache().getAll());
    expect(serialised).not.toContain("the-password");
    expect(serialised).not.toContain("gAAAAA-token");
  });
});

describe("resetClientCache — the Zustand stores", () => {
  it("drops in-flight operations, which carry resource names and backend faults", () => {
    // StartInput is Omit<Operation, "id" | "status" | "createdAt"> & { id?: string },
    // so `title` is the only required field and `resource` is an object.
    useOperationsStore.getState().start({
      title: "Deleting web-01",
      resource: { type: "instance", name: "web-01" },
      error: "Conflict: instance has an attached volume",
    });
    expect(useOperationsStore.getState().operations).toHaveLength(1);

    resetClientCache();

    expect(useOperationsStore.getState().operations).toHaveLength(0);
    // The resource name and the verbatim backend fault are what made this worth
    // clearing, so assert they are actually gone rather than just counting rows.
    const left = JSON.stringify(useOperationsStore.getState().operations);
    expect(left).not.toContain("web-01");
    expect(left).not.toContain("attached volume");
  });

  it("closes every k8s reconcile window, in memory and in sessionStorage", () => {
    markReconciling("cluster-a");
    markReconciling("cluster-b");
    expect(Object.keys(useK8sReconcileStore.getState().entries)).toHaveLength(2);

    resetClientCache();

    expect(useK8sReconcileStore.getState().entries).toEqual({});
    // The store mirrors itself into sessionStorage under its own key, which is a
    // different key from auth.ts's same-named STORAGE_KEY constant — so
    // clearSession() never touches it and the entries would survive sign-out.
    expect(window.sessionStorage.getItem("cf.k8s.reconciling")).toBe("{}");
  });
});

describe("endSession", () => {
  it("asks the server to end the session", async () => {
    await endSession();
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("drops the cache after the server call", async () => {
    const qc = client.current!;
    seedCaches(qc);

    await endSession();

    expect(qc.getQueryData(["vms", "list", "p1", "staging"])).toBeUndefined();
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
  });

  it("still drops the cache when the server call fails", async () => {
    const qc = client.current!;
    seedCaches(qc);
    logout.mockRejectedValue(new Error("network down"));

    await expect(endSession()).resolves.toBeUndefined();

    expect(qc.getQueryData(["vms", "list", "p1", "staging"])).toBeUndefined();
    expect(qc.getMutationCache().getAll()).toHaveLength(0);
  });

  it("cancels in-flight queries before the logout round-trip, not after", async () => {
    // What cancelling first actually buys: retries stop, and a response already
    // on its way cannot be written back into a cache that is about to be
    // emptied. It does NOT abort the requests — no `queryFn` under `src/`
    // consumes the `signal` TanStack hands it — so this ordering is not what
    // keeps a post-logout 401 from becoming "your session expired". The
    // sign-out flag (`sign-out-state.ts`), read by `handleSessionExpired()`, is;
    // it is covered in `session-expiry.logout.test.ts`. This test guards the
    // ordering on its own narrower merits.
    const qc = client.current!;
    const order: string[] = [];
    const cancelSpy = vi.spyOn(qc, "cancelQueries").mockImplementation(async () => {
      order.push("cancel");
      return undefined;
    });
    logout.mockImplementation(async () => {
      order.push("logout");
    });

    await endSession();

    // resetClientCache() cancels again as part of its own cancel-then-clear, so
    // a second "cancel" after "logout" is expected — what this test guards is that the
    // FIRST cancel happens before "logout", not after it, so that a retry is
    // not queued and a late response does not repopulate the emptied cache.
    expect(order).toEqual(["cancel", "logout", "cancel"]);
    cancelSpy.mockRestore();
  });
});

/** A minimal but real `Profile`, distinct from `seedCaches`'s identity. */
function newIdentityProfile(): Profile {
  return {
    keystone_token_exp: "2030-01-01T00:00:00Z",
    region: "staging",
    exp: Date.now() / 1000 + 3600,
    uuid: "session-2",
    user: { id: "u2", name: "someone-else", domain: { id: "default", name: "Default" } },
    project: { id: "p1", name: "shared-project", domain: { id: "default", name: "Default" } },
    roles: [{ id: "r1", name: "member" }],
    version: "1",
  };
}

describe("establishSession", () => {
  it("clears the previous identity's cache and persists the new one", () => {
    const qc = client.current!;
    seedCaches(qc);
    expect(qc.getQueryData(["vms", "list", "p1", "staging"])).toBeDefined();
    expect(qc.getMutationCache().getAll()).toHaveLength(1);

    const profile = newIdentityProfile();
    establishSession(profile);

    // The previous identity's rows and the credentials the login mutation
    // was holding are both gone.
    expect(qc.getQueryData(["vms", "list", "p1", "staging"])).toBeUndefined();
    expect(qc.getMutationCache().getAll()).toHaveLength(0);

    // The new identity was actually persisted, not just "cache cleared".
    expect(persistSessionMock).toHaveBeenCalledWith(profile);
    expect(window.localStorage.getItem("cloudfarm.region")).toBe("staging");
    // No keystone token to persist — it never reaches the browser at all.
    expect(window.localStorage.getItem("cloudfarm.keystone_token")).toBeNull();
    const stored = JSON.parse(
      window.sessionStorage.getItem("cloudfarm.session") ?? "null",
    );
    expect(stored?.user?.name).toBe("someone-else");
  });

  it("resets before it persists, not after — a swapped order must fail this test", () => {
    const qc = client.current!;
    const order: string[] = [];
    const clearSpy = vi.spyOn(qc, "clear").mockImplementation(() => {
      order.push("clear");
    });
    persistSessionMock.mockImplementationOnce(() => {
      order.push("persist");
    });

    establishSession(newIdentityProfile());

    expect(order).toEqual(["clear", "persist"]);
    clearSpy.mockRestore();
  });
});

describe("resetClientCache — the transfer tray", () => {
  it("cancels in-flight uploads and drops rows carrying file names, destinations and faults", () => {
    // Not Zustand: `@/lib/transfers-store` is a module-level `let`, read through
    // `useSyncExternalStore` by `@/hooks/use-transfers`, and `TransferTrayHost`
    // is mounted in the root layout (`app/providers.tsx`), so the tray renders
    // on /login too. Asserted against `transfersSnapshot()`, which is exactly
    // what the hook reads — so this test needs no React and, living in
    // `src/lib`, imports nothing from `@/hooks`.
    const controller = new AbortController();
    transfersStore.add({
      id: "t1",
      name: "quarterly-report.pdf",
      destination: "backups/2026",
      bytes: 4096,
      status: "uploading",
    });
    transfersStore.registerController("t1", controller);
    transfersStore.add({
      id: "t2",
      name: "payroll.xlsx",
      destination: "backups/2026",
      bytes: 2048,
      status: "failed",
      error: "403 Forbidden: SignatureDoesNotMatch",
    });

    let notified = 0;
    const unsubscribe = subscribeTransfers(() => {
      notified += 1;
    });
    expect(transfersSnapshot()).toHaveLength(2);

    resetClientCache();

    expect(transfersSnapshot()).toHaveLength(0);
    // What made these rows worth clearing is what they say, so assert the
    // strings are gone rather than only counting rows.
    const left = JSON.stringify(transfersSnapshot());
    expect(left).not.toContain("quarterly-report.pdf");
    expect(left).not.toContain("backups/2026");
    expect(left).not.toContain("SignatureDoesNotMatch");
    // And the upload actually stopped: an in-flight PUT left running would keep
    // writing under credentials the outgoing operator already sent.
    expect(controller.signal.aborted).toBe(true);
    // A tray already mounted on the page actually re-renders, rather than the
    // array being swapped silently under its subscribers.
    expect(notified).toBeGreaterThan(0);
    unsubscribe();
  });
});

describe("resetClientCache — the store ratchet", () => {
  it("accounts for every module-level store under src/, so a new one cannot be silently forgotten", async () => {
    // A count-based ratchet, in the idiom of scripts/lint-tokens-css.mjs and
    // scripts/lint-dead-css.mjs: it fails until someone consciously updates the
    // expected set below, rather than letting a fourth store slip past a
    // hand-written clear list that nothing forces anyone to extend.
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const path = await import("node:path");

    // TWO markers, because Zustand is not the only shape a module-level store
    // takes in this repo.
    //
    // (a) A file that imports a store-creating export from zustand (`create`,
    //     or `createStore`/`createWithEqualityFn` from its `vanilla` /
    //     `traditional` entry points). This is the actual discriminating signal
    //     — matching on a `create<...>(` call shape instead would miss the
    //     untyped form (`create((set) => ...)`, the one zustand's own docs lead
    //     with) and any nested generic (`create<Foo<Bar>>(` breaks a naive
    //     `[^>]*`).
    // (b) A file that CALLS React's `useSyncExternalStore` — the call shape,
    //     `name` followed by `(`, so a prose mention of the name in a comment
    //     is not a match. That hook is React's own seam for reading state that
    //     lives outside React, which for a module-level store means state that
    //     outlives a soft navigation exactly as the QueryClient does. Marker
    //     (a) alone cannot see the transfers store, whose rows carry the
    //     outgoing operator's file names onto /login.
    //
    // Both are deliberately source-text scans, not an import graph walk, so the
    // test needs no build step. Neither can see a bare module-level `let` read
    // through a hand-written hook; this is a ratchet over two known shapes, and
    // `session-lifecycle.ts` says so rather than claiming more.
    const storeImportPattern =
      /import\s*\{[^}]*\b(?:create|createStore|createWithEqualityFn)\b[^}]*\}\s*from\s*["']zustand(?:\/(?:vanilla|react|traditional))?["']/;
    const externalStorePattern = /\buseSyncExternalStore\s*\(/;

    function findStoreFiles(dir: string): string[] {
      const found: string[] = [];
      for (const name of readdirSync(dir)) {
        if (name === "node_modules") continue;
        const full = path.join(dir, name);
        const stat = statSync(full);
        if (stat.isDirectory()) {
          found.push(...findStoreFiles(full));
          continue;
        }
        if (!/\.tsx?$/.test(name) || /\.(test|spec)\.tsx?$/.test(name)) continue;
        const content = readFileSync(full, "utf8");
        if (storeImportPattern.test(content) || externalStorePattern.test(content)) {
          found.push(path.relative(process.cwd(), full).split(path.sep).join("/"));
        }
      }
      return found;
    }

    const discovered = findStoreFiles("src").sort();

    // As of this test: exactly these four. Three of them correspond to state
    // `resetClientCache()` clears — note that `use-transfers.ts` is the READER;
    // the state it subscribes to lives in `src/lib/transfers-store.ts`, which
    // is what actually gets cleared. `use-web-crypto.ts` is listed and
    // deliberately NOT cleared, because it holds no state of its own and
    // answers a property of the origin rather than of the signed-in operator —
    // said so at its definition, as the message below requires.
    // `track-operation.ts` imports `OperationsState`'s TYPE but creates no
    // store, so it does not appear.
    const expected = [
      "src/hooks/use-transfers.ts",
      "src/hooks/use-web-crypto.ts",
      "src/lib/k8s-reconcile.ts",
      "src/lib/notifications/operations-store.ts",
    ].sort();

    expect(
      discovered,
      "A module-level store was added or removed under src/ (a zustand store, or " +
        "state read through useSyncExternalStore). If added: either clear it in " +
        "resetClientCache() (src/lib/session-lifecycle.ts), or, if it is " +
        "deliberately session-independent, leave it out and say why in a comment " +
        "at its definition — then update the `expected` set in this test either way.",
    ).toEqual(expected);
  });
});
