import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, X } from "lucide-react";
import { productTaxonomy } from "@/data/productTaxonomy";
import { buildEquivalentFinderHref, buildRequestHref } from "@/lib/productRequestHref";
import { filterSourcingConfigurations, getSourcingConfigurations, sourcingFilterBrief, type SourcingTargetFilters, type SourcingConfiguration } from "@/lib/server/sourcingConfigurations";
import { SourcingFiltersDisclosure } from "./SourcingFiltersDisclosure";
import { SourcingScopeFields } from "./SourcingScopeFields";

const filterLabels = { volume: "Volume", barrier: "Barrier", sterility: "Sterility", packaging: "Packaging" };
const removeFilterClass = "inline-flex min-h-11 max-w-full items-center gap-1.5 border border-bioaxis-line bg-bioaxis-panel px-2 text-bioaxis-accent hover:underline";

function uniqueOptions(values: readonly string[]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = value.toLowerCase().replace(/[µμ]/g, "u").trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function configurationScopes(rows: SourcingConfiguration[]) {
  const lines = new Map(productTaxonomy.map((line) => [line.slug, {
    slug: line.slug,
    title: line.title,
    categories: line.subcategories.map(({ slug, title }) => ({ slug, title }))
  }]));

  for (const row of rows) {
    const category = { slug: row.category, title: row.categoryTitle };
    const line = lines.get(row.segment);
    if (!line) lines.set(row.segment, { slug: row.segment, title: row.segmentTitle, categories: [category] });
    else if (!line.categories.some(({ slug }) => slug === category.slug)) line.categories.push(category);
  }

  return [...lines.values()];
}

export function SourcingConfigurationBrowser({ filters }: { filters: SourcingTargetFilters }) {
  const rows = getSourcingConfigurations();
  const scopeOptions = configurationScopes(rows);
  const sourceParams = new URLSearchParams({ view: "configurations" });
  for (const [key, value] of Object.entries(filters)) if (value) sourceParams.set(key, typeof value === "boolean" ? "1" : value);
  const selectedLine = scopeOptions.find((line) => line.slug === filters.segment);
  if (selectedLine && filters.category) {
    const containsCategory = selectedLine.categories.some((category) => category.slug === filters.category);
    const belongsToAnotherLine = scopeOptions.some((line) => line.slug !== selectedLine.slug && line.categories.some((category) => category.slug === filters.category));
    if (!containsCategory && belongsToAnotherLine) {
      // Native GET submission can retain the previous line's category without JavaScript.
      sourceParams.delete("category");
      redirect(`/products?${sourceParams}`);
    }
  }
  const results = filterSourcingConfigurations(rows, filters);
  const unconfirmedCount = results.filter((row) => row.unconfirmedFilters.length > 0).length;
  const exactCount = results.length - unconfirmedCount;
  const resultSummary = unconfirmedCount
    ? `${exactCount} exact ${exactCount === 1 ? "match" : "matches"}; ${unconfirmedCount} ${unconfirmedCount === 1 ? "target" : "targets"} with fields to confirm`
    : `${results.length} matching sourcing ${results.length === 1 ? "target" : "targets"}`;
  const reviewableCount = !results.length && !filters.includeUnconfirmed
    ? filterSourcingConfigurations(rows, { ...filters, includeUnconfirmed: true }).length
    : 0;
  const reviewParams = new URLSearchParams(sourceParams);
  reviewParams.set("includeUnconfirmed", "1");
  const exactParams = new URLSearchParams(sourceParams);
  exactParams.delete("includeUnconfirmed");
  const brief = sourcingFilterBrief(filters);
  const valuesFor = (key: string[]) => [...new Set(rows.flatMap((row) => row.fields.filter((field) => key.includes(field.key) && field.status === "target").map((field) => field.value)))].sort();
  const selectedCategory = (selectedLine ? selectedLine.categories : scopeOptions.flatMap((line) => line.categories))
    .find((category) => category.slug === filters.category);
  const activeFilters = ([
    ["q", "Search", filters.q], ["segment", "Product line", selectedLine?.title ?? filters.segment],
    ["category", "Category", selectedCategory?.title ?? filters.category], ["volume", filterLabels.volume, filters.volume],
    ["barrier", filterLabels.barrier, filters.barrier], ["sterility", filterLabels.sterility, filters.sterility],
    ["packaging", filterLabels.packaging, filters.packaging]
  ] as const).filter(([, , value]) => Boolean(value));
  const noResultRequest = new URLSearchParams({ requestType: "quote", sourcePage: `/products?${sourceParams}`, productList: brief || "Help define a consumables sourcing configuration" });
  if (filters.segment) noResultRequest.set("segment", filters.segment);
  if (filters.category) noResultRequest.set("category", filters.category);
  const filteredHref = (destination: string, requestBrief: string) => {
    const url = new URL(destination, "https://bioaxis.local");
    if (requestBrief) url.searchParams.set("productList", requestBrief);
    if (filters.q) url.searchParams.set("q", filters.q);
    if (url.pathname.startsWith("/products/")) url.searchParams.set("configurationFilters", sourceParams.toString());
    return `${url.pathname}${url.search}`;
  };
  const renderRow = (row: (typeof results)[number]) => {
    const pending = row.unconfirmedFilters.length
      ? `Selected fields to confirm: ${row.unconfirmedFilters.map((field) => filterLabels[field]).join(", ")}`
      : "";
    const requestBrief = [brief, pending].filter(Boolean).join("\n");
    const detailsHref = filteredHref(row.href, requestBrief);
    const context = { segment: row.segment, category: row.category, family: row.family, product: row.product, sourcePage: row.href };

    return <article key={row.href} className="border-b border-bioaxis-line py-6" data-sourcing-target="true">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-bioaxis-muted"><span>Sourcing target</span>{pending ? <span data-sourcing-unconfirmed="true">{pending}</span> : null}</div>
      <h2 className="mt-2"><Link href={detailsHref} className="hover:text-bioaxis-accent">{row.title}</Link></h2>
      <p className="helper-text mt-2 text-bioaxis-muted">{row.segmentTitle} / {row.categoryTitle} / {row.familyTitle}</p>
      <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">{row.fields.slice(0, 4).map((field) => <div key={field.key} className="flex gap-2"><dt className="font-medium">{field.label}:</dt><dd>{field.status === "target" ? `${field.value} · Target` : "To confirm"}</dd></div>)}</dl>
      <div className="mt-5 flex flex-wrap items-center gap-5"><Link href={detailsHref} className="action-primary">Configure request<ArrowRight aria-hidden="true" size={16} /></Link>
        <Link href={filteredHref(buildRequestHref(context), requestBrief)} className="inline-flex min-h-11 items-center text-sm font-medium text-bioaxis-accent underline underline-offset-4">Request a quote</Link>
        {brief ? <Link href={filteredHref(buildEquivalentFinderHref(context), requestBrief)} className="inline-flex min-h-11 items-center text-sm font-medium text-bioaxis-accent underline underline-offset-4">Review equivalent</Link> : null}</div>
    </article>;
  };
  return <section className="page-container section-space" data-sourcing-target-browser="true">
    <Link href="/products" className="inline-flex min-h-11 items-center text-sm font-medium text-bioaxis-accent">Back to all product lines</Link>
    <h1 className="mt-4">Find a sourcing configuration.</h1>
    <p className="mt-4 max-w-2xl text-bioaxis-muted">Compare buyer targets, not live supplier listings. Specifications, compatibility and availability are confirmed per request.</p>
    <div className="mt-8 grid gap-8 lg:grid-cols-[260px_minmax(0,1fr)]">
      <SourcingFiltersDisclosure><form key={sourceParams.toString()} action="/products" method="get" className="pb-5 pt-3" aria-label="Filter sourcing targets">
        <input type="hidden" name="view" value="configurations" />
        <label className="block text-sm font-medium">Product or reference<input type="search" name="q" defaultValue={filters.q} className="field-focus mt-2 block min-h-11 w-full border bg-white px-3" /></label>
        <SourcingScopeFields segment={filters.segment} category={filters.category} options={scopeOptions} />
        <label className="mt-5 block text-sm font-medium">Volume target
          <input name="volume" list="sourcing-volume-options" defaultValue={filters.volume} placeholder="e.g. 300 µL" autoComplete="off" className="field-focus mt-2 block min-h-11 w-full border bg-white px-2" />
        </label>
        <datalist id="sourcing-volume-options">{uniqueOptions(valuesFor(["nominal volume", "volume", "capacity"])).map((value) => <option key={value} value={value} />)}</datalist>
        {([{ name: "barrier", label: "Barrier target", keys: ["filter barrier"], requirements: ["Filtered", "Non-filtered"] }, { name: "sterility", label: "Sterility target", keys: ["sterility"], requirements: ["Sterile", "Non-sterile"] }, { name: "packaging", label: "Packaging target", keys: ["packaging"], requirements: ["Racked", "Reload", "Bulk"] }] as const).map((filter) => <label key={filter.name} className="mt-5 block text-sm font-medium">{filter.label}<select name={filter.name} defaultValue={filters[filter.name] ?? ""} className="field-focus mt-2 block min-h-11 w-full border bg-white px-2"><option value="">Any / not specified</option>{uniqueOptions([...(filters[filter.name] ? [filters[filter.name]!] : []), ...filter.requirements, ...valuesFor([...filter.keys])]).map((value) => <option key={value} value={value}>{value}</option>)}</select></label>)}
        <p className="helper-text mt-4 text-bioaxis-muted">Filters describe your requirement, not confirmed supply.</p>
        <label className="mt-5 flex min-h-11 items-start gap-3 text-sm"><input type="checkbox" name="includeUnconfirmed" value="1" defaultChecked={filters.includeUnconfirmed} className="mt-1" /><span>Also show targets whose selected fields need confirmation</span></label>
        <button className="action-primary mt-5 w-full" type="submit">Apply filters</button>
      </form></SourcingFiltersDisclosure>
      <div className="min-w-0">
        {activeFilters.length || filters.includeUnconfirmed ? <div className="mb-3 border-b border-bioaxis-line pb-3">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <p className="text-sm font-semibold text-bioaxis-text">Applied filters</p>
            <Link href="/products?view=configurations" className="inline-flex min-h-11 items-center text-sm font-medium text-bioaxis-accent underline underline-offset-4">Clear filters</Link>
          </div>
          <ul aria-label="Applied filters" className="flex flex-wrap items-center gap-1.5 text-xs text-bioaxis-steel">
            {activeFilters.map(([key, label, value]) => {
              const remaining = new URLSearchParams(sourceParams);
              remaining.delete(key);
              const removeLabel = `Remove ${label}: ${value}`;
              return <li key={key} className="max-w-full">
                <Link href={`/products?${remaining}`} aria-label={removeLabel} title={removeLabel} className={removeFilterClass}>
                  <span className="[overflow-wrap:anywhere]"><span className="font-medium">{label}:</span>{" "}{value}</span><X aria-hidden="true" size={14} className="shrink-0" />
                </Link>
              </li>;
            })}
            {filters.includeUnconfirmed ? <li className="max-w-full">
              <Link href={`/products?${exactParams}`} aria-label="Exclude targets with fields to confirm" title="Exclude targets with fields to confirm" className={removeFilterClass}>
                <span>Include: Fields to confirm</span><X aria-hidden="true" size={14} className="shrink-0" />
              </Link>
            </li> : null}
          </ul>
        </div> : null}
        <p role="status" className="text-bioaxis-muted">{resultSummary}; {rows.length} specific templates in this view. These are not verified supplier SKUs.</p>
        {results.length ? <>{results.slice(0, 6).map(renderRow)}{results.length > 6 ? <details className="mt-6 border-t border-bioaxis-line"><summary className="min-h-11 cursor-pointer py-3 font-medium text-bioaxis-accent">Show {results.length - 6} more targets</summary>{results.slice(6).map(renderRow)}</details> : null}</> : <div className="py-10">
          <h2>No exact target matches these filters.</h2>
          <p className="mt-4 max-w-xl text-bioaxis-muted">This does not establish supplier availability. Send the requirement for a sourcing review.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href={`/request-quote?${noResultRequest}`} className="action-primary">Send this requirement</Link>
            {reviewableCount ? <Link href={`/products?${reviewParams}`} className="action-secondary">
              Show {reviewableCount} {reviewableCount === 1 ? "target" : "targets"} with fields to confirm
            </Link> : null}
          </div>
        </div>}
      </div>
    </div>
  </section>;
}
