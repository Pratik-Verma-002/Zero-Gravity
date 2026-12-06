# Website redesign: Liquid Glass (frontend only)

Scope: `website/` only. No CLI, provider, MCP, plugin, agent, memory or permission code was touched, and nothing was deployed.

## What was inspected first
Next.js 15 (App Router), React 19, Tailwind CSS 4 (`@theme` tokens in `app/globals.css`), no UI library. Routes: `/`, `/features`, `/docs`, `/docs/[slug]` (9 pages), `/installation`, `/releases`, `/roadmap`. Facts live in `lib/site.ts`, `lib/docs.ts`, `lib/features.ts`, `lib/platforms.ts`, `lib/roadmap.ts`, `lib/releases.ts`. Vercel: `vercel.json` only sets the framework. All routes, metadata, `robots.ts`, `sitemap.ts`, favicon, 404 and error pages were kept.

## Liqui decision
Liqui (React 18/19, Tailwind 4, Base UI, `@liqui-design/glass`, installed through the shadcn registry) looks compatible with this stack on paper, but it could not be installed or its license checked from the build environment (no network), and it would add runtime dependencies. No dependency was added or upgraded. The glass system is plain CSS in `app/globals.css`, in the `components` layer so Tailwind utilities can override it:

- `.glass`, `.glass-strong`: translucent navy tint, `backdrop-filter` blur and saturation, soft inner highlight and a one-pixel rim light (cyan top left, gold bottom right).
- `.surface`: solid surface for long text (documentation articles). `.btn`, `.btn-primary` (solid brand CTA), `.btn-glass`, `.btn-gold`.
- Fallbacks: no `backdrop-filter` support gives an opaque tint; `prefers-reduced-transparency` and `forced-colors` give solid surfaces; `prefers-reduced-motion` disables the ambient drift, float, pulse and hover motion.
- Not implemented: live SVG-filter refraction (Chromium-only). Nothing depends on it, so Safari and Firefox get the same frosted look.
Brand colors are unchanged (navy, black, cyan, blue, gold, white). Status chips stay solid-tinted.

## Navigation
Desktop (1024px and wider): floating glass capsule with logo, Features, Docs, Integrations, Roadmap, Releases, GitHub and a solid Install button. Smaller screens: a slim glass top bar plus a floating bottom tab bar (Home, Features, Docs, Install, More); More opens a sheet with Integrations, Roadmap, Releases and GitHub. Safe-area insets, `aria-current`, Escape to close, focus moved into the sheet, skip link kept. Icons are inlined Lucide-style paths (no icon dependency).

## Pages
- Home: new hero ("Your AI Coding Terminal. Without Limits." with the honest-status line), real captured terminal output, stats, core features, providers, MCP, extensions, advanced coding, security, platforms, install, calls to action. Stale claims ("no coding agent yet", "8 slash commands", old platform table) were replaced with facts from the CLI, CI and `docs/COMPATIBILITY.md`.
- Installation: quick install, Termux, Ubuntu, Debian, other Linux, PowerShell, CMD, macOS, source, troubleshooting (PATH, ETARGET), updating, uninstalling. Each command panel has a platform label and a copy button with feedback.
- Docs: glass sidebar with search (client side), mobile collapsible menu, breadcrumbs, previous/next, solid article surface, backtick code spans rendered.
- Features: same content, glass cards; the platform entry updated to the real status.
- Integrations (new route): five AI providers and the 18-entry MCP catalog copied from `cli/src/mcp/catalog` into `lib/integrations.ts`, with each entry's real availability label and docs link. A listing is not a partnership and nothing is shown as connected.
- Roadmap, Releases (npm 0.1.0 shown; GitHub release entries only once one exists), footer, 404 and error pages restyled.

## How it was tested (and what was not)
Run here: every source file bundles with esbuild; `scripts/check-routes.mjs` passes; the pages were rendered with React 19 and a Tailwind 4.3 compile in Playwright Chromium at 390x844, 820x1180 and 1440x900 for 9 routes each: no horizontal overflow and no console or page errors; interaction checks in Chromium: More sheet opens, closes with Escape and on navigation, focus enters the sheet, copy button copies and shows feedback, docs search filters and shows an empty state, reduced motion disables animation, first Tab reaches the skip link.
NOT run: `next build`, `next dev`, `tsc` for the website, ESLint (no website `node_modules`, no network), the real Next.js router and hydration, Safari and Firefox (not installed), real iOS and Android devices, Lighthouse or Core Web Vitals, the Vercel deployment. CI (`CI / Website`: typecheck, lint, route check, build, audit, license) is the real check; run it before merging.

## Known limits
Fallback styles for browsers without `backdrop-filter` and for `prefers-reduced-transparency` are written but were not exercised in Safari or Firefox. `lib/integrations.ts` is a copy of the CLI catalog and must be regenerated when the catalog changes.
