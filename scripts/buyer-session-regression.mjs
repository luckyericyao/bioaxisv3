import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const baseUrl = process.argv[2] ?? "http://127.0.0.1:3014";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(baseUrl).hostname), "Fault injection is local-only");
const output = path.resolve(process.env.BUYER_SESSION_QA_DIR ?? "artifacts/buyer-session-qa");
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
const failures = [];
const evidence = [];
const productPath = "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips";
await mkdir(output, { recursive: true });

const confirmedReceipt = { ok: true, mode: "durable-queue", referenceId: "QA-SESSION-LOCAL-ONLY", message: "Request received and stored for BioAxis review." };

async function scenario(name, init, run, reply = () => confirmedReceipt) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  const submissions = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (init) await page.addInitScript(init);
  await page.route("**/api/turnstile/config", (route) => route.fulfill({ json: { enabled: false } }));
  await page.route("**/api/rfq", async (route) => {
    submissions.push(route.request().postDataJSON());
    const response = await reply(submissions);
    return route.fulfill({ status: response.status ?? 200, json: response });
  });
  try {
    await run(page, submissions);
    assert.deepEqual(errors, [], "No uncaught browser errors");
    evidence.push({ name, result: "passed", localMockSubmissions: submissions.length });
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
    evidence.push({ name, result: "failed", errors, message: error.message });
  } finally {
    await page.screenshot({ path: path.join(output, `${name}.png`) }).catch(() => {});
    await context.close();
  }
}

async function checkConfirmation(page) {
  const reference = page.getByText("Reference: QA-SESSION-LOCAL-ONLY", { exact: true });
  await reference.waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Start another request");
  const titleBounds = await page.getByRole("heading", { name: "Request received", exact: true }).boundingBox();
  const referenceBounds = await reference.boundingBox();
  assert.ok(titleBounds.y >= 64 && referenceBounds.y + referenceBounds.height <= 844, "Confirmation title and reference are visible together after submission");
}

async function waitForFilters(page, values, targetCount) {
  await page.waitForFunction(({ values, targetCount }) =>
    Object.entries(values).every(([name, value]) => document.querySelector(`form[aria-label="Filter sourcing targets"] [name="${name}"]`)?.value === value)
    && document.querySelectorAll('[data-sourcing-target="true"]').length === targetCount,
  { values, targetCount });
}

function seedTwoSourcingItems() {
  localStorage.setItem("bioaxis:sourcing-list", JSON.stringify([
    { id: "qa-tabs-tips", title: "QA tabs pipette tips", href: "/products/liquid-handling", quantity: "12 racks" },
    { id: "qa-tabs-plates", title: "QA tabs PCR plates", href: "/products/lab-plasticware", quantity: "2 cases" }
  ]));
}

function seedLargeSourcingList() {
  localStorage.setItem("bioaxis:sourcing-list", JSON.stringify(Array.from({ length: 31 }, (_, index) => ({ id: `qa-item-${index}`, title: `QA sourcing item ${index + 1}`, href: "/products/liquid-handling", quantity: `${index + 1} racks` }))));
}

function readSavedRows(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list") || "[]"));
}

function includeSavedList(page) {
  return page.getByRole("checkbox", { name: "Include saved sourcing list", exact: true });
}

async function editSavedList(page) {
  await page.getByRole("button", { name: "Edit list", exact: true }).click();
  return page.getByRole("dialog");
}

async function sendSelectedList(page, submissions) {
  await page.goto(new URL(productPath, baseUrl).toString(), { waitUntil: "networkidle" });
  await page.getByText("More sourcing actions", { exact: true }).click();
  await page.getByRole("button", { name: "Add to sourcing list", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Quantity", { exact: true }).fill("12 racks");
  await dialog.getByRole("combobox", { name: "Requested action", exact: true }).selectOption("Sample");
  await dialog.getByRole("button", { name: "Send list for review", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/request-quote");
  const email = page.locator("#sourcing-email");
  await email.waitFor();
  const rect = await email.boundingBox();
  assert.ok(rect.y + rect.height <= 844, "Email remains in the mobile first viewport");
  assert.ok(await includeSavedList(page).isChecked(), "An explicit drawer handoff includes the list");
  await email.fill("qa@example.test");
  await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
  await checkConfirmation(page);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].sourcingListItems[0].quantity, "12 racks");
  assert.equal(submissions[0].sourcingListItems[0].title, "Filtered 200 µL Pipette Tips");
  assert.equal(submissions[0].sourcingListItems[0].requestedAction, "Sample");
}

try {
  await scenario("01-normal-list-handoff", null, sendSelectedList);
  await scenario("02-malformed-saved-list", () => {
    localStorage.setItem("bioaxis:sourcing-list", JSON.stringify([null, 7, { id: "legacy", title: "Filtered pipette tips", href: "/products/liquid-handling", quantity: "3 cases" }]));
  }, async (page) => {
    await page.goto(new URL("/request-quote", baseUrl).toString(), { waitUntil: "networkidle" });
    await page.locator("#sourcing-email").waitFor();
    assert.match(await page.locator('[data-sourcing-list-summary="true"]').textContent(), /Filtered pipette tips/);
  });
  await scenario("03-storage-denied", () => {
    for (const kind of ["localStorage", "sessionStorage"]) Object.defineProperty(window, kind, { get() { throw new DOMException("Test-only denied storage", "SecurityError"); } });
  }, sendSelectedList);
  await scenario("04-quota-exceeded", () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("bioaxis:sourcing-list")) throw new DOMException("Test-only storage quota", "QuotaExceededError");
      return original.call(this, key, value);
    };
  }, sendSelectedList);
  await scenario("05-success-with-cleanup-denied", () => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (key.startsWith("bioaxis:sourcing-list")) throw new DOMException("Test-only cleanup failure", "SecurityError");
      return original.call(this, key);
    };
  }, async (page, submissions) => {
    await page.goto(new URL("/request-quote?productName=Filtered%20pipette%20tips", baseUrl).toString(), { waitUntil: "networkidle" });
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1, "A cache cleanup failure must not trigger a second submission");
  });
  await scenario("06-clear-and-history-filters", null, async (page) => {
    await page.goto(new URL("/products?view=configurations&segment=liquid-handling&category=pipette-tips&volume=200+%C2%B5L", baseUrl).toString(), { waitUntil: "networkidle" });
    const form = page.getByRole("form", { name: "Filter sourcing targets" });
    const applied = page.getByRole("list", { name: "Applied filters", exact: true });
    assert.equal(await form.isVisible(), false, "On mobile, applied state must be readable without opening the controls");
    assert.deepEqual(await applied.getByRole("listitem").allTextContents(), ["Product line: Liquid Handling", "Category: Pipette Tips", "Volume: 200 µL"]);
    const clear = page.getByRole("link", { name: "Clear filters", exact: true });
    assert.ok(await clear.isVisible());
    const firstTarget = await page.locator('[data-sourcing-target="true"]').first().boundingBox();
    assert.ok(firstTarget && firstTarget.y < 844, "The applied filter summary must leave the first target in the mobile viewport");
    const scoped = { segment: "liquid-handling", category: "pipette-tips", volume: "200 µL" };
    const cleared = { segment: "", category: "", volume: "" };
    const scopedCount = await page.locator('[data-sourcing-target="true"]').count();
    const countText = await page.getByRole("status").filter({ hasText: "specific templates" }).innerText();
    const totalCount = Number(countText.match(/(\d+) specific templates/)?.[1]);
    assert.ok(totalCount > scopedCount && scopedCount > 0, "The fixture must distinguish filtered and unfiltered results");
    await waitForFilters(page, scoped, scopedCount);
    await clear.click();
    await page.waitForURL((url) => url.searchParams.get("view") === "configurations" && !url.searchParams.has("segment"));
    await waitForFilters(page, cleared, totalCount);
    assert.equal(await applied.count(), 0);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.searchParams.get("segment") === scoped.segment && url.searchParams.get("volume") === scoped.volume);
    await waitForFilters(page, scoped, scopedCount);
    assert.match(await applied.innerText(), /Volume: 200 µL/);
    await page.goForward({ waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.searchParams.get("view") === "configurations" && !url.searchParams.has("segment"));
    await waitForFilters(page, cleared, totalCount);
  });
  await scenario("07-oversized-list-not-partially-submitted", seedLargeSourcingList, async (page, submissions) => {
    await page.goto(new URL("/request-quote", baseUrl).toString(), { waitUntil: "networkidle" });
    const include = includeSavedList(page);
    const warning = page.locator("[data-sourcing-list-summary]").getByRole("status");
    assert.equal(await warning.count(), 0, "A saved list that is not attached must not block an unrelated inquiry");
    await include.check();
    assert.match(await warning.innerText(), /up to 30 sourcing-list items/i);
    assert.equal(await include.getAttribute("aria-describedby"), await warning.getAttribute("id"));
    assert.equal(submissions.length, 0, "The attachment limit must be visible before a submission attempt");
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    assert.match(await page.locator("form").getByRole("alert").innerText(), /up to 30 sourcing-list items/);
    assert.equal(submissions.length, 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list")).length), 31);

    await include.uncheck();
    await warning.waitFor({ state: "hidden" });
    assert.equal(await page.locator("form").getByRole("alert").count(), 0, "Removing the attachment clears its validation error");
    await page.locator("#sourcing-product-input").fill("QA separate consumables request");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].sourcingListItems, []);
    assert.equal((await readSavedRows(page)).length, 31, "Sending separately must not discard any saved items");
  });
  await scenario("08-unconfirmed-receipt-retains-draft", () => {
    localStorage.setItem("bioaxis:sourcing-list", JSON.stringify([{ id: "qa-preserve", title: "QA pipette tips", href: "/products/liquid-handling", quantity: "12 racks" }]));
  }, async (page, submissions) => {
    await page.goto(new URL("/request-quote", baseUrl).toString(), { waitUntil: "networkidle" });
    const email = page.locator("#sourcing-email");
    const need = page.locator("#sourcing-product-input");
    const send = page.getByRole("button", { name: "Send sourcing request", exact: true });
    await includeSavedList(page).check();
    await email.fill("qa@example.test");
    await need.fill("Confirm sterile 200 microliter tips.");
    for (const attempt of [1, 2]) {
      await send.click();
      await page.locator("form").getByRole("alert").filter({ hasText: /couldn't confirm/i }).waitFor();
      assert.equal(submissions.length, attempt);
      assert.equal(await email.inputValue(), "qa@example.test");
      assert.equal(await need.inputValue(), "Confirm sterile 200 microliter tips.");
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list"))[0].quantity), "12 racks");
      assert.equal(await page.getByRole("heading", { name: "Request received", exact: true }).count(), 0);
    }
    await send.click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 3);
    assert.equal(new Set(submissions.map((item) => item.requestId)).size, 1, "Unconfirmed retries keep the same reference");
    assert.equal(new Set(submissions.map((item) => JSON.stringify(item.sourcingListItems))).size, 1, "Unconfirmed retries keep the list intact");
  }, (submissions) => [
    { ok: true, mode: "honeypot", message: "Request received." },
    { ok: true, mode: "durable-queue", referenceId: " " },
    confirmedReceipt
  ][submissions.length - 1]);
  await scenario("09-next-inquiry-uses-fresh-reference", null, async (page, submissions) => {
    for (const productName of ["QA filtered pipette tips", "QA PCR plates"]) {
      await page.goto(new URL(`/request-quote?${new URLSearchParams({ productName })}`, baseUrl).toString(), { waitUntil: "networkidle" });
      await page.locator("#sourcing-email").fill("qa@example.test");
      await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
      await checkConfirmation(page);
      assert.equal(submissions.at(-1).productName, productName);
    }
    assert.notEqual(submissions[0].requestId, submissions[1].requestId, "A new inquiry must not reuse a confirmed reference");
  }, (submissions) => submissions.slice(0, -1).some((item) => item.requestId === submissions.at(-1).requestId)
    ? { status: 409, error: "Reference is already stored." }
    : confirmedReceipt);
  await scenario("10-overlong-text-retained-until-corrected", null, async (page, submissions) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(new URL("/request-quote", baseUrl).toString(), { waitUntil: "networkidle" });
    await page.getByText("Add more details (optional)", { exact: true }).click();
    const need = page.locator("#sourcing-product-input");
    const accepted = "Q".repeat(11_999) + "Z";
    const tooLong = accepted + "!";
    await page.locator("#sourcing-email").fill("qa@example.test");
    await need.fill(tooLong);
    const send = page.getByRole("button", { name: "Send sourcing request", exact: true });
    await send.click();
    const error = page.locator("form").getByRole("alert").filter({ hasText: /Product details.*12,000/ });
    await error.waitFor();
    assert.equal(await error.getAttribute("id"), "sourcing-product-input-error");
    assert.match(await need.getAttribute("aria-describedby"), /sourcing-product-input-error/);
    assert.ok(await need.evaluate((field) => field === document.activeElement));
    const bounds = await error.boundingBox();
    assert.ok(bounds && bounds.y >= 64 && bounds.y + bounds.height <= 844, "The overlength hint stays in the mobile viewport");
    assert.equal(submissions.length, 0, "Overlong input should not make a POST request");
    assert.equal(await need.inputValue(), tooLong);
    await need.fill(accepted);
    await send.click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].productList, accepted);
  });
  let confirmPending;
  const pendingReceipt = new Promise((resolve) => { confirmPending = resolve; });
  await scenario("11-confirmation-preserves-edits-made-while-sending", () => {
    const rows = JSON.stringify([
      { id: "qa-edit", title: "QA pipette tips", href: "/products/liquid-handling", quantity: "12 racks" },
      { id: "qa-sent", title: "QA PCR plates", href: "/products/lab-plasticware", quantity: "2 cases" }
    ]);
    localStorage.setItem("bioaxis:sourcing-list", rows);
    sessionStorage.setItem("bioaxis:sourcing-list-handoff", JSON.stringify({ id: "1".repeat(32), items: JSON.parse(rows) }));
    sessionStorage.setItem("bioaxis:sourcing-list-submission", "Original handoff.");
  }, async (page, submissions) => {
    try {
      await page.goto(new URL(`/request-quote?requestType=product-list-review&source=sourcing-list&storedInput=1&listHandoff=${"1".repeat(32)}`, baseUrl).toString(), { waitUntil: "networkidle" });
      await page.locator('[data-sourcing-list-summary="true"]').waitFor();
      await page.locator("#sourcing-email").fill("qa@example.test");
      const outgoing = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/rfq" && request.method() === "POST");
      await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
      await outgoing;
      await page.getByRole("button", { name: "Edit list", exact: true }).click();
      await page.getByRole("article", { name: "QA pipette tips" }).getByLabel("Quantity", { exact: true }).fill("24 racks");
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list"))[0].quantity === "24 racks");
      await page.evaluate(() => sessionStorage.setItem("bioaxis:sourcing-list-submission", "A newer handoff."));
      confirmPending(confirmedReceipt);
      await checkConfirmation(page);
      assert.equal(submissions[0].sourcingListItems[0].quantity, "12 racks", "The in-flight request retains the original submission");
      const remaining = await page.evaluate(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list") || "[]"));
      assert.deepEqual(remaining.map(({ id, quantity }) => [id, quantity]), [["qa-edit", "24 racks"]]);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("bioaxis:sourcing-list-submission")), "A newer handoff.");
      assert.equal(await page.evaluate(() => sessionStorage.getItem("bioaxis:sourcing-list-handoff")), null);
      await page.getByRole("button", { name: "Start another request", exact: true }).click();
      await page.getByText("Sourcing list: 1 item saved", { exact: true }).waitFor();
      assert.equal(await includeSavedList(page).isChecked(), false);
    } finally {
      confirmPending(confirmedReceipt);
    }
  }, () => pendingReceipt);
  await scenario("12-unrelated-requests-ignore-stale-handoffs", () => {
    sessionStorage.setItem("bioaxis:sourcing-list-submission", "Private QA text from a different handoff.");
    sessionStorage.setItem("bioaxis:sourcing-list-items", JSON.stringify([{ id: "qa-stale", title: "Unrelated QA plate", href: "/products/lab-plasticware" }]));
  }, async (page, submissions) => {
    for (const route of ["/request-quote", "/request-quote?source=homepage-hero&handoff=manual"]) {
      await page.goto(new URL(route, baseUrl).toString(), { waitUntil: "networkidle" });
      assert.equal(await page.locator("#sourcing-product-input").inputValue(), "");
      assert.equal(await page.locator('[data-sourcing-list-summary="true"]').count(), 0);
    }
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.locator("#sourcing-product-input").fill("QA sterile tips for this request.");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.deepEqual(submissions[0].sourcingListItems, []);
    assert.equal(submissions[0].productList, "QA sterile tips for this request.");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("bioaxis:sourcing-list-submission")), "Private QA text from a different handoff.");
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("bioaxis:sourcing-list-items"))[0].id), "qa-stale");
  });
  await scenario("13-explicit-text-handoff-ignores-stale-rows", () => {
    sessionStorage.setItem("bioaxis:sourcing-list-submission", "QA product list typed for this handoff.");
    sessionStorage.setItem("bioaxis:sourcing-list-items", JSON.stringify([{ id: "qa-stale", title: "Unrelated QA plate", href: "/products/lab-plasticware" }]));
  }, async (page, submissions) => {
    await page.goto(new URL("/request-quote?source=homepage-hero&storedInput=1", baseUrl).toString(), { waitUntil: "networkidle" });
    assert.equal(await page.locator("#sourcing-product-input").inputValue(), "QA product list typed for this handoff.");
    assert.equal(await page.locator('[data-sourcing-list-summary="true"]').count(), 0);
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions[0].productList, "QA product list typed for this handoff.");
    assert.deepEqual(submissions[0].sourcingListItems, []);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("bioaxis:sourcing-list-submission")), null);
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("bioaxis:sourcing-list-items"))[0].id), "qa-stale");
  });
  await scenario("14-new-context-on-the-same-route", null, async (page, submissions) => {
    await page.goto(new URL("/request-quote?requestType=sample&productName=QA%20filtered%20tips", baseUrl).toString(), { waitUntil: "networkidle" });
    await page.locator("#sourcing-email").fill("old-qa@example.test");
    await page.locator("#sourcing-product-input").fill("QA prior sample request.");
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Request a quote", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && !url.search);
    await page.waitForFunction(() => !document.querySelector('[data-product-context-summary="true"]'));
    assert.equal(await page.locator("#sourcing-product-input").inputValue(), "");
    assert.equal(await page.locator("#sourcing-email").inputValue(), "");
    await page.locator("#sourcing-email").fill("new-qa@example.test");
    await page.locator("#sourcing-product-input").fill("QA new plate quote.");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions[0].requestType, "quote");
    assert.equal(submissions[0].productList, "QA new plate quote.");
    assert.equal(submissions[0].productName, "");
  });
  await scenario("15-two-tabs-do-not-overwrite-edits", seedTwoSourcingItems, async (page) => {
    const url = new URL("/request-quote", baseUrl).toString();
    await page.goto(url, { waitUntil: "networkidle" });
    const other = await page.context().newPage();
    try {
      await other.goto(url, { waitUntil: "networkidle" });
      const firstDrawer = await editSavedList(page);
      const secondDrawer = await editSavedList(other);
      const tips = { name: "QA tabs pipette tips", exact: true };
      const firstRow = firstDrawer.getByRole("article", tips);
      const secondRow = secondDrawer.getByRole("article", tips);
      await firstRow.getByLabel("Quantity", { exact: true }).fill("24 racks");
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list"))[0].quantity === "24 racks");
      await secondRow.getByLabel("Current supplier", { exact: true }).fill("QA vendor reference");
      await other.waitForFunction(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list"))[0].currentSupplier === "QA vendor reference");
      assert.equal((await readSavedRows(page))[0].quantity, "24 racks", "An edit from another tab must not overwrite the latest saved quantity");
      const supplier = await firstRow.getByLabel("Current supplier", { exact: true }).elementHandle();
      await page.waitForFunction((input) => input.value === "QA vendor reference", supplier, { timeout: 6_000 });
      const removedRow = firstDrawer.getByRole("article", { name: "QA tabs PCR plates", exact: true });
      await removedRow.getByLabel("Quantity", { exact: true }).focus();
      await secondDrawer.getByRole("button", { name: "Remove QA tabs PCR plates", exact: true }).click();
      await removedRow.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Close sourcing list", null, { timeout: 6_000 });
      assert.equal((await readSavedRows(page)).length, 1);
    } finally {
      await other.close();
    }
  });
  let confirmOtherTab;
  const otherTabReceipt = new Promise((resolve) => { confirmOtherTab = resolve; });
  await scenario("16-receipt-preserves-another-tabs-edits", seedTwoSourcingItems, async (page, submissions) => {
    const url = new URL("/request-quote", baseUrl).toString();
    const other = await page.context().newPage();
    try {
      await page.goto(url, { waitUntil: "networkidle" });
      await other.goto(url, { waitUntil: "networkidle" });
      await includeSavedList(page).check();
      await page.locator("#sourcing-email").fill("qa@example.test");
      const outgoing = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/rfq" && request.method() === "POST");
      await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
      await outgoing;
      const drawer = await editSavedList(other);
      await drawer.getByRole("article", { name: "QA tabs pipette tips", exact: true }).getByLabel("Quantity", { exact: true }).fill("36 racks");
      await other.waitForFunction(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list"))[0].quantity === "36 racks");
      confirmOtherTab(confirmedReceipt);
      await checkConfirmation(page);
      assert.equal(submissions[0].sourcingListItems[0].quantity, "12 racks", "The outgoing request must keep its original snapshot");
      assert.deepEqual((await readSavedRows(page)).map(({ id, quantity }) => [id, quantity]), [["qa-tabs-tips", "36 racks"]]);
      await drawer.getByRole("article", { name: "QA tabs PCR plates", exact: true }).waitFor({ state: "hidden" });
    } finally {
      confirmOtherTab(confirmedReceipt);
      await other.close();
    }
  }, () => otherTabReceipt);
  await scenario("17-tab-only-draft-does-not-overwrite-shared-list", seedTwoSourcingItems, async (page) => {
    const url = new URL("/request-quote", baseUrl).toString();
    await page.goto(url, { waitUntil: "networkidle" });
    const other = await page.context().newPage();
    try {
      await other.goto(url, { waitUntil: "networkidle" });
      const firstDrawer = await editSavedList(page);
      const secondDrawer = await editSavedList(other);
      await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        window.__qaBlockListWrite = true;
        Storage.prototype.setItem = function (key, value) {
          if (key === "bioaxis:sourcing-list" && window.__qaBlockListWrite) throw new DOMException("Test-only storage quota", "QuotaExceededError");
          return original.call(this, key, value);
        };
      });
      const tips = { name: "QA tabs pipette tips", exact: true };
      const quantity = firstDrawer.getByRole("article", tips).getByLabel("Quantity", { exact: true });
      const notice = firstDrawer.getByRole("status").filter({ hasText: "available in this tab only" });
      await quantity.fill("24 racks");
      await notice.waitFor();
      await secondDrawer.getByRole("article", tips).getByLabel("Notes", { exact: true }).fill("QA other-tab note");
      await other.waitForFunction(() => JSON.parse(localStorage.getItem("bioaxis:sourcing-list"))[0].notes === "QA other-tab note");
      await page.evaluate(() => { window.__qaBlockListWrite = false; });
      await quantity.fill("36 racks");
      assert.equal(await quantity.inputValue(), "36 racks");
      const saved = (await readSavedRows(page))[0];
      assert.equal(saved.quantity, "12 racks", "A tab-only draft must not overwrite a changed shared baseline when storage recovers");
      assert.equal(saved.notes, "QA other-tab note");
      assert.ok(await notice.isVisible());
    } finally {
      await other.close();
    }
  });
  for (const [index, phase] of ["headers", "body"].entries()) {
    await scenario(`${18 + index}-stalled-rfq-${phase}`, seedTwoSourcingItems, async (page, submissions) => {
      await page.goto(new URL("/request-quote", baseUrl).toString(), { waitUntil: "networkidle" });
      await includeSavedList(page).check();
      await page.clock.install();
      await page.evaluate((phase) => {
        const fetch = window.fetch.bind(window);
        window.fetch = (input, options) => {
          if (input !== "/api/rfq" || window.__qaStalledRequest) return fetch(input, options);
          window.__qaStalledRequest = JSON.parse(options.body);
          const onAbort = (fail) => options.signal?.addEventListener("abort", () => {
            window.__qaStalledRequestAborted = true;
            fail(options.signal.reason);
          }, { once: true });
          if (phase === "headers") return new Promise((_, reject) => onAbort(reject));
          return Promise.resolve(new Response(new ReadableStream({ start: (stream) => onAbort((error) => stream.error(error)) }), {
            headers: { "Content-Type": "application/json" }
          }));
        };
      }, phase);

      const email = page.locator("#sourcing-email");
      const input = page.locator("#sourcing-product-input");
      const notes = page.locator("#sourcing-notes");
      const submit = page.getByRole("button", { name: "Send sourcing request", exact: true });
      await email.fill("qa@example.test");
      await input.fill("QA fixture: preserve this product list during a delayed receipt");
      await page.getByText("Add more details (optional)", { exact: true }).click();
      await notes.fill("QA notes included before sending");
      const savedItems = await readSavedRows(page);
      await submit.click();
      await page.waitForFunction(() => Boolean(window.__qaStalledRequest));
      assert.ok(await page.getByRole("button", { name: "Sending...", exact: true }).isDisabled());
      for (const field of [email, input, notes]) assert.ok(await field.isDisabled(), "Fields already sent must not accept edits while awaiting the receipt");
      assert.ok(await page.getByRole("button", { name: "Edit list", exact: true }).isEnabled(), "The independent saved list remains editable");
      await page.clock.fastForward(31_000);

      const alert = page.locator("form").getByRole("alert");
      await alert.waitFor();
      assert.match(await alert.innerText(), /couldn't confirm.*retry using this reference/i);
      assert.equal(await page.evaluate(() => window.__qaStalledRequestAborted), true);
      assert.equal(await email.inputValue(), "qa@example.test");
      assert.match(await input.inputValue(), /preserve this product list/);
      assert.equal(await notes.inputValue(), "QA notes included before sending");
      for (const field of [email, input, notes]) assert.ok(await field.isEnabled(), "After a deadline the preserved draft must be editable again");
      assert.deepEqual(await readSavedRows(page), savedItems, "Unconfirmed submissions must not clear saved items");
      assert.equal(await page.getByRole("heading", { name: "Request received", exact: true }).count(), 0);
      const first = await page.evaluate(() => window.__qaStalledRequest);
      await submit.click();
      await page.getByText(`Reference: ${first.requestId}`, { exact: true }).waitFor();
      assert.equal(submissions.length, 1);
      assert.equal(submissions[0].requestId, first.requestId, "Retry must reuse the original reference after the deadline");
      assert.equal(submissions[0].productList, first.productList);
      assert.deepEqual(submissions[0].sourcingListItems, first.sourcingListItems);
    }, ([retry]) => ({ ...confirmedReceipt, referenceId: retry.requestId }));
  }
  await scenario("20-attachment-scope-is-per-request", seedTwoSourcingItems, async (page, submissions) => {
    const url = new URL("/request-quote?source=homepage-hero&storedInput=1", baseUrl);
    await page.addInitScript(() => sessionStorage.setItem("bioaxis:sourcing-list-submission", "QA typed reference, not the saved list"));
    await page.goto(url.href, { waitUntil: "networkidle" });
    const include = includeSavedList(page);
    const need = page.locator("#sourcing-product-input");
    assert.equal(await include.isChecked(), false);
    assert.equal(await need.inputValue(), "QA typed reference, not the saved list");
    await include.check();
    assert.equal(await need.evaluate((field) => field.required), false);
    await include.uncheck();
    assert.equal(await need.evaluate((field) => field.required), true);
    await page.getByText("Sourcing list: 2 items saved", { exact: true }).waitFor();
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions[0].productList, "QA typed reference, not the saved list");
    assert.deepEqual(submissions[0].sourcingListItems, []);
    assert.equal((await readSavedRows(page)).length, 2);
  });
  await scenario("21-excluded-handoff-remains-saved", () => {
    sessionStorage.setItem("bioaxis:sourcing-list-handoff", JSON.stringify({ id: "2".repeat(32), items: [
      { id: "qa-session-only", title: "QA session-only items", href: "/products/liquid-handling" }
    ] }));
  }, async (page, submissions) => {
    await page.goto(new URL(`/request-quote?source=sourcing-list&storedInput=1&listHandoff=${"2".repeat(32)}`, baseUrl).href, { waitUntil: "networkidle" });
    const include = includeSavedList(page);
    assert.ok(await include.isChecked());
    await include.uncheck();
    await page.locator("#sourcing-product-input").fill("QA standalone request");
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.deepEqual(submissions[0].sourcingListItems, []);
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("bioaxis:sourcing-list-handoff")).items[0].id), "qa-session-only");
  });
  await scenario("22-only-the-matching-drawer-handoff-is-selected", null, async (page, submissions) => {
    async function handoff() {
      await page.goto(new URL(productPath, baseUrl).href, { waitUntil: "domcontentloaded" });
      await page.getByText("More sourcing actions", { exact: true }).click();
      const add = page.getByRole("button", { name: "Add to sourcing list", exact: true }).or(page.getByRole("button", { name: "Added to sourcing list", exact: true }));
      await add.click();
      await page.getByRole("button", { name: "Send list for review", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.has("listHandoff"));
      await includeSavedList(page).waitFor();
      assert.ok(await includeSavedList(page).isChecked());
      return page.url();
    }
    const first = await handoff();
    await page.reload({ waitUntil: "networkidle" });
    assert.ok(await includeSavedList(page).isChecked(), "Reload still has the matching drawer snapshot");
    const latest = await handoff();
    assert.notEqual(latest, first, "Each drawer handoff needs a distinct identifier");
    for (const url of [first, new URL("/request-quote?source=sourcing-list&storedInput=1", baseUrl).href, latest]) {
      await page.goto(url, { waitUntil: "networkidle" });
      assert.equal(await includeSavedList(page).isChecked(), url === latest);
      assert.equal(await page.locator("#sourcing-product-input").evaluate((field) => field.required), url !== latest);
      const notice = page.locator("form").getByRole("status").filter({ hasText: /sourcing list from this link/ });
      if (url === latest) assert.equal(await notice.count(), 0, "A matching handoff must not show unavailable-list guidance");
      else {
        assert.match(await notice.innerText(), /choose to include the current saved list/);
        await includeSavedList(page).check();
        await notice.waitFor({ state: "hidden" });
      }
    }
    assert.equal(submissions.length, 0);
  });
  await scenario("23-new-saved-rows-stay-outside-an-existing-handoff", null, async (page, submissions) => {
    await page.goto(new URL(productPath, baseUrl).href, { waitUntil: "domcontentloaded" });
    await page.getByText("More sourcing actions", { exact: true }).click();
    await page.getByRole("button", { name: "Add to sourcing list", exact: true }).click();
    await page.getByRole("button", { name: "Send list for review", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.has("listHandoff"));
    await page.getByText("Sourcing list: 1 item included", { exact: true }).waitFor();
    const other = await page.context().newPage();
    try {
      const vialPath = "/products/storage-cryopreservation/cryogenic-vials/sterile-cryovials/sterile-cryogenic-vials";
      await other.goto(new URL(vialPath, baseUrl).href, { waitUntil: "domcontentloaded" });
      await other.getByText("More sourcing actions", { exact: true }).click();
      await other.getByRole("button", { name: "Add to sourcing list", exact: true }).click();
      const originalRow = other.getByRole("dialog").getByRole("article", { name: "Filtered 200 µL Pipette Tips", exact: true });
      await originalRow.getByLabel("Quantity", { exact: true }).fill("24 racks");
      const drawer = await editSavedList(page);
      const reviewedRow = drawer.getByRole("article", { name: "Filtered 200 µL Pipette Tips", exact: true });
      await page.waitForFunction(() => document.querySelectorAll("[data-sourcing-list-modal] article").length === 2);
      await page.waitForFunction((field) => field.value === "24 racks", await reviewedRow.getByLabel("Quantity", { exact: true }).elementHandle());
      await page.keyboard.press("Escape");
      assert.ok(await page.getByText("Sourcing list: 1 item included", { exact: true }).isVisible());
      await page.reload({ waitUntil: "networkidle" });
      await page.getByText("Sourcing list: 1 item included", { exact: true }).waitFor();
      await page.locator("#sourcing-email").fill("qa@example.test");
      await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
      await checkConfirmation(page);
      assert.equal(submissions[0].sourcingListItems.length, 1);
      assert.equal(submissions[0].sourcingListItems[0].href, productPath);
      assert.equal(submissions[0].sourcingListItems[0].quantity, "24 racks");
      assert.deepEqual((await readSavedRows(page)).map((item) => item.href), [vialPath]);
      await page.getByRole("button", { name: "Start another request", exact: true }).click();
      await page.getByText("Sourcing list: 1 item saved", { exact: true }).waitFor();
      assert.equal(await includeSavedList(page).isChecked(), false);
    } finally { await other.close(); }
  });
  await scenario("24-deleted-and-readded-rows-stay-outside-the-original-handoff", null, async (page, submissions) => {
    await page.goto(new URL(productPath, baseUrl).href, { waitUntil: "domcontentloaded" });
    await page.getByText("More sourcing actions", { exact: true }).click();
    await page.getByRole("button", { name: "Add to sourcing list", exact: true }).click();
    await page.getByRole("button", { name: "Send list for review", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.has("listHandoff"));
    await page.getByText("Sourcing list: 1 item included", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("bioaxis:sourcing-list-handoff")).followsSavedList), true);
    const other = await page.context().newPage();
    try {
      await other.goto(new URL(productPath, baseUrl).href, { waitUntil: "domcontentloaded" });
      await other.getByText("More sourcing actions", { exact: true }).click();
      await other.getByRole("button", { name: "Added to sourcing list", exact: true }).click();
      await other.getByRole("button", { name: "Remove Filtered 200 µL Pipette Tips", exact: true }).click();
      const list = page.locator("[data-sourcing-list-summary]");
      const emptySelection = list.getByText("Sourcing list: 0 items included", { exact: true });
      await emptySelection.waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("bioaxis:sourcing-list")), null);
      await page.reload({ waitUntil: "networkidle" });
      await emptySelection.waitFor();
      assert.equal(await page.locator("#sourcing-product-input").evaluate((field) => field.required), true);

      await other.keyboard.press("Escape");
      await other.getByRole("button", { name: "Add to sourcing list", exact: true }).click();
      await other.getByRole("dialog").waitFor();
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await page.getByRole("button", { name: "Review sourcing list (1)", exact: true }).waitFor();
      await page.getByRole("button", { name: "Close menu", exact: true }).click();
      await emptySelection.waitFor();
      await page.reload({ waitUntil: "networkidle" });
      await emptySelection.waitFor();
      assert.equal(await page.locator("#sourcing-product-input").evaluate((field) => field.required), true);

      await other.getByRole("button", { name: "Send list for review", exact: true }).click();
      await other.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.has("listHandoff"));
      await other.getByText("Sourcing list: 1 item included", { exact: true }).waitFor();
      assert.equal(submissions.length, 0);
    } finally { await other.close(); }
  });
  for (const [index, response, finalLabel] of [
    [25, confirmedReceipt, "Request received"],
    [26, { ok: false, status: 503, error: "Local QA failure" }, "Request needs attention"]
  ]) {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    await scenario(`${index}-collapsed-intake-keeps-request-feedback`, null, async (page, submissions) => {
      try {
        await page.goto(new URL("/equivalent-finder", baseUrl).href, { waitUntil: "networkidle" });
        const disclosure = page.locator("[data-sourcing-intake-disclosure]");
        const summary = disclosure.locator(":scope > summary");
        const badge = summary.locator("[data-sourcing-intake-status]");
        const announcement = page.locator("[data-sourcing-intake-disclosure] + [role='status']");
        await summary.press("Enter");
        await page.locator("#sourcing-product-input").fill("Local buyer-session product requirement");
        await page.locator("#sourcing-email").fill("qa@example.test");
        await page.getByRole("button", { name: "Send review request", exact: true }).click();
        await page.getByRole("button", { name: "Sending...", exact: true }).waitFor();
        await summary.press("Enter");
        await badge.filter({ hasText: "Sending request..." }).waitFor();
        finish(response);
        await badge.filter({ hasText: finalLabel }).waitFor();
        assert.equal(await announcement.textContent(), finalLabel);
        assert.equal(await disclosure.getAttribute("open"), null);
        assert.ok(await summary.evaluate((node) => node === document.activeElement), "Background feedback must not steal focus");
        assert.equal(submissions.length, 1);
        await summary.press("Enter");
        await badge.waitFor({ state: "hidden" });
        if (response.ok) await page.getByText(`Reference: ${response.referenceId}`, { exact: true }).waitFor();
        else {
          await disclosure.getByRole("alert").filter({ hasText: response.error }).waitFor();
          assert.equal(await page.locator("#sourcing-product-input").inputValue(), "Local buyer-session product requirement");
        }
      } finally { finish(response); }
    }, () => pending);
  }
  await scenario("27-field-errors-stay-with-the-focused-input", null, async (page, submissions) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(new URL("/request-quote", baseUrl).href, { waitUntil: "networkidle" });
    const form = page.locator("form[data-api-endpoint]");
    await form.getByText("Add more details (optional)", { exact: true }).click();
    const send = form.getByRole("button", { name: "Send sourcing request", exact: true });

    async function checkFieldError(id) {
      await send.click();
      const input = form.locator(`#${id}`);
      const error = form.getByRole("alert");
      await error.waitFor();
      assert.equal(await error.getAttribute("id"), `${id}-error`);
      assert.equal(await input.getAttribute("aria-invalid"), "true");
      assert.ok((await input.getAttribute("aria-describedby")).split(" ").includes(`${id}-error`));
      assert.ok(await input.evaluate((element) => element === document.activeElement));
      const fieldBounds = await input.boundingBox();
      const errorBounds = await error.boundingBox();
      assert.ok(fieldBounds && errorBounds && fieldBounds.y >= 64 && errorBounds.y + errorBounds.height <= 844,
        "The focused input and its error must share the mobile viewport even with optional details open");
      const gap = errorBounds.y - fieldBounds.y - fieldBounds.height;
      assert.ok(gap >= 0 && gap < 64, "The error must be directly after the field, not in the submit area");
    }

    await checkFieldError("sourcing-product-input");
    await form.locator("#sourcing-product-input").fill("QA product requirement");
    await form.locator("#sourcing-email").fill("invalid");
    await checkFieldError("sourcing-email");
    const longEmail = `${"a".repeat(229)}@example.test`;
    await form.locator("#sourcing-email").fill(longEmail);
    await checkFieldError("sourcing-email");
    assert.match(await form.getByRole("alert").innerText(), /240-character limit/);
    assert.equal(await form.locator("#sourcing-email").inputValue(), longEmail);
    assert.equal(submissions.length, 0, "Field validation failures must not send requests");
  });
  await scenario("28-collapsed-optional-field-errors-are-revealed", null, async (page, submissions) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(new URL("/request-quote", baseUrl).href, { waitUntil: "networkidle" });
    await page.locator("#sourcing-product-input").fill("QA consumables request");
    await page.locator("#sourcing-email").fill("qa@example.test");
    const details = page.locator("details").filter({ has: page.locator("#sourcing-docs") });
    const summary = details.locator(":scope > summary");
    await summary.press("Enter");
    const send = page.getByRole("button", { name: "Send sourcing request", exact: true });

    for (const [id, max] of [["sourcing-docs", 1200], ["sourcing-notes", 8000]]) {
      const field = page.locator(`#${id}`);
      const original = "Q".repeat(max + 1);
      await field.fill(original);
      await summary.press("Enter");
      assert.equal(await details.getAttribute("open"), null);
      await send.click();
      const alert = details.getByRole("alert");
      await alert.waitFor();
      assert.equal(await alert.getAttribute("id"), `${id}-error`);
      assert.equal(await field.getAttribute("aria-describedby"), `${id}-error`);
      assert.ok(await field.evaluate((node) => node === document.activeElement));
      const bounds = await alert.boundingBox();
      assert.ok(bounds && bounds.y >= 64 && bounds.y + bounds.height <= 844, "The optional error stays in the mobile viewport");
      assert.equal(await field.inputValue(), original);
      assert.equal(submissions.length, 0);
      await field.fill(original.slice(0, max));
    }

    await send.click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].documentationNeeds, "Q".repeat(1200));
    assert.equal(submissions[0].message, "Q".repeat(8000));
  });
  await scenario("29-explicit-large-list-batch-preserves-the-remainder", seedLargeSourcingList, async (page, submissions) => {
    await page.goto(new URL("/products", baseUrl).href, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "Review sourcing list (31)", exact: true }).click();
    const dialog = page.getByRole("dialog");
    assert.match(await dialog.locator("#sourcing-list-batch-note").innerText(), /1 item will stay in the saved list/);
    await dialog.getByRole("button", { name: "Review first 30 items", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.has("listHandoff"));
    await page.getByText("Sourcing list: 30 items included", { exact: true }).waitFor();
    const before = await readSavedRows(page);
    assert.equal(before.length, 31);
    assert.equal(submissions.length, 0, "Reviewing a batch must not submit it");

    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].sourcingListItems.map((item) => item.id), before.slice(0, 30).map((item) => item.id));
    assert.deepEqual((await readSavedRows(page)).map((item) => item.id), [before.at(-1).id]);
  });
  await scenario("30-tab-only-large-list-is-not-silently-split", seedLargeSourcingList, async (page, submissions) => {
    await page.goto(new URL("/products", baseUrl).href, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "Review sourcing list (31)", exact: true }).click();
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && key === "bioaxis:sourcing-list") throw new DOMException("Test-only storage quota", "QuotaExceededError");
        return original.call(this, key, value);
      };
    });
    const dialog = page.getByRole("dialog");
    const first = dialog.getByRole("article", { name: "QA sourcing item 1", exact: true });
    await first.getByLabel("Quantity", { exact: true }).fill("QA tab-only quantity");
    await dialog.locator("#sourcing-list-batch-note").filter({ hasText: /tab-only list exceeds/ }).waitFor();
    assert.ok(await dialog.getByRole("button", { name: "Send list for review", exact: true }).isDisabled());
    assert.equal(await first.getByLabel("Quantity", { exact: true }).inputValue(), "QA tab-only quantity");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("bioaxis:sourcing-list-handoff")), null);
    assert.equal(submissions.length, 0);
  });
  await scenario("31-list-errors-focus-the-item-before-handoff", seedLargeSourcingList, async (page, submissions) => {
    await page.goto(new URL("/products", baseUrl).href, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "Review sourcing list (31)", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const review = dialog.getByRole("button", { name: "Review first 30 items", exact: true });
    const fields = [
      [27, "Quantity", "quantity", 120],
      [27, "Current supplier", "currentSupplier", 180],
      [27, "Catalog number", "catalogNumber", 180],
      [28, "Notes", "notes", 1200]
    ].map(([number, label, key, max]) => ({
      number, label, key, max,
      field: dialog.getByRole("article", { name: `QA sourcing item ${number}`, exact: true }).getByLabel(label, { exact: true })
    }));
    for (const { field, max } of fields) await field.fill("Q".repeat(max + 1));
    const remainder = dialog.getByRole("article", { name: "QA sourcing item 31", exact: true }).getByLabel("Notes", { exact: true });
    await remainder.fill("R".repeat(1201));

    for (const { number, label, key, max, field } of fields) {
      await review.click();
      const error = dialog.getByRole("alert").filter({ hasText: `${label} exceeds` });
      await error.waitFor();
      await page.waitForFunction((id) => document.activeElement?.getAttribute("aria-describedby") === id, await error.getAttribute("id"));
      assert.equal(await field.getAttribute("aria-invalid"), "true");
      assert.equal(await field.getAttribute("aria-describedby"), await error.getAttribute("id"));
      assert.equal(await field.inputValue(), "Q".repeat(max + 1));
      assert.equal((await readSavedRows(page))[number - 1][key], "Q".repeat(max + 1));
      const scroll = dialog.locator("[data-sourcing-list-scroll]");
      const bounds = await scroll.boundingBox();
      const errorBounds = await error.boundingBox();
      assert.ok(bounds && errorBounds && errorBounds.y >= bounds.y && errorBounds.y + errorBounds.height <= bounds.y + bounds.height,
        "The error must be visible inside the mobile drawer");
      assert.equal(new URL(page.url()).pathname, "/products");
      assert.equal(await page.evaluate(() => sessionStorage.getItem("bioaxis:sourcing-list-handoff")), null);
      await field.fill("Q".repeat(max));
      await error.waitFor({ state: "hidden" });
    }

    await review.click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.has("listHandoff"));
    await page.getByText("Sourcing list: 30 items included", { exact: true }).waitFor();
    const saved = await readSavedRows(page);
    assert.equal(saved.length, 31);
    assert.equal(saved.at(-1).notes, "R".repeat(1201), "An out-of-batch invalid row stays saved and does not block review");
    assert.equal(submissions.length, 0);
  });
  await scenario("32-direct-rfq-list-errors-open-the-editable-row", seedTwoSourcingItems, async (page, submissions) => {
    const requestUrl = new URL("/request-quote?requestType=sample", baseUrl).href;
    await page.goto(requestUrl, { waitUntil: "networkidle" });
    const input = page.locator("#sourcing-product-input");
    const email = page.locator("#sourcing-email");
    const notes = page.locator("#sourcing-notes");
    await input.fill("QA direct sourcing request");
    await email.fill("qa@example.test");
    await page.getByText("Add more details (optional)", { exact: true }).click();
    await notes.fill("QA request-specific notes");
    await includeSavedList(page).check();
    const dialog = await editSavedList(page);
    const quantity = dialog.getByRole("article", { name: "QA tabs PCR plates", exact: true }).getByLabel("Quantity", { exact: true });
    await quantity.fill("Q".repeat(121));
    await dialog.getByRole("button", { name: "Back to request", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });

    const send = page.getByRole("button", { name: "Send sourcing request", exact: true });
    await send.click();
    const error = dialog.getByRole("alert").filter({ hasText: /Quantity exceeds the 120-character limit/ });
    await error.waitFor();
    await page.waitForFunction((id) => document.activeElement?.getAttribute("aria-describedby") === id, await error.getAttribute("id"));
    assert.equal(await quantity.inputValue(), "Q".repeat(121));
    assert.equal(await quantity.getAttribute("aria-describedby"), await error.getAttribute("id"));
    assert.equal(await page.locator("#sourcing-intake-error").count(), 0, "The inline drawer error replaces the generic form error");
    assert.equal(submissions.length, 0);

    await quantity.fill("8 cases");
    await dialog.getByRole("button", { name: "Back to request", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Send sourcing request");
    assert.equal(await input.inputValue(), "QA direct sourcing request");
    assert.equal(await email.inputValue(), "qa@example.test");
    assert.equal(await notes.inputValue(), "QA request-specific notes");
    assert.equal(page.url(), requestUrl, "Returning to the request must keep its original URL and type");
    assert.equal(await includeSavedList(page).isChecked(), true);
    assert.equal((await readSavedRows(page))[1].quantity, "8 cases");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("bioaxis:sourcing-list-handoff")), null, "The editor must not replace the current RFQ");
    assert.equal(submissions.length, 0, "Correcting an attached item must not automatically submit");
  });
  await scenario("33-oversized-attachment-can-be-batched-in-the-current-request", seedLargeSourcingList, async (page, submissions) => {
    const requestUrl = new URL("/request-quote?requestType=sample", baseUrl).href;
    await page.goto(requestUrl, { waitUntil: "networkidle" });
    const input = page.locator("#sourcing-product-input");
    const email = page.locator("#sourcing-email");
    const included = includeSavedList(page);
    const summary = page.locator("[data-sourcing-list-summary]");
    const before = await readSavedRows(page);
    await input.fill("QA existing request details");
    await email.fill("qa@example.test");
    await included.check();
    assert.equal(await summary.getByText("Sourcing list: 31 items selected", { exact: true }).count(), 1);
    await summary.getByRole("button", { name: "Use first 30 items", exact: true }).press("Enter");
    await summary.getByText("Sourcing list: 30 items included", { exact: true }).waitFor();
    assert.equal(await summary.getByRole("status").innerText(), "1 item stays in your list for a separate request.");
    assert.ok(await included.evaluate((node) => node === document.activeElement), "Selecting a batch must leave keyboard focus in the list controls");
    assert.deepEqual(await readSavedRows(page), before);
    assert.equal(page.url(), requestUrl);
    assert.equal(await email.inputValue(), "qa@example.test");
    assert.equal(await input.inputValue(), "QA existing request details");
    assert.equal(submissions.length, 0, "Selecting a batch must not send it");

    const other = await page.context().newPage();
    try {
      await other.goto(new URL("/products", baseUrl).href, { waitUntil: "networkidle" });
      await other.evaluate(() => {
        const key = "bioaxis:sourcing-list";
        const [removed, ...rest] = JSON.parse(localStorage.getItem(key));
        rest[0].quantity = "updated quantity";
        rest.push({ ...removed, addedAt: new Date().toISOString() }, { ...removed, id: "qa-new-row", title: "QA new row" });
        localStorage.setItem(key, JSON.stringify(rest));
      });
      await summary.getByText("Sourcing list: 29 items included", { exact: true }).waitFor();
      const notice = summary.getByRole("status");
      assert.match(await notice.innerText(), /1 attached item is no longer saved/);
      assert.equal(await included.getAttribute("aria-describedby"), await notice.getAttribute("id"));
      await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
      assert.equal(submissions.length, 0, "A reduced batch must not be sent until the buyer confirms it");
      assert.ok(await included.evaluate((node) => node === document.activeElement));
      await summary.getByRole("button", { name: "Keep remaining items", exact: true }).press("Enter");
      assert.equal(await notice.innerText(), "3 items stay in your list for a separate request.");
      assert.equal(submissions.length, 0, "Confirming remaining rows does not submit the request");
    } finally { await other.close(); }

    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].requestType, "sample");
    assert.equal(submissions[0].productList, "QA existing request details");
    assert.equal(submissions[0].email, "qa@example.test");
    assert.deepEqual(submissions[0].sourcingListItems.map((item) => item.id), before.slice(1, 30).map((item) => item.id));
    assert.equal(submissions[0].sourcingListItems[0].quantity, "updated quantity");
    assert.deepEqual((await readSavedRows(page)).map((item) => item.id), [before[30].id, before[0].id, "qa-new-row"]);
  });
  await scenario("34-ordinary-attachments-do-not-include-unreviewed-items", seedTwoSourcingItems, async (page, submissions) => {
    await page.goto(new URL("/request-quote", baseUrl).href, { waitUntil: "networkidle" });
    const include = includeSavedList(page);
    const summary = page.locator("[data-sourcing-list-summary]");
    const before = await readSavedRows(page);
    await include.check();
    const other = await page.context().newPage();
    try {
      await other.goto(new URL("/products", baseUrl).href, { waitUntil: "networkidle" });
      const addSavedItem = (id) => other.evaluate((id) => {
        const key = "bioaxis:sourcing-list";
        const saved = JSON.parse(localStorage.getItem(key));
        saved[0].quantity = "18 racks";
        saved.push({ id, title: `QA ${id}`, href: "/products/liquid-handling", addedAt: new Date().toISOString() });
        localStorage.setItem(key, JSON.stringify(saved));
      }, id);
      await addSavedItem("new-one");
      const notice = summary.getByRole("status").filter({ hasText: /1 saved item is not included/ });
      await notice.waitFor();
      assert.equal(await include.getAttribute("aria-describedby"), await notice.getAttribute("id"));
      await summary.getByText("Sourcing list: 2 items included", { exact: true }).waitFor();
      await summary.getByText("Review included items", { exact: true }).click();
      assert.deepEqual(await summary.getByRole("listitem").allTextContents(), before.map((item) => item.title));

      await include.uncheck();
      await notice.waitFor({ state: "hidden" });
      await include.check();
      await summary.getByText("Sourcing list: 3 items included", { exact: true }).waitFor();
      await addSavedItem("new-two");
      await notice.waitFor();
      assert.deepEqual(await summary.getByRole("listitem").allTextContents(), [...before.map((item) => item.title), "QA new-one"]);
    } finally { await other.close(); }

    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].sourcingListItems.map((item) => item.id), [...before.map((item) => item.id), "new-one"]);
    assert.equal(submissions[0].sourcingListItems[0].quantity, "18 racks", "Edits to an included row remain live");
    assert.deepEqual((await readSavedRows(page)).map((item) => item.id), ["new-two"]);
  });
  await scenario("35-removed-attachment-requires-explicit-acknowledgment", seedTwoSourcingItems, async (page, submissions) => {
    await page.goto(new URL("/request-quote", baseUrl).href, { waitUntil: "networkidle" });
    const input = page.locator("#sourcing-product-input");
    const email = page.locator("#sourcing-email");
    const include = includeSavedList(page);
    const summary = page.locator("[data-sourcing-list-summary]");
    const send = page.getByRole("button", { name: "Send sourcing request", exact: true });
    await include.check();
    await input.fill("QA separately typed request");
    await email.fill("qa@example.test");

    const other = await page.context().newPage();
    try {
      await other.goto(new URL("/products", baseUrl).href, { waitUntil: "networkidle" });
      await other.evaluate(() => localStorage.removeItem("bioaxis:sourcing-list"));
      const warning = summary.getByRole("status").filter({ hasText: /attached items are no longer/ });
      await warning.waitFor();
      assert.equal(await include.isChecked(), true);
      assert.equal(await include.getAttribute("aria-invalid"), "true");
      assert.equal(await include.getAttribute("aria-describedby"), await warning.getAttribute("id"));
      await send.click();
      assert.ok(await include.evaluate((node) => node === document.activeElement), "The warning and its resolution must receive focus");
      assert.equal(submissions.length, 0, "Do not silently submit once an intended attachment disappears");
    } finally { await other.close(); }

    await include.press("Space");
    await summary.waitFor({ state: "hidden" });
    assert.ok(await input.evaluate((node) => node === document.activeElement), "Removing the unavailable attachment must keep focus in the request");
    assert.equal(await input.inputValue(), "QA separately typed request");
    assert.equal(await email.inputValue(), "qa@example.test");
    await send.click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].sourcingListItems, []);
    assert.equal(submissions[0].productList, "QA separately typed request");
  });
  await scenario("36-unavailable-handoff-without-a-saved-list-guides-manual-entry", null, async (page, submissions) => {
    const url = new URL(`/request-quote?requestType=sample&source=sourcing-list&storedInput=1&listHandoff=${"4".repeat(32)}`, baseUrl);
    await page.goto(url.href, { waitUntil: "networkidle" });
    const notice = page.locator("form").getByRole("status").filter({ hasText: /sourcing list from this link/ });
    assert.match(await notice.innerText(), /Enter product details below to continue/);
    assert.equal(await includeSavedList(page).count(), 0, "Do not offer a saved list when none exists");
    const input = page.locator("#sourcing-product-input");
    assert.equal(await input.evaluate((field) => field.required), true);
    await input.fill("QA replacement sample request");
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].requestType, "sample");
    assert.deepEqual(submissions[0].sourcingListItems, []);
    assert.equal(submissions[0].productList, "QA replacement sample request");
    await page.getByRole("button", { name: "Start another request", exact: true }).click();
    assert.equal(await notice.count(), 0, "A fresh draft must not carry the earlier missing-list notice");
    assert.equal(await input.inputValue(), "", "A new request must not carry the previous sourcing need");
    assert.equal(await page.locator("#sourcing-email").inputValue(), "qa@example.test", "A new request retains the reply address");
  });
  await scenario("37-restored-handoff-requires-review-when-one-row-is-missing", () => {
    const first = { id: "qa-removed", title: "QA removed row", href: "/products/liquid-handling", addedAt: "2026-01-01T00:00:00.000Z" };
    const second = { ...first, id: "qa-remaining", title: "QA remaining row" };
    const newer = { ...first, id: "qa-newer", title: "QA later saved row" };
    sessionStorage.setItem("bioaxis:sourcing-list-handoff", JSON.stringify({ id: "5".repeat(32), items: [first, second], followsSavedList: true }));
    localStorage.setItem("bioaxis:sourcing-list", JSON.stringify([second, newer]));
  }, async (page, submissions) => {
    const url = new URL(`/request-quote?requestType=sample&source=sourcing-list&storedInput=1&listHandoff=${"5".repeat(32)}`, baseUrl);
    await page.goto(url.href, { waitUntil: "networkidle" });
    const summary = page.locator("[data-sourcing-list-summary]");
    const notice = summary.getByRole("status").filter({ hasText: /1 attached item is no longer saved/ });
    await notice.waitFor();
    assert.equal(await includeSavedList(page).getAttribute("aria-invalid"), "true");
    assert.equal(await includeSavedList(page).isChecked(), true);
    const send = page.getByRole("button", { name: "Send sourcing request", exact: true });
    await page.locator("#sourcing-email").fill("qa@example.test");
    await send.click();
    assert.equal(submissions.length, 0);
    await summary.getByRole("button", { name: "Keep remaining item", exact: true }).click();
    await notice.waitFor({ state: "hidden" });
    assert.equal(page.url(), url.href);
    assert.deepEqual((await readSavedRows(page)).map((item) => item.id), ["qa-remaining", "qa-newer"]);
    await send.click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].requestType, "sample");
    assert.deepEqual(submissions[0].sourcingListItems.map((item) => item.id), ["qa-remaining"]);
    assert.deepEqual((await readSavedRows(page)).map((item) => item.id), ["qa-newer"]);
  });
  await scenario("38-long-search-reference-wraps-and-survives-handoff", null, async (page, submissions) => {
    const query = `LABSUPPLIER-4726-${"REF0123456789".repeat(10)}`;
    const products = new URL(`/products?${new URLSearchParams({ q: query })}`, baseUrl);
    const assertFits = async (label) => {
      const { width, scrollWidth } = await page.evaluate(() => ({
        width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth
      }));
      assert.ok(scrollWidth <= width + 1, `${label}: content width ${scrollWidth}px exceeds the ${width}px viewport`);
    };

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(products.href, { waitUntil: "networkidle" });
      const heading = page.getByRole("heading", { name: `Results for “${query}”`, exact: true });
      await heading.waitFor();
      assert.equal(await page.locator("#product-search").inputValue(), query);
      await assertFits("Search results");
      const handoff = page.getByRole("link", { name: /^Send (this reference|sourcing input)$/, exact: true });
      const href = new URL(await handoff.getAttribute("href"), baseUrl);
      assert.equal(href.searchParams.get("query"), query);
      await handoff.click();
      await page.waitForURL((url) => url.pathname === "/request-quote");
      assert.ok((await page.locator("#sourcing-product-input").inputValue()).split("\n").includes(`Search term: ${query}`));
      await assertFits("RFQ handoff");
      const context = page.locator("[data-product-context-summary]");
      await context.getByText("More context", { exact: true }).click();
      assert.ok((await context.locator("dd").allTextContents()).some((value) => value.includes(query)));
      await assertFits("Expanded RFQ context");
    }
    assert.equal(submissions.length, 0);
  });
  await scenario("39-sample-request-keeps-the-equivalent-target", null, async (page, submissions) => {
    const catalog = "AB-430641/2";
    const supplier = "QA Supplier + Co. & Sons";
    const source = `/equivalent-finder?query=${encodeURIComponent(catalog)}`;
    const equivalent = new URL(`/equivalent-finder?${new URLSearchParams({ catalog, supplier })}`, baseUrl);
    await page.goto(equivalent.href, { waitUntil: "networkidle" });
    await page.getByText("Start review", { exact: true }).click();
    assert.equal(await page.locator("#sourcing-supplier").inputValue(), supplier);
    assert.equal(await page.locator("#sourcing-catalog").inputValue(), catalog);

    const sample = page.getByRole("link", { name: "Request sample first", exact: true });
    const target = new URL(await sample.getAttribute("href"), baseUrl);
    for (const [key, expected] of Object.entries({ requestType: "sample", type: "sample", query: catalog, catalogNumber: catalog, supplier, sourcePage: source })) {
      assert.equal(target.searchParams.get(key), expected);
    }
    await sample.click();
    await page.waitForURL((url) => url.pathname === "/request-quote");
    assert.equal(await page.locator("#sourcing-supplier").inputValue(), supplier);
    assert.equal(await page.locator("#sourcing-catalog").inputValue(), catalog);
    assert.ok((await page.locator("#sourcing-product-input").inputValue()).split("\n").includes(`Search term: ${catalog}`));
    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].requestType, "sample");
    assert.equal(submissions[0].currentSupplier, supplier);
    assert.equal(submissions[0].catalogNumber, catalog);
    assert.equal(submissions[0].productName, catalog);
    assert.equal(submissions[0].sourcePageUrl, source);

    await page.goto(new URL("/equivalent-finder?query=filter+tips", baseUrl).href, { waitUntil: "networkidle" });
    const descriptionTarget = new URL(await sample.getAttribute("href"), baseUrl);
    assert.equal(descriptionTarget.searchParams.get("query"), "filter tips");
    assert.equal(descriptionTarget.searchParams.has("catalogNumber"), false, "A generic query is not necessarily a catalog number");
  });
  await scenario("40-resource-equivalent-link-retains-its-search-term", null, async (page, submissions) => {
    const query = "filtered pipette tips";
    const guide = "/resources/filtered-vs-non-filtered-pipette-tips";
    await page.goto(new URL(guide, baseUrl).href, { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "Review equivalent", exact: true })
      .and(page.locator('a[href*="&q="]')).click();
    await page.waitForURL((url) => url.pathname === "/equivalent-finder" && url.searchParams.get("q") === query);
    assert.equal(new URL(page.url()).searchParams.get("sourcePage"), guide);
    await page.getByText("Start review", { exact: true }).click();
    assert.equal(await page.locator("#sourcing-product-input").inputValue(), query);
    const reviewContext = page.locator("[data-product-context-summary]");
    await reviewContext.getByText("More context", { exact: true }).click();
    assert.ok((await reviewContext.locator("dd").allTextContents()).includes(guide));
    const fallback = new URL(await page.getByRole("link", { name: "Open request form", exact: true }).getAttribute("href"), baseUrl);
    assert.equal(fallback.searchParams.get("requestType"), "equivalent");
    assert.equal(fallback.searchParams.get("query"), query);
    assert.equal(fallback.searchParams.get("sourcePage"), guide);
    assert.equal(fallback.searchParams.has("catalogNumber"), false);

    await page.getByRole("link", { name: "Request sample first", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "sample");
    assert.equal(new URL(page.url()).searchParams.get("sourcePage"), guide);
    assert.ok((await page.locator("#sourcing-product-input").inputValue()).split("\n").includes(`Search term: ${query}`));
    assert.equal(await page.locator("#sourcing-catalog").inputValue(), "");
    await page.goto(new URL("/equivalent-finder?sourcePage=%2Fresources%2Fnot-a-published-guide", baseUrl).href, { waitUntil: "networkidle" });
    const unknownSample = new URL(await page.getByRole("link", { name: "Request sample first", exact: true }).getAttribute("href"), baseUrl);
    assert.equal(unknownSample.searchParams.get("sourcePage"), "/equivalent-finder");
    assert.equal(submissions.length, 0);
  });
  await scenario("41-equivalent-review-keeps-known-product-and-family-context", null, async (page, submissions) => {
    const familyPath = "/products/liquid-handling/pipette-tips/filtered-pipette-tips";
    for (const [path, name] of [[familyPath, "Filtered Pipette Tips"], [productPath, "Filtered 200 µL Pipette Tips"]]) {
      await page.goto(new URL(path, baseUrl).href, { waitUntil: "networkidle" });
      await page.getByText("Compare this target with a current supplier", { exact: true }).click();
      await page.getByRole("link", { name: "Compare equivalent path", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/equivalent-finder");
      await page.getByText("Start review", { exact: true }).click();
      assert.equal(await page.locator("#sourcing-product-input").inputValue(), name);
      const reviewContext = page.locator("[data-product-context-summary]");
      const displayPath = path.replace("200ul", "200 µL");
      await reviewContext.getByText("More context", { exact: true }).click();
      assert.ok((await reviewContext.locator("dd").allTextContents()).includes(displayPath));

      const reviewLink = page.getByRole("link", { name: "Open request form", exact: true });
      const sampleLink = page.getByRole("link", { name: "Request sample first", exact: true });
      for (const [link, type] of [[reviewLink, "equivalent"], [sampleLink, "sample"]]) {
        const params = new URL(await link.getAttribute("href"), baseUrl).searchParams;
        for (const [key, value] of Object.entries({
          requestType: type, segment: "liquid-handling", subcategory: "pipette-tips", family: "filtered-pipette-tips",
          product: path === productPath ? "filtered-200ul-pipette-tips" : null, sourcePage: path, query: name
        })) {
          assert.equal(params.get(key), value);
        }
        assert.equal(params.has("catalogNumber"), false, "A BioAxis product path is not a supplier catalog reference");
      }

      await sampleLink.click();
      await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "sample");
      const sampleContext = page.locator("[data-product-context-summary]");
      assert.equal(await sampleContext.getByText(name, { exact: true }).first().isVisible(), true);
      await sampleContext.getByText("More context", { exact: true }).click();
      assert.ok((await sampleContext.locator("dd").allTextContents()).includes(displayPath));
    }

    await page.locator("#sourcing-email").fill("qa@example.test");
    await page.getByRole("button", { name: "Send sourcing request", exact: true }).click();
    await checkConfirmation(page);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].requestType, "sample");
    assert.equal(submissions[0].productName, "Filtered 200 µL Pipette Tips");
    assert.equal(submissions[0].productFamily, "Filtered Pipette Tips");
    assert.equal(submissions[0].sourcePageUrl, productPath);

    await page.goto(new URL("/equivalent-finder?segment=liquid-handling&subcategory=pipette-tips&family=filtered-pipette-tips&product=unknown-configuration", baseUrl).href, { waitUntil: "networkidle" });
    await page.getByText("Start review", { exact: true }).click();
    assert.equal(await page.locator("#sourcing-product-input").inputValue(), "");
    assert.equal(await page.locator("[data-product-context-summary]").count(), 0);
    const invalidReview = new URL(await page.getByRole("link", { name: "Open request form", exact: true }).getAttribute("href"), baseUrl);
    assert.equal(invalidReview.searchParams.has("product"), false);
  });
  await scenario("42-guide-documentation-keeps-the-product-and-source", null, async (page, submissions) => {
    const guide = "/resources/filtered-vs-non-filtered-pipette-tips";
    const productName = "filtered pipette tips";
    await page.goto(new URL(guide, baseUrl).href, { waitUntil: "networkidle" });
    const actions = page.locator("[data-resource-actions]");
    assert.equal(await actions.getByRole("link").count(), 5);
    assert.equal(await page.getByRole("link", { name: "Review equivalent", exact: true }).count(), 1);
    const docs = actions.getByRole("link", { name: "Request documents", exact: true });
    const target = new URL(await docs.getAttribute("href"), baseUrl);
    assert.equal(target.searchParams.get("requestType"), "documentation");
    assert.equal(target.searchParams.get("productName"), productName);
    assert.equal(target.searchParams.get("sourcePage"), guide);
    await docs.click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "documentation");
    const card = page.locator("[data-product-context-summary]");
    await card.getByText(productName, { exact: true }).first().waitFor();
    await card.getByText("More context", { exact: true }).click();
    assert.ok((await card.locator("dd").allTextContents()).includes(guide));
    assert.equal(submissions.length, 0);
  });
  await scenario("43-equivalent-review-keeps-known-service-entry-without-inventing-a-product", null, async (page, submissions) => {
    for (const source of ["/support", "/quality", "/supplier-qualification"]) {
      await page.goto(new URL(source, baseUrl).href, { waitUntil: "networkidle" });
      const review = page.locator('a[href^="/equivalent-finder?"][href*="sourcePage="]').first();
      await review.click();
      await page.waitForURL((url) => url.pathname === "/equivalent-finder");
      await page.getByText("Start review", { exact: true }).click();
      const input = page.locator("#sourcing-product-input");
      assert.equal(await input.inputValue(), "");
      assert.equal(await input.evaluate((field) => field.required), true);
      const card = page.locator("[data-product-context-summary]");
      await card.getByText("More context", { exact: true }).click();
      assert.ok((await card.locator("dd").allTextContents()).includes(source));

      const fullReview = new URL(await page.getByRole("link", { name: "Open request form", exact: true }).getAttribute("href"), baseUrl);
      assert.equal(fullReview.searchParams.get("sourcePage"), source);
      const sample = page.getByRole("link", { name: "Request sample first", exact: true });
      await sample.click();
      await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "sample");
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("sourcePage"), source);
      assert.equal(params.has("query"), false);
      assert.equal(params.has("catalogNumber"), false);
      assert.equal(await input.evaluate((field) => field.required), true);
    }
    for (const invalid of ["https://example.test/support", "/support/unlisted"]) {
      const url = new URL("/equivalent-finder", baseUrl);
      url.searchParams.set("sourcePage", invalid);
      await page.goto(url.href, { waitUntil: "networkidle" });
      const sample = new URL(await page.getByRole("link", { name: "Request sample first", exact: true }).getAttribute("href"), baseUrl);
      assert.equal(sample.searchParams.get("sourcePage"), "/equivalent-finder");
    }
    assert.equal(submissions.length, 0);
  });
  await scenario("44-legacy-equivalent-bookmark-keeps-request-context", null, async (page, submissions) => {
    const q = "filtered pipette tips";
    const supplier = "QA Supplier A+B & Co.";
    const sourcePage = "/support";
    const legacy = new URL(`/equivalents?${new URLSearchParams({ q, supplier, sourcePage })}`, baseUrl);
    await page.goto(legacy.href, { waitUntil: "networkidle" });
    const destination = new URL(page.url());
    assert.equal(destination.pathname, "/equivalent-finder");
    assert.deepEqual([...destination.searchParams], [...legacy.searchParams]);
    await page.getByText("Start review", { exact: true }).click();
    assert.equal(await page.locator("#sourcing-product-input").inputValue(), `${supplier} ${q}`);
    assert.equal(await page.locator("#sourcing-supplier").inputValue(), supplier);
    await page.getByRole("link", { name: "Request sample first", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "sample");
    assert.equal(new URL(page.url()).searchParams.get("sourcePage"), sourcePage);
    assert.equal(await page.locator("#sourcing-supplier").inputValue(), supplier);
    assert.equal(submissions.length, 0);
  });
  await scenario("45-compact-request-guards-edited-draft-before-handoff", null, async (page, submissions) => {
    const original = new URL("/equivalent-finder?query=AB-430641", baseUrl).href;
    await page.goto(original, { waitUntil: "networkidle" });
    const toggle = page.getByText("Start review", { exact: true });
    await toggle.click();
    const product = page.locator("#sourcing-product-input");
    const email = page.locator("#sourcing-email");
    await product.fill("Unsubmitted browser-only product draft");
    await email.fill("local-draft@example.test");
    const fallback = page.getByRole("link", { name: "Open request form", exact: true });
    async function answerHandoff(click, accept = false) {
      const result = page.waitForEvent("dialog").then(async (dialog) => {
        const message = dialog.message();
        if (accept) await dialog.accept();
        else await dialog.dismiss();
        return [dialog.type(), message];
      });
      const [[type, message]] = await Promise.all([result, click()]);
      assert.equal(type, "confirm");
      assert.match(message, /edits will not carry over/);
    }
    await answerHandoff(() => fallback.press("Enter"));
    assert.equal(page.url(), original);
    assert.equal(await fallback.evaluate((link) => link === document.activeElement), true);
    assert.equal(await product.inputValue(), "Unsubmitted browser-only product draft");
    assert.equal(await email.inputValue(), "local-draft@example.test");
    await toggle.click();
    const sample = page.getByRole("link", { name: "Request sample first", exact: true });
    await answerHandoff(() => sample.click());
    assert.equal(page.url(), original);
    await toggle.click();
    assert.equal(await product.inputValue(), "Unsubmitted browser-only product draft");
    await answerHandoff(() => sample.click(), true);
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "sample");
    assert.equal(new URL(page.url()).searchParams.get("query"), "AB-430641");
    assert.doesNotMatch(decodeURIComponent(page.url()), /browser-only|local-draft/);
    assert.equal(await email.inputValue(), "");
    assert.equal(submissions.length, 0);
  });
  await scenario("46-product-comparison-keeps-original-search-term", null, async (page, submissions) => {
    const query = "Tips + rack & reload";
    const familyPath = "/products/liquid-handling/pipette-tips/filtered-pipette-tips";
    for (const [path, name] of [[familyPath, "Filtered Pipette Tips"], [productPath, "Filtered 200 µL Pipette Tips"]]) {
      const details = new URL(path, baseUrl);
      details.searchParams.set(path === familyPath ? "query" : "q", query);
      await page.goto(details.href, { waitUntil: "networkidle" });
      await page.getByText("Compare this target with a current supplier", { exact: true }).click();
      await page.getByRole("link", { name: "Compare equivalent path", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/equivalent-finder");
      assert.equal(new URL(page.url()).searchParams.get("query"), query);
      await page.getByText("Start review", { exact: true }).click();
      assert.equal(await page.locator("#sourcing-product-input").inputValue(), query);
      assert.ok(await page.locator("[data-product-context-summary]").getByText(name, { exact: true }).first().isVisible());

      const reviewLink = page.getByRole("link", { name: "Open request form", exact: true });
      const sampleLink = page.getByRole("link", { name: "Request sample first", exact: true });
      for (const link of [reviewLink, sampleLink]) {
        const params = new URL(await link.getAttribute("href"), baseUrl).searchParams;
        assert.equal(params.get("query"), query);
        assert.equal(params.get("sourcePage"), path);
        assert.equal(params.has("catalogNumber"), false);
      }
      await sampleLink.click();
      await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "sample");
      assert.ok((await page.locator("#sourcing-product-input").inputValue()).split("\n").includes(`Search term: ${query}`));
      assert.ok(await page.locator("[data-product-context-summary]").getByText(name, { exact: true }).first().isVisible());
      assert.equal(await page.locator("#sourcing-catalog").inputValue(), "");
    }
    assert.equal(submissions.length, 0);
  });
  await scenario("47-catalog-breadcrumbs-keep-search-without-copying-the-list", null, async (page, submissions) => {
    const query = "filtered 200 ul tips";
    const familyPath = productPath.slice(0, productPath.lastIndexOf("/"));
    const details = new URL(productPath, baseUrl);
    details.searchParams.set("q", query);
    details.searchParams.set("productList", "Browser-only QA list");
    await page.goto(details.href, { waitUntil: "networkidle" });
    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb", exact: true });
    const parent = breadcrumb.getByRole("link", { name: "Filtered Pipette Tips", exact: true });
    const parentHref = new URL(await parent.getAttribute("href"), baseUrl);
    assert.deepEqual([...parentHref.searchParams], [["q", query]]);
    const breadcrumbData = await page.locator('script[type="application/ld+json"]').evaluateAll((scripts) =>
      scripts.map((script) => JSON.parse(script.textContent)).find((data) => data["@type"] === "BreadcrumbList"));
    assert.ok(breadcrumbData.itemListElement.some(({ item }) => item && new URL(item).pathname === familyPath));
    assert.ok(breadcrumbData.itemListElement.every(({ item }) => !item || new URL(item).search === ""));

    await parent.click();
    await page.waitForURL((url) => url.pathname === familyPath && url.searchParams.get("q") === query);
    const card = page.locator('[data-family-template-kind="specific"]').filter({ has: page.getByRole("heading", { name: "Filtered 200 µL Pipette Tips", exact: true }) });
    await card.getByRole("link", { name: "Review configuration", exact: true }).click();
    await page.waitForURL((url) => url.pathname === productPath && url.searchParams.get("q") === query);
    await page.setViewportSize({ width: 1280, height: 900 });
    const products = breadcrumb.getByRole("link", { name: "Products", exact: true });
    await products.click();
    await page.waitForURL((url) => url.pathname === "/products" && url.searchParams.get("q") === query);
    assert.equal(await page.locator("#product-search").inputValue(), query);
    assert.ok(await page.locator('[data-search-result-card="true"]').first().isVisible());
    assert.equal(submissions.length, 0);
  });
  await scenario("48-filtered-configuration-keeps-requirements-through-equivalent-review", null, async (page, submissions) => {
    const browserUrl = new URL("/products?view=configurations&segment=liquid-handling&category=pipette-tips&volume=200+%C2%B5L&barrier=Filtered", baseUrl);
    await page.goto(browserUrl.href, { waitUntil: "networkidle" });
    const name = "Filtered 200 µL Pipette Tips";
    const row = page.locator("[data-sourcing-target]").filter({ has: page.getByRole("heading", { name, exact: true }) });
    const configure = row.getByRole("link", { name: "Configure request", exact: true });
    const brief = new URL(await configure.getAttribute("href"), baseUrl).searchParams.get("productList");
    assert.ok(brief.split("\n").includes("Requested volume: 200 µL"));
    assert.ok(brief.split("\n").includes("Requested barrier: Filtered"));
    await configure.click();
    await page.waitForURL((url) => url.pathname === productPath);
    await page.getByText("Compare this target with a current supplier", { exact: true }).click();
    await page.getByRole("link", { name: "Compare equivalent path", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/equivalent-finder");
    await page.getByText("Start review", { exact: true }).click();
    const input = page.locator("#sourcing-product-input");
    assert.equal(await input.inputValue(), brief);
    assert.ok(await page.locator("[data-product-context-summary]").getByText(name, { exact: true }).first().isVisible());
    const review = page.getByRole("link", { name: "Open request form", exact: true });
    const sample = page.getByRole("link", { name: "Request sample first", exact: true });
    for (const link of [review, sample]) {
      const params = new URL(await link.getAttribute("href"), baseUrl).searchParams;
      assert.equal(params.get("productList"), brief);
      assert.equal(params.get("sourcePage"), productPath);
      assert.equal(params.has("catalogNumber"), false);
    }
    await sample.click();
    await page.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "sample");
    assert.equal(await input.inputValue(), brief);
    assert.equal(submissions.length, 0);
  });
  await scenario("49-sourcing-configuration-returns-to-the-same-filters", null, async (page, submissions) => {
    const filters = { view: "configurations", q: "filtered", segment: "liquid-handling", category: "pipette-tips", volume: "200 µL", barrier: "Filtered", includeUnconfirmed: "1" };
    const browserUrl = new URL(`/products?${new URLSearchParams(filters)}`, baseUrl);
    await page.goto(browserUrl.href, { waitUntil: "networkidle" });
    const name = "Filtered 200 µL Pipette Tips";
    const row = page.locator("[data-sourcing-target]").filter({ has: page.getByRole("heading", { name, exact: true }) });
    const before = await page.locator("[data-sourcing-target] h2").allTextContents();
    await row.getByRole("link", { name: "Configure request", exact: true }).click();
    await page.waitForURL((url) => url.pathname === productPath);
    const back = page.getByRole("link", { name: "Back to filtered targets", exact: true });
    assert.deepEqual(Object.fromEntries(new URL(await back.getAttribute("href"), baseUrl).searchParams), filters);
    await back.click();
    await page.waitForURL((url) => url.pathname === "/products" && url.searchParams.get("view") === "configurations");
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), filters);
    assert.deepEqual(await page.locator("[data-sourcing-target] h2").allTextContents(), before);
    assert.equal(await page.locator('input[name="q"]').inputValue(), "filtered");
    assert.equal(await page.getByLabel("Volume target", { exact: true }).inputValue(), "200 µL");
    assert.ok(await page.locator('input[name="includeUnconfirmed"]').isChecked());

    await page.goto(new URL(productPath, baseUrl).href, { waitUntil: "networkidle" });
    assert.equal(await back.count(), 0);
    assert.equal(submissions.length, 0);
  });
  await scenario("50-configuration-results-name-only-selected-fields-to-confirm", null, async (page, submissions) => {
    const root = new URL("/products?view=configurations&segment=liquid-handling&volume=1+mL&includeUnconfirmed=1", baseUrl).href;
    const row = page.locator("[data-sourcing-target]").filter({ has: page.getByRole("heading", { name: "Sterile 1000 µL Pipette Tips", exact: true }) });
    const pending = row.locator("[data-sourcing-unconfirmed]");
    await page.goto(`${root}&barrier=Filtered`, { waitUntil: "domcontentloaded" });
    assert.equal(await pending.innerText(), "Selected fields to confirm: Barrier");
    await page.goto(`${root}&barrier=Filtered&packaging=Racked`, { waitUntil: "domcontentloaded" });
    assert.equal(await pending.innerText(), "Selected fields to confirm: Barrier, Packaging");
    await page.goto(root, { waitUntil: "domcontentloaded" });
    assert.equal(await pending.count(), 0, "No pending label for a selected target that matches exactly");
    assert.equal(submissions.length, 0);
  });
  await scenario("51-configuration-no-match-can-show-unconfirmed-targets-without-dropping-filters", null, async (page, submissions) => {
    const query = new URLSearchParams({ view: "configurations", q: "sterile 1000", segment: "liquid-handling", volume: "1 mL", barrier: "Filtered" });
    const route = () => new URL(`/products?${query}`, baseUrl).href;
    await page.goto(route(), { waitUntil: "domcontentloaded" });
    const alternative = page.getByRole("link", { name: "Show 1 target with fields to confirm", exact: true });
    assert.ok(await page.getByRole("link", { name: "Send this requirement", exact: true }).isVisible());
    const expected = Object.fromEntries(query);
    const destination = new URL(await alternative.getAttribute("href"), baseUrl);
    assert.deepEqual(Object.fromEntries(destination.searchParams), { ...expected, includeUnconfirmed: "1" });
    await alternative.click();
    await page.waitForURL((url) => url.searchParams.get("includeUnconfirmed") === "1");
    assert.deepEqual(await page.locator("[data-sourcing-target] h2").allTextContents(), ["Sterile 1000 µL Pipette Tips"]);
    assert.equal(await page.locator("[data-sourcing-unconfirmed]").innerText(), "Selected fields to confirm: Barrier");
    assert.match(await page.getByRole("status").filter({ hasText: "specific templates" }).innerText(), /^0 exact matches; 1 target with fields to confirm;/);
    assert.equal(await alternative.count(), 0);

    query.set("volume", "0.99 mL");
    await page.goto(route(), { waitUntil: "domcontentloaded" });
    assert.ok(await page.getByRole("heading", { name: "No exact target matches these filters." }).isVisible());
    assert.equal(await page.getByRole("link", { name: /with fields to confirm/ }).count(), 0, "A known mismatch cannot become a provisional match");
    assert.equal(submissions.length, 0);
  });
  await scenario("52-provisional-configuration-handoff-keeps-pending-specification-context", null, async (page, submissions) => {
    const root = new URL("/products?view=configurations&q=sterile+1000&segment=liquid-handling&volume=1+mL&includeUnconfirmed=1", baseUrl).href;
    const row = page.locator("[data-sourcing-target]");
    const field = page.locator("#sourcing-product-input");
    const pending = "Selected fields to confirm: Barrier";
    const quote = row.getByRole("link", { name: "Request a quote", exact: true });
    await page.goto(`${root}&barrier=Filtered`, { waitUntil: "networkidle" });
    for (const name of ["Configure request", "Request a quote", "Review equivalent"]) {
      const href = new URL(await row.getByRole("link", { name, exact: true }).getAttribute("href"), baseUrl);
      const brief = href.searchParams.get("productList").split("\n");
      assert.ok(brief.includes("Requested volume: 1 mL") && brief.includes("Requested barrier: Filtered"));
      assert.equal(brief.at(-1), pending);
    }
    await row.getByRole("link", { name: "Review equivalent", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/equivalent-finder");
    await page.getByText("Start review", { exact: true }).click();
    assert.ok((await field.inputValue()).split("\n").includes(pending));
    await page.getByRole("link", { name: "Request sample first", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote");
    assert.ok((await field.inputValue()).split("\n").includes(pending));
    await page.goto(root, { waitUntil: "domcontentloaded" });
    assert.doesNotMatch(new URL(await quote.getAttribute("href"), baseUrl).searchParams.get("productList"), /Selected fields to confirm/);
    assert.equal(submissions.length, 0);
  });
  await scenario("53-exclude-unconfirmed-targets-without-clearing-other-filters", null, async (page, submissions) => {
    const filters = { view: "configurations", segment: "liquid-handling", volume: "0.2 mL", barrier: "Filtered" };
    const root = new URL(`/products?${new URLSearchParams({ ...filters, includeUnconfirmed: "1" })}`, baseUrl).href;
    await page.goto(root, { waitUntil: "networkidle" });
    const form = page.getByRole("form", { name: "Filter sourcing targets" });
    const remove = page.getByRole("link", { name: "Exclude targets with fields to confirm", exact: true });
    const resultStatus = page.getByRole("status").filter({ hasText: "specific templates" });
    assert.equal(await form.isVisible(), false);
    assert.ok(await page.locator("[data-sourcing-unconfirmed]").count() > 0);
    assert.match(await resultStatus.innerText(), /^1 exact match; 4 targets with fields to confirm;/);
    assert.deepEqual(Object.fromEntries(new URL(await remove.getAttribute("href"), baseUrl).searchParams), filters);
    await remove.press("Enter");
    await page.waitForURL((url) => !url.searchParams.has("includeUnconfirmed"));
    assert.deepEqual(await page.locator("[data-sourcing-target] h2").allTextContents(), ["Filtered 200 µL Pipette Tips"]);
    assert.match(await resultStatus.innerText(), /^1 matching sourcing target;/);
    assert.equal(await remove.count(), 0);
    assert.equal(await page.locator("[data-sourcing-unconfirmed]").count(), 0);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.searchParams.get("includeUnconfirmed") === "1");
    await remove.waitFor({ state: "visible" });
    assert.ok(await page.locator("[data-sourcing-unconfirmed]").count() > 0);
    assert.equal(submissions.length, 0);
  });
  await writeFile(path.join(output, "results.json"), JSON.stringify({ evidence, failures }, null, 2));
  assert.deepEqual(failures, [], "Buyer-session regression failures");
  console.log(`Buyer-session regression passed: ${evidence.length} local scenarios, saved-list recovery, denied storage/quota/cleanup, preserved intent, visible confirmation, URL/control/result history, overflow protection and stalled receipt recovery. Evidence: ${output}`);
} finally { await browser.close(); }
