import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { ComponentProps } from "react";
import { JsonLd } from "@/components/seo/StructuredData";
import { createBreadcrumbStructuredData } from "@/lib/structuredData";
import { SourcingRequestLink } from "./SourcingRequestLink";

export type BreadcrumbItem = {
  label: string;
  href?: string;
};

type BreadcrumbsProps = {
  items: BreadcrumbItem[];
};

function BreadcrumbLink(props: ComponentProps<typeof SourcingRequestLink>) {
  if (props.href === "/products" || props.href.startsWith("/products/")) {
    return <SourcingRequestLink {...props} preserveProductQuery preserveProductList={false} />;
  }
  return <Link href={props.href} className={props.className}>{props.children}</Link>;
}

export function Breadcrumbs({ items }: BreadcrumbsProps) {
  const parent = [...items].reverse().find((item) => item.href);
  return (
    <>
      <JsonLd data={createBreadcrumbStructuredData(items)} />
      <nav aria-label="Breadcrumb" className="page-container pt-4 sm:pt-8">
        {parent?.href ? <BreadcrumbLink href={parent.href} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-bioaxis-accent sm:hidden"><ArrowLeft aria-hidden="true" size={16} />{parent.label}</BreadcrumbLink> : null}
        <ol className="hidden flex-wrap items-center gap-2 text-xs font-semibold text-bioaxis-dim sm:flex" data-full-breadcrumb="true">
        {items.map((item, index) => (
          <li key={`${item.label}-${index}`} className="flex items-center gap-2">
            {item.href ? (
              <BreadcrumbLink href={item.href} className="transition hover:text-bioaxis-accent">
                {item.label}
              </BreadcrumbLink>
            ) : (
              <span className="text-bioaxis-steel">{item.label}</span>
            )}
            {index < items.length - 1 ? <span aria-hidden="true">/</span> : null}
          </li>
        ))}
        </ol>
      </nav>
    </>
  );
}
