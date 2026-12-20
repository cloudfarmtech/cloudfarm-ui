/**
 * E2E — Object Storage bucket list (`/buckets`).
 *
 * Scoped to the critical journey and the mutation's happy/error flows, not to
 * every label and spacing value.
 *
 * What is here, and why each earns an E2E rather than a unit test:
 *
 *   1. Create → listed → delete — the mutation round trip, end to end through
 *      the real dialogs and the real query invalidation.
 *   2. Delete refused (409) — the one product-visible error copy on this
 *      screen. The mock answers with the S3 JSON body specifically, so this
 *      proves the friendly sentence keys off the STATUS and not off a body
 *      shape that happens to be recognised.
 *   3. System rows cannot be mutated — a safety rule, not a cosmetic one: a
 *      service-owned bucket must never expose delete.
 *   4. The 204 empty account — RGW answers an empty account with no body at
 *      all, and treating that as JSON would render a load error where the
 *      empty state belongs.
 *   5. Unknown counters render as an em-dash, never 0 — "0 objects" on a
 *      bucket that holds hundreds of backups invites a delete.
 *   6. The `unavailable` state, reached only by an absent catalog entry.
 *   7. The S3 access dialog's endpoint derivation, including the guard that
 *      refuses to print an origin it cannot vouch for.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  BUCKET,
  installBucketsMock,
  seedBucketsEnv,
  seedBucketsEnvWithoutSwift,
  type BucketsMockCtx,
  type BucketsMockInit,
} from "./fixtures/mock-buckets";

const BUCKETS_LIST = "/buckets";

test.use({ viewport: { width: 1440, height: 1200 } });

async function gotoBuckets(page: Page, init: BucketsMockInit = {}): Promise<BucketsMockCtx> {
  await seedBucketsEnv(page);
  const ctx = await installBucketsMock(page, init);
  await page.goto(BUCKETS_LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

async function openRowMenu(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
}

/* ------------------------------ the list itself ---------------------------- */

test.describe("Bucket list", () => {
  test("lists buckets name-ascending with counts and sizes, and no Created column", async ({ page }) => {
    await gotoBuckets(page);

    await expect(row(page, BUCKET.assets)).toBeVisible();
    // Name ascending, not the created-descending default of other lists.
    const names = await page.locator("tbody tr td:first-child").allInnerTexts();
    expect(names.map((n) => n.split("\n")[0].trim())).toEqual([
      BUCKET.assets,
      BUCKET.site,
      BUCKET.unknown,
      BUCKET.volumeBackups,
    ]);

    await expect(row(page, BUCKET.assets)).toContainText("1,240");
    await expect(row(page, BUCKET.assets)).toContainText("5 GiB");
    // The listing's `last_modified` tracks metadata changes, so no column names it a creation time.
    await expect(page.getByRole("columnheader", { name: "Created" })).toHaveCount(0);
  });

  // Absent counters mean UNKNOWN. Rendering them as 0 would say a bucket is
  // empty and safe to delete when nobody knows what it holds.
  test("renders an em-dash, never 0, when RGW reported no counters", async ({ page }) => {
    await gotoBuckets(page);

    const target = row(page, BUCKET.unknown);
    await expect(target).toBeVisible();
    await expect(target).toContainText("—");
    await expect(target).not.toContainText("0 B");
  });

  // RGW answers an empty account with 204 and NO body. Parsing that as JSON
  // throws, and the screen would show a load error instead of the empty state.
  test("shows the empty state for a 204 account listing", async ({ page }) => {
    await gotoBuckets(page, { buckets: [] });

    await expect(page.getByText("No buckets yet")).toBeVisible();
    await expect(page.getByRole("button", { name: /create bucket/i }).first()).toBeVisible();
  });

  test("shows the retryable error state when the listing fails", async ({ page }) => {
    await gotoBuckets(page, { fail: { listStatus: 503 } });

    await expect(page.getByRole("button", { name: /retry/i })).toBeVisible();
  });

  // The non-retryable state is reached only by an explicit hasService("swift")
  // catalog probe — never by an error shape.
  test("shows the non-retryable unavailable state when swift is not in the catalog", async ({ page }) => {
    await seedBucketsEnvWithoutSwift(page);
    await installBucketsMock(page);
    await page.goto(BUCKETS_LIST);

    await expect(page.getByText(/object storage isn.t available in this region/i)).toBeVisible();
    // No retry: it is an affordance that cannot succeed here.
    await expect(page.getByRole("button", { name: /retry/i })).toHaveCount(0);
  });
});

/* -------------------------------- the journey ------------------------------ */

test.describe("Create and delete", () => {
  test("creates a bucket, lists it, then deletes it", async ({ page }) => {
    const ctx = await gotoBuckets(page);

    await page.getByRole("button", { name: /create bucket/i }).first().click();
    // One short field: the `narrow` role step.
    await expect(page.getByRole("dialog")).toHaveCSS("max-width", "480px");
    await page.locator("#cf-bucket-name").fill("new-reports");
    await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();

    await expect(row(page, "new-reports")).toBeVisible();
    expect(ctx.created).toContain("new-reports");
    // A brand-new bucket is nobody's service bucket.
    await expect(row(page, "new-reports")).not.toContainText("System");

    await openRowMenu(page, "new-reports");
    await page.getByRole("menu").getByRole("menuitem", { name: /^Delete/ }).click();
    await page
      .getByRole("dialog", { name: "Delete Bucket" })
      .getByRole("button", { name: "Delete", exact: true })
      .click();

    await expect(row(page, "new-reports")).toHaveCount(0);
    expect(ctx.deleted).toContain("new-reports");
  });

  // Swift has no recursive delete, so this is a real dead end the UI must name.
  // The mock answers in the S3 JSON shape on purpose: the friendly sentence has
  // to come from the STATUS, because RGW words this same failure three ways.
  test("refuses to delete a non-empty bucket and says why", async ({ page }) => {
    await gotoBuckets(page, { contents: { [BUCKET.assets]: 12 } });

    await openRowMenu(page, BUCKET.assets);
    await page.getByRole("menu").getByRole("menuitem", { name: /^Delete/ }).click();
    await page
      .getByRole("dialog", { name: "Delete Bucket" })
      .getByRole("button", { name: "Delete", exact: true })
      .click();

    await expect(page.getByText("The bucket still has objects in it. Delete them first.")).toBeVisible();
    // The row survives, and the raw fault code never reaches the user.
    await expect(row(page, BUCKET.assets)).toBeVisible();
    await expect(page.getByText("BucketNotEmpty")).toHaveCount(0);
  });

  test("blocks a name the S3 API could never address, and says which rule", async ({ page }) => {
    await gotoBuckets(page);

    await page.getByRole("button", { name: /create bucket/i }).first().click();
    const submit = page.getByRole("dialog").getByRole("button", { name: "Create", exact: true });

    await page.locator("#cf-bucket-name").fill("My_Bucket");
    // The same message also rides the disabled submit button's hidden reason
    // span (bucket-rules.ts's `blockedReason` mirrors `error`) — scope to the
    // field's own error slot to avoid a strict-mode collision.
    await expect(page.locator("#cf-bucket-name-error")).toHaveText(
      "Use lowercase letters, numbers and hyphens only",
    );
    await expect(submit).toBeDisabled();

    // Swift's PUT is idempotent and answers 202 for an existing bucket, so the
    // server will NOT reject a duplicate — this check is the only thing that does.
    await page.locator("#cf-bucket-name").fill(BUCKET.assets);
    // Scoped to the field's own error slot — the same message also rides the
    // disabled submit button's hidden reason span (see the charset case above).
    await expect(page.locator("#cf-bucket-name-error")).toHaveText(/already exists/i);
    await expect(submit).toBeDisabled();

    await page.locator("#cf-bucket-name").fill("valid-name");
    await expect(submit).toBeEnabled();
  });

  test("keeps the dialog open and shows the backend reason when create fails", async ({ page }) => {
    await gotoBuckets(page, {
      fail: {
        createStatus: 403,
        createBody: "<Error><Code>AccessDenied</Code><Message>Quota exceeded.</Message></Error>",
      },
    });

    await page.getByRole("button", { name: /create bucket/i }).first().click();
    await page.locator("#cf-bucket-name").fill("blocked-bucket");
    await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();

    await expect(page.getByText("Quota exceeded.")).toBeVisible();
    // The user's input survives the failure.
    await expect(page.locator("#cf-bucket-name")).toHaveValue("blocked-bucket");
  });
});

/* -------------------------------- system rows ------------------------------ */

// A safety rule: a service-owned bucket holds volume and database backups,
// and the UI must never offer to destroy them.
test.describe("System buckets", () => {
  test("marks a service-owned bucket and omits delete entirely", async ({ page }) => {
    const ctx = await gotoBuckets(page);

    await expect(row(page, BUCKET.volumeBackups)).toContainText("System");

    await openRowMenu(page, BUCKET.volumeBackups);
    // ABSENT, not held closed: a disabled item is one refactor away from being
    // re-enabled on a bucket a platform service owns.
    await expect(
      page.getByRole("menu").getByRole("menuitem", { name: /^Delete/ }),
    ).toHaveCount(0);
    // S3 access stays — reading from a System bucket with a client is legitimate.
    await expect(
      page.getByRole("menu").getByRole("menuitem", { name: "S3 access" }),
    ).toBeVisible();

    await page.keyboard.press("Escape");
    expect(ctx.deleted).toEqual([]);
  });

  test("does not badge a user bucket that merely resembles a system name", async ({ page }) => {
    await gotoBuckets(page, {
      buckets: [{ name: "my-volumebackups", count: 1, bytes: 1024, last_modified: "2026-06-01T00:00:00.000Z" }],
    });

    await expect(row(page, "my-volumebackups")).not.toContainText("System");
    await openRowMenu(page, "my-volumebackups");
    await expect(page.getByRole("menu").getByRole("menuitem", { name: /^Delete/ })).toBeEnabled();
  });
});

/* ------------------------------- S3 access --------------------------------- */

test.describe("S3 access dialog", () => {
  test("is scoped to its bucket: endpoint, bucket URL and a command naming it", async ({ page }) => {
    await gotoBuckets(page);

    await openRowMenu(page, BUCKET.assets);
    await page.getByRole("menu").getByRole("menuitem", { name: /^S3 access/ }).click();
    const dialog = page.getByRole("dialog");

    // The ORIGIN of the Swift catalog URL — not the Swift path itself.
    await expect(dialog).toContainText("https://rgw.example.net:8080");
    await expect(dialog).not.toContainText("/swift/v1");

    // Scoped to the bucket the row belongs to.
    await expect(dialog).toContainText(BUCKET.assets);
    await expect(dialog).toContainText(
      `aws s3 ls s3://${BUCKET.assets} --endpoint-url https://rgw.example.net:8080`,
    );

    // Virtual-hosted–style: the bucket is a subdomain of the endpoint host.
    await expect(dialog).toContainText(`https://${BUCKET.assets}.rgw.example.net:8080`);
    await expect(dialog).toContainText("Virtual-hosted–style");
  });

  // Ceph cannot serve S3 and Swift from the same root, so a catalog path that
  // is not under /swift/ means the origin is a guess. Printing a host the CLI
  // cannot reach is worse than admitting there is none.
  test("refuses to print an endpoint it cannot vouch for", async ({ page }) => {
    await gotoBuckets(page, { fail: { catalogNonSwiftPrefix: true } });

    await openRowMenu(page, BUCKET.assets);
    await page.getByRole("menu").getByRole("menuitem", { name: /^S3 access/ }).click();
    const dialog = page.getByRole("dialog");

    await expect(dialog).toContainText(/no s3 endpoint is published/i);
    await expect(dialog).not.toContainText("rgw.example.net");
  });

  test("degrades when the region publishes no object-store entry", async ({ page }) => {
    await gotoBuckets(page, { fail: { catalogMissing: true } });

    await openRowMenu(page, BUCKET.assets);
    await page.getByRole("menu").getByRole("menuitem", { name: /^S3 access/ }).click();
    await expect(page.getByRole("dialog")).toContainText(/no s3 endpoint is published/i);
  });
});
