import axe from "axe-core";
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const baseUrl = process.argv[2] ?? process.env.A11Y_TEST_BASE_URL ?? "http://localhost:3000";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;
const browser = await chromium.launch({ headless: true, executablePath });
const failures = [];
const navigationAttempts = ["localhost", "127.0.0.1"].includes(new URL(baseUrl).hostname)
  ? 1
  : Math.max(1, Number.parseInt(process.env.A11Y_NAV_RETRIES ?? "3", 10) || 3);

const criticalRoutes = [
  { label: "home", path: "/" },
  { label: "search", path: "/products?q=filtered%20200%20%C2%B5L%20tips" },
  { label: "sourcing configuration filters", path: "/products?view=configurations&segment=liquid-handling&category=pipette-tips" },
  { label: "product family", path: "/products/liquid-handling/pipette-tips/filtered-pipette-tips" },
  {
    label: "product template",
    path: "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips"
  },
  {
    label: "RFQ",
    path: "/request-quote?requestType=quote&segment=Liquid%20Handling&category=Pipette%20Tips&family=Filtered%20Pipette%20Tips&product=Filtered%20200%20%C2%B5L%20Pipette%20Tips"
  },
  { label: "Trust Center", path: "/trust-center" }
];

function check(condition, message) {
  if (!condition) failures.push(message);
}

async function openRoute(page, path) {
  const url = new URL(path, baseUrl).toString();
  let lastError;

  for (let attempt = 1; attempt <= navigationAttempts; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.locator("main#main-content").waitFor({ state: "visible", timeout: 15_000 });
      await page.waitForTimeout(500);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < navigationAttempts) {
        await page.waitForTimeout(750 * attempt);
      }
    }
  }

  const reason = lastError instanceof Error ? `${lastError.name}: ${lastError.message}` : "unknown navigation error";
  throw new Error(`Navigation failed after ${navigationAttempts} attempts: ${url} (${reason})`, { cause: lastError });
}

async function auditWithAxe(page, label) {
  await page.addScriptTag({ content: axe.source });
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]
      }
    });

    return result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 4).map((node) => node.target.join(" "))
    }));
  });

  for (const violation of violations) {
    failures.push(
      `${label}: axe ${violation.id} (${violation.impact ?? "unknown"}) ${violation.help}; ${violation.targets.join(", ")}`
    );
  }
}

async function checkReflow(page, label, width, zoomLabel) {
  await page.setViewportSize({ width, height: 900 });
  const result = await page.evaluate(() => ({
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    focusedTarget: (() => {
      const target = [...document.querySelectorAll("main a[href], main button:not([disabled]), main input:not([disabled])")].find((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      });
      if (!(target instanceof HTMLElement)) return { clipped: false, label: "none" };
      document.documentElement.style.scrollBehavior = "auto";
      const initialRect = target.getBoundingClientRect();
      const targetTop = initialRect.top + scrollY - Math.max(0, (innerHeight - initialRect.height) / 2);
      window.scrollTo(0, Math.max(0, targetTop));
      target.focus();
      const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
      const rect = target.getBoundingClientRect();
      return {
        clipped: rect.top < headerBottom - 1 || rect.bottom > innerHeight + 1,
        label: `${target.tagName.toLowerCase()}#${target.id || "none"} top=${rect.top.toFixed(1)} bottom=${rect.bottom.toFixed(1)} header=${headerBottom.toFixed(1)}`
      };
    })()
  }));

  check(
    !result.horizontalOverflow,
    `${label}: ${zoomLabel} reflow has horizontal overflow (${result.scrollWidth}px > ${result.clientWidth}px)`
  );
  check(
    !result.focusedTarget.clipped,
    `${label}: ${zoomLabel} focused control is clipped by sticky or viewport content (${result.focusedTarget.label})`
  );
}

async function checkTextSpacing(page, label) {
  await page.addStyleTag({
    content: `
      * { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
      p { margin-bottom: 2em !important; }
    `
  });

  const result = await page.evaluate(() => {
    const visibleTextNodes = [...document.querySelectorAll("body *")].filter((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return (
        node.children.length === 0 &&
        !node.closest(".sr-only, [aria-hidden='true']") &&
        Boolean(node.textContent?.trim()) &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0
      );
    });

    const clipped = visibleTextNodes
      .filter((node) => {
        const style = getComputedStyle(node);
        const clipsX = ["hidden", "clip"].includes(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
        const clipsY = ["hidden", "clip"].includes(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
        return clipsX || clipsY;
      })
      .slice(0, 8)
      .map((node) => `${node.tagName.toLowerCase()}:${node.textContent?.trim().slice(0, 50)}`);

    return {
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      clipped
    };
  });

  check(!result.horizontalOverflow, `${label}: WCAG text-spacing overrides create horizontal overflow`);
  check(result.clipped.length === 0, `${label}: WCAG text-spacing overrides clip text (${result.clipped.join(", ")})`);
}

async function checkRfqStateAnnouncements() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const submissions = [];
  const productPath = "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips";
  await page.addInitScript((href) => {
    window.localStorage.setItem("bioaxis:sourcing-list", JSON.stringify([{
      id: "QA-RETRY-CONTEXT",
      title: "Filtered 200 µL Pipette Tips",
      href,
      segmentTitle: "Liquid Handling",
      categoryTitle: "Pipette Tips",
      familyTitle: "Filtered Pipette Tips",
      productTitle: "Filtered 200 µL Pipette Tips",
      quantity: "QA evaluation pack",
      equivalentNeeded: true,
      documentationNeeded: true,
      sourcePageUrl: "/products?q=filtered%20200%20%C2%B5L%20tips"
    }]));
  }, productPath);

  await page.route("**/api/turnstile/config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ enabled: true, siteKey: "qa-widget-key" })
  }));
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", (route) => route.fulfill({
    status: 200,
    contentType: "application/javascript",
    body: `(() => {
      const widgets = new Map();
      let issued = 0;
      function issue(options) { setTimeout(() => options.callback('qa-token-' + (++issued)), 10); }
      window.__qaTurnstileResets = 0;
      window.turnstile = {
        render(container, options) { widgets.set('qa-widget', options); issue(options); return 'qa-widget'; },
        remove(id) { widgets.delete(id); },
        reset(id) { window.__qaTurnstileResets++; if (widgets.has(id)) issue(widgets.get(id)); }
      };
    })();`
  }));

  await page.route("**/api/rfq", async (route) => {
    const requestPayload = route.request().postDataJSON();
    submissions.push(requestPayload);

    if (submissions.length === 1) {
      await route.abort("failed");
      return;
    }
    if (submissions.length === 2) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Your request was not stored. Your form is still intact; retry using this reference.", requestId: requestPayload.requestId })
      });
      return;
    }
    if (submissions.length === 3) {
      await route.fulfill({ status: 429, contentType: "text/plain", body: "Too Many Requests" });
      return;
    }
    if (submissions.length === 4) {
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: "This request reference was already used for different details.",
          requestId: requestPayload.requestId
        })
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        mode: "durable-queue",
        requestId: requestPayload.requestId,
        referenceId: requestPayload.requestId,
        message: "Request received and stored for BioAxis review."
      })
    });
  });

  const params = new URLSearchParams({
    requestType: "quote", segment: "liquid-handling", category: "pipette-tips",
    family: "filtered-pipette-tips", product: "filtered-200ul-pipette-tips",
    query: "filtered 200 µL tips", sourcePage: "/products?q=filtered%20200%20%C2%B5L%20tips",
    supplier: "QA supplier reference", catalogNumber: "QA-CATALOG-200", quantity: "2 cases",
    timeline: "Within 6 weeks", requiredDocuments: "CoA; SDS; lot statement"
  });
  await openRoute(page, `/request-quote?${params}`);
  const email = page.getByLabel("Email *", { exact: true });
  const productInput = page.locator("#sourcing-product-input");
  const submit = page.getByRole("button", { name: "Send sourcing request" });
  await page.getByRole("checkbox", { name: "Include saved sourcing list", exact: true }).check();
  await email.fill("a11y-regression@example.com");
  const originalInput = await productInput.inputValue();
  check(originalInput.includes("filtered 200 µL tips"), "RFQ retry test loses its incoming search query");
  for (const [id, expected] of [
    ["sourcing-supplier", "QA supplier reference"], ["sourcing-catalog", "QA-CATALOG-200"],
    ["sourcing-quantity", "2 cases"], ["sourcing-timeline", "Within 6 weeks"],
    ["sourcing-docs", "CoA; SDS; lot statement"]
  ]) {
    check((await page.locator(`#${id}`).inputValue()) === expected, `RFQ query handoff loses ${id}`);
  }
  await submit.waitFor({ state: "visible", timeout: 5_000 });

  for (const [failureIndex, failureType] of ["network failure", "queue failure", "edge rate limit", "reference conflict"].entries()) {
    await submit.click();
    await page.waitForFunction((count) => window.__qaTurnstileResets === count, failureIndex + 1, { timeout: 5_000 });
    const error = page.locator("form").getByRole("alert");
    await error.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    check(await error.isVisible().catch(() => false), `RFQ ${failureType} is not exposed as an alert`);
    check((await email.inputValue()) === "a11y-regression@example.com", `RFQ ${failureType} clears the customer email`);
    check((await productInput.inputValue()) === originalInput, `RFQ ${failureType} clears the product/search input`);
    if (failureType === "edge rate limit") {
      check((await error.innerText()).includes("Too many requests"), "non-JSON WAF 429 is misreported as a network failure");
    }
    await submit.waitFor({ state: "visible", timeout: 5_000 });
  }

  await page.getByRole("button", { name: "Use a new request reference", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "A new reference is ready." }).waitFor({ state: "visible", timeout: 5_000 });
  await submit.click();
  const reference = page.getByText(`Reference: ${submissions[4]?.requestId}`, { exact: true });
  await reference.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  check(await reference.isVisible().catch(() => false), "RFQ success does not expose the durable request reference");
  check(
    await reference.evaluate((node) => node.closest('[role="status"]')?.getAttribute("aria-live") === "polite").catch(() => false),
    "RFQ success reference is not inside a polite status region"
  );
  check(submissions.length === 5, `RFQ recovery produced ${submissions.length} submission attempts instead of five`);
  check(new Set(submissions.slice(0, 4).map((item) => item.requestId)).size === 1, "RFQ retry changes the request reference before explicit conflict recovery");
  check(submissions[0]?.requestId !== submissions[4]?.requestId, "explicit conflict recovery did not use a new request reference");
  check(new Set(submissions.map((item) => item.turnstileToken)).size === 5, "RFQ retry reuses a consumed Turnstile token");
  check(submissions[0]?.sourcingListItems?.length === 1, "RFQ retry test did not include its real sourcing-list object");
  check(submissions[0]?.productContext?.productName === "Filtered 200 µL Pipette Tips", "RFQ retry test lost its product context");
  check(submissions[0]?.productContext?.productUrl === productPath, "RFQ handoff overwrites the product URL with its search source");
  check(submissions[0]?.productContext?.sourcePageUrl === params.get("sourcePage"), "RFQ handoff loses the distinct search source");
  for (const item of submissions) {
    check(item.currentSupplier === params.get("supplier") && item.catalogNumber === params.get("catalogNumber"), "RFQ submission loses the incoming supplier or catalog reference");
    check(item.quantity === params.get("quantity") && item.timeline === params.get("timeline"), "RFQ submission loses incoming quantity or timing");
    check(item.documentationNeeds === params.get("requiredDocuments"), "RFQ submission loses incoming document requirements");
  }
  for (const item of submissions.slice(1)) {
    check(item.productList === submissions[0].productList, "RFQ recovery changed the submitted search input");
    check(JSON.stringify(item.sourcingListItems) === JSON.stringify(submissions[0].sourcingListItems), "RFQ recovery changed the sourcing-list context");
    check(JSON.stringify(item.productContext) === JSON.stringify(submissions[0].productContext), "RFQ recovery changed the product context");
  }
  await page.close();
}

async function checkSourcingListBeforeHydration() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  let releaseScripts;
  const scriptsReady = new Promise((resolve) => { releaseScripts = resolve; });
  try {
    const product = new URL("/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips", baseUrl);
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (!["GET", "HEAD"].includes(request.method()) || new URL(request.url()).origin !== product.origin) return route.abort();
      if (request.resourceType() === "script") await scriptsReady;
      return route.continue();
    });
    const response = await page.goto(product.href, { waitUntil: "commit", timeout: 12_000 });
    check(response?.status() === 200, "sourcing-list hydration test could not load the product page");
    await page.getByText("More sourcing actions", { exact: true }).click({ timeout: 7_000 });
    const add = page.getByRole("button", { name: "Add to sourcing list", exact: true });
    await add.waitFor({ timeout: 7_000 });
    check(await add.isDisabled(), "sourcing list promises an interaction before its scripts load");
    releaseScripts();
    await add.click({ timeout: 12_000 });
    await page.getByRole("dialog", { name: "Review items before sending." }).waitFor({ timeout: 7_000 });
  } finally {
    releaseScripts();
    await page.close();
  }
}

async function checkSourcingListDrawerFocus() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await openRoute(page, "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips");

  await page.locator("summary").filter({ hasText: "More sourcing actions" }).click();
  const addButton = page.getByRole("button", { name: "Add to sourcing list", exact: true });
  await addButton.click();
  const dialog = page.getByRole("dialog", { name: "Review items before sending." });
  await dialog.waitFor({ state: "visible", timeout: 5_000 });

  const closeButton = dialog.getByRole("button", { name: "Close sourcing list", exact: true });
  check(
    await closeButton.evaluate((element) => element === document.activeElement),
    "opening the sourcing list drawer does not focus its close control"
  );
  const modalBackground = await page.evaluate(() => {
    const main = document.querySelector("main#main-content");
    const backgroundButton = main?.querySelector('[aria-haspopup="dialog"]');
    if (backgroundButton instanceof HTMLElement) backgroundButton.focus();
    return {
      landmarksInert: [main, document.querySelector("header"), document.querySelector("footer")]
        .every((element) => Boolean(element?.closest("[inert]"))),
      focusInside: Boolean(document.querySelector("#sourcing-list-dialog")?.contains(document.activeElement))
    };
  });
  check(modalBackground.landmarksInert, "sourcing list drawer leaves page landmarks exposed while modal");
  check(modalBackground.focusInside, "a background action can take focus from the sourcing list drawer");
  check(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY === "hidden"), "mobile sourcing list drawer leaves background scrolling unlocked");

  await page.keyboard.press("Shift+Tab");
  check(
    await dialog.getByRole("button", { name: "Send list for review", exact: true }).evaluate((element) => element === document.activeElement),
    "Shift+Tab escapes the sourcing list drawer instead of wrapping to its last control"
  );
  await page.keyboard.press("Tab");
  check(
    await closeButton.evaluate((element) => element === document.activeElement),
    "Tab escapes the sourcing list drawer instead of wrapping to its first control"
  );

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => undefined);
  const addedButton = page.getByRole("button", { name: "Added to sourcing list", exact: true });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-pressed") === "true",
    null,
    { timeout: 5_000 }
  ).catch(() => undefined);
  check(
    await addedButton.evaluate((element) => element === document.activeElement),
    "closing the sourcing list drawer with Escape does not restore focus to its trigger"
  );
  check(await page.locator("main#main-content").evaluate((element) => !element.closest("[inert]")), "closing the sourcing list drawer leaves the page inert");
  check(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY !== "hidden"), "closing the mobile sourcing list drawer leaves background scrolling locked");

  await addedButton.click();
  await dialog.getByRole("button", { name: "Remove Filtered 200 µL Pipette Tips", exact: true }).click();
  await dialog.locator("article").waitFor({ state: "hidden", timeout: 5_000 });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Close sourcing list",
    null,
    { timeout: 5_000 }
  ).catch(() => undefined);
  check(await closeButton.evaluate((element) => element === document.activeElement), "removing the last sourcing item loses focus instead of focusing Close");
  check(await dialog.getByRole("button", { name: "Send list for review", exact: true }).isDisabled(), "empty sourcing list can still be sent for review");
  check((await dialog.getByRole("status").innerText()).includes("Your sourcing list is empty"), "empty sourcing list is not announced");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden", timeout: 5_000 });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-pressed") === "false",
    null,
    { timeout: 5_000 }
  ).catch(() => undefined);
  check(await addButton.evaluate((element) => element === document.activeElement), "closing an empty sourcing drawer does not restore focus to its original trigger");

  await addButton.click();
  await dialog.getByRole("link", { name: "View page", exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 5_000 });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-pressed") === "true",
    null,
    { timeout: 5_000 }
  ).catch(() => undefined);
  check(await addedButton.evaluate((element) => element === document.activeElement), "same-page View page navigation closes the sourcing drawer without restoring focus");

  await addedButton.click();
  await dialog.getByLabel("Quantity", { exact: true }).fill("QA evaluation pack");
  await dialog.getByRole("button", { name: "Send list for review", exact: true }).press("Enter");
  await page.waitForURL((url) => url.pathname === "/request-quote", { timeout: 15_000 });
  await page.waitForFunction(() => document.activeElement?.id === "request-quote-heading", null, { timeout: 5_000 });
  const headingBounds = await page.getByRole("heading", { name: "Request sourcing", exact: true }).boundingBox();
  check(Boolean(headingBounds && headingBounds.y >= 64 && headingBounds.y + headingBounds.height <= 844), "sourcing-list handoff focuses a heading outside the visible viewport");
  await page.keyboard.press("Tab");
  check(await page.locator("#sourcing-product-input").evaluate((input) => input === document.activeElement), "Tab after sourcing-list handoff returns to the header instead of entering the form");
  check((await dialog.count()) === 0, "sourcing drawer remains open after its RFQ handoff");
  check(await page.locator("main#main-content").evaluate((element) => !element.closest("[inert]")), "sourcing RFQ handoff leaves the page inert");
  const email = page.getByLabel("Email *", { exact: true });
  await email.waitFor({ state: "visible", timeout: 5_000 });
  const emailRect = await email.boundingBox();
  check(Boolean(emailRect && emailRect.y >= 64 && emailRect.y + emailRect.height <= 844), "sourcing-list RFQ handoff pushes Email below the mobile first viewport");
  check((await page.locator('[data-sourcing-list-summary="true"]').textContent()).includes("Filtered 200 µL Pipette Tips"), "sourcing-list handoff loses its product list");
  check((await page.locator("#sourcing-product-input").inputValue()) === "", "selected sourcing list should not require duplicate typing");
  const storedHandoff = await page.evaluate(() => JSON.parse(window.sessionStorage.getItem("bioaxis:sourcing-list-handoff") || "{}"));
  check(storedHandoff.id === new URL(page.url()).searchParams.get("listHandoff") && storedHandoff.items?.length === 1 && storedHandoff.items[0].quantity === "QA evaluation pack", "sourcing-list RFQ handoff loses the matching draft or drawer details");

  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("Sourcing list: 1 item included", { exact: true }).waitFor();
  check(await page.evaluate(() => document.activeElement?.id !== "request-quote-heading"), "refreshing a sourcing-list draft steals focus back to the heading");

  await page.close();
}

async function checkSourcingListDrawerScroll() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  try {
    await page.addInitScript(() => localStorage.setItem("bioaxis:sourcing-list", JSON.stringify(
      Array.from({ length: 8 }, (_, index) => ({ id: `qa-scroll-${index}`, title: `QA item ${index + 1}`, href: "/products/liquid-handling" }))
    )));
    await openRoute(page, "/products");
    await page.evaluate(() => window.scrollTo({ top: 250, behavior: "instant" }));
    const trigger = page.getByRole("button", { name: "Sourcing list (8)", exact: true });
    const initialY = await page.evaluate(() => window.scrollY);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Review items before sending." });
    const scrollArea = dialog.locator("[data-sourcing-list-scroll]");
    const area = await scrollArea.boundingBox();
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await page.mouse.wheel(0, 430);
    await page.waitForFunction(() => document.querySelector("[data-sourcing-list-scroll]")?.scrollTop > 0);
    await page.mouse.move(100, 400);
    await page.mouse.wheel(0, 650);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check(await page.evaluate(() => window.scrollY) === initialY, "scrolling the drawer or desktop backdrop moves the background page");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Sourcing list (8)");
    check(await page.evaluate(() => window.scrollY) === initialY, "closing the desktop drawer changes the background scroll position");
    await page.mouse.wheel(0, 350);
    await page.waitForFunction((position) => window.scrollY > position, initialY);
  } finally {
    await page.close();
  }
}

async function checkTurnstileFailClosed() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const screenshots = process.env.RFQ_VERIFICATION_SCREENSHOT_DIR;
  const submissions = [];
  let configRequests = 0;
  let scriptRequests = 0;
  await page.route("**/api/turnstile/config", async (route) => {
    configRequests += 1;
    const reply = configRequests === 1 ? { enabled: false } : configRequests === 2 ? { enabled: true } : { enabled: true, siteKey: "qa-widget-key" };
    await route.fulfill({ status: configRequests === 1 ? 503 : 200, json: reply });
  });
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", (route) => {
    scriptRequests += 1;
    if (scriptRequests === 1) return route.abort("failed");
    return route.fulfill({
      contentType: "application/javascript",
      body: `(() => {
        let attempts = 0;
        window.turnstile = {
          ready() { throw new Error('Synthetic async SDK rejects ready()'); },
          render(container, options) {
            if (++attempts === 1) throw new Error('Synthetic widget initialization failure');
            setTimeout(() => options.callback('qa-recovered-token'), 10);
            return 'qa-widget-recovery';
          },
          remove() {}, reset() {}
        };
      })();`
    });
  });
  await page.route("**/api/rfq", async (route) => {
    const payload = route.request().postDataJSON();
    submissions.push(payload);
    await route.fulfill({
      json: { ok: true, mode: "durable-queue", referenceId: payload.requestId }
    });
  });

  await openRoute(page, "/request-quote?requestType=quote");
  const email = page.getByLabel("Email *", { exact: true });
  const need = page.locator("#sourcing-product-input");
  const submit = page.getByRole("button", { name: "Complete verification to send", exact: true });
  const configAlert = page.getByRole("alert").filter({ hasText: "Verification could not load" });
  const retry = page.getByRole("button", { name: "Retry verification", exact: true });

  await email.fill("turnstile-fail-closed@example.com");
  await need.fill("QA verification recovery: PCR plates");
  await configAlert.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  check(await configAlert.isVisible().catch(() => false), "Turnstile configuration failure is not announced as an alert");
  check(!(await submit.isEnabled().catch(() => true)), "Turnstile configuration failure enables an unverified RFQ submit");
  check(
    (await email.inputValue()) === "turnstile-fail-closed@example.com",
    "Turnstile configuration failure clears the customer email"
  );
  await retry.waitFor({ state: "visible", timeout: 5_000 });
  const retryBounds = await retry.boundingBox();
  check(Boolean(retryBounds && retryBounds.height >= 44), "mobile verification retry target is under 44px");
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await retry.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshots, "390-verification-unavailable.png") });
  }
  const nextConfig = () => page.waitForResponse((response) => new URL(response.url()).pathname === "/api/turnstile/config", { timeout: 5_000 });
  let configResponse = nextConfig();
  await retry.press("Enter");
  await configResponse;
  await configAlert.waitFor({ state: "visible", timeout: 5_000 });
  check(!(await submit.isEnabled()), "malformed verification config enables an unverified RFQ submit");
  check(submissions.length === 0, "RFQ was sent before verification was restored");

  configResponse = nextConfig();
  await retry.press("Enter");
  await configResponse;
  await configAlert.waitFor({ state: "visible", timeout: 5_000 });
  check(!(await submit.isEnabled()), "a failed Turnstile script enables an unverified RFQ");
  await retry.press("Enter", { timeout: 5_000 });
  await page.getByRole("alert").filter({ hasText: "Verification could not start" }).waitFor({ state: "visible", timeout: 5_000 });
  check(!(await submit.isEnabled()), "a failed widget initialization enables an unverified RFQ");
  await retry.press("Enter", { timeout: 5_000 });
  const readySubmit = page.getByRole("button", { name: "Send sourcing request", exact: true });
  await readySubmit.waitFor({ state: "visible", timeout: 5_000 });
  const panel = page.getByRole("group", { name: "Verification", exact: true });
  check(await panel.evaluate((node) => node === document.activeElement), "keyboard retry loses focus instead of leaving it on the verification panel");
  check((await email.inputValue()) === "turnstile-fail-closed@example.com", "verification retry clears the email");
  check((await need.inputValue()) === "QA verification recovery: PCR plates", "verification retry clears the product details");
  await readySubmit.click();
  await page.getByRole("heading", { name: "Request received", exact: true }).waitFor({ state: "visible", timeout: 5_000 });
  check(configRequests === 3 && scriptRequests === 2, "verification retry must reload a failed script without refetching config or reloading a good script");
  check(submissions.length === 1 && submissions[0].turnstileToken === "qa-recovered-token", "recovered verification does not send exactly one verified RFQ");

  await page.close();
}

async function checkDeferredSourcingIntake() {
  const query = "filtered 200 uL tips";
  const equivalentParams = new URLSearchParams({ query: "AB-430641", supplier: "QA supplier + reference" });
  const cases = [
    { path: `/products?${new URLSearchParams({ q: query })}`, type: "quote", query, initial: query },
    { path: `/equivalent-finder?${equivalentParams}`, type: "equivalent", query: "AB-430641", initial: "QA supplier + reference AB-430641" },
    { path: "/ready-supply", type: "quote", query: null, initial: "" }
  ];

  for (const fixture of cases) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    let configRequests = 0;
    let submissions = 0;
    try {
      await page.route("**/api/turnstile/config", (route) => {
        configRequests += 1;
        return route.fulfill({ json: { enabled: false } });
      });
      await page.route("**/api/rfq", (route) => { submissions += 1; return route.abort(); });
      await openRoute(page, fixture.path);
      await page.waitForLoadState("networkidle");
      const disclosure = page.locator('[data-sourcing-intake-disclosure="true"]');
      const summary = disclosure.locator(":scope > summary");
      const form = disclosure.locator('[data-sourcing-intake="compact"]');
      check(await form.count() === 0 && configRequests === 0, `${fixture.path}: closed intake initializes a form or verification`);
      const fallback = new URL(await disclosure.locator('[data-sourcing-intake-fallback="true"]').getAttribute("href"), baseUrl);
      check(fallback.pathname === "/request-quote" && fallback.searchParams.get("requestType") === fixture.type && fallback.searchParams.get("query") === fixture.query,
        `${fixture.path}: native RFQ route loses request type or query`);
      if (fixture.type === "equivalent") {
        check(fallback.searchParams.get("supplier") === equivalentParams.get("supplier"), `${fixture.path}: native RFQ loses supplier context`);
      }

      await summary.press("Enter");
      await form.waitFor({ state: "visible", timeout: 5_000 });
      await page.waitForLoadState("networkidle");
      const email = form.locator("#sourcing-email");
      const need = form.locator("#sourcing-product-input");
      check(configRequests === 1, `${fixture.path}: verification must be initialized exactly once on opening`);
      check(await need.inputValue() === fixture.initial, `${fixture.path}: lazy intake loses the original prefill`);
      check(await summary.evaluate((element) => element === document.activeElement), `${fixture.path}: opening shifts keyboard focus`);
      await email.fill("qa-disclosure@example.test");
      await need.fill("QA disclosure draft");
      await summary.press("Enter");
      await form.waitFor({ state: "hidden", timeout: 5_000 });
      await summary.press("Enter");
      await form.waitFor({ state: "visible", timeout: 5_000 });
      check(await email.inputValue() === "qa-disclosure@example.test" && await need.inputValue() === "QA disclosure draft",
        `${fixture.path}: closing and reopening discards the draft`);
      check(configRequests === 1 && submissions === 0, `${fixture.path}: reopening sends a duplicate verification or RFQ request`);
    } finally {
      await page.close();
    }
  }
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.route("**/api/turnstile/config", (route) => route.fulfill({ json: { enabled: false } }));
    await openRoute(page, "/equivalent-finder?need=compatible-equivalent");
    await page.locator('[data-sourcing-intake-disclosure="true"] summary').press("Enter");
    const starter = await page.locator("#sourcing-product-input").inputValue();
    for (const text of ["Need compatible equivalent review", "Current product or catalog number", "Workflow or instrument constraints", "Documents or sample needed"]) {
      check(starter.includes(text), `deferred equivalent intake loses starter text: ${text}`);
    }
  } finally {
    await page.close();
  }
}

async function checkPrivacyContactHandoff() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await openRoute(page, "/privacy");
  const contactLink = page.getByRole("link", { name: "Open Contact form", exact: true });
  check(
    (await contactLink.getAttribute("href")) === "/contact#contact-form",
    "privacy contact path does not target the form anchor"
  );
  await contactLink.click();
  await page.waitForURL(/\/contact#contact-form$/, { timeout: 15_000 }).catch(() => undefined);
  await page.locator("#contact-form").waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);

  const handoff = await page.evaluate(() => {
    const form = document.querySelector("#contact-form");
    const context = form?.previousElementSibling;
    const formRect = form?.getBoundingClientRect();
    const contextRect = context?.getBoundingClientRect();
    return {
      hash: location.hash,
      formBeforeContext: Boolean(formRect && contextRect && formRect.top + scrollY < contextRect.top + scrollY),
      formFitsViewport: Boolean(formRect && formRect.width <= document.documentElement.clientWidth + 1),
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    };
  });

  check(handoff.hash === "#contact-form", "privacy contact path loses the form anchor after navigation");
  check(handoff.formBeforeContext, "390px Contact page places optional context before the form");
  check(handoff.formFitsViewport, "390px Contact form is wider than the viewport");
  check(!handoff.horizontalOverflow, "390px privacy-to-contact handoff has horizontal overflow");
  await page.close();
}

async function checkMobileSearchFunnel() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const query = "filtered 200 µL tips";
  await openRoute(page, "/products");

  const searchInput = page.getByLabel("Search BioAxis products", { exact: true });
  await searchInput.fill(query);
  check(new URL(page.url()).searchParams.get("q") === null, "mobile search writes a query URL before submission");
  check((await page.locator('[data-search-result-card="true"]').count()) === 0, "mobile search renders results inside the unsubmitted hero layout");
  await searchInput.press("Enter");
  await page.waitForURL((url) => url.pathname === "/products" && url.searchParams.get("q") === query, { timeout: 15_000 }).catch(() => undefined);

  const firstResult = page.locator('[data-search-result-card="true"]').first();
  const firstAction = firstResult.getByRole("link", { name: "View details", exact: true });
  await firstResult.waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
  await firstAction.waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);

  check((await searchInput.inputValue()) === query, "mobile search does not retain the submitted query");
  check((await firstResult.getAttribute("data-search-result-type")) === "product", "specific mobile search does not rank a product first");
  check((await firstResult.getAttribute("data-search-result-title")) === "Filtered 200 µL Pipette Tips", "specific mobile search does not rank the exact product title first");
  const firstViewport = await page.evaluate(() => {
    const result = document.querySelector('[data-search-result-card="true"]');
    const action = result?.querySelector("a");
    const resultRect = result?.getBoundingClientRect();
    const actionRect = action?.getBoundingClientRect();
    return {
      resultStartsInViewport: Boolean(resultRect && resultRect.top >= 0 && resultRect.top < innerHeight),
      actionFitsInViewport: Boolean(actionRect && actionRect.top >= 0 && actionRect.bottom <= innerHeight)
    };
  });
  check(firstViewport.resultStartsInViewport, "390px search does not place the first result in the initial viewport");
  check(firstViewport.actionFitsInViewport, "390px search does not expose a first-result action in the initial viewport");

  const directQuoteHref = new URL(await firstResult.getByRole("link", { name: "Send as quote request", exact: true }).getAttribute("href"), baseUrl);
  const directSearchSource = new URL(directQuoteHref.searchParams.get("sourcePage"), baseUrl);
  check(directSearchSource.pathname === "/products" && directSearchSource.searchParams.get("q") === query, "search-result RFQ link replaces its search source with the target product");
  await firstAction.click();
  await page.waitForURL((url) => url.pathname.endsWith("/filtered-200ul-pipette-tips"), { timeout: 15_000 });
  const itemActions = page.locator('[data-product-primary-actions="true"] a');
  await itemActions.first().waitFor({ state: "visible", timeout: 5_000 });
  await page.waitForFunction((expected) => [...document.querySelectorAll('[data-product-primary-actions="true"] a')].every((link) => new URL(link.href).searchParams.get("query") === expected), query, { timeout: 5_000 });
  for (const href of await itemActions.evaluateAll((links) => links.map((link) => link.href))) {
    check(new URL(href).searchParams.get("query") === query, "search-to-detail handoff loses the query from a quote/sample/equivalent action");
  }
  await itemActions.filter({ hasText: /^Request a quote$/i }).click();
  await page.waitForURL((url) => url.pathname === "/request-quote", { timeout: 15_000 });
  check((await page.locator("#sourcing-product-input").inputValue()).includes(query), "search-to-detail-to-RFQ handoff loses the original query");

  await openRoute(page, "/products");
  const mobileDiscovery = await page.evaluate(() => {
    const search = document.querySelector("#product-search");
    const firstCard = document.querySelector('[data-product-segment-card="compact"]');
    const firstTitle = firstCard?.querySelector("h2");
    const searchRect = search?.getBoundingClientRect();
    const titleRect = firstTitle?.getBoundingClientRect();
    return {
      searchVisible: Boolean(searchRect && searchRect.top >= 0 && searchRect.bottom <= innerHeight),
      firstSegmentTitleVisible: Boolean(titleRect && titleRect.top >= 0 && titleRect.top < innerHeight),
      quickSearchesCollapsed: document.querySelector("details > summary")?.textContent?.includes("Quick searches") ?? false
    };
  });
  check(mobileDiscovery.searchVisible, "390px Products page does not show the search field within the first viewport");
  check(mobileDiscovery.firstSegmentTitleVisible, "390px Products page does not show the first segment title within the first viewport");
  check(mobileDiscovery.quickSearchesCollapsed, "mobile quick searches are not collapsed behind a disclosure");

  await openRoute(page, "/products?q=cell");
  const cellSearch = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-search-result-card="true"]')].filter((card) => {
      const style = getComputedStyle(card);
      return !card.closest("details:not([open])") && card.getClientRects().length > 0 && style.visibility !== "hidden" && style.display !== "none";
    });
    const counts = document.body.innerText.match(/(\d+) matching paths? · (\d+) indexed paths/);
    return {
      count: cards.length,
      first: cards[0]?.getAttribute("data-search-result-title"),
      titles: cards.map((card) => card.getAttribute("data-search-result-title")),
      counts: counts ? [Number(counts[1]), Number(counts[2])] : null,
      relatedCollapsed: [...document.querySelectorAll("details > summary")].some((summary) => summary.textContent?.includes("Explore related matches") && !summary.parentElement?.hasAttribute("open"))
    };
  });
  check(cellSearch.count === 6, `390px cell search shows ${cellSearch.count} top matches instead of six`);
  check(cellSearch.first === "Cell Culture", `390px cell search ranks ${cellSearch.first ?? "no result"} first`);
  check(!cellSearch.titles.some((title) => title?.includes("Liquid Handling")), "390px cell search ranks Liquid Handling among the first six results");
  check(Boolean(cellSearch.counts && cellSearch.counts[0] >= 6 && cellSearch.counts[1] > cellSearch.counts[0]), "cell search does not disclose truthful match and index counts");
  check(cellSearch.relatedCollapsed, "cell search expands related matches by default");

  const relatedDetails = page.locator("details").filter({ hasText: "Explore related matches" });
  await relatedDetails.locator("summary").click();
  check((await page.locator('[data-search-result-card="true"]:visible').count()) === 18, "opening related matches does not reveal the first 12 related paths");
  const moreResultsButton = page.getByRole("button", { name: /Show next 12/ });
  await moreResultsButton.click();
  check((await page.locator('[data-search-result-card="true"]:visible').count()) === 30, "cell search did not load exactly the next 12 related matches");

  await openRoute(page, "/products?q=430641");
  check((await page.getByRole("link", { name: "Send this reference", exact: true }).count()) === 1, "unknown catalog reference does not offer one clear send-reference action");
  check((await page.locator('[data-search-result-card="true"]').count()) === 0, "unknown catalog reference produced a fabricated search result");

  await openRoute(page, "/");
  const hero = page.locator("main > section").first();
  check((await hero.locator("form, input, textarea").count()) === 0, "homepage still expands a procurement form");
  const requestSourcing = hero.getByRole("link", { name: "Request a quote", exact: true });
  check((await hero.locator("a").count()) === 2, "homepage hero must expose exactly two actions");
  await requestSourcing.focus();
  await requestSourcing.press("Enter");
  await page.waitForURL((url) => url.pathname === "/request-quote");
  const intakeOrder = await page.locator("form textarea, form input[type='email']").evaluateAll((fields) => fields.map((field) => field.id));
  check(intakeOrder[0] === "sourcing-product-input" && intakeOrder[1] === "sourcing-email", "RFQ must collect the need before email");
  await openRoute(page, "/");

  const menuButton = page.getByRole("button", { name: /^(Menu|Close menu)$/ });
  await menuButton.click();
  check((await menuButton.getAttribute("aria-expanded")) === "true", "mobile menu does not expose its open state");

  const productsButton = page.getByRole("button", { name: /Products/i });
  await productsButton.click();
  const searchAllProducts = page.getByRole("link", { name: "Search all products", exact: true });
  await searchAllProducts.click();
  await page.waitForURL((url) => url.pathname === "/products", { timeout: 15_000 }).catch(() => undefined);
  await page.getByLabel("Search BioAxis products", { exact: true }).waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);

  check(new URL(page.url()).pathname === "/products", "mobile Products menu does not reach search within two choices");
  check((await menuButton.getAttribute("aria-expanded")) === "false", "mobile menu remains expanded after search navigation");
  check((await page.locator("#mobile-primary-navigation").count()) === 0, "mobile navigation remains rendered after route change");
  await page.close();
}

async function checkFamilyDecisionPages() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const query = "filtered 200 µL tips";
  const cases = [
    ["/products/liquid-handling/pipette-tips/filtered-pipette-tips", "filtered-200ul-pipette-tips"],
    ["/products/sample-prep-filtration/syringe-filters/pes-syringe-filters", "pes-022um-syringe-filters"],
    ["/products/cell-culture/media-and-supplements/serum-free-media", "serum-free-cell-culture-media"],
    ["/products/lab-plasticware/tubes/microcentrifuge-tubes", null]
  ];
  const screenshotDir = process.env.FAMILY_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  for (const [caseIndex, [route, specificSlug]] of cases.entries()) {
    const queryParam = caseIndex % 2 === 0 ? "q" : "query";
    const familyPath = `${route}?${queryParam}=${encodeURIComponent(query)}`;
    await openRoute(page, familyPath);
    const familyName = (await page.locator("main h1").innerText()).trim();
    const breadcrumbNames = await page.locator('nav[aria-label="Breadcrumb"] ol li').evaluateAll((items) =>
      items.map((item) => item.firstElementChild?.textContent?.trim() ?? "")
    );
    const decision = page.locator('[data-family-decision-summary="true"]');
    const actions = decision.locator('[data-sourcing-primary-actions="true"] a');
    check((await actions.count()) === 3, `${route}: family sourcing actions must remain reachable`);
    check(!(await actions.first().isVisible()), `${route}: sourcing actions must start collapsed while choosing a configuration`);
    const chooseConfiguration = decision.getByRole("link", { name: "View configurations", exact: true });
    check(await chooseConfiguration.isVisible(), `${route}: family must offer a direct configuration choice`);
    const layout = await page.evaluate(() => {
      const configurations = document.querySelector('[data-family-configurations="true"]');
      const overview = [...document.querySelectorAll("details > summary")].find((summary) => summary.textContent.includes("Family overview"));
      const checklist = [...document.querySelectorAll("details > summary")].find((summary) => summary.textContent.includes("Buyer checklist"));
      return {
        configurationsFirst: Boolean(configurations && overview && configurations.compareDocumentPosition(overview) & Node.DOCUMENT_POSITION_FOLLOWING),
        overviewCollapsed: Boolean(overview && !overview.parentElement.open),
        checklistCollapsed: Boolean(checklist && !checklist.parentElement.open),
        configurationHeadingVisible: (() => {
          const rect = configurations?.querySelector("h2")?.getBoundingClientRect();
          return Boolean(rect && rect.top >= 0 && rect.bottom <= innerHeight);
        })(),
        overflow: document.documentElement.scrollWidth > innerWidth + 1
      };
    });
    check(layout.configurationsFirst, `${route}: configuration choices follow generic overview copy`);
    check(layout.overviewCollapsed && layout.checklistCollapsed, `${route}: family overview or buyer checklist is expanded by default`);
    check(layout.configurationHeadingVisible, `${route}: configuration choices do not enter the mobile first viewport`);
    check(!layout.overflow, `${route}: family page overflows the mobile viewport`);

    for (const action of [chooseConfiguration]) {
      const box = await action.boundingBox();
      check(Boolean(box && box.y >= 64 && box.y + box.height <= 844 && box.height >= 44), `${route}: family primary action is outside the first viewport or too small`);
      check(await action.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return top === element || element.contains(top);
      }), `${route}: family primary action is covered by another element`);
    }

    const configurations = page.locator('[data-family-configurations="true"]');
    const general = configurations.locator('[data-general-family-templates="true"]');
    check((await general.count()) === 1 && (await general.getAttribute("open")) === null, `${route}: general templates are not collapsed by default`);
    check(!(await general.locator("article").first().isVisible()), `${route}: general template card is exposed before expansion`);
    const specificCards = configurations.locator('[data-family-template-kind="specific"]');
    check((await specificCards.count()) === (specificSlug ? 1 : 0), `${route}: configured and general templates are not separated correctly`);
    if (specificSlug) {
      const href = new URL(await specificCards.first().getByRole("link", { name: "Review configuration", exact: true }).getAttribute("href"), baseUrl);
      check(href.pathname === `${route}/${specificSlug}`, `${route}: a general template outranks the specific configuration`);
      check((await specificCards.first().locator("ul li").count()) === 3, `${route}: configuration sourcing fields are not a compact semantic list`);
    }
    if (screenshotDir) await page.screenshot({ path: join(screenshotDir, `${route.split("/").at(-1)}-mobile.png`) });

    const generalSummary = general.locator("summary");
    await generalSummary.focus();
    await generalSummary.press("Enter");
    check(await general.locator("article").first().isVisible(), `${route}: keyboard cannot reveal the preserved general template`);
    const generalHref = new URL(await general.getByRole("link", { name: "Review configuration", exact: true }).first().getAttribute("href"), baseUrl);
    check(generalHref.pathname === `${route}/${route.split("/").at(-1)}-general`, `${route}: general template route changed`);
    check(generalHref.searchParams.get("q") === query, `${route}: general template link loses the search query`);
    await generalSummary.press("Enter");

    await decision.getByText("Request sourcing support", { exact: true }).click();
    const moreActions = decision.locator("details").filter({ has: page.getByText("More sourcing actions", { exact: true }) }).last();
    const documentation = moreActions.getByRole("link", { name: "Ask for documents", exact: true });
    check(!(await documentation.isVisible()), `${route}: documentation is a fourth default primary action`);
    await moreActions.locator("summary").click();
    check(await documentation.isVisible(), `${route}: documentation request is no longer reachable`);
    check(new URL(await documentation.getAttribute("href"), baseUrl).searchParams.get("requestType") === "documentation", `${route}: documentation request type changed`);

    for (const [label, requestType] of [["Request quote", "quote"], ["Request sample", "sample"], ["Review equivalent", "equivalent"]]) {
      await openRoute(page, familyPath);
      await page.locator('[data-family-decision-summary="true"]').getByText("Request sourcing support", { exact: true }).click();
      await page.locator('[data-family-decision-summary="true"] [data-sourcing-primary-actions="true"]').getByRole("link", { name: label, exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/request-quote", { timeout: 15_000 });
      const handoff = new URL(page.url());
      const source = new URL(handoff.searchParams.get("sourcePage"), baseUrl);
      check(handoff.searchParams.get("requestType") === requestType && handoff.searchParams.get("query") === query, `${route}: ${requestType} handoff loses request type or query`);
      check(source.pathname === route && source.searchParams.get("q") === query, `${route}: ${requestType} handoff loses the immediate source page`);
      const context = page.locator('[data-product-context-summary="true"]');
      await context.waitFor({ state: "visible", timeout: 15_000 });
      const values = await context.locator("dl > div").evaluateAll((rows) => Object.fromEntries(rows.map((row) => [
        row.querySelector("dt")?.textContent?.replace(/:$/, "").trim().toLowerCase(), row.querySelector("dd")?.textContent?.trim()
      ])));
      for (const [field, expected] of [["segment", breadcrumbNames[2]], ["category", breadcrumbNames[3]], ["family", familyName]]) {
        check(Boolean(expected) && values[field] === expected, `${route}: ${requestType} handoff loses exact ${field} context`);
      }
      check((await page.locator("#sourcing-product-input").inputValue()).includes(query), `${route}: ${requestType} RFQ loses the search prefill`);
      check((await page.locator('form input[required], form textarea[required]').count()) === 1, `${route}: family handoff adds required RFQ fields`);
    }

    await openRoute(page, familyPath);
    if (!specificSlug) await general.locator("summary").click();
    const itemLink = configurations.locator(`[data-family-template-kind="${specificSlug ? "specific" : "general"}"]`).first().getByRole("link", { name: "Review configuration", exact: true });
    await itemLink.click();
    const expectedItemPath = `${route}/${specificSlug ?? `${route.split("/").at(-1)}-general`}`;
    await page.waitForURL((url) => url.pathname === expectedItemPath, { timeout: 15_000 });
    check(new URL(page.url()).searchParams.get("q") === query, `${route}: family-to-item navigation loses the query`);
    const productName = (await page.locator("main h1").innerText()).trim();
    await page.locator('[data-product-primary-actions="true"]').getByRole("link", { name: "Request a quote", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/request-quote", { timeout: 15_000 });
    const itemContext = page.locator('[data-product-context-summary="true"]');
    await itemContext.waitFor({ state: "visible", timeout: 15_000 });
    check((await itemContext.innerText()).includes(productName), `${route}: family-to-item-to-RFQ loses the product name`);
    check(new URL(page.url()).searchParams.get("query") === query, `${route}: family-to-item-to-RFQ loses the query`);
  }

  if (screenshotDir) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openRoute(page, cases[0][0]);
    await page.screenshot({ path: join(screenshotDir, "filtered-pipette-tips-desktop.png") });
  }
  await page.close();
}

async function checkProductDecisionPages() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const routes = [
    "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips",
    "/products/sample-prep-filtration/syringe-filters/pes-syringe-filters/pes-022um-syringe-filters",
    "/products/cell-culture/media-and-supplements/serum-free-media/serum-free-cell-culture-media",
    "/products/lab-plasticware/tubes/microcentrifuge-tubes/microcentrifuge-tubes-general",
    "/products/liquid-handling/pipette-tips/universal-pipette-tips/sterile-filtered-universal-pipette-tips",
    "/products/cell-culture/cell-culture-media-buffers/classical-media/dmem-high-glucose"
  ];

  for (const route of routes) {
    await openRoute(page, route);
    const productName = (await page.locator("main h1").first().innerText()).trim();
    const breadcrumbNames = await page.locator('nav[aria-label="Breadcrumb"] ol li').evaluateAll((items) =>
      items.map((item) => item.firstElementChild?.textContent?.trim() ?? "")
    );
    const decision = await page.evaluate(() => {
      const summary = document.querySelector('[data-product-decision-summary="true"]');
      const groups = [...(summary?.querySelectorAll("[data-product-specification-group]") ?? [])].filter((group) => group.getClientRects().length).map((group) => ({
        name: group.getAttribute("data-product-specification-group"),
        values: [group.innerText.trim()]
      }));
      const actions = [...(document.querySelector('[data-product-primary-actions="true"]')?.querySelectorAll("a") ?? [])].map((link) => {
        const rect = link.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const topElement = document.elementFromPoint(x, y);
        return {
          text: link.innerText.trim(),
          href: link.href,
          top: rect.top,
          bottom: rect.bottom,
          covered: !topElement || (topElement !== link && !link.contains(topElement))
        };
      });

      return { groups, actions };
    });
    const specificationValues = decision.groups.flatMap((group) => group.values);
    const uniqueSpecifications = new Set(specificationValues.map((value) => value.toLocaleLowerCase()));
    check(decision.groups.length > 0, `${route}: product decision summary is missing`);
    check(specificationValues.length >= 3 && specificationValues.length <= 5, `${route}: shows ${specificationValues.length} key spec fields instead of 3–5`);
    check(uniqueSpecifications.size === specificationValues.length, `${route}: repeats a specification in its decision summary`);
    check(
      decision.groups.every((group) => group.name !== "target" || !decision.groups.some((other) => other.name === "options" && other.values.some((value) => group.values.includes(value)))),
      `${route}: known target specification is duplicated among options to confirm`
    );
    check(decision.actions.length === 3, `${route}: product decision area does not have exactly three primary actions`);

    const routeParts = route.split("/").filter(Boolean);
    for (const action of decision.actions) {
      const href = new URL(action.href);
      const productContextMatches =
        href.searchParams.get("segment") === routeParts[1] &&
        href.searchParams.get("category") === routeParts[2] &&
        href.searchParams.get("family") === routeParts[3] &&
        href.searchParams.get("product") === routeParts[4] &&
        Boolean(href.searchParams.get("sourcePage"));
      check(productContextMatches, `${route}: ${action.text} link loses product context`);
      check(action.top >= 0 && action.bottom <= 844, `${route}: ${action.text} is outside the 390×844 first viewport`);
      check(!action.covered, `${route}: ${action.text} is covered by another element`);
    }

    for (const [label, requestType] of [["Request a quote", "quote"], ["Request sample", "sample"], ["Review equivalent", "equivalent"]]) {
      const action = decision.actions.find((entry) => entry.text.toLocaleLowerCase() === label.toLocaleLowerCase());
      check(Boolean(action && new URL(action.href).searchParams.get("requestType") === requestType), `${route}: ${label} has the wrong request type`);
    }

    for (const [actionIndex, [label, requestType]] of [["Request a quote", "quote"], ["Request sample", "sample"], ["Review equivalent", "equivalent"]].entries()) {
      if (actionIndex > 0) await openRoute(page, route);
      const actionLink = page.locator('[data-product-primary-actions="true"] a').filter({ hasText: new RegExp(`^${label}$`, "i") });
      await actionLink.click();
      await page.waitForURL((url) => url.pathname === "/request-quote", { timeout: 15_000 });
      const context = page.locator('[data-product-context-summary="true"]');
      await context.waitFor({ state: "visible", timeout: 15_000 });
      const contextValues = await context.locator("dl > div").evaluateAll((rows) => Object.fromEntries(rows.map((row) => [
        row.querySelector("dt")?.textContent?.replace(/:$/, "").trim().toLocaleLowerCase(),
        row.querySelector("dd")?.textContent?.trim().toLocaleLowerCase()
      ])));
      for (const [field, expected] of [
        ["product", productName], ["segment", breadcrumbNames[2]], ["category", breadcrumbNames[3]], ["family", breadcrumbNames[4]]
      ]) {
        check(Boolean(expected) && contextValues[field] === expected.toLocaleLowerCase(), `${route}: ${requestType} handoff loses the exact ${field} name`);
      }
      check(new URL(page.url()).searchParams.get("requestType") === requestType, `${route}: ${label} navigates to the wrong RFQ request type`);
      const selectedTypes = page.locator('[aria-label="Request type options"] button[aria-pressed="true"]');
      check((await selectedTypes.count()) === 1, `${route}: ${requestType} handoff does not select exactly one request type`);
      const selectedLabel = (await selectedTypes.getAttribute("aria-label"))?.toLocaleLowerCase() ?? "";
      check(selectedLabel.startsWith(`${requestType}. selected.`), `${route}: ${requestType} handoff defaults to a different optional request type`);
      const emailRect = await page.getByLabel("Email *", { exact: true }).boundingBox();
      check(Boolean(emailRect && emailRect.y >= 64 && emailRect.y + emailRect.height <= 844), `${route}: ${requestType} handoff pushes Email out of the mobile first viewport`);
    }
  }

  await page.close();
}

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await openRoute(page, "/request-quote?requestType=quote");

  await page.keyboard.press("Tab");
  const firstFocus = await page.evaluate(() => ({
    text: document.activeElement?.textContent?.trim(),
    href: document.activeElement?.getAttribute("href")
  }));
  check(firstFocus.text === "Skip to main content" && firstFocus.href === "#main-content", "skip link is not the first keyboard target");
  await page.keyboard.press("Enter");
  check((await page.evaluate(() => document.activeElement?.id)) === "main-content", "skip link did not move focus to main content");

  const semantics = await page.evaluate(() => ({
    mainCount: document.querySelectorAll("main#main-content").length,
    navLabels: [...document.querySelectorAll("nav")].map((node) => node.getAttribute("aria-label")).filter(Boolean),
    emailLabel: document.querySelector('label[for="sourcing-email"]')?.textContent?.trim(),
    statusLiveRegion: Boolean(document.querySelector('[role="alert"], [role="status"], [aria-live="polite"]')),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
  }));
  check(semantics.mainCount === 1, "page must expose exactly one main landmark");
  check(semantics.navLabels.length > 0, "navigation landmarks need accessible labels");
  check(Boolean(semantics.emailLabel), "RFQ email input is missing its visible label");
  check(semantics.statusLiveRegion, "RFQ status is not exposed through an alert or live region");
  check(!semantics.horizontalOverflow, "390px RFQ page has horizontal overflow");

  const undersized = await page.evaluate(() =>
    [...document.querySelectorAll("button, summary, input, select, textarea, a.inline-flex, a.flex")]
      .filter((node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0 && rect.height < 43.5;
      })
      .slice(0, 12)
      .map((node) => `${node.tagName.toLowerCase()}:${node.textContent?.trim().slice(0, 40) || node.getAttribute("aria-label") || node.getAttribute("name")}=${node.getBoundingClientRect().height.toFixed(1)}px`)
  );
  check(undersized.length === 0, `mobile targets below 44px: ${undersized.join(", ")}`);

  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload({ waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.locator("main#main-content").waitFor({ state: "visible", timeout: 15_000 });
  const narrowLayout = await page.evaluate(() => ({
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    characterWrap: [...document.querySelectorAll('[data-product-context-summary="true"] dd')].some((node) => {
      const text = node.textContent?.trim() ?? "";
      const rect = node.getBoundingClientRect();
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight);
      return text.length > 12 && rect.height / lineHeight > text.length / 3;
    }),
    sourcePathVisible: document.body.innerText.includes("/products/liquid-handling/")
  }));
  check(!narrowLayout.horizontalOverflow, "320px RFQ page has horizontal overflow");
  check(!narrowLayout.characterWrap, "320px context value wraps approximately one character per line");
  check(!narrowLayout.sourcePathVisible, "320px RFQ exposes a long source path");
  await page.close();

  const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await openRoute(desktop, "/products");
  const primaryNavigation = desktop.getByRole("navigation", { name: "Primary navigation" });
  const productsTrigger = primaryNavigation.getByRole("link", { name: "Products", exact: true });
  await productsTrigger.focus();
  const desktopSearchLink = primaryNavigation.getByRole("link", { name: "Search all products" });
  await desktopSearchLink.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  check(await desktopSearchLink.isVisible(), "desktop Products menu does not open from keyboard focus");
  const segmentPaths = [
    "liquid-handling", "lab-plasticware", "cell-culture", "molecular-biology-pcr",
    "sample-prep-filtration", "storage-cryopreservation", "automation-consumables", "assays-detection",
    "proteins-antibodies-immunology", "buffers-chemicals-reagents", "small-lab-equipment", "early-bioprocess-single-use"
  ].map((slug) => `/products/${slug}`);
  const dropdownPaths = await desktop.locator("#products-segment-dropdown a").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  check(JSON.stringify(dropdownPaths) === JSON.stringify(["/products", ...segmentPaths]), "Products dropdown does not contain exactly its search entry and 12 top-level segments");
  for (const expectedPath of ["/products", ...segmentPaths]) {
    await desktop.keyboard.press("Tab");
    const focusedPath = await desktop.evaluate(() => document.activeElement?.getAttribute("href"));
    check(focusedPath === expectedPath, `Products keyboard traversal expected ${expectedPath}, focused ${focusedPath ?? "no link"}`);
  }
  await desktop.keyboard.press("Escape");
  await desktop.waitForFunction((trigger) => document.activeElement === trigger, await productsTrigger.elementHandle(), { timeout: 5_000 });
  check(!(await desktopSearchLink.isVisible().catch(() => false)), "Escape does not close the Products menu");
  check(await productsTrigger.evaluate((element) => element === document.activeElement), "Escape does not return focus to the Products trigger");
  await desktop.close();

  if (["localhost", "127.0.0.1"].includes(new URL(baseUrl).hostname)) {
    await checkTurnstileFailClosed();
    await checkRfqStateAnnouncements();
  }

  await checkSourcingListBeforeHydration();
  await checkSourcingListDrawerFocus();
  await checkSourcingListDrawerScroll();
  await checkPrivacyContactHandoff();
  await checkMobileSearchFunnel();
  await checkDeferredSourcingIntake();
  const noScriptSearch = await browser.newPage({ javascriptEnabled: false, viewport: { width: 390, height: 844 } });
  try {
    await openRoute(noScriptSearch, "/products");
    const input = noScriptSearch.locator("#product-search");
    await input.fill("cell");
    await input.press("Enter");
    await noScriptSearch.waitForURL((url) => url.pathname === "/products" && url.searchParams.get("q") === "cell");
    const first = noScriptSearch.locator('[data-search-result-card="true"]').first();
    check(await first.getAttribute("data-search-result-title") === "Cell Culture", "native search must render the first ranked result without JavaScript");
    await input.fill("430641");
    await noScriptSearch.getByRole("button", { name: "Search", exact: true }).click();
    await noScriptSearch.waitForURL((url) => url.searchParams.get("q") === "430641");
    const handoff = await noScriptSearch.getByRole("link", { name: "Send this reference", exact: true }).getAttribute("href");
    check(new URL(handoff, baseUrl).searchParams.get("query") === "430641", "native search must keep the unresolved reference in its RFQ link");
    await openRoute(noScriptSearch, "/equivalent-finder?query=AB-430641");
    const disclosure = noScriptSearch.locator('[data-sourcing-intake-disclosure="true"]');
    await disclosure.locator("summary").press("Enter");
    await disclosure.getByRole("link", { name: "Open request form", exact: true }).click();
    await noScriptSearch.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "equivalent");
    check((await noScriptSearch.locator("#sourcing-product-input").inputValue()).includes("AB-430641"), "native sourcing fallback must carry the original equivalent reference");

    for (const [query, name, requirement] of [
      ["segment=liquid-handling&category=pipette-tips&volume=200+%C2%B5L&barrier=Filtered", "Filtered 200 µL Pipette Tips", "Requested volume: 200 µL"],
      ["q=DMEM", "DMEM High Glucose", "Product or reference: DMEM"]
    ]) {
      await openRoute(noScriptSearch, `/products?view=configurations&${query}`);
      const row = noScriptSearch.locator("[data-sourcing-target]").filter({ has: noScriptSearch.getByRole("heading", { name, exact: true }) });
      const equivalent = row.getByRole("link", { name: "Review equivalent", exact: true });
      const entry = new URL(await equivalent.getAttribute("href"), baseUrl);
      const brief = entry.searchParams.get("productList");
      check(brief?.split("\n").includes(requirement), `${name}: rendered equivalent link must carry the filter brief without JavaScript`);
      await equivalent.click();
      await noScriptSearch.waitForURL((url) => url.pathname === "/equivalent-finder");
      await disclosure.locator("summary").press("Enter");
      await disclosure.getByRole("link", { name: "Open request form", exact: true }).click();
      await noScriptSearch.waitForURL((url) => url.pathname === "/request-quote" && url.searchParams.get("requestType") === "equivalent");
      check(await noScriptSearch.locator("#sourcing-product-input").inputValue() === brief, `${name}: request form must preserve the exact brief without JavaScript`);
      check(await noScriptSearch.locator("[data-product-context-summary]").getByText(name, { exact: true }).first().isVisible(), `${name}: request form must keep the selected target`);
      check(new URL(noScriptSearch.url()).searchParams.get("sourcePage") === entry.searchParams.get("sourcePage"), `${name}: request form must keep the product source`);
    }
    await openRoute(noScriptSearch, "/products?view=configurations");
    await noScriptSearch.getByText("Filter sourcing targets", { exact: true }).press("Enter");
    const filterForm = noScriptSearch.getByRole("form", { name: "Filter sourcing targets" });
    await filterForm.getByLabel("Volume target", { exact: true }).fill("300 µL");
    await filterForm.getByRole("button", { name: "Apply filters", exact: true }).click();
    await noScriptSearch.waitForURL((url) => url.searchParams.get("volume") === "300 µL");
    check(await noScriptSearch.getByRole("heading", { name: "No exact target matches these filters." }).isVisible(), "custom volume must give a truthful no-match state without JavaScript");
    await noScriptSearch.getByRole("link", { name: "Send this requirement", exact: true }).click();
    await noScriptSearch.waitForURL((url) => url.pathname === "/request-quote");
    check((await noScriptSearch.locator("#sourcing-product-input").inputValue()).includes("Requested volume: 300 µL"), "native RFQ must preserve the typed volume");

    await openRoute(noScriptSearch, "/products?view=configurations&volume=0.2+mL&barrier=Filtered");
    const equivalentVolume = noScriptSearch.locator("[data-sourcing-target]");
    check(await equivalentVolume.getByRole("heading", { name: "Filtered 200 µL Pipette Tips", exact: true }).isVisible(), "equivalent volume units must select the same target without JavaScript");
    await equivalentVolume.getByRole("link", { name: "Request a quote", exact: true }).press("Enter");
    await noScriptSearch.waitForURL((url) => url.pathname === "/request-quote");
    check((await noScriptSearch.locator("#sourcing-product-input").inputValue()).includes("Requested volume: 0.2 mL"), "unit matching must not overwrite the buyer's original RFQ wording");

    const keptFilters = new URLSearchParams({ view: "configurations", q: "sterile 1000", segment: "liquid-handling", sterility: "Sterile" });
    const urlBeforeRemoval = `/products?${keptFilters}&volume=0.99+mL`;
    await openRoute(noScriptSearch, urlBeforeRemoval);
    const noMatch = noScriptSearch.getByRole("heading", { name: "No exact target matches these filters.", exact: true });
    const removeVolume = noScriptSearch.getByRole("list", { name: "Applied filters" }).getByRole("link", { name: "Remove Volume: 0.99 mL", exact: true });
    check(await noMatch.isVisible(), "the conflicting volume must start with no matches");
    const removeBounds = await removeVolume.boundingBox();
    check(Boolean(removeBounds && removeBounds.height >= 44), "the remove filter link must have a 44px touch target");
    await removeVolume.press("Enter");
    await noScriptSearch.waitForURL((url) => url.pathname === "/products" && !url.searchParams.has("volume"));
    check([...keptFilters].every(([key, value]) => new URL(noScriptSearch.url()).searchParams.get(key) === value), "keyboard removal must retain search, product line and sterility");
    check(await noScriptSearch.locator("[data-sourcing-target] h2").allTextContents().then((titles) => titles.join() === "Sterile 1000 µL Pipette Tips"), "removing just the volume must recover the correct target");
    await noScriptSearch.goBack({ waitUntil: "domcontentloaded" });
    await removeVolume.waitFor({ state: "visible" });
    check(await noMatch.isVisible(), "browser Back must restore the removed filter and original results");

    await openRoute(noScriptSearch, "/products?view=configurations&segment=liquid-handling&category=pipette-tips&includeUnconfirmed=1");
    await noScriptSearch.getByText("Filter sourcing targets", { exact: true }).press("Enter");
    await filterForm.locator('select[name="segment"]').selectOption("cell-culture");
    await filterForm.getByRole("button", { name: "Apply filters", exact: true }).press("Enter");
    await noScriptSearch.waitForURL((url) => url.searchParams.get("segment") === "cell-culture" && !url.searchParams.get("category"));
    check(new URL(noScriptSearch.url()).searchParams.get("includeUnconfirmed") === "1", "changing a native product line must keep independent filters");
    check(await noScriptSearch.getByRole("heading", { name: "DMEM High Glucose", exact: true }).isVisible(), "the stale category must not hide the new line's configurations");
    await openRoute(noScriptSearch, "/products?view=configurations&segment=cell-culture&category=pipette-tips&includeUnconfirmed=1");
    check(new URL(noScriptSearch.url()).searchParams.get("category") === null, "an explicitly stale category must be removed from the committed URL");
    await openRoute(noScriptSearch, "/products?view=configurations&segment=cell-culture&category=cell-culture-media-buffers");
    check(new URL(noScriptSearch.url()).searchParams.get("category") === "cell-culture-media-buffers", "valid supplemental category links must not be broadened");
    check(await noScriptSearch.getByRole("heading", { name: "DMEM High Glucose", exact: true }).isVisible(), "the supplemental category must still return its target");

    const supplementalCategory = noScriptSearch.locator('select[name="category"]');
    check(await supplementalCategory.inputValue() === "cell-culture-media-buffers", "the form must show the actual supplemental category from a direct link");
    check((await noScriptSearch.getByRole("list", { name: "Applied filters" }).innerText()).includes("Category: Cell Culture Media & Buffers"), "the filter summary must use the catalog label, not the route slug");
    await openRoute(noScriptSearch, "/products?view=configurations&segment=cell-culture");
    await noScriptSearch.getByText("Filter sourcing targets", { exact: true }).press("Enter");
    await supplementalCategory.selectOption({ label: "Cell Culture Media & Buffers" });
    await filterForm.getByRole("button", { name: "Apply filters", exact: true }).press("Enter");
    await noScriptSearch.waitForURL((url) => url.searchParams.get("category") === "cell-culture-media-buffers");
    check(await noScriptSearch.locator("[data-sourcing-target] h2").allTextContents().then((titles) => titles.join() === "DMEM High Glucose"), "native supplemental selection must return only the scoped target");
  } finally {
    await noScriptSearch.close();
  }
  await checkFamilyDecisionPages();
  await checkProductDecisionPages();

  for (const route of criticalRoutes) {
    const auditPage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await openRoute(auditPage, route.path);
    await auditWithAxe(auditPage, `${route.label} mobile`);
    await checkTextSpacing(auditPage, `${route.label} mobile`);
    await auditPage.close();

    const reflowPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await openRoute(reflowPage, route.path);
    await checkReflow(reflowPage, route.label, 640, "200% zoom equivalent");
    await checkReflow(reflowPage, route.label, 320, "400% zoom equivalent");
    await reflowPage.close();
  }
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error("Accessibility regression failed:");
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log(`Accessibility regression passed for ${baseUrl}`);
console.log("- skip link, landmarks, labels, and live RFQ status");
console.log("- keyboard focus, Products menu, and Escape behavior");
console.log("- 44px mobile controls, hidden source path, and 320px wrapping");
if (["localhost", "127.0.0.1"].includes(new URL(baseUrl).hostname)) {
  console.log("- simulated RFQ network/503/non-JSON 429/409 recovery, fresh verification tokens, and preserved product/search/list payloads");
  console.log("- simulated fail-closed Turnstile configuration, script and widget failures, keyboard retry, and recovery without losing input");
} else {
  console.log("- RFQ failure and Turnstile simulations: skipped on deployed URLs; live challenge completion is a separate gate");
}
console.log("- sourcing-list pre-hydration control, drawer focus entry, Tab wrapping, Escape, scroll lock, focus restoration, and mobile Email handoff");
console.log("- privacy-to-contact anchor and mobile form-first ordering");
console.log("- retained mobile search query, first-viewport result/action, and two-choice menu handoff");
console.log("- native search navigation and unresolved-reference handoff without JavaScript");
console.log("- on-demand verification for search, equivalent and availability intake, retained drafts, native RFQ fallback");
console.log("- family-specific configurations first, collapsed general templates, three visible actions, and preserved family/item/RFQ context");
console.log("- canonical and legacy product-detail specs and all quote/sample/equivalent handoffs with exact product hierarchy");
console.log(`- axe-core WCAG A/AA semantics and color contrast on ${criticalRoutes.length} critical routes`);
console.log("- 200%/400% zoom-equivalent reflow and sticky-focus visibility");
console.log("- WCAG text-spacing overrides without overflow or clipped text");
