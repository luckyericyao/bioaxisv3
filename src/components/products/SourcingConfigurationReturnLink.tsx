"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

const filterKeys = ["q", "segment", "category", "volume", "barrier", "sterility", "packaging"] as const;

export function SourcingConfigurationReturnLink() {
  const raw = useSearchParams()?.get("configurationFilters");
  if (!raw) return null;

  const origin = new URLSearchParams(raw);
  if (origin.get("view") !== "configurations") return null;

  const filters = new URLSearchParams({ view: "configurations" });
  for (const key of filterKeys) {
    const value = origin.get(key);
    if (value) filters.set(key, value);
  }
  if (origin.get("includeUnconfirmed") === "1") filters.set("includeUnconfirmed", "1");

  return <Link href={`/products?${filters}`} className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-bioaxis-accent underline underline-offset-4">
    Back to filtered targets
  </Link>;
}
