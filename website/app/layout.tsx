import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { site } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(site.url),
  title: {
    default: `${site.name}: ${site.tagline}`,
    template: `%s · ${site.name}`,
  },
  description: site.description,
  applicationName: site.name,
  keywords: ["AI coding", "terminal", "CLI", "TypeScript", "zg", "developer tools"],
  openGraph: {
    type: "website",
    siteName: site.name,
    title: `${site.name}: ${site.tagline}`,
    description: site.description,
    url: "/",
    images: [{ url: "/og.jpg", width: 1200, height: 630, alt: "ZERO GRAVITY: an independent AI coding terminal" }],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/og.jpg"],
    title: `${site.name}: ${site.tagline}`,
    description: site.description,
  },
  alternates: { canonical: "/" },
};

export const viewport: Viewport = {
  themeColor: "#03060f",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">
        <div className="ambient" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <Header />
        <main id="main" className="mx-auto max-w-6xl px-4 pt-24 sm:px-6 lg:pt-32">
          {children}
        </main>
        <Footer />
      </body>
    </html>
  );
}
