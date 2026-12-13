import { test, expect } from "@playwright/test";

type Account = { role: string; username: string; password: string };

// The runner prints these logins and passes them to this process.
const accounts: Account[] = JSON.parse(process.env.STOCKTAKE_UI_ACCOUNTS ?? "[]");

const DESTINATIONS: Record<string, string> = {
  admin: "/home.html",
  cleaner: "/home.html",
  storekeeper: "/stocktake-count.html",
  purchasing: "/stocktake-orders.html",
};

test("the runner supplies one account per role", () => {
  expect(accounts.map((account) => account.role).sort()).toEqual([
    "admin", "cleaner", "purchasing", "storekeeper",
  ]);
});

for (const account of accounts) {
  test(`signs in as ${account.role}`, async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Username").fill(account.username);
    await page.getByLabel("Password").fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await page.waitForURL((url) => url.pathname === DESTINATIONS[account.role]);
    const session = await page.evaluate(async () => (await fetch("/api/session")).json());
    expect(session).toMatchObject({ username: account.username, role: account.role });
    await expect(page.locator("main").first()).toBeVisible();
  });
}
