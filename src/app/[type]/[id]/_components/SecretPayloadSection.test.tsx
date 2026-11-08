/**
 * SecretPayloadSection.test.tsx — the four states of the on-demand payload
 * read, and the two guarantees that make offering it defensible at all.
 *
 * The section makes stored key material readable back through the UI, so what
 * is pinned here is not layout — it is the narrowing that keeps that honest:
 *
 *   1. NOTHING IS FETCHED UNTIL A CLICK. The read is a mutation precisely so
 *      that rendering the page never touches key material; a future refactor
 *      to `useQuery` would silently break that and pass every other test.
 *   2. HIDE FORGETS. The value must leave React state, not sit behind a mask
 *      that still holds it.
 *
 * Plus the two formats it reads (text as itself, bytes as base64) and the one
 * case it still refuses: a secret with no payload at all.
 */

import * as React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/barbican", () => ({
  getSecretPayloadText: vi.fn(),
  getSecretPayloadBytes: vi.fn(),
}));

import { getSecretPayloadBytes, getSecretPayloadText } from "@/lib/openstack/barbican";
import { SecretPayloadSection } from "./SecretPayloadSection";

const mockGet = vi.mocked(getSecretPayloadText);
const mockGetBytes = vi.mocked(getSecretPayloadBytes);

function renderSection(contentType = "text/plain") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <SecretPayloadSection secretId="00000000-1111-4222-8333-444444444444" contentType={contentType} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockGet.mockReset();
  mockGetBytes.mockReset();
});

describe("nothing is read until asked", () => {
  test("rendering the section fetches no material", () => {
    renderSection();
    expect(mockGet).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /reveal payload/i })).toBeTruthy();
  });

  test("a text secret reads through the text wrapper, which pins Accept to text/plain", async () => {
    // The transport is split by RETURN TYPE (`getSecretPayloadText` hardcodes
    // `Accept: text/plain`, `getSecretPayloadBytes` carries the binary one),
    // and the stored content type decides which half this section reaches.
    // The headers themselves are pinned in `barbican.test.ts`.
    mockGet.mockResolvedValueOnce("hunter2");
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: /reveal payload/i }));

    await waitFor(() => expect(screen.getByText("hunter2")).toBeTruthy());
    expect(mockGet).toHaveBeenCalledWith("00000000-1111-4222-8333-444444444444");
  });
});

describe("hide forgets", () => {
  test("hiding drops the material from state, not behind a mask", async () => {
    mockGet.mockResolvedValueOnce("hunter2");
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: /reveal payload/i }));
    await waitFor(() => expect(screen.getByText("hunter2")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /hide payload/i }));

    // `waitFor`, not a bare assertion: `mutation.reset()` reaches the
    // component through Query's notify batching, so the forget lands a tick
    // after the click rather than inside it.
    await waitFor(() => expect(screen.queryByText("hunter2")).toBeNull());
    // Back at rest, offering the read again — not showing a masked field that
    // still holds the value.
    expect(screen.getByRole("button", { name: /reveal payload/i })).toBeTruthy();
  });
});

/**
 * A failure (and recovery from one) swaps the section's subtree, so the control
 * the keyboard was on can stop existing; without the focus move, focus falls to
 * `<body>` and a keyboard operator loses their place on the page. This is part
 * of the accessibility baseline, so it is pinned rather than left to a manual
 * pass.
 */
describe("focus follows the swap", () => {
  // The `blur()` is not decoration — it is what the BROWSER does and jsdom
  // does not: the Reveal button is `disabled` while the read is in flight,
  // and disabling the focused element drops focus to `<body>` in a real
  // browser. Without this line React happens to reuse the button node and the
  // test passes whether or not the focus effect is present. With it, the test
  // fails without the effect, which is the only reason to keep it.
  test("reveal moves focus to Hide, and hide moves it back to Reveal", async () => {
    mockGet.mockResolvedValueOnce("hunter2");
    renderSection();

    const revealBtn = screen.getByRole("button", { name: /reveal payload/i });
    revealBtn.focus();
    fireEvent.click(revealBtn);
    revealBtn.blur();

    const hideBtn = await screen.findByRole("button", { name: /hide payload/i });
    await waitFor(() => expect(document.activeElement).toBe(hideBtn));

    fireEvent.click(hideBtn);
    hideBtn.blur();

    const backBtn = await screen.findByRole("button", { name: /reveal payload/i });
    await waitFor(() => expect(document.activeElement).toBe(backBtn));
  });

  test("a failure moves focus to the retry, not to the body", async () => {
    mockGet.mockRejectedValueOnce(new ApiError("Request failed (503).", 503, "unavailable"));
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: /reveal payload/i }));

    const retry = await screen.findByRole("button", { name: /try again/i });
    await waitFor(() => expect(document.activeElement).toBe(retry));
  });
});

/*
 * Barbican serves binary formats as decoded bytes, so they are read through the
 * bytes wrapper and shown base64 — the same shape this console sends when it
 * STORES such a secret. The section has to say it is base64: an operator
 * copying the value needs to know it is an encoding of the material, not the
 * material.
 */
describe("a binary payload is shown, base64, and says so", () => {
  test("reveals base64 of the bytes and sends the secret's own Accept", async () => {
    mockGetBytes.mockResolvedValueOnce(Uint8Array.of(0x68, 0x69));
    renderSection("application/octet-stream");

    // The encoding rides the control's own name, so it is stated before the
    // read rather than left for the operator to infer from the value.
    fireEvent.click(screen.getByRole("button", { name: /reveal base64 payload/i }));

    await waitFor(() => expect(screen.getByText("aGk=")).toBeTruthy());
    // Not `application/octet-stream` by default: the reference requires an
    // `Accept` the secret's own `content_types` lists, and Barbican 406s
    // anything else.
    expect(mockGetBytes).toHaveBeenCalledWith("00000000-1111-4222-8333-444444444444", "application/octet-stream");
    expect(mockGet).not.toHaveBeenCalled();
  });

  test("a pkcs8 secret asks for pkcs8, never the octet-stream default", async () => {
    mockGetBytes.mockResolvedValueOnce(Uint8Array.of(0x68, 0x69));
    renderSection("application/pkcs8");

    fireEvent.click(screen.getByRole("button", { name: /reveal base64 payload/i }));

    await waitFor(() => expect(screen.getByText("aGk=")).toBeTruthy());
    expect(mockGetBytes).toHaveBeenCalledWith("00000000-1111-4222-8333-444444444444", "application/pkcs8");
  });
});

/*
 * The section IS a masked field: one row, dots, the eye inside it. What that
 * shape must not do is imply it holds something it does not — so copy is
 * withheld until the read has returned.
 */
describe("the field shape", () => {
  test("rests masked, with no value and nothing to copy", () => {
    renderSection();

    expect(screen.getByText("\u2022".repeat(20))).toBeTruthy();
    expect(screen.getByRole("button", { name: /reveal payload/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });

  test("the same eye reveals and then forgets, in place", async () => {
    mockGet.mockResolvedValueOnce("hunter2");
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: /reveal payload/i }));
    await waitFor(() => expect(screen.getByText("hunter2")).toBeTruthy());
    // Only once the material is actually held does copy appear.
    expect(screen.getByRole("button", { name: /copy payload/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /hide payload/i }));
    await waitFor(() => expect(screen.queryByText("hunter2")).toBeNull());
    expect(screen.getByRole("button", { name: /reveal payload/i })).toBeTruthy();
  });

  // The field has no disabled state of its own, so the guard is the section's.
  test("a second click while the read is in flight does not fire it twice", async () => {
    mockGet.mockReturnValueOnce(new Promise<string>(() => {}));
    renderSection();

    const eye = screen.getByRole("button", { name: /reveal payload/i });
    fireEvent.click(eye);
    // `mutate` reaches the mutationFn on a microtask, and the pending state
    // that gates the second click lands with it.
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));

    fireEvent.click(eye);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe("what the console refuses to show", () => {
  test("a secret with no stored payload says so instead of offering a read", () => {
    renderSection("");

    expect(screen.queryByRole("button", { name: /reveal payload/i })).toBeNull();
    expect(screen.getByText(/no payload stored/i)).toBeTruthy();
  });
});

describe("failures are section-local and distinguish access from outage", () => {
  test("403 reads as a permission answer, not a service failure", async () => {
    mockGet.mockRejectedValueOnce(new ApiError("Request failed (403).", 403, "auth"));
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: /reveal payload/i }));

    await waitFor(() => expect(screen.getByText(/don’t have access/i)).toBeTruthy());
    // The metadata above stayed readable — the copy must say so rather than
    // implying the whole page failed.
    expect(screen.getByText(/readable either way/i)).toBeTruthy();
  });

  test("404 reads as no payload, since an expired-or-empty secret 404s here", async () => {
    mockGet.mockRejectedValueOnce(new ApiError("Request failed (404).", 404, "unknown"));
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: /reveal payload/i }));

    await waitFor(() => expect(screen.getByText(/no stored payload/i)).toBeTruthy());
  });

  test("any other failure keeps the retry affordance", async () => {
    mockGet.mockRejectedValueOnce(new ApiError("Request failed (503).", 503, "unavailable"));
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: /reveal payload/i }));

    await waitFor(() => expect(screen.getByText(/couldn’t load the payload/i)).toBeTruthy());
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });
});
