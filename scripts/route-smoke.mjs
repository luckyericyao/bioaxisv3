import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { headerNavigationFailures, noResultSearchFailures } from "./route-smoke-contracts.mjs";

const baseUrl = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const baseHostname = new URL(baseUrl).hostname;
const readOnlyFetchAttempts = ["localhost", "127.0.0.1"].includes(baseHostname)
  ? 1
  : Math.max(1, Number.parseInt(process.env.SMOKE_READ_RETRIES ?? "3", 10) || 3);

async function fetchReadOnly(url, init = {}) {
  let lastError;

  for (let attempt = 1; attempt <= readOnlyFetchAttempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(45_000)
      });

      if (response.status !== 429 && response.status < 500) {
        return response;
      }

      if (attempt === readOnlyFetchAttempts) {
        return response;
      }
    } catch (error) {
      lastError = error;
      if (attempt === readOnlyFetchAttempts) break;
    }

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 750 * attempt));
  }

  const reason = lastError instanceof Error ? `${lastError.name}: ${lastError.message}` : "unknown network error";
  throw new Error(`Read-only fetch failed after ${readOnlyFetchAttempts} attempts: ${url} (${reason})`, { cause: lastError });
}

const quickProductItemRoutes = [
  "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips",
  "/products/cell-culture/media-and-supplements/serum-free-media/serum-free-cell-culture-media",
  "/products/molecular-biology-pcr/pcr-plastics/96-well-pcr-plates/96-well-pcr-plates",
  "/products/sample-prep-filtration/syringe-filters/pes-syringe-filters/pes-022um-syringe-filters",
  "/products/automation-consumables/robotic-pipette-tips/hamilton-robotic-tips/hamilton-compatible-robotic-tips",
  "/products/storage-cryopreservation/cryogenic-vials/sterile-cryovials/sterile-cryogenic-vials"
];

const segmentProductItemRoutes = [
  ...quickProductItemRoutes,
  "/products/lab-plasticware/tubes/microcentrifuge-tubes/microcentrifuge-tubes-general",
  "/products/assays-detection/elisa-immunoassays/elisa-plates/elisa-plates-general",
  "/products/proteins-antibodies-immunology/antibodies/primary-antibodies/primary-antibodies-general",
  "/products/buffers-chemicals-reagents/common-buffers/pbs/pbs-general",
  "/products/small-lab-equipment/benchtop-instruments/mini-centrifuges/mini-centrifuges-general",
  "/products/early-bioprocess-single-use/single-use-bags/media-bags/media-bags-general"
];

const visibleRepresentativeFamilyRoutes = [
  "/products/liquid-handling/pipette-tips/universal-pipette-tips",
  "/products/liquid-handling/pipette-tips/filtered-pipette-tips",
  "/products/liquid-handling/pipette-tips/low-retention-pipette-tips",
  "/products/liquid-handling/pipette-tips/extended-length-pipette-tips",
  "/products/lab-plasticware/tubes/microcentrifuge-tubes",
  "/products/molecular-biology-pcr/pcr-plastics/96-well-pcr-plates",
  "/products/sample-prep-filtration/syringe-filters/pes-syringe-filters",
  "/products/automation-consumables/robotic-pipette-tips/hamilton-robotic-tips"
];

const familyPageRoutes = [
  ...visibleRepresentativeFamilyRoutes,
  "/products/cell-culture/media-and-supplements/serum-free-media",
  "/products/storage-cryopreservation/cryogenic-vials/sterile-cryovials"
];

const catalogAcceptanceRoutes = [
  "/products/liquid-handling/pipette-tips/universal-pipette-tips/sterile-filtered-universal-pipette-tips",
  "/products/cell-culture/cell-culture-media-buffers",
  "/products/cell-culture/cell-culture-media-buffers/classical-media",
  "/products/cell-culture/cell-culture-media-buffers/classical-media/dmem-high-glucose",
  "/equivalent-finder?catalog=D8537",
  "/request-quote?need=documents&segment=cell-culture"
];

const productItemDetailSections = [
  "Sourcing context",
  "Configuration fields to confirm",
  "Applications",
  "Compatibility checks",
  "Documents to request",
  "Equivalent review inputs",
  "Sample request notes",
  "Quote-ready details"
];

const requiredHomeCtas = ["Explore BioAxis", "Request a quote"];
const encodedSourceContextRoute = `/request-quote?${new URLSearchParams({ sourcePage: "/products?q=PES+%2B+PVDF" })}`;
const productSearchExpectations = {
  "/products?q=gene": ["Gene"],
  "/products?q=cell": ["Cell Culture"],
  "/products?q=pcr": ["PCR"],
  "/products?q=filter": ["Filter"],
  "/products?q=vial": ["Vial"],
  "/products?q=hamilton": ["Hamilton"],
  "/products?q=filtered%20200%20ul%20tips": ["Filtered", "Pipette Tips"],
  "/products?q=PES%200.22": ["PES", "0.22"],
  "/products?q=qPCR%20plates": ["qPCR", "PCR"],
  "/products?q=sterile%20syringe%20filter": ["Sterile", "Syringe"],
  "/products?q=low%20retention%20tips": ["Low Retention", "Pipette Tips"],
  "/products?q=zzzxqnotfound999": ["No direct product path match", "Send sourcing input"],
  "/products?q=430641": ["Reference not verified", "Send this reference"]
};
const requiredWorkflowStageLabels = [
  "Target Discovery & Biology Validation",
  "Cell Model & Assay Development",
  "Screening & Hit Identification",
  "Lead Optimization & In Vitro Profiling",
  "ADME / DMPK / Bioanalysis",
  "Preclinical Sample Collection & Storage",
  "Process Development & Early CMC",
  "QC, Analytical Testing & Release Support"
];
const requiredWorkflowCtaLabels = [
  "Map this workflow",
  "Build assay consumables list",
  "Source screening formats",
  "Map optimization consumables",
  "Source ADME/DMPK consumables",
  "Plan sample storage",
  "Source early CMC consumables",
  "Build QC supply list"
];
const requestTypeLabels = ["Quote", "Product list", "Equivalent", "Sample", "Documentation", "Recurring supply", "Private label / OEM", "General sourcing question"];
const equivalentFinderContent = [
  "Review consumable alternatives",
  "does not automatically return verified alternatives",
  "Start review",
  "Open request form",
  "Choose a product type",
  "Compare requirements",
  "Final suitability depends on supplier documentation, sample testing, and customer-side validation"
];
const requiredPrimaryNavigation = ["Products", "Sourcing", "Quality & Documentation", "About", "Request a quote"];
const requiredFooterNavigation = ["About BioAxis", "Contact", "Supplier qualification", "Availability check", "Browse product lines", "Request a quote", "Equivalent review", "Workflows", "Samples", "Product documentation", "Quality & Documentation", "Resources"];
const requiredProductSegments = [
  "Liquid Handling",
  "Lab Plasticware",
  "Cell Culture",
  "Molecular Biology & PCR",
  "Sample Prep & Filtration",
  "Storage & Cryopreservation",
  "Automation Consumables",
  "Assays & Detection",
  "Proteins, Antibodies & Immunology",
  "Buffers, Chemicals & Reagents",
  "Small Lab Equipment",
  "Early Bioprocess & Single-Use"
];
const legacyNavLabels = ["Equivalents", "Support", "Applications", "Services", "Suppliers"];

const forbiddenVisiblePatterns = [
  { label: "Tpe Tubing", pattern: /Tpe Tubing/ },
  { label: "visible uL unit", pattern: /(^|[^A-Za-z])uL([^A-Za-z]|$)/ },
  { label: "visible ul unit", pattern: /(^|[^A-Za-z])ul([^A-Za-z]|$)/ },
  { label: "Static taxonomy filters", pattern: /Static taxonomy filters/i },
  { label: "backend catalog data", pattern: /backend catalog data/i },
  { label: "Representative taxonomy rows only", pattern: /Representative taxonomy rows only/i },
  { label: "cart behavior", pattern: /cart behavior/i },
  { label: "fake inventory", pattern: /fake inventory/i },
  { label: "fake SKU", pattern: /fake SKU/i },
  { label: "fake pricing", pattern: /fake pricing/i },
  { label: "fake downloads", pattern: /fake downloads/i },
  { label: "live-stock SKU", pattern: /live-stock SKU/i },
  { label: "* -", pattern: /\*\s*-/ },
  { label: "• -", pattern: /•\s*-/ },
  { label: "  * -", pattern: /\s{2,}\*\s*-/ },
  { label: "Specification Buyer check", pattern: /Specification\s+Buyer check/i },
  { label: "Sourcing support for universal pipette tips within pipette tips", pattern: /Sourcing support for universal pipette tips within pipette tips/i },
  { label: "Sourcing support for low retention pipette tips within pipette tips", pattern: /Sourcing support for low retention pipette tips within pipette tips/i }
];

const routes = [
  "/",
  "/products",
  "/products?q=gene",
  "/products?q=cell",
  "/products?q=serum-free%20media",
  "/products?q=cryovial",
  "/products?q=pcr",
  "/products?q=filter",
  "/products?q=vial",
  "/products?q=hamilton",
  "/products?q=filtered%20200%20ul%20tips",
  "/products?q=PES%200.22",
  "/products?q=qPCR%20plates",
  "/products?q=sterile%20syringe%20filter",
  "/products?q=low%20retention%20tips",
  "/products?q=zzzxqnotfound999",
  "/products?q=430641",
  "/products/liquid-handling",
  "/products/liquid-handling/pipette-tips",
  "/products/cell-culture",
  "/products/cell-culture/media-and-supplements",
  ...catalogAcceptanceRoutes,
  "/workflows",
  "/ready-supply",
  "/privacy",
  "/terms",
  "/equivalent-finder",
  "/equivalent-finder?need=compatible-equivalent",
  "/private-label",
  "/private-label-oem",
  "/trust-center",
  "/quality",
  "/resources",
  "/resources/how-to-prepare-a-consumables-rfq",
  "/applications",
  "/about",
  "/samples",
  "/services",
  "/support",
  "/suppliers",
  "/supplier-qualification",
  "/contact",
  "/request-quote",
  "/request-quote?requestType=quote",
  "/request-quote?requestType=product-list-review",
  "/request-quote?requestType=equivalent",
  "/request-quote?requestType=sample",
  "/request-quote?requestType=documentation",
  "/request-quote?requestType=documentation&need=documents",
  "/request-quote?requestType=recurring-supply",
  "/request-quote?requestType=recurring-supply&need=recurring-supply",
  "/request-quote?requestType=general-sourcing-question",
  "/request-quote?type=quote",
  "/request-quote?type=product-list",
  "/request-quote?type=equivalent",
  "/request-quote?type=sample",
  "/request-quote?type=documentation",
  "/request-quote?type=rfq",
  "/request-quote?type=recurring",
  "/request-quote?type=unknown",
  "/request-quote?type=rfq&requestType=quote&query=serum-free%20media&q=serum-free%20media",
  encodedSourceContextRoute,
  "/request-quote?requestType=quote&sourcePage=ready-supply&source=ready-supply&intent=ready-stock",
  "/request-quote?requestType=quote&sourcePage=ready-supply&source=ready-supply&intent=current-sku",
  "/request-quote?requestType=sample&sourcePage=support&supportPath=sample-path",
  "/request-quote?requestType=documentation&sourcePage=support&supportPath=documentation-review",
  "/request-quote?requestType=quote&sourcePage=support&supportPath=rfq-preparation",
  "/request-quote?requestType=quote&sourcePage=private-label-oem&need=pipette-tips-private-label",
  "/request-quote?requestType=quote&productName=filtered%20pipette%20tips",
  "/request-quote?requestType=quote&workflow=screening-hit-identification",
  "/request-quote?requestType=quote&segment=Cell%20Culture&category=Media%20and%20Supplements&family=Serum%20Free%20Media",
  "/request-quote?requestType=product-list-review&source=sourcing-list&storedInput=1",
  "/request-quote?requestType=product-list-review&type=product-list-review&source=homepage-hero&storedInput=1",
  "/request-quote?requestType=quote&source=homepage-hero&handoff=manual",
  "/request-quote?requestType=product-list-review&productList=Supplier%20%7C%20Catalog%20No.%20%7C%20Product",
  "/products/liquid-handling/pipette-tips/filtered-pipette-tips",
  "/products/cell-culture/media-and-supplements/serum-free-media",
  "/products/molecular-biology-pcr/pcr-plastics/96-well-pcr-plates",
  "/products/sample-prep-filtration/syringe-filters/pes-syringe-filters",
  "/request-quote?family=filtered-pipette-tips&product=filtered-200ul-pipette-tips&requestType=quote&segment=liquid-handling&subcategory=pipette-tips",
  ...familyPageRoutes,
  ...segmentProductItemRoutes
].filter((route, index, allRoutes) => allRoutes.indexOf(route) === index);

function textOnly(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&ldquo;/g, "“")
    .replace(/&rdquo;/g, "”")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function textContentLike(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&ldquo;/g, "“")
    .replace(/&rdquo;/g, "”")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function mainBlock(html) {
  return html.match(/<main\b[^>]*>[\s\S]*<\/main>/)?.[0] ?? html;
}

function navBlocks(html) {
  return [...html.matchAll(/<nav\b[^>]*aria-label="(?:Primary|Footer) navigation"[^>]*>[\s\S]*?<\/nav>/g)].map((match) => match[0]);
}

function navBlock(html, label) {
  return html.match(new RegExp(`<nav\\b[^>]*aria-label="${label}"[^>]*>[\\s\\S]*?<\\/nav>`))?.[0] ?? "";
}

function navLabels(block) {
  return [...block.matchAll(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)>/g)].map((match) => textOnly(match[1]));
}

function navHrefs(block) {
  return [...block.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((match) => match[1]);
}

function hrefsFromHtml(html) {
  return [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((match) => match[1].replace(/&amp;/g, "&"));
}

function hrefPath(href) {
  return new URL(href, baseUrl).pathname;
}

function pathDepth(pathname) {
  return pathname.split("/").filter(Boolean).length;
}

function checkForbiddenVisibleStrings(route, pageText) {
  for (const forbidden of forbiddenVisiblePatterns) {
    if (forbidden.pattern.test(pageText)) {
      failures.push(`${route}: forbidden visible string "${forbidden.label}"`);
    }
  }
}

function hasHrefWithParams(html, pathname, params) {
  return hrefsFromHtml(html).some((href) => {
    const url = new URL(href, baseUrl);

    if (url.pathname !== pathname) {
      return false;
    }

    return Object.entries(params).every(([key, value]) => url.searchParams.get(key) === value);
  });
}

const failures = [];
const discoveredNavLinks = new Set();
let productsHtml = "";
let resourcesHtml = "";

async function readRequiredProjectFile(pathname) {
  try {
    return await readFile(resolve(repoRoot, pathname), "utf8");
  } catch {
    failures.push(`${pathname}: missing required project file`);
    return "";
  }
}

for (const route of routes) {
  const response = await fetchReadOnly(new URL(route, baseUrl), { redirect: "manual" });
  if (!response.ok) {
    failures.push(`${route}: HTTP ${response.status}`);
    continue;
  }

  const html = await response.text();
  const pageText = textOnly(html);
  const mainText = textOnly(mainBlock(html));
  const canonicalPath = new URL(route, baseUrl).pathname;
  const canonicalUrl = new URL(canonicalPath, "https://bioaxisv3.vercel.app").toString().replace(/\/$/, canonicalPath === "/" ? "" : "/");

  [
    `rel="canonical" href="${canonicalUrl}"`,
    'property="og:title"',
    'property="og:description"',
    `property="og:url" content="${canonicalUrl}"`,
    'property="og:image"',
    'name="twitter:card" content="summary_large_image"',
    'name="twitter:title"',
    'name="twitter:description"',
    'name="twitter:image"'
  ].forEach((marker) => {
    if (!html.includes(marker)) {
      failures.push(`${route}: missing route-level metadata ${marker}`);
    }
  });

  if ((canonicalPath.startsWith("/products/") || canonicalPath.startsWith("/resources/")) && !html.includes('"@type":"BreadcrumbList"')) {
    failures.push(`${route}: missing BreadcrumbList structured data`);
  }
  if (route === "/products") {
    productsHtml = html;
  }
  if (route === "/resources") {
    resourcesHtml = html;
  }

  if (/Coming soon/i.test(pageText)) {
    failures.push(`${route}: visible Coming soon copy`);
  }

  if (route === "/trust-center") {
    [
      "are not currently listed publicly.",
      "Use the Contact BioAxis form to request business information before proceeding.",
      "After a request is successfully stored, BioAxis provides a reference ID for follow-up.",
      "Read the Privacy notice"
    ].forEach((copy) => {
      if (!pageText.includes(copy)) {
        failures.push(`${route}: missing buyer-facing transparency copy: ${copy}`);
      }
    });
    [
      "Production intake implementation and storage configuration reviewed",
      "Privacy notice and intake payload reviewed",
      "private durable queue for internal lookup before success is shown"
    ].forEach((diagnostic) => {
      if (pageText.includes(diagnostic)) {
        failures.push(`${route}: internal implementation diagnostic remains visible: ${diagnostic}`);
      }
    });
  }

  if (route === "/") {
    failures.push(...headerNavigationFailures(html).map((failure) => `Header: ${failure}`));
    [
      'rel="canonical" href="https://bioaxisv3.vercel.app"',
      'property="og:title"',
      'property="og:image"',
      'name="twitter:card" content="summary_large_image"',
      'name="robots" content="index, follow"',
      'type="application/ld+json"',
      '"@type":"Organization"',
      '"@type":"SearchAction"',
      'products?q={search_term_string}'
    ].forEach((marker) => {
      if (!html.includes(marker)) {
        failures.push(`${route}: missing launch metadata ${marker}`);
      }
    });
  }

  if (route === "/" || route === "/products" || route.startsWith("/products?") || route === "/resources" || route === "/equivalent-finder" || route.startsWith("/products/") || route.startsWith("/request-quote") || route.startsWith("/resources/")) {
    checkForbiddenVisibleStrings(route, pageText);
  }

  const shouldHaveIntakeDisclosure =
    route.startsWith("/products?q=") ||
    route.startsWith("/equivalent-finder") ||
    route === "/ready-supply";

  const isUnresolvedSearch = route.startsWith("/products?") && (pageText.includes("Reference not verified") || pageText.includes("No direct product path match"));

  if (shouldHaveIntakeDisclosure && !isUnresolvedSearch) {
    ['data-sourcing-intake-disclosure="true"', 'data-sourcing-intake-fallback="true"'].forEach((marker) => {
      if (!html.includes(marker)) {
        failures.push(`${route}: on-demand intake is missing ${marker}`);
      }
    });
    if (html.includes('data-sourcing-intake="compact"')) {
      failures.push(`${route}: collapsed sourcing intake must not mount before activation`);
    }
  }

  if (route in productSearchExpectations) {
    const expectedTerms = productSearchExpectations[route];

    const noDirectMatch = pageText.includes("Reference not verified") || pageText.includes("No direct product path match");

    ["Product search", "Results for", "Clear search"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing search UX label ${label}`);
      }
    });

    if (!noDirectMatch) {
      if (!pageText.includes("Send this search context")) {
        failures.push(`${route}: missing search UX label Send this search context`);
      }
      [
        "Direct product, family, path, and specification matches appear first",
        "Sourcing next steps",
        "Turn this search into a sourcing brief.",
        "Prepare quote request",
        "Review equivalent",
        "Request documents",
        "Request sample",
        "Browse all product segments"
      ].forEach((label) => {
        if (!pageText.includes(label)) {
          failures.push(`${route}: missing search UX label ${label}`);
        }
      });
      ["Search coverage", "Category", "Strongest matches"].forEach((label) => {
        if (!pageText.includes(label)) {
          failures.push(`${route}: missing search UX label ${label}`);
        }
      });
    }

    if (!noDirectMatch) {
      ["quote", "equivalent", "documentation", "sample"].forEach((requestType) => {
        if (!hasHrefWithParams(html, "/request-quote", { requestType })) {
          failures.push(`${route}: missing search-to-RFQ action for ${requestType}`);
        }
      });
    }

    if (noDirectMatch) {
      const query = new URL(route, baseUrl).searchParams.get("q");
      failures.push(...noResultSearchFailures(html, expectedTerms.at(-1), query, baseUrl)
        .map((failure) => `${route}: ${failure}`));
    }

    expectedTerms.forEach((term) => {
      if (!new RegExp(term, "i").test(pageText)) {
        failures.push(`${route}: missing expected search result term ${term}`);
      }
    });
  }

  if (route === "/products?q=cell") {
    const rankedResultsStart = pageText.indexOf("Strongest matches");
    const rankedResultsEnd = pageText.indexOf("Browse all product segments");
    const rankedResultsText = rankedResultsStart !== -1 && rankedResultsEnd !== -1
      ? pageText.slice(rankedResultsStart, rankedResultsEnd)
      : pageText;
    const cellCultureIndex = rankedResultsText.search(/Cell Culture/i);
    const liquidHandlingIndex = rankedResultsText.indexOf("Liquid Handling");
    const segmentResultIndex = html.indexOf('data-search-result-type="segment"');
    const familyResultIndex = html.indexOf('data-search-result-type="family"');

    if (cellCultureIndex === -1) {
      failures.push(`${route}: missing Cell Culture result`);
    }

    if (liquidHandlingIndex !== -1 && cellCultureIndex !== -1 && liquidHandlingIndex < cellCultureIndex) {
      failures.push(`${route}: Liquid Handling appears before Cell Culture for cell query`);
    }

    if (segmentResultIndex === -1) {
      failures.push(`${route}: Cell Culture segment result is missing from ranked results`);
    }

    if (segmentResultIndex !== -1 && familyResultIndex !== -1 && segmentResultIndex > familyResultIndex) {
      failures.push(`${route}: Cell Culture segment result appears after family results`);
    }

    if (!pageText.includes("Showing 6 strongest paths; broader matches are collapsed.")) {
      failures.push(`${route}: the first six search paths are not clearly prioritized`);
    }

    if (!pageText.includes("12 of 30 shown")) {
      failures.push(`${route}: related-result truncation does not show the visible and total counts`);
    }
  }

  if (route === "/products?q=filtered%20200%20ul%20tips") {
    const firstSearchCard = html.match(/<article[^>]*data-search-result-card="true"[^>]*>/)?.[0] ?? "";

    if (!firstSearchCard.includes('data-search-result-type="product"')) {
      failures.push(`${route}: exact product is not the first ranked result`);
    }

    if (!firstSearchCard.includes('data-search-result-title="Filtered 200 µL Pipette Tips"')) {
      failures.push(`${route}: first ranked result does not match the complete product title`);
    }
  }

  if (route === "/products?q=430641") {
    if (!pageText.includes("No verified catalog-reference record matches this input")) {
      failures.push(`${route}: missing honest unresolved-reference boundary`);
    }

    if (!pageText.includes("0 verified reference matches")) {
      failures.push(`${route}: missing explicit zero verified-reference count`);
    }

    if (html.includes('data-search-result-card="true"')) {
      failures.push(`${route}: an unverified reference rendered a product or taxonomy result card`);
    }

    if (pageText.includes("Showing 0 strongest matches")) {
      failures.push(`${route}: unresolved reference still renders a misleading zero-result ranking summary`);
    }

    if (pageText.includes("Browse all product segments")) {
      failures.push(`${route}: no-result search should not render the full product directory`);
    }
  }

  const canonicalProductRouteChecks = {
    "/products/liquid-handling": {
      required: ["Choose a Liquid Handling category.", "Common sourcing questions"],
      forbidden: ["Browse by buying need", "Product configuration"]
    },
    "/products/liquid-handling/pipette-tips": {
      required: ["Choose a product family.", "Buyer decision filters", "View family"],
      forbidden: ["Sourcing template preview"]
    },
    "/products/liquid-handling/pipette-tips/filtered-pipette-tips": {
      required: ["Family overview", "Sourcing configuration templates", "Compare this target with a current supplier"],
      forbidden: ["Clarify these fields before RFQ"]
    },
    "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips": {
      required: ["Sourcing template details", "Compare this target with a current supplier", "Request quote from this template"],
      forbidden: ["Product fit note"]
    }
  };

  if (canonicalProductRouteChecks[route]) {
    const check = canonicalProductRouteChecks[route];
    check.required.forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: canonical product route missing ${label}`);
      }
    });
    check.forbidden.forEach((label) => {
      if (pageText.includes(label)) {
        failures.push(`${route}: canonical product route still renders legacy catalog content ${label}`);
      }
    });
  }

  if (route === "/") {
    const main = mainBlock(html);
    const hero = main.match(/<section\b[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    for (const text of ["BioAxis", "Explore a new world of life science consumables.", "Choose your next step.", "Evidence for the next decision.", "Contact BioAxis"]) {
      if (!mainText.includes(text)) failures.push(`${route}: missing approved homepage content ${text}`);
    }
    requiredHomeCtas.forEach((text) => { if (!hero.includes(text)) failures.push(`${route}: missing hero action ${text}`); });
    if (!hero.includes('href="#sourcing-value"') || !hero.includes('href="/request-quote"')) failures.push("Home: brand opening must allow immediate exploration and quote access");
    if (/<(?:form|input|textarea)\b/.test(main)) failures.push("Home: intake must remain on the dedicated request page");
    const cards = [...main.matchAll(/data-home-product-entry="true"/g)];
    if (cards.length !== 5) failures.push(`Home: expected five product entries, found ${cards.length}`);
    for (const href of ["/equivalent-finder", "/private-label-oem", "/trust-center#document-package", "/contact"]) {
      if (!main.includes(`href="${href}"`)) failures.push(`Home: missing service or contact route ${href}`);
    }
    for (const old of ["Email is the only required field", "Built for real purchasing situations", "Start with what you have", "Final CTA"]) {
      if (mainText.includes(old)) failures.push(`Home: old content remains: ${old}`);
    }
  }

  if (route === "/products") {
    requiredProductSegments.forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing product navigation segment ${label}`);
      }
    });

    if (html.includes('id="products-mega-menu"')) {
      failures.push(`${route}: closed page should not render desktop Products mega menu content`);
    }

    ["Product navigation", "BioAxis product catalog"].forEach((label) => {
      if (pageText.includes(label)) {
        failures.push(`${route}: closed page renders always-visible catalog panel text ${label}`);
      }
    });

    if (!html.includes('aria-expanded="false"')) {
      failures.push(`${route}: missing closed Products aria-expanded state`);
    }

    ["Example product types", "Review equivalent", "Request quote", "Browse families"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing product navigation/discovery content ${label}`);
      }
    });

    ["Show family links", "Universal Pipette Tips", "Filtered Pipette Tips", "Microcentrifuge Tubes"].forEach((label) => {
      if (mainText.includes(label)) {
        failures.push(`${route}: product overview exposes family links by default: ${label}`);
      }
    });

    const compactSegmentCards = [...html.matchAll(/data-product-segment-card="compact"/g)].length;
    if (compactSegmentCards !== 12) {
      failures.push(`${route}: expected 12 compact segment cards, found ${compactSegmentCards}`);
    }

    const commonRequestChips = [...html.matchAll(/data-common-sourcing-request="true"/g)].length;
    if (commonRequestChips !== 36) {
      failures.push(`${route}: expected exactly 36 common request chips across 12 cards, found ${commonRequestChips}`);
    }

    if (
      mainText.includes("Filtered or low-retention tips Automation-compatible formats Recurring tip and reservoir usage") ||
      mainText.includes("Filtered pipette tips Robotic reservoirs Serological pipettes")
    ) {
      failures.push(`${route}: product chip text is concatenated without separators`);
    }

    const familyDisclosurePanels = [...html.matchAll(/data-product-family-disclosure="true"/g)].length;
    if (familyDisclosurePanels !== 0) {
      failures.push(`${route}: product overview should not render family disclosure panels, found ${familyDisclosurePanels}`);
    }

    ["Common buyer specs", "Primary applications"].forEach((label) => {
      if (mainText.includes(label)) {
        failures.push(`${route}: product directory exposes old dense card content ${label}`);
      }
    });
  }

  if (route === "/privacy") {
    ["no automatic deletion schedule", "request access, correction, or deletion", "Open Contact form", "not published a verified privacy contact or response-time commitment"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing durable privacy-contact path ${label}`);
      }
    });

    if (!html.includes('href="/contact#contact-form"')) {
      failures.push(`${route}: missing direct Contact form link`);
    }
  }

  if (route === "/resources") {
    [
      "Consumables sourcing guides",
      "Filtered vs non-filtered pipette tips",
      "How to prepare a consumables RFQ",
      "How to source automation-compatible tips",
      "How to qualify equivalent lab consumables before switching",
      "Read guide",
      "Use as request starter",
      "Start a sourcing request",
      "Send product context"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing resource content ${label}`);
      }
    });

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "product-list-review", sourcePage: "/resources" })) {
      failures.push(`${route}: missing resources page contextual request CTA`);
    }

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "product-list-review", sourcePage: "/resources/filtered-vs-non-filtered-pipette-tips", query: "Filtered vs non-filtered pipette tips" })) {
      failures.push(`${route}: missing resource card request starter link`);
    }

    if (mainText.includes("Liquid HandlingAutomation Consumables") || mainText.includes("PCR/qPCRCell Culture")) {
      failures.push(`${route}: resource tag text appears concatenated`);
    }
  }

  if (route === "/equivalent-finder") {
    equivalentFinderContent.forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing equivalent finder content ${label}`);
      }
    });

    if (!hasHrefWithParams(html, "/request-quote", { type: "equivalent", requestType: "equivalent" })) {
      failures.push(`${route}: missing equivalent request CTA`);
    }

    if (!hasHrefWithParams(html, "/request-quote", { type: "sample", requestType: "sample" })) {
      failures.push(`${route}: missing sample-first request CTA`);
    }
  }

  if (route === "/equivalent-finder?catalog=D8537" && !hasHrefWithParams(html, "/request-quote", { requestType: "equivalent", query: "D8537" })) {
    failures.push(`${route}: catalog reference is missing from the equivalent handoff`);
  }

  if (route === "/equivalent-finder?need=compatible-equivalent" && !hasHrefWithParams(html, "/request-quote", { requestType: "equivalent", need: "compatible-equivalent" })) {
    failures.push(`${route}: compatible-equivalent need is missing from the handoff`);
  }

  if (route.startsWith("/request-quote")) {
    for (const label of ["Request sourcing", "What do you need?", "Email *", "Add more details (optional)", "Request type optional", ...requestTypeLabels]) {
      if (!pageText.includes(label)) failures.push(`${route}: missing compact RFQ content ${label}`);
    }
    for (const old of ["Inquiry engine", "Type 01 Selected", "End of Quote card", "Email is the only required field", "Submit with email only"]) {
      if (pageText.includes(old)) failures.push(`${route}: obsolete RFQ copy remains: ${old}`);
    }
    const form = mainBlock(html).match(/<form\b[\s\S]*?<\/form>/)?.[0] ?? "";
    if (/Type 01 Selected|End of .* card|Quote requestEquivalent request/.test(textContentLike(form))) failures.push(`${route}: request types contain engineering or concatenated copy`);
    const needIndex = form.indexOf('id="sourcing-product-input"');
    const emailIndex = form.indexOf('id="sourcing-email"');
    if (needIndex < 0 || emailIndex <= needIndex) failures.push(`${route}: need must appear before email`);
    const optionalIndex = form.indexOf("Request type optional");
    if (optionalIndex < emailIndex) failures.push(`${route}: optional request classification precedes email`);
    const optionalDetails = form.match(/<details\b[^>]*>[\s\S]*?Add more details \(optional\)/)?.[0] ?? "";
    if (!optionalDetails || /<details\b[^>]*\sopen(?:\s|>)/.test(optionalDetails)) failures.push(`${route}: optional details must be collapsed`);
    if ([...form.matchAll(/type="submit"/g)].length !== 1) failures.push(`${route}: expected one submit action`);
    if (!form.includes('data-api-endpoint="/api/rfq"')) failures.push(`${route}: missing canonical API endpoint`);
    if (/Name \*|Organization \*|Shipping region \*|Desired quantity \*|Target delivery date \*/.test(pageText)) failures.push(`${route}: optional procurement fields are required`);
    const query = new URL(route, baseUrl).searchParams;
    if (query.get("handoff") === "manual" && !pageText.includes("could not carry the previous draft automatically")) failures.push(`${route}: manual handoff recovery is missing`);
    const incomingQuery = query.get("query") || query.get("q");
    if (incomingQuery && !pageText.includes(incomingQuery)) failures.push(`${route}: search context lost`);
    if (query.get("sourcePage") && !pageText.includes("Request context")) failures.push(`${route}: source context missing`);
    if (route === encodedSourceContextRoute && !pageText.includes("Source page /products?q=PES + PVDF")) {
      failures.push(`${route}: source page label must preserve an encoded plus while decoding query spaces`);
    }
  }

  if (route.startsWith("/request-quote?") && route.includes("product=filtered-200ul-pipette-tips")) {
    [
      "Request context",
      "Filtered 200 µL Pipette Tips",
      "Filtered Pipette Tips",
      "Pipette Tips",
      "Liquid Handling",
      "Product",
      "Family",
      "Category",
      "Segment",
      "Included automatically; details to confirm."
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing product-context summary ${label}`);
      }
    });

    if (!html.includes('data-product-context-summary="true"')) {
      failures.push(`${route}: missing product context summary marker`);
    }
  }

  if (route.startsWith("/request-quote?") && route.includes("family=Serum%20Free%20Media")) {
    ["Request context", "Serum Free Media", "Media and Supplements", "Cell Culture"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing label-based RFQ context ${label}`);
      }
    });

    if (!html.includes('data-product-context-summary="true"')) {
      failures.push(`${route}: missing label-based product context summary marker`);
    }
  }

  if (route === "/private-label") {
    [
      "Private Label / OEM Consumables",
      "Explore private-label, neutral-label, and OEM-style sourcing options",
      "What this is for",
      "Suitable product areas",
      "What BioAxis can help coordinate",
      "What buyers should prepare",
      "Compliance / limitation note",
      "Private-label feasibility depends on product type",
      "Discuss private-label sourcing",
      "Submit a product list",
      "Back to Products",
      "Equivalent Review"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing private-label page content ${label}`);
      }
    });

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "quote", sourcePage: "private-label" })) {
      failures.push(`${route}: missing private-label RFQ CTA`);
    }

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "quote", sourcePage: "private-label-product-list" })) {
      failures.push(`${route}: missing private-label product-list CTA`);
    }

    if (!hrefsFromHtml(html).some((href) => hrefPath(href) === "/products")) {
      failures.push(`${route}: missing back to products link`);
    }

    if (!hrefsFromHtml(html).some((href) => hrefPath(href) === "/equivalent-finder")) {
      failures.push(`${route}: missing equivalent finder link`);
    }

    [/guaranteed inventory/i, /guaranteed pricing/i, /exclusive factory control/i, /BioAxis directly manufactures/i].forEach((pattern) => {
      if (pattern.test(pageText)) {
        failures.push(`${route}: private-label page overclaims ${pattern}`);
      }
    });
  }

  if (route === "/private-label-oem") {
    [
      "Private-label & OEM sourcing",
      "Send product and volume needs",
      "Choose a review",
      "Priority categories",
      "Pipette tips",
      "Tubes and plates",
      "Filtration and PCR plastics",
      "Tubes, plates, and storage",
      "Automation-compatible consumables",
      "Discuss private-label sourcing",
      "Request recurring supply review",
      "BioAxis does not claim factory ownership"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing private-label-oem content ${label}`);
      }
    });

    if (mainText.includes("Pipette tips Tubes, plates, and storage Filtration consumables")) {
      failures.push(`${route}: private-label priority categories are concatenated without separators`);
    }
  }

  if (route === "/ready-supply") {
    [
      "Availability check",
      "Check current supply evidence before procurement.",
      "to request an availability, document, sample, dispatch, or replenishment check",
      "Selected-line status is checked per request; this is not a live inventory feed.",
      "BioAxis availability check",
      "Availability",
      "Selected lines only",
      "Confirm per request",
      "Supply mode",
      "Supplier-coordinated",
      "Supply source and owner identified per request",
      "Dispatch coordination",
      "Timing assessed per request",
      "Documents",
      "CoA, SDS, sterility, and specification records where available",
      "Sample path",
      "Replenishment",
      "Repeat supply planning",
      "How the availability check works",
      "Submit the current requirement",
      "Check current evidence",
      "Quality and documentation review",
      "Return a sourcing response",
      "The response states confirmed details, the check date, unresolved questions, and buyer-side review items.",
      "Typical request coverage",
      "Availability requests can cover pipette tips, PCR plastics, tubes, plates, filtration, cell culture consumables, and private-label sourcing discussions.",
      "What each response confirms",
      "From current line details to availability, documentation, and repeat-supply follow-up.",
      "Request availability check"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing ready-supply content ${label}`);
      }
    });

    if (pageText.includes("This page is not a real-time inventory feed.") || pageText.includes("A document package may include CoA")) {
      failures.push(`${route}: repeated stock/document disclaimers returned to the coverage section`);
    }
    if (pageText.includes("The response separates confirmed details from what remains supplier-dependent.")) {
      failures.push(`${route}: old repeated supplier-dependent boundary copy remains visible`);
    }

    [
      "Pipette Tips & Robotic Tips",
      "PCR / qPCR Plastics",
      "Tubes, Plates & Storage",
      "Check tip availability",
      "Check PCR plastics",
      "Discuss OEM-ready lines"
    ].forEach((legacyProductCardCopy) => {
      if (pageText.includes(legacyProductCardCopy)) {
        failures.push(`${route}: still renders product-introduction card copy ${legacyProductCardCopy}`);
      }
    });

    [/warehouse-backed/i, /BioAxis warehouse/i, /real-time inventory available/i, /guaranteed stock/i, /lowest price/i, /everything available/i].forEach((pattern) => {
      if (pattern.test(pageText)) {
        failures.push(`${route}: Availability Check page overclaims ${pattern}`);
      }
    });

    if ((pageText.match(/Request availability check/g) ?? []).length !== 1) {
      failures.push(`${route}: expected one primary availability CTA`);
    }
    if (pageText.includes("Send current SKU") || pageText.includes("Current status Supplier confirmation")) {
      failures.push(`${route}: duplicate ready-supply action or operation copy remains`);
    }
  }

  if (route === "/services") {
    [
      "Sourcing workflows your team can act on.",
      "BioAxis structures consumables requests into product matching, equivalent review, sample coordination, documentation checks, RFQ preparation, and recurring supply planning.",
      "Product Matching",
      "Equivalent Review",
      "Sample Coordination",
      "Documentation Review",
      "RFQ Preparation",
      "Recurring Supply Planning",
      "Product List Review",
      "Automation Compatibility Review",
      "Send product context",
      "Review equivalent",
      "Request sample",
      "Request documents",
      "Prepare RFQ",
      "Review recurring demand",
      "Send product list",
      "Review automation fit"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing services workflow content ${label}`);
      }
    });

    ["cart-first storefront", "not a cart", "Open service"].forEach((legacyCopy) => {
      if (pageText.includes(legacyCopy)) {
        failures.push(`${route}: legacy services copy still rendered ${legacyCopy}`);
      }
    });
  }

  if (route === "/support") {
    [
      "Choose the right sourcing support path.",
      "BioAxis routes it into product matching, equivalent review, sample coordination, documentation review, RFQ preparation, or recurring supply planning.",
      "Start with the decision you need to make.",
      "Product matching",
      "Equivalent review",
      "Sample path",
      "Documentation review",
      "RFQ preparation",
      "Recurring supply planning",
      "Automation compatibility review",
      "Send product context",
      "Review equivalent",
      "Request sample",
      "Request documents",
      "Prepare RFQ",
      "Review recurring demand",
      "Review automation fit"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing support path content ${label}`);
      }
    });

    [
      ["/request-quote", { requestType: "product-list-review", sourcePage: "support", supportPath: "product-matching" }],
      ["/request-quote", { requestType: "sample", sourcePage: "support", supportPath: "sample-path" }],
      ["/request-quote", { requestType: "documentation", sourcePage: "support", supportPath: "documentation-review" }],
      ["/request-quote", { requestType: "quote", sourcePage: "support", supportPath: "rfq-preparation" }],
      ["/request-quote", { requestType: "recurring-supply", sourcePage: "support", supportPath: "recurring-supply" }],
      ["/request-quote", { requestType: "equivalent", sourcePage: "support", supportPath: "automation-fit" }],
      ["/equivalent-finder", { sourcePage: "support", supportPath: "equivalent-review" }]
    ].forEach(([pathname, params]) => {
      if (!hasHrefWithParams(html, pathname, params)) {
        failures.push(`${route}: missing contextual support link ${pathname} ${JSON.stringify(params)}`);
      }
    });
  }

  if (route === "/suppliers") {
    [
      "Turn supplier lists into sourcing review.",
      "Start with the supplier information you already have.",
      "Normalize the input",
      "Compare sourcing paths",
      "Prepare the next request",
      "Supplier line review",
      "Equivalent comparison",
      "Quote-ready supplier brief",
      "Useful input",
      "Supplier or brand",
      "Catalog reference",
      "Required documents",
      "Send supplier lines for structured review"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing suppliers review content ${label}`);
      }
    });

    [
      ["/request-quote", { requestType: "product-list-review", sourcePage: "/suppliers", supportPath: "product-matching" }],
      ["/request-quote", { requestType: "quote", sourcePage: "/suppliers", supportPath: "rfq-preparation" }],
      ["/equivalent-finder", { sourcePage: "/suppliers", supportPath: "equivalent-review" }]
    ].forEach(([pathname, params]) => {
      if (!hasHrefWithParams(html, pathname, params)) {
        failures.push(`${route}: missing suppliers contextual link ${pathname} ${JSON.stringify(params)}`);
      }
    });

    ["universal stock", "automatic interchangeability"].forEach((carefulBoundary) => {
      if (!pageText.includes(carefulBoundary)) {
        failures.push(`${route}: missing suppliers cautious boundary ${carefulBoundary}`);
      }
    });
  }

  if (route === "/applications") {
    [
      "Start from the workflow. BioAxis maps the sourcing path.",
      "Choose the application area closest to the work.",
      "Cell Culture",
      "Molecular Biology & PCR",
      "Automation-Compatible Formats",
      "View product lines",
      "Map sourcing request",
      "Review equivalent",
      "Useful workflow context",
      "Workflow or assay type",
      "Current product or supplier line",
      "Documents, samples, quantity, and timing",
      "Have a workflow product list?",
      "Map workflow sourcing"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing applications workflow content ${label}`);
      }
    });

    [
      ["/products/cell-culture", {}],
      ["/request-quote", { requestType: "quote", sourcePage: "/applications", query: "cell culture consumables" }],
      ["/request-quote", { requestType: "equivalent", sourcePage: "/applications", supportPath: "automation-fit" }],
      ["/request-quote", { requestType: "product-list-review", sourcePage: "/applications" }],
      ["/equivalent-finder", { sourcePage: "/applications" }]
    ].forEach(([pathname, params]) => {
      if (!hasHrefWithParams(html, pathname, params)) {
        failures.push(`${route}: missing applications contextual link ${pathname} ${JSON.stringify(params)}`);
      }
    });
  }

  if (route === "/about") {
    [
      "BioAxis turns consumables requests into sourcing paths.",
      "What you can send",
      "A catalog reference, supplier line, product list, workflow note, or rough sourcing need is enough to start.",
      "Structure",
      "Compare",
      "Route",
      "What BioAxis does not claim",
      "without unsupported inventory counts, price guarantees, or final product-validation claims",
      "Start with what you already have.",
      "Send product context",
      "Review equivalent"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing about sourcing-platform content ${label}`);
      }
    });

    [
      ["/request-quote", { requestType: "product-list-review", sourcePage: "/about" }],
      ["/equivalent-finder", { sourcePage: "/about" }]
    ].forEach(([pathname, params]) => {
      if (!hasHrefWithParams(html, pathname, params)) {
        failures.push(`${route}: missing about contextual link ${pathname} ${JSON.stringify(params)}`);
      }
    });

    ["- BioAxis does not", "- Biotech research"].forEach((legacyListPrefix) => {
      if (mainText.includes(legacyListPrefix)) {
        failures.push(`${route}: still renders manual list prefix ${legacyListPrefix}`);
      }
    });
  }

  if (route === "/trust-center") {
    [
      "Documentation review",
      "Supplier screening",
      "Sample-first evaluation",
      "Equivalent review",
      "Document package BioAxis can help organize",
      "Sterility certificate",
      "Supplier specification sheet",
      "Packaging / format information",
      "Compatibility notes when supplier-provided",
      "Contact BioAxis",
      "After a request is successfully stored, BioAxis provides a reference ID for follow-up.",
      "Supplier documents and availability",
      "Selected-line evidence",
      "What BioAxis helps organize",
      "What remains buyer-side",
      "Recurring supply readiness",
      "What BioAxis does not claim",
      "BioAxis does not claim live inventory for every listed product"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing trust-center content ${label}`);
      }
    });
    if (!html.includes('href="/contact#contact-form"')) {
      failures.push(`${route}: Contact BioAxis does not link to the contact form`);
    }
  }

  if (route === "/quality") {
    [
      "Documentation support",
      "Documentation package request",
      "Send the product context and document need together.",
      "Product family or product name",
      "Current supplier or catalog reference",
      "Required documents",
      "Workflow or intended use",
      "Lot, sterility, or sample needs",
      "Purchase timing or recurring usage",
      "without presenting documentation as BioAxis-issued certification",
      "Request documentation package"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing quality documentation content ${label}`);
      }
    });

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "documentation", sourcePage: "/quality", supportPath: "documentation-review" })) {
      failures.push(`${route}: missing contextual documentation support CTA`);
    }

    if (!hasHrefWithParams(html, "/equivalent-finder", { sourcePage: "/quality", supportPath: "equivalent-review" })) {
      failures.push(`${route}: missing quality equivalent review CTA`);
    }

    ["CoASDS", "SDSSterility", "Material informationLot-level"].forEach((concatenatedCopy) => {
      if (mainText.includes(concatenatedCopy)) {
        failures.push(`${route}: documentation list appears concatenated ${concatenatedCopy}`);
      }
    });
  }

  if (route === "/supplier-qualification") {
    [
      "Supplier evidence review before switching or scaling.",
      "What evidence buyers may request",
      "without making unsupported claims or replacing buyer-side qualification",
      "Supplier review request",
      "Send supplier context before committing to a switch.",
      "Supplier or brand under review",
      "Product family or catalog reference",
      "Required documents",
      "Critical specification or workflow",
      "Sample or pilot evaluation need",
      "Recurring usage or backup-source context",
      "Need supplier evidence before a sourcing decision?",
      "Request supplier evidence review",
      "Compare current supplier product"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing supplier qualification content ${label}`);
      }
    });

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "documentation", sourcePage: "/supplier-qualification", supportPath: "documentation-review" })) {
      failures.push(`${route}: missing contextual supplier documentation CTA`);
    }

    if (!hasHrefWithParams(html, "/equivalent-finder", { sourcePage: "/supplier-qualification", supportPath: "equivalent-review" })) {
      failures.push(`${route}: missing supplier equivalent review CTA`);
    }

    ["CoASDS", "SDSSterility", "Material declarationLot traceability"].forEach((concatenatedCopy) => {
      if (mainText.includes(concatenatedCopy)) {
        failures.push(`${route}: supplier evidence list appears concatenated ${concatenatedCopy}`);
      }
    });
  }

  if (route === "/samples") {
    [
      "Start a sample-first review path.",
      "Only your email is required to start.",
      "Request a sample path. BioAxis will follow up by email.",
      "Compare a current supplier product before switching",
      "Plan pilot evaluation before recurring supply"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing low-friction sample copy ${label}`);
      }
    });

    ["Sample request form"].forEach((label) => {
      if (pageText.includes(label)) {
        failures.push(`${route}: still shows generic sample form copy ${label}`);
      }
    });

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "sample" })) {
      failures.push(`${route}: missing sample request CTA`);
    }
    if (!hasHrefWithParams(html, "/equivalent-finder", { requestType: "equivalent" })) {
      failures.push(`${route}: missing equivalent finder CTA`);
    }
  }

  if (route === "/contact") {
    [
      "Ask a sourcing question. Send what you have.",
      "Only your email is required.",
      "Useful context, not required fields.",
      "Send the question as-is.",
      "Current product or supplier line",
      "A messy product list",
      "Message or sourcing question"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing low-friction contact copy ${label}`);
      }
    });

    ["Use this page for quote requests", "What to include"].forEach((label) => {
      if (pageText.includes(label)) {
        failures.push(`${route}: still shows generic contact copy ${label}`);
      }
    });
  }

  if (route === "/workflows") {
    requiredWorkflowStageLabels.forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing workflow stage ${label}`);
      }
    });

    ["Workflow → Product Family Map", "Send us your workflow. We will map the consumables.", "Map my workflow"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing workflow content ${label}`);
      }
    });

    requiredWorkflowCtaLabels.forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing workflow CTA ${label}`);
      }
    });

    if (!pageText.includes("Replace current supplier products with equivalents")) {
      failures.push(`${route}: missing equivalents use case`);
    }

    if (!hasHrefWithParams(html, "/request-quote", { requestType: "product-list-review" })) {
      failures.push(`${route}: missing workflow mapping/product list CTA to request quote`);
    }

    if (!hasHrefWithParams(html, "/equivalent-finder", { requestType: "equivalent" })) {
      failures.push(`${route}: missing equivalent finder CTA`);
    }
  }

  const navs = navBlocks(html);
  if (navs.length < 2) {
    failures.push(`${route}: expected primary and footer navigation`);
  }

  for (const nav of navs) {
    const labels = navLabels(nav);
    const hrefs = navHrefs(nav);

    legacyNavLabels.forEach((legacyLabel) => {
      if (labels.includes(legacyLabel)) {
        failures.push(`${route}: legacy ${legacyLabel} nav/footer label`);
      }
    });

    if (hrefs.includes("/equivalents")) {
      failures.push(`${route}: legacy /equivalents nav link`);
    }
    if (nav.includes('aria-label="Footer navigation"') && !labels.includes("Equivalent review")) {
      failures.push(`${route}: missing Equivalent review footer link`);
    }

    hrefs.filter((href) => href.startsWith("/")).forEach((href) => discoveredNavLinks.add(href));
  }

  const primaryLabels = navLabels(navBlock(html, "Primary navigation"));
  const footerLabels = navLabels(navBlock(html, "Footer navigation"));
  if (route === "/" && primaryLabels.length !== 5) {
    failures.push(`${route}: expected exactly 5 primary nav controls, found ${primaryLabels.length}`);
  }
  if (primaryLabels.includes("Availability Check") && primaryLabels.includes("Products") && primaryLabels.indexOf("Availability Check") > primaryLabels.indexOf("Products")) {
    failures.push(`${route}: Availability Check should appear before Products in primary navigation`);
  }
  requiredPrimaryNavigation.forEach((label) => {
    if (!primaryLabels.includes(label)) {
      failures.push(`${route}: missing primary nav label ${label}`);
    }
  });
  requiredFooterNavigation.forEach((label) => {
    if (!footerLabels.includes(label)) {
      failures.push(`${route}: missing footer nav label ${label}`);
    }
  });

  if (familyPageRoutes.includes(route) && !pageText.includes("Sourcing configuration templates")) {
    failures.push(`${route}: missing Sourcing configuration templates section`);
  }

  if (route === "/products/liquid-handling") {
    ["Choose a Liquid Handling category", "Pipette Tips", "Serological Pipettes", "Common sourcing questions"].forEach((label) => {
      if (!mainText.includes(label)) {
        failures.push(`${route}: missing segment-level category flow content ${label}`);
      }
    });

    if (mainText.includes("Universal Pipette Tips") || mainText.includes("Sourcing options preview")) {
      failures.push(`${route}: segment page exposes family/item-level content too early`);
    }
  }

  if (route === "/products/liquid-handling/pipette-tips") {
    ["Choose a product family", "Buyer decision filters", "Common specifications", "View family"].forEach((label) => {
      if (!mainText.includes(label)) {
        failures.push(`${route}: missing category-level family flow content ${label}`);
      }
    });
  }

  if (familyPageRoutes.includes(route)) {
    ["Sourcing configuration templates", "Buyer checklist"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing family progressive disclosure content ${label}`);
      }
    });

    [
      ["Typical RFQ fields", "Buyer checklist"],
      ["Equivalent review notes", "Equivalent switching considerations"],
      ["Documentation to request", "Documentation checklist"],
      ["Add to list", "Add to sourcing list"]
    ].forEach((options) => {
      if (!options.some((label) => pageText.includes(label))) {
        failures.push(`${route}: missing family progressive disclosure content ${options.join(" or ")}`);
      }
    });

    if (!html.includes('data-family-decision-summary="true"')) {
      failures.push(`${route}: missing compact family decision summary`);
    } else {
      const mainHtml = mainBlock(html);
      const primaryActions = mainHtml.match(/data-sourcing-primary-actions="true"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
      const actionHrefs = hrefsFromHtml(primaryActions).map((href) => new URL(href, baseUrl));
      const parts = canonicalPath.split("/").filter(Boolean);
      if (actionHrefs.length !== 3 || ["quote", "equivalent", "sample"].some((type) => !actionHrefs.some((href) => href.searchParams.get("requestType") === type))) {
        failures.push(`${route}: family hero must have exactly quote, sample, and equivalent primary actions`);
      }
      if (actionHrefs.some((href) => href.pathname !== "/request-quote" || href.searchParams.get("segment") !== parts[1] || href.searchParams.get("category") !== parts[2] || href.searchParams.get("family") !== parts[3])) {
        failures.push(`${route}: family primary action loses taxonomy context`);
      }
      const configurationsIndex = mainHtml.indexOf('data-family-configurations="true"');
      const overviewIndex = mainHtml.indexOf("Family overview");
      if (configurationsIndex < 0 || overviewIndex < configurationsIndex) {
        failures.push(`${route}: configurations must precede generic family overview and checklist`);
      }
      const generalDisclosure = mainHtml.match(/<details\b[^>]*data-general-family-templates="true"[^>]*>/)?.[0];
      if (!generalDisclosure || /\sopen(?:[\s=>])/.test(generalDisclosure)) {
        failures.push(`${route}: general sourcing templates must remain available but collapsed by default`);
      }
    }
  }

  if (segmentProductItemRoutes.includes(route)) {
    ["Compare this target with a current supplier", "Add to sourcing list", "Comparison inputs to consider"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing product item sourcing module ${label}`);
      }
    });

    if (!pageText.includes("Request quote from this template")) {
      failures.push(`${route}: missing low-friction product quote CTA label`);
    }

    for (const section of productItemDetailSections) {
      if (!pageText.includes(section)) {
        failures.push(`${route}: missing product detail section "${section}"`);
      }
    }

    if (route.endsWith("/filtered-200ul-pipette-tips")) {
      if (!html.includes('data-product-specification-group="target"') || !pageText.includes("200 µL") || !pageText.includes("Target")) {
        failures.push(`${route}: exact buyer target specification is not separately identified`);
      }
      if (!html.includes('data-product-specification-group="options"') || !pageText.includes("To confirm")) {
        failures.push(`${route}: optional sourcing parameters are not separated from target specifications`);
      }
      if (!pageText.includes("Supplier details confirmed per request.") || !pageText.includes("pipette or liquid handler model")) {
        failures.push(`${route}: sourcing caveat or product-specific equivalent inputs are missing`);
      }
      if (pageText.includes("Typical buyer cases")) {
        failures.push(`${route}: generic buyer-case copy is repeated on the product detail page`);
      }
    }

    if (route.endsWith("/microcentrifuge-tubes-general") && html.includes('data-product-specification-group="target"')) {
      failures.push(`${route}: general template presents options as a known target specification`);
    }

    const productSlug = route.split("/").at(-1);
    const routeParts = route.split("/").filter(Boolean);
    const [segmentSlug, subcategorySlug, familySlug] = routeParts.slice(1, 4);
    if (!html.includes(`product=${productSlug}`)) {
      failures.push(`${route}: missing RFQ/equivalent links with product query param`);
    }
    if (!html.includes("source=product-page")) {
      failures.push(`${route}: product request CTAs do not mark product-page source`);
    }
    [
      { label: "Request quote", pathname: "/request-quote", params: { requestType: "quote" } },
      { label: "Review equivalent", pathname: "/request-quote", params: { requestType: "equivalent" } },
      { label: "Request sample", pathname: "/request-quote", params: { requestType: "sample" } },
      { label: "Ask for documentation", pathname: "/request-quote", params: { requestType: "documentation" } }
    ].forEach((cta) => {
      if (
        !hasHrefWithParams(html, cta.pathname, {
          ...cta.params,
          segment: segmentSlug,
          subcategory: subcategorySlug,
          family: familySlug,
          product: productSlug
        })
      ) {
        failures.push(`${route}: missing ${cta.label} CTA with full product context`);
      }
    });
  }

  if (route === "/products/liquid-handling/pipette-tips") {
    for (const familyName of [
      "Universal Pipette Tips",
      "Filtered Pipette Tips",
      "Low Retention Pipette Tips",
      "Extended Length Pipette Tips",
      "Sterile Pipette Tips",
      "Reload and Bulk Pipette Tips"
    ]) {
      if (!pageText.includes(familyName)) {
        failures.push(`${route}: missing canonical family name ${familyName}`);
      }
    }
  }

  if (route === "/products/liquid-handling/pipette-tips/universal-pipette-tips/sterile-filtered-universal-pipette-tips") {
    [
      "Sterile Filtered Universal Pipette Tips",
      "Documentation to request",
      "All fields to confirm",
      "Equivalent review notes",
      "Request documents",
      "Start equivalent review",
      "Add to sourcing list"
    ].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing catalog product detail content ${label}`);
      }
    });
  }

  if (route === "/products/cell-culture/cell-culture-media-buffers/classical-media/dmem-high-glucose") {
    ["DMEM High Glucose", "Documentation to request", "All fields to confirm", "Equivalent review notes", "Cell Culture Media & Buffers"].forEach((label) => {
      if (!pageText.includes(label)) {
        failures.push(`${route}: missing DMEM catalog product content ${label}`);
      }
    });
  }

  console.log(`${route}: ok`);
}

const productCategoryLinks = [
  ...new Set(
    [...productsHtml.matchAll(/href="(\/products\/[^"#?]+)"/g)]
      .map((match) => match[1])
      .filter((href) => pathDepth(hrefPath(href)) === 3)
  )
];

const resourceGuideLinks = [
  ...new Set([...resourcesHtml.matchAll(/href="(\/resources\/[^"#?]+)"/g)].map((match) => match[1]))
];

if (productCategoryLinks.length !== 0) {
  failures.push(`/products: overview should not expose category/family links by default, found ${productCategoryLinks.length}`);
}

if (resourceGuideLinks.length !== 12) {
  failures.push(`/resources: expected 12 guide links, found ${resourceGuideLinks.length}`);
}

for (const href of resourceGuideLinks) {
  const response = await fetchReadOnly(new URL(href, baseUrl), { redirect: "manual" });
  if (!response.ok) {
    failures.push(`/resources guide link ${href}: HTTP ${response.status}`);
    continue;
  }

  const html = await response.text();
  const pageText = textOnly(html);
  checkForbiddenVisibleStrings(href, pageText);
  const actionMarkup = html.match(/<div\b[^>]*data-resource-actions="true"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
  const actionLinks = hrefsFromHtml(actionMarkup).map((link) => new URL(link, baseUrl));
  const actionText = textOnly(actionMarkup);
  ["Related products", "Review equivalent", "Request sample", "Prepare RFQ", "Request documents"].forEach((label) => {
    if (!actionText.includes(label)) {
      failures.push(`/resources guide link ${href}: missing guide CTA ${label}`);
    }
  });

  const requestLinks = actionLinks.filter((url) => url.pathname === "/request-quote");
  const sample = requestLinks.find((url) => url.searchParams.get("requestType") === "sample");
  const documentation = requestLinks.find((url) => url.searchParams.get("requestType") === "documentation");
  const rfq = requestLinks.find((url) => ["quote", "product-list-review"].includes(url.searchParams.get("requestType")));
  if (actionLinks.length !== 5 || !actionLinks.some((url) => /^\/products(?:\/|$)/.test(url.pathname) || url.pathname === "/quality")
    || !actionLinks.some((url) => url.pathname === "/equivalent-finder" && url.searchParams.get("sourcePage") === href)
    || [sample, documentation, rfq].some((url) => url?.searchParams.get("sourcePage") !== href)) {
    failures.push(`/resources guide link ${href}: expected one contextual product, equivalent, sample, RFQ and documentation action`);
  }
  if (rfq?.searchParams.get("productName") !== documentation?.searchParams.get("productName")) {
    failures.push(`/resources guide link ${href}: documentation action drops the guide product name`);
  }
}

for (const href of discoveredNavLinks) {
  const response = await fetchReadOnly(new URL(href, baseUrl), { redirect: "manual" });
  if (response.status >= 400) {
    failures.push(`nav link ${href}: HTTP ${response.status}`);
  }
}

for (const query of ["", "?q=filter+tips&q=second&supplier=QA+%2B+A%26B&sourcePage=%2Fsupport&need="]) {
  const legacy = new URL(`/equivalents${query}`, baseUrl);
  const response = await fetchReadOnly(legacy, { redirect: "manual" });
  const location = response.headers.get("location");
  const target = location ? new URL(location, legacy) : null;
  if (![307, 308].includes(response.status) || target?.origin !== legacy.origin || target.pathname !== "/equivalent-finder"
    || JSON.stringify([...target.searchParams]) !== JSON.stringify([...legacy.searchParams])) {
    failures.push(`${legacy.pathname}${query}: expected same-origin equivalent-finder redirect with unchanged parameters, got ${response.status} ${location}`);
  } else {
    console.log(`${legacy.pathname}${query}: ${response.status} -> ${location}`);
  }
}

const rfqRouteSource = await readRequiredProjectFile("src/app/api/rfq/route.ts");
const analyticsRouteSource = await readRequiredProjectFile("src/app/api/analytics/route.ts");
const turnstileConfigRouteSource = await readRequiredProjectFile("src/app/api/turnstile/config/route.ts");
const turnstileServerConfigSource = await readRequiredProjectFile("src/lib/server/rfqTurnstileConfig.ts");
const requestQuoteRouteSource = await readRequiredProjectFile("src/app/api/request-quote/route.ts");
const requestQuotePageSource = await readRequiredProjectFile("src/app/request-quote/page.tsx");
const contactPageSource = await readRequiredProjectFile("src/app/contact/page.tsx");
const submitHelperSource = await readRequiredProjectFile("src/lib/submitBioAxisRequest.ts");
const quoteFormSource = await readRequiredProjectFile("src/components/forms/QuoteRequestForm.tsx");
const contactFormSource = await readRequiredProjectFile("src/components/forms/ContactForm.tsx");
const simpleFormSource = await readRequiredProjectFile("src/components/forms/SimpleRequestForm.tsx");
const sourcingIntakeDirectory = "src/components/forms/sourcing-intake";
const sourcingIntakeFormFiles = [
  "src/components/forms/SourcingIntakeForm.tsx",
  ...(await readdir(resolve(repoRoot, sourcingIntakeDirectory)))
    .filter((filename) => /\.tsx?$/.test(filename))
    .sort()
    .map((filename) => `${sourcingIntakeDirectory}/${filename}`)
];
const sourcingIntakeFormSource = (await Promise.all(sourcingIntakeFormFiles.map(readRequiredProjectFile))).join("\n");
const compactSourcingIntakeSource = await readRequiredProjectFile("src/components/forms/CompactSourcingIntake.tsx");
const sourcingListProviderSource = await readRequiredProjectFile("src/components/sourcing/SourcingListProvider.tsx");
const turnstileWidgetSource = await readRequiredProjectFile("src/components/forms/TurnstileWidget.tsx");
const sitemapResponse = await fetchReadOnly(new URL("/sitemap.xml", baseUrl));
if (!sitemapResponse.ok) {
  failures.push(`/sitemap.xml: expected HTTP 200, got ${sitemapResponse.status}`);
} else if ((await sitemapResponse.text()).includes("-general")) {
  failures.push("/sitemap.xml: contains non-indexable general product templates");
}

const readySupplyEvidenceSource = await readRequiredProjectFile("src/data/readySupplyEvidence.ts");
const requestTypeSelectorSource = await readRequiredProjectFile("src/components/forms/RequestTypeSelector.tsx");
const homePageSource = await readRequiredProjectFile("src/app/page.tsx");
const productsPageSource = await readRequiredProjectFile("src/app/products/page.tsx");
const headerSource = await readRequiredProjectFile("src/components/layout/Header.tsx");
const searchBoxSource = await readRequiredProjectFile("src/components/ui/SearchBox.tsx");
const productNavigationSource = await readRequiredProjectFile("src/data/productNavigation.ts");
const productCategoryCardSource = await readRequiredProjectFile("src/components/products/ProductCategoryCard.tsx");
const catalogTemplatesSource = await readRequiredProjectFile("src/components/products/catalog/CatalogPageTemplates.tsx");
const catalogBrowserSource = await readRequiredProjectFile("src/components/products/catalog/CatalogProductBrowser.tsx");
const segmentTemplateSource = await readRequiredProjectFile("src/components/products/SegmentPageTemplate.tsx");
const categoryTemplateSource = await readRequiredProjectFile("src/components/products/CategoryPageTemplate.tsx");
// Scope category checks so compact family/product renderers cannot mask a legacy category layout.
const catalogCategoryTemplateSource = catalogTemplatesSource.match(/export function CatalogCategoryPage\b[\s\S]*?(?=export function CatalogFamilyPage\b)/)?.[0] ?? "";
const familyTemplateSource = await readRequiredProjectFile("src/components/products/FamilyPageTemplate.tsx");
const productItemTemplateSource = await readRequiredProjectFile("src/components/products/ProductItemPageTemplate.tsx");
const rfqQueueSource = await readRequiredProjectFile("src/lib/server/rfqQueue.ts");
const rfqInternalRouteSource = await readRequiredProjectFile("src/app/api/rfq/internal/route.ts");
const publicTrustProfileSource = await readRequiredProjectFile("src/data/publicTrustProfile.ts");
const trustCenterSource = await readRequiredProjectFile("src/app/trust-center/page.tsx");
const trustEvidenceRegressionSource = await readRequiredProjectFile("scripts/trust-evidence-regression.mjs");
const accessibilityRegressionSource = await readRequiredProjectFile("scripts/accessibility-regression.mjs");
const scientificUnitsRegressionSource = await readRequiredProjectFile("scripts/scientific-units-regression.mjs");
const envExampleSource = await readRequiredProjectFile(".env.example");

if (!rfqRouteSource.includes("export async function POST") || !rfqRouteSource.includes("enqueueRfq")) {
  failures.push("src/app/api/rfq/route.ts: missing RFQ POST route or durable queue write");
}

if (!rfqRouteSource.includes("requestId") || !rfqRouteSource.includes("enqueueRfq") || !rfqRouteSource.includes("alertBioAxisFailure")) {
  failures.push("src/app/api/rfq/route.ts: missing traceable request ID, durable queue, or failure alert path");
}

[
  "export async function GET()",
  "rfqDeliveryReadiness",
  'durableQueue: queueReachable ? "reachable"',
  'antiSpam: antiSpam ? "configured" : "missing"',
  'internalLookup: internalLookup ? "configured" : "missing"',
  '"Cache-Control": "no-store, max-age=0"'
].forEach((marker) => {
  if (!rfqRouteSource.includes(marker)) {
    failures.push(`src/app/api/rfq/route.ts: missing deployment-readiness marker ${marker}`);
  }
});

if (!rfqRouteSource.includes('mode: "durable-queue"') || !rfqRouteSource.includes('{ status: 503 }')) {
  failures.push("src/app/api/rfq/route.ts: missing durable success mode or explicit queue-write failure");
}

if (!["put", 'access: "private"', "allowOverwrite: false", "readQueuedRfq", "BLOB_READ_WRITE_TOKEN"].every((marker) => rfqQueueSource.includes(marker))) {
  failures.push("src/lib/server/rfqQueue.ts: missing private durable queue markers");
}

if (!["BIOAXIS_INTERNAL_API_KEY", "timingSafeEqual", "readQueuedRfq", "listQueuedRfqs", "nextCursor", "authorization"].every((marker) => rfqInternalRouteSource.includes(marker))) {
  failures.push("src/app/api/rfq/internal/route.ts: missing authenticated internal lookup markers");
}

if (!analyticsRouteSource.includes("search_no_result") || !analyticsRouteSource.includes("turnstile_failure") || !analyticsRouteSource.includes('path, "browser"') || !rfqRouteSource.includes('recordBioAxisEvent("rfq_delivery"')) {
  failures.push("Analytics/RFQ routes: missing browser funnel events, forced browser attribution or server delivery instrumentation");
}

if (!requestQuoteRouteSource.includes('export { POST } from "../rfq/route"')) {
  failures.push("src/app/api/request-quote/route.ts: legacy route is not aliased to /api/rfq");
}

[
  'id="contact-form"',
  "order-2 lg:order-1",
  "order-1 scroll-mt-24 lg:order-2"
].forEach((marker) => {
  if (!contactPageSource.includes(marker)) {
    failures.push(`Contact page: missing mobile form-first marker ${marker}`);
  }
});

if (rfqRouteSource.includes("RESEND_API_KEY") || submitHelperSource.includes("RESEND_API_KEY")) {
  failures.push("RFQ implementation: legacy Resend delivery remains in the active path");
}

[
  ["RFQ route", rfqRouteSource, ["getRfqTurnstileConfig", "turnstileToken", "siteverify", "enqueueRfq", "queue_write"]],
  ["Turnstile config route", turnstileConfigRouteSource, ["getRfqTurnstileConfig", "siteKey", "no-store"]],
  ["Turnstile server config", turnstileServerConfigSource, ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "TURNSTILE_SITE_KEY", "CLOUDFLARE_TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY", "unavailable"]],
  ["Turnstile widget", turnstileWidgetSource, ["/api/turnstile/config", "cf-turnstile", "challenges.cloudflare.com/turnstile/v0/api.js", "Verification could not load", "Your entries remain in the form", "This check protects the request form from spam"]],
  ["SourcingIntakeForm", sourcingIntakeFormSource, ["TurnstileWidget", "turnstileToken", "verificationErrorMessage", "turnstileAvailable", "waitingForVerification", "Complete verification to send"]]
].forEach(([label, source, required]) => {
  for (const needle of required) {
    if (!source.includes(needle)) {
      failures.push(`${label}: missing Turnstile anti-spam source marker ${needle}`);
    }
  }
});

["SourcingIntakeForm", "data-sourcing-intake=\"compact\""].forEach((needle) => {
  if (!compactSourcingIntakeSource.includes(needle)) {
    failures.push(`CompactSourcingIntake: missing shared intake marker ${needle}`);
  }
});

if (turnstileWidgetSource.includes("TURNSTILE_SECRET_KEY")) {
  failures.push("Turnstile widget: server secret must not appear in browser-facing code");
}

if (!submitHelperSource.includes('fetch("/api/rfq"')) {
  failures.push("src/lib/submitBioAxisRequest.ts: expected centralized submit helper to post to /api/rfq");
}

[
  "products-segment-dropdown",
  "mobile-products-navigation",
  "aria-expanded",
  "Escape",
  "max-h-[70vh]",
  "w-[340px]",
  "productNavigationSegments",
  'id="mobile-primary-navigation"'
].forEach((label) => {
  if (!headerSource.includes(label)) {
    failures.push(`Header: missing product navigation capability ${label}`);
  }
});

[
  "products-mega-menu",
  "ProductMegaMenu",
  "Product navigation",
  "familyPreviewLimit"
].forEach((label) => {
  if (headerSource.includes(label)) {
    failures.push(`Header: product dropdown still exposes dense catalog content ${label}`);
  }
});

["productTaxonomy.map", "segment.subcategories", "familyLinks", "categories.flatMap"].forEach((label) => {
  if (!productNavigationSource.includes(label)) {
    failures.push(`productNavigation data: missing shared taxonomy-derived field ${label}`);
  }
});

if (productNavigationSource.includes("productCatalogMenuSegments") || productNavigationSource.includes('slug === "documents-compliance"')) {
  failures.push("productNavigation data: still derives header segments from the legacy catalog menu");
}

[
  ["Catalog templates", catalogTemplatesSource, ["CatalogSegmentPage", "CatalogCategoryPage", "CatalogFamilyPage", "CatalogProductPage", "Documentation to request", "Equivalent review notes", "Common buyer questions"]],
  ["Catalog product browser", catalogBrowserSource, ["Configuration type", "Typical RFQ fields", "Documentation to request", "Equivalent review notes", "Best next action", "AddToSourcingListButton"]]
].forEach(([label, source, required]) => {
  for (const needle of required) {
    if (!source.includes(needle)) {
      failures.push(`${label}: missing catalog source marker ${needle}`);
    }
  }
});

["data-product-segment-card=\"compact\"", "data-common-sourcing-request=\"true\"", "Example product types", "buildRequestHref", "Browse families"].forEach((label) => {
  if (!productCategoryCardSource.includes(label)) {
    failures.push(`ProductCategoryCard: missing hover product discovery behavior ${label}`);
  }
});

["data-product-family-disclosure", "SegmentFamilyDisclosure", "Show family links", "Representative families", "Common buyer specs", "Primary applications"].forEach((legacyPattern) => {
  if (productCategoryCardSource.includes(legacyPattern)) {
    failures.push(`ProductCategoryCard: still contains dense product directory content ${legacyPattern}`);
  }
});

["ProductListIntakeHomeSection", "SourcingProblemsSection", "SourceByWorkflowSection", "PopularStartingPointsSection", "MissionSection", "OnePlatformSection"].forEach((legacySection) => {
  if (homePageSource.includes(legacySection)) {
    failures.push(`Home page: still imports dense homepage section ${legacySection}`);
  }
});

[
  ["Products page", productsPageSource, ["ProductCategoryGrid", "Browse BioAxis product lines"]],
  ["Segment template", segmentTemplateSource, ["Choose a", "category", "Common sourcing questions"]],
  ["Category template", categoryTemplateSource, ["Choose a product family", "Buyer decision filters", "Common specifications"]],
  ["Family template", familyTemplateSource, ["Disclosure", "Buyer checklist", "data-family-decision-summary", 'layout="decision"', "Compliance disclaimer", "ProductConfigurationSection"]],
  ["Product item template", productItemTemplateSource, ["Sourcing template details", "Configuration fields to confirm", "AddToSourcingListButton"]],
  ["Request type selector", requestTypeSelectorSource, ["shortRequestTypeLabel", "shortRequestTypeDescription", "min-h-20"]]
].forEach(([label, source, required]) => {
  for (const needle of required) {
    if (!source.includes(needle)) {
      failures.push(`${label}: missing progressive disclosure source marker ${needle}`);
    }
  }
});

for (const [label, source, actionPattern] of [
  ["Category template", categoryTemplateSource, /<SourcingRequestButtonGroup\b[^>]*\blayout="decision"/],
  ["Catalog category template", catalogCategoryTemplateSource, /<ContextActions\b[^>]*\bdecision(?:\s|\/?>)/]
]) {
  for (const marker of [
    'data-category-decision-summary="true"',
    'data-category-families="true"',
    'data-category-guidance="true"',
    "Choose a product family",
    "Buyer decision filters",
    "Common specifications"
  ]) {
    if (!source.includes(marker)) {
      failures.push(`${label}: missing category decision source marker ${marker}`);
    }
  }

  const hero = source.match(/<PageHero\b[^>]*>/)?.[0] ?? "";
  if (!/\scompact(?:\s|>)/.test(hero) || !/\stight(?:\s|>)/.test(hero) || !hero.includes('align="start"')) {
    failures.push(`${label}: expected compact, tight, start-aligned decision hero`);
  }
  if (!actionPattern.test(source)) {
    failures.push(`${label}: expected quote, equivalent, and sample decision actions`);
  }
  const familiesIndex = source.indexOf('data-category-families="true"');
  const guidanceIndex = source.indexOf('data-category-guidance="true"');
  if (familiesIndex < 0 || guidanceIndex < familiesIndex) {
    failures.push(`${label}: family choices must precede category guidance`);
  }
}

if (!catalogCategoryTemplateSource.includes("Product list preview") || !catalogCategoryTemplateSource.includes("<details")) {
  failures.push("Catalog category template: expected a Product list preview disclosure");
}

if (!sourcingIntakeFormSource.includes("emailErrorMessage") || !sourcingIntakeFormSource.includes("data-rfq-mode=\"durable-queue-plus-context\"")) {
  failures.push("SourcingIntakeForm: expected durable-queue-plus-context validation mode");
}

if (!sourcingIntakeFormSource.includes("onFocusCapture={trackIntakeStart}") || sourcingIntakeFormSource.includes('trackBioAxisEvent("rfq_start", { requestId: requestIdRef.current, requestType: normalizedRequestType, hasContext: hasPageContext });')) {
  failures.push("SourcingIntakeForm: rfq_start should begin on first form focus, not mount");
}

["Add more details (optional)", "Request type optional", "<details", "RequestTypeSelector"].forEach((label) => {
  if (!sourcingIntakeFormSource.includes(label)) {
    failures.push(`SourcingIntakeForm: missing collapsed optional detail behavior ${label}`);
  }
});

["selectedRequestType.requiredFields", "universalRequired", "productCategory: \"Product segment / category\""].forEach((legacyPattern) => {
  if (sourcingIntakeFormSource.includes(legacyPattern)) {
    failures.push(`SourcingIntakeForm: still contains legacy required-field logic ${legacyPattern}`);
  }
});

["missingProductErrorMessage", "!state.productInput.trim()", "required={!hasPageContext}"].forEach((legacyPattern) => {
  if (sourcingIntakeFormSource.includes(legacyPattern)) {
    failures.push(`SourcingIntakeForm: still blocks email-only RFQ submission with ${legacyPattern}`);
  }
});

["data-product-context-summary=\"true\"", "data-sourcing-list-summary=\"true\"", "sourcingListItems", "productContext"].forEach((label) => {
  if (!sourcingIntakeFormSource.includes(label)) {
    failures.push(`SourcingIntakeForm: missing low-friction context/source wiring ${label}`);
  }
});

[
  ["SearchBox", searchBoxSource, ["bioaxis:sourcing-list-submission", "window.sessionStorage.setItem", 'params.set("storedInput", "1")', 'params.set("source", "homepage-hero")', 'params.set("handoff", "manual")', 'action={formAction}', "data-native-sourcing-fallback", "product-list-review"]],
  ["SourcingListProvider", sourcingListProviderSource, ["listHandoff: beginSourcingListHandoff(", "bioaxis:sourcing-list-submitted", "handleSubmissionComplete", "removeBrowserStorage", 'source: "sourcing-list"', 'storedInput: "1"', "product-list-review", "Review items before sending.", "Send list for review", "aria-labelledby", "closeButtonRef", "event.key === \"Escape\""]],
  ["Request quote page", requestQuotePageSource, ["usesStoredInput", 'source === "sourcing-list"', 'source === "homepage-hero"', 'first(params?.storedInput) === "1"', 'usesStoredInput ? ""']],
  ["SourcingIntakeForm", sourcingIntakeFormSource, ["bioaxis:sourcing-list-submission", "bioaxis:sourcing-list-submitted", "window.dispatchEvent", "retainUnsubmittedSourcingItems", "sessionProductList", "readBrowserStorage", "productInput: sessionProductList", "restoredSessionInput", "clearStoredSourcingSubmission"]]
].forEach(([label, source, required]) => {
  for (const needle of required) {
    if (!source.includes(needle)) {
      failures.push(`${label}: missing short sourcing-list RFQ handoff marker ${needle}`);
    }
  }
});

if (
  sourcingListProviderSource.includes("productList\n    }") ||
  sourcingListProviderSource.includes("productList,") ||
  sourcingListProviderSource.includes("productList: productList") ||
  searchBoxSource.includes('params.set("productList"')
) {
  failures.push("Sourcing handoff: should not put full product-list submission into the URL query");
}

if (rfqRouteSource.includes("request.name") && rfqRouteSource.includes("Name is required")) {
  failures.push("src/app/api/rfq/route.ts: still requires name");
}

["hasRequestDetail", "Supported request type is required", "Provide a message, product detail"].forEach((legacyPattern) => {
  if (rfqRouteSource.includes(legacyPattern)) {
    failures.push(`src/app/api/rfq/route.ts: still contains legacy blocking validation ${legacyPattern}`);
  }
});

["productContext", "sourcingListItems", "message", "sourcePageUrl"].forEach((label) => {
  if (!rfqRouteSource.includes(label)) failures.push(`src/app/api/rfq/route.ts: missing normalized queue field ${label}`);
});

if (!sourcingIntakeFormSource.includes("submitBioAxisRequest") || !sourcingIntakeFormSource.includes('data-api-endpoint="/api/rfq"')) {
  failures.push("SourcingIntakeForm: expected form to submit through submitBioAxisRequest and declare /api/rfq endpoint");
}

if (!sourcingIntakeFormSource.includes("submitting") || !sourcingIntakeFormSource.includes("setError") || !sourcingIntakeFormSource.includes("submitted")) {
  failures.push("SourcingIntakeForm: missing idle/submitting/success/error state wiring");
}

["createInitialIntakeState", "startAnotherRequest", "setState((current) =>", "email: current.email", "retainUnsubmittedSourcingItems"].forEach((label) => {
  if (!sourcingIntakeFormSource.includes(label)) {
    failures.push(`SourcingIntakeForm: missing clean follow-up request reset behavior ${label}`);
  }
});

for (const [label, source] of [
  ["QuoteRequestForm", quoteFormSource],
  ["ContactForm", contactFormSource],
  ["SimpleRequestForm", simpleFormSource]
]) {
  if (!source.includes("SourcingIntakeForm")) {
    failures.push(`${label}: expected wrapper to use SourcingIntakeForm`);
  }
}

[
  "Request received and stored for BioAxis review.",
  "We couldn't confirm that your request was saved. Your entries are still here. Retry using this reference."
].forEach((message) => {
  if (!submitHelperSource.includes(message)) {
    failures.push(`src/lib/submitBioAxisRequest.ts: missing UI state message "${message}"`);
  }
});

const envLines = envExampleSource
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));
const envMap = new Map(envLines.map((line) => {
  const equalsIndex = line.indexOf("=");
  return equalsIndex === -1 ? [line, ""] : [line.slice(0, equalsIndex), line.slice(equalsIndex + 1)];
}));

[
  "BLOB_READ_WRITE_TOKEN",
  "BIOAXIS_INTERNAL_API_KEY",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
  "TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
  "POSTHOG_API_KEY",
  "POSTHOG_HOST",
  "BIOAXIS_ALERT_WEBHOOK_URL",
  "NEXT_PUBLIC_BIOAXIS_LEGAL_NAME",
  "NEXT_PUBLIC_BIOAXIS_LEGAL_EVIDENCE",
  "NEXT_PUBLIC_BIOAXIS_OPERATING_REGION",
  "NEXT_PUBLIC_BIOAXIS_OPERATING_EVIDENCE",
  "NEXT_PUBLIC_BIOAXIS_BUSINESS_EMAIL",
  "NEXT_PUBLIC_BIOAXIS_CONTACT_EVIDENCE",
  "NEXT_PUBLIC_BIOAXIS_RESPONSE_TARGET",
  "NEXT_PUBLIC_BIOAXIS_RESPONSE_EVIDENCE",
  "NEXT_PUBLIC_BIOAXIS_EVIDENCE_AS_OF"
].forEach((name) => {
  if (!envMap.has(name)) {
    failures.push(`.env.example: missing ${name}`);
  }
});

if (envMap.get("TURNSTILE_SECRET_KEY")) {
  failures.push(".env.example: TURNSTILE_SECRET_KEY should be blank");
}

if ([...envMap.keys()].some((name) => name.includes("RESEND"))) {
  failures.push(".env.example: must not include legacy Resend variables");
}

[
  "isPublishableEvidenceDate",
  "implementationEvidenceAsOf",
  "isEnterpriseDomainEmail",
  "isMeasurableResponseTarget",
  "consumerEmailDomains",
  "NEXT_PUBLIC_BIOAXIS_LEGAL_EVIDENCE",
  "NEXT_PUBLIC_BIOAXIS_OPERATING_EVIDENCE",
  "NEXT_PUBLIC_BIOAXIS_CONTACT_EVIDENCE",
  "NEXT_PUBLIC_BIOAXIS_RESPONSE_EVIDENCE",
  "publicTrustEvidenceSummary",
  "Not published."
].forEach((marker) => {
  if (!publicTrustProfileSource.includes(marker)) {
    failures.push(`Public trust evidence: missing verification gate ${marker}`);
  }
});

if (
  !trustCenterSource.includes("Business and service information")
  || !trustCenterSource.includes("not currently listed publicly")
  || !trustCenterSource.includes("Contact BioAxis")
  || !trustCenterSource.includes("Use the Contact BioAxis form to request business information before proceeding.")
  || !trustCenterSource.includes("Not listed publicly")
  || trustCenterSource.includes("Not published:")
  || trustCenterSource.includes("owner-approved evidence")
  || trustCenterSource.includes("Identity and service commitments:")
  || trustCenterSource.includes("Implementation review date:")
) {
  failures.push("Trust Center: missing buyer-facing business information or exposing internal verification diagnostics");
}

[
  "empty configuration fails closed",
  "facts without evidence remain unpublished",
  "consumer email is not an enterprise contact",
  "non-measurable response target remains unpublished",
  "invalid calendar date fails closed",
  "future evidence date fails closed",
  "complete evidence publishes all required facts"
].forEach((marker) => {
  if (!trustEvidenceRegressionSource.includes(marker)) {
    failures.push(`Trust evidence regression: missing case ${marker}`);
  }
});

[
  "checkMobileSearchFunnel",
  "checkFamilyDecisionPages",
  "mobile search does not retain the submitted query",
  "390px search does not expose a first-result action in the initial viewport",
  "mobile menu remains expanded after search navigation"
].forEach((marker) => {
  if (!accessibilityRegressionSource.includes(marker)) {
    failures.push(`Accessibility regression: missing mobile search gate ${marker}`);
  }
});

[
  "ariaSnapshot",
  "hiddenFromAccessibility",
  "screen-reader text does not preserve the exact scientific unit"
].forEach((marker) => {
  if (!scientificUnitsRegressionSource.includes(marker)) {
    failures.push(`Scientific-unit regression: missing accessibility-tree gate ${marker}`);
  }
});

["readySupplyEvidenceRows", "SelectedLineRegistryRecord", "selectedLineRegistry", "No public real-time inventory feed", "No guaranteed lead time or shipment promise"].forEach((label) => {
  if (!readySupplyEvidenceSource.includes(label)) {
    failures.push(`Availability Check evidence source: missing ${label}`);
  }
});

if (/^https?:\/\/(localhost|127\.0\.0\.1)/.test(baseUrl)) {
  const durableWriteEnabled = process.env.SMOKE_DURABLE_WRITE === "1";

  if (durableWriteEnabled) {
    const rfqResponse = await fetch(new URL("/api/rfq", baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        email: "smoke@example.com",
        requestType: "quote",
        productContext: {
          requestType: "quote",
          productName: "Filtered 200 µL Pipette Tips",
          productFamily: "Filtered Pipette Tips",
          productCategory: "Pipette Tips",
          productSegment: "Liquid Handling",
          productUrl: "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips",
          sourcePageUrl: "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips",
          relevantSpecs: ["nominal volume: 200 µL"],
          documentationNotes: ["DNase/RNase-free statement"],
          timestamp: "smoke-test"
        },
        sourcingListItems: [
          {
            title: "Filtered 200 µL Pipette Tips",
            href: "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips",
            segmentTitle: "Liquid Handling",
            categoryTitle: "Pipette Tips",
            familyTitle: "Filtered Pipette Tips",
            productTitle: "Filtered 200 µL Pipette Tips",
            quantity: "1 case",
            currentSupplier: "Current supplier",
            catalogNumber: "ABC-200",
            equivalentNeeded: true,
            sampleNeeded: false,
            documentationNeeded: true,
            sourcePageUrl: "/products/liquid-handling/pipette-tips/filtered-pipette-tips/filtered-200ul-pipette-tips",
            addedAt: "smoke-test"
          }
        ]
      })
    });
    const payload = await rfqResponse.json();

    if (!rfqResponse.ok || payload?.ok !== true) {
      failures.push(`/api/rfq: expected success, got ${rfqResponse.status}`);
    } else {
      console.log(`/api/rfq: ${payload.mode ?? "ok"} ${payload.referenceId ?? ""}`.trim());

      const replayResponse = await fetch(new URL("/api/rfq", baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: payload.referenceId,
          email: "must-not-overwrite@example.com",
          requestType: "quote",
          message: "Idempotency replay: the original durable record must remain immutable."
        })
      });
      const replayPayload = await replayResponse.json();

      if (!replayResponse.ok || replayPayload?.ok !== true || replayPayload?.replayed !== true) {
        failures.push(`/api/rfq replay: expected immutable idempotent success, got ${replayResponse.status}`);
      }
    }

    const emailOnlyResponse = await fetch(new URL("/api/rfq", baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        email: "email-only@example.com"
      })
    });
    const emailOnlyPayload = await emailOnlyResponse.json();

    if (emailOnlyResponse.status !== 400 || !emailOnlyPayload?.error) {
      failures.push(`/api/rfq: email without a sourcing need must return 400, got ${emailOnlyResponse.status}`);
    }
  } else {
    console.log("/api/rfq durable writes: skipped (set SMOKE_DURABLE_WRITE=1 for explicit queue-write coverage)");
  }

  const missingEmailResponse = await fetch(new URL("/api/rfq", baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      requestType: "quote",
      productContext: {
        productName: "Filtered 200 µL Pipette Tips"
      }
    })
  });
  if (missingEmailResponse.status !== 400) {
    failures.push(`/api/rfq missing email: expected HTTP 400, got ${missingEmailResponse.status}`);
  }

  const invalidEmailResponse = await fetch(new URL("/api/rfq", baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      email: "not-an-email",
      requestType: "quote"
    })
  });
  if (invalidEmailResponse.status !== 400) {
    failures.push(`/api/rfq invalid email: expected HTTP 400, got ${invalidEmailResponse.status}`);
  }

  const honeypotResponse = await fetch(new URL("/api/rfq", baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      email: "smoke@example.com",
      requestType: "quote",
      website: "filled"
    })
  });
  const honeypotPayload = await honeypotResponse.json();
  if (!honeypotResponse.ok || honeypotPayload?.mode !== "honeypot") {
    failures.push(`/api/rfq honeypot: expected silent honeypot success, got ${honeypotResponse.status}`);
  }

  const analyticsResponse = await fetch(new URL("/api/analytics", baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "search", path: "/products", properties: { queryLength: 4 } })
  });
  const analyticsPayload = await analyticsResponse.json();
  if (!analyticsResponse.ok || analyticsPayload?.ok !== true) {
    failures.push(`/api/analytics: expected accepted event, got ${analyticsResponse.status}`);
  }

  for (const name of ["rfq_delivery", "rfq_queue_write_succeeded", "rfq_queue_write_failed"]) {
    const reservedResponse = await fetch(new URL("/api/analytics", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, properties: { eventOrigin: "server", qa: true } })
    });
    if (reservedResponse.status !== 400) failures.push(`/api/analytics: reserved event ${name} accepted (${reservedResponse.status})`);
  }

  const legacyResponse = await fetch(new URL("/api/request-quote", baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      name: "Smoke Test",
      email: "smoke@example.com",
      company: "BioAxis QA",
      requestType: "contact",
      message: "Local smoke test for legacy RFQ compatibility.",
      website: durableWriteEnabled ? "" : "filled"
    })
  });
  const legacyPayload = await legacyResponse.json();

  const legacyModeMatches = durableWriteEnabled ? legacyPayload?.mode === "durable-queue" : legacyPayload?.mode === "honeypot";
  if (!legacyResponse.ok || legacyPayload?.ok !== true || !legacyModeMatches) {
    failures.push(`/api/request-quote: expected compatibility success, got ${legacyResponse.status}`);
  } else {
    console.log(`/api/request-quote: ${legacyPayload.mode ?? "ok"} ${legacyPayload.referenceId ?? ""}`.trim());
  }
}

for (const [pathname, expectedContentType] of [
  ["/favicon.ico", "image/x-icon"],
  ["/icon.png", "image/png"],
  ["/apple-icon.png", "image/png"],
  ["/images/bioaxis-social-preview.jpg", "image/jpeg"],
  ["/manifest.webmanifest", "application/manifest+json"]
]) {
  const response = await fetchReadOnly(new URL(pathname, baseUrl));
  const contentType = response.headers.get("content-type") ?? "";

  if (!response.ok) {
    failures.push(`${pathname}: HTTP ${response.status}`);
  } else if (!contentType.includes(expectedContentType)) {
    failures.push(`${pathname}: expected ${expectedContentType}, got ${contentType || "no content type"}`);
  }
}

if (failures.length > 0) {
  console.error("\nSmoke test failed:");
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log("\nSmoke test passed.");
