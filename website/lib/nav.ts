export interface NavItem {
  label: string;
  href: string;
}

/** Every top-level route. The header, footer and sitemap all read this list. */
export const navItems: NavItem[] = [
  { label: "Home", href: "/" },
  { label: "Features", href: "/features" },
  { label: "Docs", href: "/docs" },
  { label: "Install", href: "/installation" },
  { label: "Integrations", href: "/integrations" },
  { label: "Roadmap", href: "/roadmap" },
  { label: "Releases", href: "/releases" },
];
