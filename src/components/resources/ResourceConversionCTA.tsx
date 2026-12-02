import Link from "next/link";
import type { ResourceArticle } from "@/data/resourceArticles";
import { bioAxisSiteUrl } from "@/lib/siteMetadata";

type ResourceActions = Pick<ResourceArticle, "slug" | "productHref" | "equivalentHref" | "sampleHref" | "rfqHref">;

export function ResourceConversionCTA({ article }: { article: ResourceActions }) {
  const sourcePage = `/resources/${article.slug}`;
  const rfq = new URL(article.rfqHref, bioAxisSiteUrl);
  rfq.searchParams.set("sourcePage", sourcePage);
  const docs = new URL(rfq);
  docs.searchParams.set("requestType", "documentation");
  docs.searchParams.set("type", "documentation");
  if (rfq.searchParams.get("requestType") === "documentation") {
    rfq.searchParams.set("requestType", "product-list-review");
    rfq.searchParams.set("type", "product-list");
  }
  const sample = new URL(article.sampleHref, bioAxisSiteUrl);
  sample.searchParams.set("sourcePage", sourcePage);
  const equivalent = new URL(article.equivalentHref, bioAxisSiteUrl);
  equivalent.searchParams.set("sourcePage", sourcePage);
  const actions = [
    { label: "Prepare RFQ", href: `${rfq.pathname}${rfq.search}`, primary: true },
    { label: "Related products", href: article.productHref },
    { label: "Review equivalent", href: `${equivalent.pathname}${equivalent.search}` },
    { label: "Request sample", href: `${sample.pathname}${sample.search}` },
    { label: "Request documents", href: `${docs.pathname}${docs.search}` }
  ];
  return (
    <section className="mt-12 border border-bioaxis-line bg-bioaxis-panel p-6">
      <p className="text-sm font-semibold  text-bioaxis-accent">Sourcing next step</p>
      <h2 className="mt-3 text-2xl font-semibold  text-bioaxis-text">Need sourcing help for this category?</h2>
      <p className="mt-4 text-sm leading-6 text-bioaxis-muted">
        Send the current supplier line, catalog reference, or product list. BioAxis can help structure equivalent options, documents, samples, and quote next steps.
      </p>
      <div data-resource-actions="true" className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {actions.map((action) => (
          <Link
            key={action.label}
            href={action.href}
            className={[
              "inline-flex min-h-11 items-center justify-center border px-4 text-xs font-semibold  transition",
              action.primary
                ? "border-bioaxis-accent bg-bioaxis-accent text-bioaxis-black hover:bg-transparent hover:text-bioaxis-accent"
                : "border-bioaxis-line text-bioaxis-steel hover:border-bioaxis-accent hover:text-bioaxis-accent"
            ].join(" ")}
          >
            {action.label}
          </Link>
        ))}
      </div>
    </section>
  );
}
