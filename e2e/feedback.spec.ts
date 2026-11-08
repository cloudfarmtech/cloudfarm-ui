/**
 * Feedback — the one critical journey: open, fill, send, see the toast.
 *
 * `GET /api/feedback` is intercepted to answer `enabled: true` (the dev server
 * has no FEEDBACK_* configured) and `POST /api/feedback` to answer 201, so
 * GitLab is never contacted. The request body is asserted so the client's
 * assembly — trimmed strings, `cluster` from the address bar — is what the
 * server will validate.
 *
 * `baseURL` carries the host, so the spec derives `cluster` from it rather than
 * hard-coding one.
 */
import { test, expect, type Page } from "@playwright/test";

import { installFlavorsMock } from "./fixtures/mock-flavors";

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

test.describe("Feedback", () => {
  test("files a bug report from the topbar", async ({ page, baseURL }) => {
    await installFlavorsMock(page);

    const posted: unknown[] = [];
    await page.route("**/api/feedback", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: true }) });
        return;
      }
      posted.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });

    await page.goto("/flavors");

    const trigger = page.getByRole("button", { name: "Feedback" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Send" })).toBeDisabled();

    await dialog.getByLabel("Title", { exact: false }).fill("  Volume list does not refresh  ");
    await dialog.getByLabel("Description", { exact: false }).fill("Deleted a volume, the row stayed.");
    await dialog.getByRole("button", { name: "Send" }).click();

    await expect(toast(page, "success")).toContainText("Sent Feedback");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    expect(posted).toEqual([
      {
        type: "bug",
        title: "Volume list does not refresh",
        description: "Deleted a volume, the row stayed.",
        cluster: new URL(baseURL!).host,
        user_agent: expect.stringContaining("Mozilla"),
      },
    ]);
  });

  test("keeps the values and shows the fault when the server refuses", async ({ page }) => {
    await installFlavorsMock(page);
    await page.route("**/api/feedback", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: true }) });
        return;
      }
      await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "GitLab did not answer" }) });
    });
    await page.goto("/flavors");
    await page.getByRole("button", { name: "Feedback" }).click();
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    await dialog.getByLabel("Title", { exact: false }).fill("t");
    await dialog.getByLabel("Description", { exact: false }).fill("d");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByRole("alert")).toContainText("We couldn’t send the feedback. GitLab did not answer");
    await expect(dialog.getByLabel("Title", { exact: false })).toHaveValue("t");
  });
});
