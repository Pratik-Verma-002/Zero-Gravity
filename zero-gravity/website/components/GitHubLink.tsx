import type { ReactNode } from "react";
import { repoHref } from "@/lib/site";

interface Props {
  path?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Links to the GitHub repo using the configured URL. When no URL is configured
 * yet it renders a clearly disabled element instead of a dead link.
 */
export function GitHubLink({ path = "", className = "", children }: Props) {
  const href = repoHref(path);
  if (!href) {
    return (
      <span
        aria-disabled="true"
        title="Repository link not configured yet (set NEXT_PUBLIC_REPO_URL)"
        className={`${className} cursor-not-allowed opacity-60`}
      >
        {children} <span className="text-xs">(link pending)</span>
      </span>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
