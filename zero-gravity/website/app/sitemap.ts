import type { MetadataRoute } from "next";
import { docPages } from "@/lib/docs";
import { navItems } from "@/lib/nav";
import { site } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const paths = ["/", ...navItems.map((n) => n.href), ...docPages.map((d) => `/docs/${d.slug}`)];
  return [...new Set(paths)].map((p) => ({ url: `${site.url}${p === "/" ? "" : p}` }));
}
