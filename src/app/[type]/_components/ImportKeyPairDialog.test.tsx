/**
 * ImportKeyPairDialog.test.tsx — the secret-leak guard.
 *
 * The dialog's own note promises "The private key stays with you and is never
 * uploaded." Pasting `-----BEGIN OPENSSH PRIVATE KEY-----…` into Public key
 * must therefore never reach the body of `POST /os-keypairs`: if only Nova
 * refused it, the secret would already have left the browser.
 *
 * So the assertion that matters is NEGATIVE: no request is made. `importKey` is
 * the single call path to that POST, and `fetch` is watched as well, so nothing
 * can reach the network by another route.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

const importKey = vi.fn();
vi.mock("@/hooks/use-keypair-actions", () => ({
  useKeypairActions: () => ({ importKey }),
}));

import { ImportKeyPairDialog } from "./ImportKeyPairDialog";

const PRIVATE_KEY = [
  "-----BEGIN OPENSSH PRIVATE KEY-----", // gitleaks:allow — fixture; asserts a pasted private key is never sent to POST /os-keypairs, not a real key
  "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gt",
  "-----END OPENSSH PRIVATE KEY-----",
].join("\n");

const PUBLIC_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyMaterial user@host";

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  importKey.mockReset();
  importKey.mockResolvedValue({ name: "laptop", type: "ssh" });
  fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
});

afterEach(() => {
  fetchSpy.mockRestore();
  cleanup();
});

function submit(): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Import",
  );
  expect(btn).toBeDefined();
  return btn as HTMLButtonElement;
}

function field(id: string): HTMLElement {
  const el = document.querySelector(`#${id}`);
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

describe("ImportKeyPairDialog — a pasted private key never leaves the browser", () => {
  it("blocks submit, says so on the field, and makes NO request", () => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);

    fireEvent.change(field("cf-kp-import-name"), { target: { value: "laptop" } });
    fireEvent.change(field("cf-kp-import-pub"), { target: { value: PRIVATE_KEY } });

    const pub = field("cf-kp-import-pub");
    expect(pub.getAttribute("aria-invalid")).toBe("true");
    const errorId = pub.getAttribute("aria-describedby");
    expect(errorId).toBe("cf-kp-import-pub-error");
    expect(document.getElementById(errorId!)?.textContent).toMatch(
      /must be the public key, not the private key/i,
    );

    const button = submit();
    expect(button.disabled).toBe(true);

    // Belt and braces: click it anyway, then prove nothing was sent.
    fireEvent.click(button);
    expect(importKey).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    "-----BEGIN RSA PRIVATE KEY-----\nMIIE…",
    "-----BEGIN PRIVATE KEY-----\nMIIE…",
    "-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIE…", // gitleaks:allow — truncated PEM headers used only to prove the paste-a-private-key gate fires, none is valid key material
  ])("catches the %s header too", (material) => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-kp-import-name"), { target: { value: "laptop" } });
    fireEvent.change(field("cf-kp-import-pub"), { target: { value: material } });

    fireEvent.click(submit());
    expect(importKey).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("still imports a real public key — the guard is not a blanket block", () => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-kp-import-name"), { target: { value: "laptop" } });
    fireEvent.change(field("cf-kp-import-pub"), { target: { value: PUBLIC_KEY } });

    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    expect(importKey).toHaveBeenCalledWith({
      name: "laptop",
      public_key: PUBLIC_KEY,
      type: "ssh",
    });
  });
});

describe("ImportKeyPairDialog — the same Name rule as Create", () => {
  it("refuses a 260-character name before sending, instead of reporting Nova's 400", () => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-kp-import-name"), { target: { value: "a".repeat(260) } });
    fireEvent.change(field("cf-kp-import-pub"), { target: { value: PUBLIC_KEY } });

    const name = field("cf-kp-import-name");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("cf-kp-import-name-error")?.textContent).toMatch(
      /255 characters or fewer/i,
    );
    expect(submit().disabled).toBe(true);

    fireEvent.click(submit());
    expect(importKey).not.toHaveBeenCalled();
  });
});

describe("ImportKeyPairDialog — the name rule Nova enforces", () => {
  it("states the rule in the Name hint", () => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);
    expect(field("cf-kp-import-name")).toHaveAccessibleDescription(
      "Letters, digits, spaces, hyphens and underscores. 255 characters or fewer.",
    );
  });

  it.each(["a.b", "me@host"])("refuses %j on the field and makes NO request", (bad) => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-kp-import-name"), { target: { value: bad } });
    fireEvent.change(field("cf-kp-import-pub"), { target: { value: PUBLIC_KEY } });

    expect(field("cf-kp-import-name").getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("cf-kp-import-name-error")?.textContent).toBe(
      "Use letters, digits, spaces, hyphens and underscores",
    );
    expect(submit().disabled).toBe(true);
    fireEvent.click(submit());
    expect(importKey).not.toHaveBeenCalled();
  });
});

describe("ImportKeyPairDialog — the Public key hint names what Nova accepts", () => {
  it("says an OpenSSH public key or a PEM certificate when the paste looks like neither", () => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-kp-import-pub"), { target: { value: "not a key" } });

    expect(field("cf-kp-import-pub")).toHaveAccessibleDescription(
      "This doesn’t look like an OpenSSH public key or a PEM certificate. Nova will reject it if it isn’t valid.",
    );
  });

  it("shows no hint for a well-formed public key", () => {
    render(<ImportKeyPairDialog open onClose={() => {}} />);
    fireEvent.change(field("cf-kp-import-pub"), { target: { value: PUBLIC_KEY } });

    expect(field("cf-kp-import-pub")).not.toHaveAccessibleDescription();
  });
});
