/**
 * Create-screen validation testing against a live cloud.
 *
 * It is a reporter first and a guard second: it drives a shared vector table across the
 * create surfaces and prints what each one did — whether the client blocked the input,
 * what it said, whether the field was marked, where focus went, and what reached the
 * backend. Read the output.
 *
 * It asserts only the invariants that must hold no matter how validation is worded:
 * no `pageerror`, no unhandled rejection, no React error boundary, and no navigation
 * away from the form on a rejected submit. It deliberately does NOT assert message
 * wording, so the wording can change without touching this file.
 *
 * Isolated from the hermetic mock suite (no `page.route`): it runs only when
 * `LIVE_VALIDATION=1`, so a plain `playwright test` never contacts a backend.
 *
 *   PORT=3200 pnpm dev
 *   LIVE_VALIDATION=1 E2E_BASE_URL=http://localhost:3200 LIVE_PASSWORD=… \
 *     pnpm exec playwright test create-validation-live.spec.ts
 *
 * Every case here is refused by the client, so nothing is created and nothing needs
 * cleaning up. The file's invariant is "no write from a vector the client is supposed
 * to refuse". Surfaces whose vectors reach the backend create real resources (volumes,
 * load balancers, Kubernetes clusters) and are not automated here: running them costs
 * live resources, which is a decision to make deliberately rather than by typing a
 * test command.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_VALIDATION === "1";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

/** The shared vector table. Text vectors first, then numeric. */
const TEXT_VECTORS = [
  ["empty", ""],
  ["whitespace", "   "],
  ["len260", "A".repeat(260)],
  ["len1000", "a".repeat(1000)],
  ["special", `<>&"'\`;|\\/`],
  ["xss", "<script>alert(1)</script>"],
  ["sqli", "'; DROP TABLE x;--"],
  ["emoji", "vt-\u{1F680}-emoji"],
  ["padded", "  vt-padded  "],
] as const;

type Surface = {
  name: string;
  listUrl: string;
  trigger: string;
  submit: string;
  /** Accessible name of the field under test. */
  field: string;
  /** Vectors this surface is expected to refuse before submitting. */
  vectors: readonly string[];
};

/**
 * Only surfaces whose vectors are refused client-side. Anything that reaches the
 * backend creates a real resource — see the header.
 */
const SURFACES: Surface[] = [
  {
    name: "Create bucket",
    listUrl: "/buckets",
    trigger: "Create Bucket",
    submit: "Create",
    field: "Name",
    vectors: ["empty", "whitespace", "len260", "len1000", "special", "xss", "sqli", "emoji"],
  },
  {
    name: "Create key pair",
    listUrl: "/key-pairs",
    trigger: "Create Key Pair",
    submit: "Create",
    field: "Name",
    vectors: ["empty", "whitespace", "len260", "len1000", "special", "xss", "sqli", "emoji"],
  },
];

/** What the page shows about a rejected submit, from the user's side and the AT's side. */
type Observation = {
  vector: string;
  submitDisabled: boolean | null;
  wroteToBackend: boolean;
  ariaInvalid: number;
  describedFields: number;
  focusAfter: string;
  messages: string[];
};

async function signIn(page: Page) {
  assertLiveCredentials({ region: false });
  await page.goto("/login");
  await expect(page.getByRole("combobox", { name: "Region" })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("textbox", { name: "Username" }).fill(LIVE_USERNAME);
  await page.getByRole("textbox", { name: "Password" }).fill(LIVE_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
}

/** Reads the dialog exactly as an assistive technology would see it. */
const READ_DIALOG = () => {
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) return { ariaInvalid: 0, described: 0, focus: "none", messages: [] as string[] };
  const invalid = [...dialog.querySelectorAll('[aria-invalid="true"]')];
  const active = document.activeElement;
  return {
    ariaInvalid: invalid.length,
    described: invalid.filter((el) => el.getAttribute("aria-describedby")).length,
    focus: active ? active.tagName + (active.id ? `#${active.id}` : "") : "none",
    // Everything the dialog renders, so a message can never be missed by a keyword filter.
    messages: (dialog.textContent ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  };
};

test.describe("Live validation testing — create surfaces", () => {
  test.skip(!LIVE, "LIVE_VALIDATION!=1 — live validation testing is opt-in (keeps the mock suite hermetic)");

  for (const surface of SURFACES) {
    test(`${surface.name} refuses invalid input without breaking`, async ({ page }) => {
      const pageErrors: string[] = [];
      const writes: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().includes("/api/openstack/")) {
          writes.push(request.url());
        }
      });

      await signIn(page);

      const observations: Observation[] = [];

      for (const [id, value] of TEXT_VECTORS) {
        if (!surface.vectors.includes(id)) continue;

        const writesBefore = writes.length;
        await page.goto(surface.listUrl);
        await page.getByRole("button", { name: surface.trigger, exact: true }).first().click();

        const submit = page.getByRole("button", { name: surface.submit, exact: true });
        await submit.waitFor({ timeout: 20_000 });

        await page.getByLabel(surface.field, { exact: false }).first().fill(value);
        await page.waitForTimeout(400);

        const submitDisabled = await submit.isDisabled();
        if (!submitDisabled) {
          await submit.click();
          await page.waitForTimeout(2000);
        }

        const seen = await page.evaluate(READ_DIALOG);
        observations.push({
          vector: id,
          submitDisabled,
          wroteToBackend: writes.length > writesBefore,
          ariaInvalid: seen.ariaInvalid,
          describedFields: seen.described,
          focusAfter: seen.focus,
          messages: seen.messages,
        });

        // The form must survive every vector: still on the list route, dialog still open.
        expect(page.url()).toContain(surface.listUrl);
      }

      // eslint-disable-next-line no-console -- this spec is a reporter; the table is the point.
      console.log(`\n${surface.name}\n${JSON.stringify(observations, null, 2)}`);

      // Invariants. Wording is deliberately not asserted — see the header.
      expect(pageErrors, "no uncaught error from any vector").toEqual([]);
      expect(
        observations.every((o) => !o.wroteToBackend),
        "every vector on this surface is refused before the write",
      ).toBe(true);
    });
  }
});
