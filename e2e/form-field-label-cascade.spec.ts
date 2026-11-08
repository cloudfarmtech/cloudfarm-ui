/**
 * FormField — Label-primitive cascade proof.
 *
 * FormField.tsx composes the shadcn `Label` primitive (`@/components/ui/label`)
 * for its `<label>` element, passing `className={styles.label}` (`--font-body` /
 * `--text-heading`) alongside Label's own Tailwind base
 * (`text-[length:var(--fs-sm)] font-medium text-foreground`).
 * `cn()` (clsx + tailwind-merge) does not dedupe a CSS-module class against
 * Tailwind utility classes, so both class lists end up on the element; which one
 * wins is a cascade-layer question (Tailwind v4 utilities live inside
 * `@layer base/components/utilities`, and an unlayered CSS-module rule always
 * wins over anything in a layer), not something a snapshot can eyeball.
 *
 * `.label`'s font-size is `var(--fs-sm)` — the SAME value Label's own Tailwind
 * base declares — so font-size cannot discriminate which rule won the cascade.
 * `font-family` is the discriminating property instead: Label's Tailwind base
 * declares no font-family at all (only size/weight/color), so an unstyled label
 * would inherit the browser/Tailwind-preflight default stack, not `--font-body`
 * ('IBM Plex Sans', ...).
 *
 * This is a concrete computed-style check, not a mock: jsdom does not apply real
 * cascade-layer semantics (a Vitest+jsdom probe against this CSS module returns
 * browser defaults such as `font-size: medium` / `color: rgb(0, 0, 0)` rather
 * than the module's declared values), so this runs as a Playwright e2e test
 * against a real FormField consumer (mock server, real browser engine, real
 * compiled CSS).
 *
 * CONSUMER UNDER TEST — `CreateKeyPairDialog`'s "Name" field, a hand-rolled
 * dialog that composes FormField (and so the `Label` primitive). Dialogs built on
 * `patterns/FormDialog` draw their OWN `<label className={styles.label}>`
 * (`var(--fs-sm)` = 14px) and compose no `Label` primitive, so they would not
 * exercise this cascade.
 */
import { test, expect } from "@playwright/test";

import { installKeypairsMock } from "./fixtures/mock-keypairs";

test.use({ viewport: { width: 1440, height: 1400 } });

test.describe("FormField — Label primitive cascade", () => {
  test("the label's computed font-family/font-size are the FormField override, not Label's Tailwind base", async ({
    page,
  }) => {
    await installKeypairsMock(page);
    await page.goto("/key-pairs");

    await page.getByRole("button", { name: "Create key pair" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Create key pair" });
    await expect(dialog).toBeVisible();

    // The FormField label — selected by the `for` it is wired to, so the
    // required mark in its text content can't affect the match.
    const label = dialog.locator('label[for="cf-kp-name"]');
    await expect(label).toBeVisible();

    const computed = await label.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { fontFamily: cs.fontFamily, fontSize: cs.fontSize, color: cs.color };
    });

    // Label's Tailwind base declares no font-family — an unstyled label would
    // fall through to the browser/Tailwind-preflight default, not `--font-body`
    // ('IBM Plex Sans'). This is what actually distinguishes which class won
    // the cascade, since font-size (both 14px) cannot.
    expect(computed.fontFamily).toContain("IBM Plex Sans");

    // FormField.module.css .label: font-size var(--fs-sm) = 14px — matches
    // Label's own `text-[length:var(--fs-sm)]` too; pinned here so a future
    // literal drift on either side is still caught, even though it can't alone
    // prove which rule won.
    expect(computed.fontSize).toBe("14px");

    // --text-heading resolves to --cf-ink-900 (#2c3e50 = rgb(44, 62, 80)). In this
    // theme --color-foreground (Label's own `text-foreground` default) maps to the
    // SAME --cf-ink-900 token, so this assertion mainly pins the resolved value.
    expect(computed.color).toBe("rgb(44, 62, 80)");
  });
});
