# Deploying the website to Vercel

The site is a static Next.js app in `website/`. It needs no secrets, database or backend. **Deployment has not been performed or verified**; follow these steps with your own Vercel account.

## 1. Push the repository to GitHub

```bash
git remote add origin https://github.com/<owner>/zero-gravity.git
git push -u origin main
```

Generate and commit lockfiles first so CI can use `npm ci`:

```bash
cd cli && npm install && cd ../website && npm install
git add -A && git commit -m "Add lockfiles"
```

## 2. Import into Vercel

Vercel dashboard, **Add New... > Project**, then pick the GitHub repository (install the Vercel GitHub app if prompted).

## 3. Set the Root Directory

On the configure screen set **Root Directory** to `website`. This is a project setting and cannot be set from files in the repo.

## 4. Confirm the framework

Framework Preset should auto-detect **Next.js** (`website/vercel.json` also declares it).

## 5. Build settings

Leave defaults: Install `npm install`, Build `next build`, Output default. Node.js version: use 20.x or newer (22.x recommended) under Settings > General.

## 6. Environment variables (public values only)

| Name | Example | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_REPO_URL` | `https://github.com/<owner>/zero-gravity` | Enables GitHub links |
| `NEXT_PUBLIC_SITE_URL` | `https://<project>.vercel.app` or your domain | Sitemap, canonical and Open Graph URLs |

Both are visible in the browser by design. **Never add API keys or tokens to this project.** You can skip them for the first deploy; GitHub links then show "link pending".

## 7. Deploy

Click **Deploy**.

## 8. Production branch

Settings > Git > **Production Branch** = `main`. Pushes to `main` deploy to production.

## 9. Verify production

Open the production URL and check: `/`, `/features`, `/docs`, `/docs/getting-started`, `/installation`, `/releases`, `/roadmap`, `/sitemap.xml`, `/robots.txt`, and a bad URL such as `/nope` for the custom 404. Check the mobile menu at phone width.

## 10. Test preview deployments

Preview deployments for pull requests are on by default once the repo is connected. Open a PR touching `website/`, confirm Vercel comments a preview URL, and open it. Changes outside `website/` can be skipped from rebuilding under Settings > Git > Ignored Build Step if desired.

## After the first deploy

Set `NEXT_PUBLIC_SITE_URL` to the real production origin and redeploy so sitemap and Open Graph URLs are correct.
