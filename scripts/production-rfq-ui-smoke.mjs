import assert from "node:assert/strict";
import { chromium } from "playwright";

const expectedSha = process.argv[2]?.toLowerCase();
assert.ok(process.argv.length === 3 && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expectedSha ?? ""),
  "Usage: npm run smoke:production-rfq-ui -- <full-release-sha>");

const origin = "https://bioaxisv3.vercel.app";
const widgetOrigin = "https://challenges.cloudflare.com";
const mobileViewport = { width: 390, height: 844 };

function readOnlyRequestUrl(request, allowWidget = false) {
  const url = new URL(request.url());
  return ["GET", "HEAD"].includes(request.method()) && (url.origin === origin || (allowWidget && url.origin === widgetOrigin))
    ? url : null;
}

async function checkRelease() {
  const response = await fetch(`${origin}/api/rfq?release-check=${Date.now()}`, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000)
  });
  assert.equal(response.status, 200, "Production RFQ readiness");
  assert.equal((await response.json()).release, expectedSha, "Production must serve the expected commit");
}

async function checkSourcingListRecovery(browser) {
  const context = await browser.newContext({ viewport: mobileViewport, serviceWorkers: "block" });
  try {
    await context.route("**/*", (route) => readOnlyRequestUrl(route.request()) ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const path = `/request-quote?requestType=sample&source=sourcing-list&storedInput=1&listHandoff=${"a".repeat(32)}`;
    const url = `${origin}${path}`;
    const notice = page.getByRole("status").filter({ hasText: /sourcing list from this link/ });
    const form = page.locator("form[data-api-endpoint]");
    const input = form.locator("#sourcing-product-input");
    const email = form.locator("#sourcing-email");
    const include = form.getByRole("checkbox", { name: "Include saved sourcing list", exact: true });
    const summary = form.locator("[data-sourcing-list-summary]");
    const listKey = "bioaxis:sourcing-list";
    const products = [
      { id: "qa-prior", title: "QA prior item", href: "/products/liquid-handling", addedAt: "2026-01-01T00:00:00Z" },
      { id: "qa-remaining", title: "QA remaining item", href: "/products/liquid-handling", addedAt: "2026-01-01T00:00:00Z" }
    ];

    assert.equal((await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 }))?.status(), 200);
    assert.match(await notice.innerText(), /Enter product details below to continue/);
    assert.equal(await include.count(), 0, "An unavailable handoff cannot restore a list in a fresh browser context");
    await page.evaluate(({ key, rows }) => localStorage.setItem(key, JSON.stringify(rows)), { key: listKey, rows: products });
    assert.equal((await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 }))?.status(), 200);
    await include.waitFor();
    assert.match(await notice.innerText(), /choose to include the current saved list/);
    assert.equal(await include.isChecked(), false, "A stale link must not attach the current list automatically");

    await input.fill("Browser-only sourcing draft");
    await email.fill("qa@example.test");
    await include.check();
    await notice.waitFor({ state: "hidden" });
    await summary.getByText("Sourcing list: 2 items included", { exact: true }).waitFor();
    const other = await context.newPage();
    assert.equal((await other.goto(`${origin}/products`, { waitUntil: "domcontentloaded", timeout: 20_000 }))?.status(), 200);
    await other.evaluate(({ key, rows }) => localStorage.setItem(key, JSON.stringify(rows)), {
      key: listKey, rows: [products[1], { ...products[0], addedAt: "2026-01-02T00:00:00Z" }]
    });

    const removed = summary.getByRole("status").filter({ hasText: /1 attached item is no longer saved/ });
    await removed.waitFor();
    assert.equal(await include.getAttribute("aria-invalid"), "true");
    assert.equal(await include.getAttribute("aria-describedby"), await removed.getAttribute("id"));
    await summary.getByRole("button", { name: "Keep remaining item", exact: true }).press("Enter");
    await removed.waitFor({ state: "hidden" });
    assert.ok(await include.evaluate((element) => element === document.activeElement), "Confirming the remaining row returns keyboard focus to the attachment control");
    await summary.getByText("Review included items", { exact: true }).click();
    assert.deepEqual(await summary.getByRole("listitem").allTextContents(), [products[1].title]);
    assert.equal(page.url(), url);
    assert.equal(await input.inputValue(), "Browser-only sourcing draft");
    assert.equal(await email.inputValue(), "qa@example.test");
    assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).length, listKey), 2, "Review must not delete either saved item");
    console.log("PASS /request-quote: unavailable handoff, explicit attachment, and reduced-list review preserve the draft");
  } finally {
    await context.close();
  }
}

await checkRelease();
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
try {
  for (const path of ["/products?q=cell", "/equivalent-finder", "/ready-supply", "/request-quote"]) {
    const page = await browser.newPage({ viewport: mobileViewport, serviceWorkers: "block" });
    let configRequests = 0;
    let sdkRequests = 0;
    try {
      await page.route("**/*", (route) => {
        const url = readOnlyRequestUrl(route.request(), true);
        if (!url) return route.abort();
        if (url.origin === origin && url.pathname === "/api/turnstile/config") configRequests += 1;
        if (url.origin === widgetOrigin && url.pathname === "/turnstile/v0/api.js") sdkRequests += 1;
        return route.continue();
      });

      const response = await page.goto(`${origin}${path}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
      assert.equal(response?.status(), 200, path);
      if (path !== "/request-quote") {
        await page.waitForLoadState("networkidle", { timeout: 15_000 });
        assert.equal(await page.locator('[data-sourcing-intake="compact"]').count(), 0, `${path}: form mounted before opening`);
        assert.equal(configRequests + sdkRequests, 0, `${path}: verification loaded before opening`);
        await page.locator('[data-sourcing-intake-disclosure="true"] > summary').press("Enter", { timeout: 8_000 });
        await page.locator("#sourcing-email").waitFor({ state: "visible", timeout: 8_000 });
        console.log(`PASS ${path}: sourcing form opens on demand`);
      } else {
        await page.waitForFunction(() => {
          const widget = document.querySelector(".cf-turnstile");
          return typeof window.turnstile?.render === "function" && Boolean(widget?.childElementCount);
        }, null, { timeout: 15_000 });
        assert.ok(configRequests > 0 && sdkRequests > 0, "Production verification must use the configured SDK");
        assert.equal(await page.locator('[aria-label="Verification"] [role="alert"]').count(), 0);
        console.log(`PASS ${path}: official verification widget mounted`);
      }
    } finally {
      await page.close();
    }
  }
  await checkSourcingListRecovery(browser);
} finally {
  await browser.close();
}
await checkRelease();
console.log(`Production RFQ UI smoke passed for ${expectedSha}; write requests were blocked.`);
