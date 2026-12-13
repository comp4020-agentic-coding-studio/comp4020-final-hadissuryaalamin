import { test, expect, type Page } from "@playwright/test";

type Account = { role: string; username: string; password: string };

// The runner prints these logins and passes them to this process.
const accounts: Account[] = JSON.parse(process.env.STOCKTAKE_UI_ACCOUNTS ?? "[]");

const DESTINATIONS: Record<string, string> = {
  admin: "/home.html",
  cleaner: "/home.html",
  storekeeper: "/stocktake-count.html",
  purchasing: "/stocktake-orders.html",
};

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

const AREAS = [
  "right_shelf",
  "middle_shelf",
  "left_shelf",
  "back_shelf_1",
  "back_shelf_2",
  "storage_right",
  "storage_left",
  "storage_back",
  "unpacked",
];

// A valid 1x1 JPEG. The server checks the SOI and EOI markers, not the pixels.
const JPEG =
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

// This spec sets both widths itself, so the second Playwright project would
// repeat the same data-changing flow against the same disposable database.
test.beforeEach(({ }, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "This spec sets both widths itself");
});

function accountFor(role: string): Account {
  const account = accounts.find((entry) => entry.role === role);
  if (!account) throw new Error(`The runner did not supply a ${role} account`);
  return account;
}

async function signIn(page: Page, role: string): Promise<void> {
  const account = accountFor(role);
  await page.goto("/");
  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === DESTINATIONS[role]);
}

async function switchRole(page: Page, role: string): Promise<void> {
  await page.context().clearCookies();
  await signIn(page, role);
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

function expectClean(errors: string[]): void {
  // The save-retry and upload-retry checks abort a request on purpose, and the
  // login page asks /api/session before anyone is signed in.
  const real = errors.filter(
    (text) => !/Failed to load resource: net::ERR_FAILED/.test(text) && !/status of 401/.test(text),
  );
  expect(real).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    const body = document.body;
    return Math.max(doc.scrollWidth - doc.clientWidth, body.scrollWidth - body.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function shot(page: Page, name: string, width: number): Promise<void> {
  await page.screenshot({ path: `data/stocktake-ui/screens/${name}-${width}.png` });
}

type ApiResult = { status: number; body: any };

async function api(page: Page, path: string, init: { method?: string; body?: unknown } = {}): Promise<ApiResult> {
  return page.evaluate(
    async ({ path, method, body }) => {
      const response = await fetch(path, {
        method: method || "GET",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    { path, method: init.method, body: init.body },
  );
}

async function enableSundayOrdering(page: Page, supplierId: number): Promise<void> {
  const catalogue = await api(page, "/api/stocktake/catalogue");
  const supplier = catalogue.body.suppliers.find((entry: any) => entry.id === supplierId);
  expect(supplier).toBeTruthy();
  const updated = await api(page, `/api/stocktake/suppliers/${supplierId}`, {
    method: "PUT",
    body: {
      name: supplier.name,
      email: supplier.email,
      phone: supplier.phone,
      website_url: supplier.website_url,
      order_days: [1, 4, 7],
      cover_day: supplier.cover_day,
      cover_pct: supplier.cover_pct,
      active: supplier.active,
    },
  });
  expect(updated.status).toBe(200);
}

async function fillAndConfirmAll(page: Page, countId: number): Promise<void> {
  const outcome = await page.evaluate(async (id) => {
    const call = async (path: string, method: string, body?: unknown) => {
      const response = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const detail = await call(`/api/stocktake/counts/${id}`, "GET");
    if (detail.status !== 200) return { ok: false, step: "detail", status: detail.status };
    for (const line of detail.body.lines) {
      const saved = await call(`/api/stocktake/counts/${id}/lines/${line.item_id}`, "PUT", {
        shelf: 1,
        storage: 0,
        revision: line.revision,
      });
      if (saved.status !== 200) return { ok: false, step: "save", status: saved.status, item: line.item_id };
      const confirmed = await call(`/api/stocktake/counts/${id}/lines/${line.item_id}/confirm`, "POST", {
        revision: saved.body.line.revision,
      });
      if (confirmed.status !== 200) return { ok: false, step: "confirm", status: confirmed.status, item: line.item_id };
    }
    return { ok: true, lines: detail.body.lines.length };
  }, countId);
  expect(outcome).toMatchObject({ ok: true });
}

async function uploadPhotos(page: Page, countId: number, areas: string[]): Promise<void> {
  const outcome = await page.evaluate(
    async ({ id, areas, jpeg }) => {
      const bytes = Uint8Array.from(atob(jpeg), (char) => char.charCodeAt(0));
      for (const area of areas) {
        const response = await fetch(`/api/stocktake/counts/${id}/photos?area=${encodeURIComponent(area)}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { accept: "application/json", "content-type": "image/jpeg" },
          body: bytes,
        });
        if (response.status !== 201) {
          return { ok: false, area, status: response.status, body: await response.json().catch(() => null) };
        }
      }
      return { ok: true };
    },
    { id: countId, areas, jpeg: JPEG },
  );
  expect(outcome).toMatchObject({ ok: true });
}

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

test("completes a 232-item count at 390 px", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const errors = watchConsole(page);
  await signIn(page, "storekeeper");
  await page.goto("/stocktake-count.html");
  const root = page.locator("#stocktake-count");

  await expect(root.getByRole("heading", { level: 1, name: "Stock count" })).toBeVisible();
  await expect(root).toContainText("Due today");
  await expect(root).toContainText("232 items");
  await expectNoSidewaysScroll(page);
  await shot(page, "S1-count-not-started", PHONE.width);

  await page.getByRole("button", { name: "Start count" }).click();
  await expect(root).toContainText("0 of 232 counted");
  await expect(page.locator('input[data-field="shelf"]')).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S2-count-in-progress", PHONE.width);

  // A lost save keeps the entry and offers a retry.
  let failedSave = false;
  const lineRoute = /\/api\/stocktake\/counts\/\d+\/lines\/\d+$/;
  await page.route(lineRoute, async (route) => {
    if (!failedSave && route.request().method() === "PUT") {
      failedSave = true;
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.locator('input[data-field="shelf"]').fill("5");
  await page.locator('input[data-field="shelf"]').press("Tab");
  await expect(root).toContainText("Not saved");
  await page.unroute(lineRoute);
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(root).toContainText("Saved");

  await page.getByRole("button", { name: "Review count" }).click();
  await expect(root.getByRole("heading", { level: 1, name: "Count photos" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S3-count-photos", PHONE.width);

  // A failed photo upload offers a retry.
  let failedUpload = false;
  const photoRoute = /\/api\/stocktake\/counts\/\d+\/photos/;
  await page.route(photoRoute, async (route) => {
    if (!failedUpload && route.request().method() === "POST") {
      failedUpload = true;
      await route.abort();
      return;
    }
    await route.continue();
  });
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Take photo" }).first().click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(JPEG, "base64") });
  await expect(root).toContainText("Upload failed");
  await page.unroute(photoRoute);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(root).toContainText("Done");

  const today = await api(page, "/api/stocktake/today");
  const countId = today.body.open_count.id;
  await fillAndConfirmAll(page, countId);
  await uploadPhotos(page, countId, AREAS.filter((area) => area !== "right_shelf"));
  await page.reload();
  await expect(root).toContainText("232 of 232 counted");
  await expectNoSidewaysScroll(page);
  await shot(page, "S2-count-complete", PHONE.width);

  await page.getByRole("button", { name: "Review count" }).click();
  await expect(root.getByRole("heading", { level: 1, name: "Count photos" })).toBeVisible();
  await expect(root).toContainText("9 of 9 photos");
  await expectNoSidewaysScroll(page);
  await shot(page, "S3-count-photos-complete", PHONE.width);

  await page.getByRole("button", { name: "Review count" }).click();
  await expect(root.getByRole("heading", { level: 1, name: "Review count" })).toBeVisible();
  const submit = page.getByRole("button", { name: "Finish and send for approval" });
  await expect(submit).toBeEnabled();
  await expectNoSidewaysScroll(page);
  await shot(page, "S4-review-ready", PHONE.width);
  await submit.click();
  await expect(root.getByRole("heading", { level: 1, name: "Count result" })).toBeVisible();
  await expect(root).toContainText("Count submitted.");
  await expectNoSidewaysScroll(page);
  await shot(page, "S5-count-result", PHONE.width);
  expectClean(errors);
});

test("renders S1-S5 at 1440 px with a correction", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const errors = watchConsole(page);
  // Give a second supplier a Sunday order day so the correction creates a
  // second pending request for the orders screens.
  await signIn(page, "admin");
  await enableSundayOrdering(page, 2);
  await switchRole(page, "storekeeper");
  await page.goto("/stocktake-count.html");
  const root = page.locator("#stocktake-count");

  await expect(root).toContainText("Today's count is submitted");
  await expectNoSidewaysScroll(page);
  await shot(page, "S1-count-submitted", DESKTOP.width);

  await page.getByRole("button", { name: "Start correction" }).click();
  await expect(root).toContainText("No items yet");
  await expectNoSidewaysScroll(page);
  await shot(page, "S2-correction-empty", DESKTOP.width);

  await page.getByRole("button", { name: "All items" }).click();
  await expect(root).toContainText("Add an item that is not due");
  await shot(page, "S2-all-items", DESKTOP.width);
  await page.locator('[data-action="add-item"][data-item-id="2"]').click();
  await expect(page.locator('input[data-field="shelf"]')).toBeVisible();
  // The save UI is covered by the 390 px flow. Save through the API here so
  // the correction reaches the confirm step without a second save race.
  const today = await api(page, "/api/stocktake/today");
  const countId = today.body.open_count.id;
  const correctionDetail = await api(page, `/api/stocktake/counts/${countId}`);
  const line = correctionDetail.body.lines.find((entry: any) => entry.item_id === 2);
  const saved = await api(page, `/api/stocktake/counts/${countId}/lines/2`, {
    method: "PUT",
    body: { shelf: 2, storage: 1, revision: line.revision },
  });
  expect(saved.status).toBe(200);
  await page.reload();
  await expect(page.locator('input[data-field="shelf"]')).toHaveValue("2");
  await page.getByRole("button", { name: "Confirm and next" }).click();
  await expect(root).toContainText("1 of 1 counted");
  await expectNoSidewaysScroll(page);
  await shot(page, "S2-correction-counted", DESKTOP.width);

  await page.getByRole("button", { name: "Review count" }).click();
  await expect(root.getByRole("heading", { level: 1, name: "Review count" })).toBeVisible();
  const submit = page.getByRole("button", { name: "Finish and send for approval" });
  await expect(submit).toBeEnabled();
  await expectNoSidewaysScroll(page);
  await shot(page, "S4-review-correction", DESKTOP.width);
  await submit.click();
  await expect(root.getByRole("heading", { level: 1, name: "Count result" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S5-count-result", DESKTOP.width);

  // A correction skips the photo step, so render the real photos view from the
  // submitted count to cover S3 at this width.
  const counts = await api(page, "/api/stocktake/counts");
  const detail = await api(page, `/api/stocktake/counts/${counts.body.counts[0].id}`);
  await page.evaluate((count) => {
    document.getElementById("stocktake-count")!.innerHTML = (window as any).StocktakeCountPhotos.photosHtml(count, {});
  }, detail.body);
  await expect(root.getByRole("heading", { level: 1, name: "Count photos" })).toBeVisible();
  await expect(root).toContainText("0 of 9 photos");
  await expectNoSidewaysScroll(page);
  await shot(page, "S3-count-photos", DESKTOP.width);
  expectClean(errors);
});

async function runOrdersFlow(page: Page, width: number): Promise<void> {
  const errors = watchConsole(page);
  await signIn(page, "purchasing");
  await page.goto("/stocktake-orders.html");
  const root = page.locator("#stocktake-orders");

  await expect(root.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();
  await expect(root).toContainText("Pending");
  await expect(page.locator(".st-request-card").first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S6-orders-pending", width);

  await page.locator("#st-order-search").fill("no-such-po");
  await expect(root).toContainText("No requests");
  await page.locator("#st-order-search").fill("");
  await expect(page.locator(".st-request-card").first()).toBeVisible();

  await page.locator(".st-request-card").first().click();
  await expect(page.getByRole("button", { name: "Approve order" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reject" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S7-request-pending", width);

  await page.getByRole("button", { name: "Approve order" }).click();
  await expect(root).toContainText("Incoming");
  await expect(page.getByRole("button", { name: "Adjust quantity" }).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S8-request-incoming", width);

  await switchRole(page, "storekeeper");
  await page.goto("/stocktake-orders.html");
  await page.getByRole("button", { name: /^Incoming/ }).click();
  await expect(page.locator(".st-request-card").first()).toBeVisible();
  await page.locator(".st-request-card").first().click();
  await expect(root.getByRole("heading", { level: 1, name: "Receive delivery" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S9-receive-delivery", width);

  const lines = page.locator(".st-receive-line:not(.st-finished)");
  const lineCount = await lines.count();
  let shorted = false;
  for (let index = 0; index < lineCount; index++) {
    const line = lines.nth(index);
    const text = await line.innerText();
    const match = text.match(/Expected (\d+)/);
    const expected = match ? Number(match[1]) : 0;
    const short = !shorted && expected >= 2;
    if (short) shorted = true;
    await line.locator("input[data-received]").fill(String(short ? expected - 1 : expected));
  }
  expect(shorted).toBe(true);
  await expect(page.locator(".st-short").first()).toBeVisible();
  await page.getByRole("button", { name: "Save delivery" }).click();
  await expect(root.getByRole("heading", { level: 1, name: "Confirm delivery" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S9-confirm-delivery", width);
  await page.getByRole("button", { name: "Save delivery" }).click();
  await expect(root.getByRole("heading", { level: 1, name: "Delivery saved" })).toBeVisible();
  await shot(page, "S9-delivery-saved", width);

  await page.goto("/stocktake-orders.html");
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.locator(".st-request-card").first()).toBeVisible();
  await page.locator(".st-request-card").first().click();
  await expect(root).toContainText("Timeline");
  await expectNoSidewaysScroll(page);
  await shot(page, "S10-request-finished", width);
  expectClean(errors);
}

test("renders S6-S10 orders at 390 px", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await runOrdersFlow(page, PHONE.width);
});

test("renders S6-S10 orders at 1440 px", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await runOrdersFlow(page, DESKTOP.width);
});

async function runCatalogueFlow(page: Page, width: number): Promise<void> {
  const errors = watchConsole(page);
  await signIn(page, "admin");
  await page.goto("/stocktake-catalogue.html");
  const root = page.locator("#stocktake-catalogue");

  await expect(root.getByRole("heading", { level: 1, name: "Catalogue" })).toBeVisible();
  await expect(root).toContainText("232 items");
  await expect(page.locator(".st-catalogue-table")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S11-catalogue-items", width);

  await page.locator("#st-catalogue-search").fill("Synthetic item 1");
  await expect(page.locator(".st-catalogue-row").first()).toBeVisible();
  await page.locator("#st-catalogue-search").fill("");
  await page.getByRole("button", { name: /No PAR/ }).click();
  await expect(page.locator(".st-catalogue-row").first()).toContainText("No PAR");
  await page.getByRole("button", { name: /No PAR/ }).click();

  await page.locator('.st-tabs button[data-value="suppliers"]').click();
  await expect(page.getByRole("button", { name: "Add supplier" })).toBeVisible();
  await expect(page.locator(".st-supplier-row").first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S12-catalogue-suppliers", width);

  await page.locator('.st-tabs button[data-value="high-to"]').click();
  await expect(root.getByRole("heading", { level: 2, name: "High TO" })).toBeVisible();
  await expect(page.locator("#st-high-to-switch")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S13-catalogue-high-to", width);

  await page.locator('.st-tabs button[data-value="items"]').click();
  const addItem = page.getByRole("button", { name: "Add item" });
  await addItem.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Add item" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S14-item-editor", width);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(addItem).toBeFocused();
  expectClean(errors);
}

test("renders S11-S14 catalogue at 390 px", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await runCatalogueFlow(page, PHONE.width);
});

test("renders S11-S14 catalogue at 1440 px", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await runCatalogueFlow(page, DESKTOP.width);
});

async function runHistoryAccountsFlow(page: Page, width: number): Promise<void> {
  const errors = watchConsole(page);
  await signIn(page, "admin");
  await page.goto("/stocktake-history.html");
  const history = page.locator("#stocktake-history");

  await expect(history.getByRole("heading", { level: 1, name: "Count history" })).toBeVisible();
  await expect(page.locator(".st-history-item").first()).toBeVisible();
  await expect(history).toContainText("Quantities");
  await expectNoSidewaysScroll(page);
  await shot(page, "S15-count-history", width);

  await page.goto("/stocktake-accounts.html");
  const accountsRoot = page.locator("#stocktake-accounts");
  await expect(accountsRoot.getByRole("heading", { level: 1, name: "Stocktake accounts" })).toBeVisible();
  await expect(page.locator(".st-accounts-table")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "S16-accounts", width);
  expectClean(errors);

  await accountsRoot.locator('input[name="username"]').fill("ui-admin");
  await accountsRoot.locator('input[name="password"]').fill("another-password-1");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(accountsRoot).toContainText("That username is already taken.");
}

test("renders S15-S16 history and accounts at 390 px", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await runHistoryAccountsFlow(page, PHONE.width);
});

test("renders S15-S16 history and accounts at 1440 px", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await runHistoryAccountsFlow(page, DESKTOP.width);
});

test("checks role navigation and denied pages at both widths", async ({ page }) => {
  for (const viewport of [PHONE, DESKTOP]) {
    await page.setViewportSize(viewport);

    await page.context().clearCookies();
    await signIn(page, "admin");
    await page.goto("/stocktake-catalogue.html");
    await expect(page.locator('#shell-nav a[href="/stocktake-orders.html"]')).toHaveCount(1);
    await expect(page.locator('#shell-nav a[href="/stocktake-catalogue.html"]')).toHaveCount(1);
    await expect(page.locator('#shell-nav a[href="/stocktake-accounts.html"]')).toHaveCount(1);
    await expect(page.locator('#shell-nav a[href="/admin.html"]')).toHaveCount(1);

    await page.context().clearCookies();
    await signIn(page, "storekeeper");
    await page.goto("/stocktake-count.html");
    await expect(page.locator('#shell-nav a[href="/stocktake-count.html"]')).toHaveCount(1);
    await expect(page.locator('#shell-nav a[href="/stocktake-orders.html"]')).toHaveCount(1);
    await expect(page.locator('#shell-nav a[href="/stocktake-catalogue.html"]')).toHaveCount(0);
    await page.goto("/stocktake-catalogue.html");
    await page.waitForURL((url) => url.pathname === "/stocktake-count.html");

    await page.context().clearCookies();
    await signIn(page, "purchasing");
    await page.goto("/stocktake-orders.html");
    await expect(page.locator('#shell-nav a[href="/stocktake-orders.html"]')).toHaveCount(1);
    await expect(page.locator('#shell-nav a[href="/stocktake-count.html"]')).toHaveCount(0);
    await page.goto("/stocktake-count.html");
    await page.waitForURL((url) => url.pathname === "/stocktake-orders.html");

    await page.context().clearCookies();
    await signIn(page, "cleaner");
    await expect(page.locator('#shell-nav a[href="/cleaner.html"]')).toHaveCount(1);
    await page.goto("/stocktake-count.html");
    await page.waitForURL((url) => url.pathname === "/home.html");
  }
});

test("checks keyboard order, sticky controls and 200% zoom", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signIn(page, "storekeeper");
  await page.goto("/stocktake-count.html");
  const root = page.locator("#stocktake-count");

  await page.getByRole("button", { name: "Start correction" }).click();
  await page.getByRole("button", { name: "All items" }).click();
  await page.locator('[data-action="add-item"]').first().click();
  await expect(page.locator('input[data-field="shelf"]')).toBeVisible();

  await page.getByRole("button", { name: "All items" }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Not counted" })).toBeFocused();
  await page.keyboard.press("Tab");
  // The added item was counted in the main count, so its card starts with the
  // confirm control before the stepper.
  await expect(page.getByRole("button", { name: "Confirm count" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Decrease Shelf" })).toBeFocused();
  await page.locator('input[data-field="shelf"]').focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Increase Shelf" })).toBeFocused();

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const bar = page.locator(".st-action-bar").first();
  await expect(bar).toBeVisible();
  expect(await bar.evaluate((element) => getComputedStyle(element).position)).toBe("sticky");
  const box = await bar.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);

  // 200% zoom proxy: half the desktop viewport.
  await page.setViewportSize({ width: 720, height: 450 });
  await expectNoSidewaysScroll(page);
  await page.getByRole("button", { name: "Review count" }).click();
  await expect(root.getByRole("heading", { level: 1, name: "Review count" })).toBeVisible();
  await expectNoSidewaysScroll(page);

  await page.getByRole("button", { name: "Discard count" }).click();
  await page.getByRole("button", { name: "Discard count" }).last().click();
  await expect(root).toContainText("Today's count is submitted");
});

test("renders expired photo placeholders", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await signIn(page, "admin");
  await page.goto("/stocktake-history.html");
  const html = await page.evaluate(() => {
    const count = { kind: "regular", photos: [{ area: "right_shelf", image_id: null, expired: true }] };
    return {
      photos: (window as any).StocktakeCountPhotos.photosHtml(count, {}),
      history: (window as any).StocktakeHistory.photosHtml(count),
    };
  });
  expect(html.photos).toContain("Photo deleted after 90 days");
  expect(html.history).toContain("Photo deleted after 90 days");
});
