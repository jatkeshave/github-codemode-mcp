export interface SunsetEndpointMatch {
  id: string;
  label: string;
  pattern: RegExp;
  replacement: string;
}

export const SUNSET_GITHUB_ENDPOINTS: readonly SunsetEndpointMatch[] = [
  {
    id: "legacy-teams",
    label: "Legacy root Teams API",
    pattern: /^\/teams(?:\/|$)/,
    replacement: "Use /orgs/{org}/teams/{team_slug}... instead.",
  },
  {
    id: "classic-projects-root",
    label: "Classic Projects (v1) API",
    pattern: /^\/projects(?:\/|$)/,
    replacement: "Use POST /graphql (projectsV2) or /orgs/{org}/projectsV2 instead.",
  },
  {
    id: "classic-projects-org",
    label: "Classic Projects (v1) org endpoint",
    pattern: /^\/orgs\/[^/]+\/projects$/,
    replacement: "Use POST /graphql (projectsV2) or /orgs/{org}/projectsV2 instead.",
  },
  {
    id: "classic-projects-repo",
    label: "Classic Projects (v1) repository endpoint",
    pattern: /^\/repos\/[^/]+\/[^/]+\/projects$/,
    replacement: "Use POST /graphql (projectsV2) or /orgs/{org}/projectsV2 instead.",
  },
  {
    id: "classic-projects-users",
    label: "Classic Projects (v1) user endpoint",
    pattern: /^\/users\/[^/]+\/projects$/,
    replacement: "Use POST /graphql (projectsV2) or /orgs/{org}/projectsV2 instead.",
  },
  {
    id: "classic-projects-viewer",
    label: "Classic Projects (v1) viewer endpoint",
    pattern: /^\/user\/projects$/,
    replacement: "Use POST /graphql (projectsV2) or /orgs/{org}/projectsV2 instead.",
  },
  {
    id: "source-importer",
    label: "GitHub Source Importer API",
    pattern: /^\/repos\/[^/]+\/[^/]+\/import(?:\/|$)/,
    replacement: "Use `git push` or GitHub Enterprise Importer instead.",
  },
  {
    id: "oauth-authorizations",
    label: "OAuth Authorizations API",
    pattern: /^\/authorizations(?:\/|$)/,
    replacement: "Use fine-grained PATs or the GitHub App web flow instead.",
  },
  {
    id: "oauth-application-grants",
    label: "OAuth Application Grants API",
    pattern: /^\/applications\/grants(?:\/|$)/,
    replacement: "Use fine-grained PATs or the GitHub App web flow instead.",
  },
  {
    id: "oauth-path-embedded-token",
    label: "Path-embedded OAuth token/grant endpoint",
    pattern: /^\/applications\/[^/]+\/(?:tokens|grants)\/[^/]+$/,
    replacement:
      "Use POST/PATCH/DELETE /applications/{client_id}/token (or /grant) with { access_token } in the JSON body.",
  },
];

/**
 * Match a normalized GitHub REST path against sunset or removed endpoints.
 */
export function matchSunsetRestPath(normalizedPath: string): SunsetEndpointMatch | undefined {
  for (const entry of SUNSET_GITHUB_ENDPOINTS) {
    if (entry.pattern.test(normalizedPath)) {
      return entry;
    }
  }
  return undefined;
}

/**
 * Reject sunset GitHub REST endpoints and deprecated `access_token` query parameters before fetch.
 */
export function assertNotSunsetEndpoint(
  normalizedPath: string,
  searchParams?: URLSearchParams,
): void {
  const match = matchSunsetRestPath(normalizedPath);
  if (match !== undefined) {
    throw new Error(
      `Sunset GitHub endpoint blocked (${match.label}): ${normalizedPath}. ${match.replacement}`,
    );
  }
  if (searchParams?.has("access_token")) {
    throw new Error(
      "Passing access_token in URL query parameters is removed by GitHub; authentication uses the Authorization header automatically.",
    );
  }
}
