/**
 * CreateSecretDialog.test.tsx — the Payload hint states Barbican's size limit,
 * read from the same constant the validator refuses on.
 *
 * `useCreateSecret` is stubbed (no network, no operations store); the dialog
 * itself and its pure form logic run for real.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

vi.mock("@/hooks/use-create-secret", () => ({
  useCreateSecret: () => ({ launch: vi.fn(), isPending: false }),
}));

import { CreateSecretDialog } from "./CreateSecretDialog";
import { PAYLOAD_MAX_BYTES } from "./_lib/secret-create";

afterEach(cleanup);

function payload(): HTMLElement {
  const el = document.querySelector("#cf-secret-payload");
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

describe("CreateSecretDialog — the Payload hint", () => {
  it("states the byte limit on a type that offers Generate", () => {
    render(<CreateSecretDialog open onClose={() => {}} />);
    fireEvent.change(document.querySelector("#cf-secret-type")!, { target: { value: "passphrase" } });

    expect(PAYLOAD_MAX_BYTES).toBe(20_000);
    expect(payload()).toHaveAccessibleDescription(
      `Up to ${PAYLOAD_MAX_BYTES.toLocaleString()} bytes. Paste your own, or generate one below. Stored encrypted either way.`,
    );
  });

  it("states the byte limit on a type that does not offer Generate", () => {
    render(<CreateSecretDialog open onClose={() => {}} />);

    expect(payload()).toHaveAccessibleDescription(
      `Up to ${PAYLOAD_MAX_BYTES.toLocaleString()} bytes. Stored encrypted. This console never displays it again.`,
    );
  });
});
