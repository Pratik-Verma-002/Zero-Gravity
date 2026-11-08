export interface NavItem {
  label: string;
  href: string;
}

export const navItems: NavItem[] = [
  { label: "Features", href: "/features" },
  { label: "Docs", href: "/docs" },
  { label: "Install", href: "/installation" },
  { label: "Releases", href: "/releases" },
  { label: "Roadmap", href: "/roadmap" },
];
