# Code Mode Recipes

Every `search` and `execute` call takes a single `code` string containing an **async JavaScript arrow function** (`async () => { ... }`). Do not use TypeScript syntax inside `code`, and always pass **relative paths** (for example `/repos/octocat/Hello-World/pulls` or `/graphql`).

---

## 1. Discovering Endpoints with `search`

### Find REST Operations by Tag or Path

```javascript
async () => {
  const spec = await codemode.spec();
  const matches = [];
  for (const [path, pathItem] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(pathItem)) {
      if (!op || typeof op !== "object" || !("operationId" in op)) continue;
      if (path.includes("/releases/") || op.tags?.includes("GraphQL")) {
        matches.push({
          method: method.toUpperCase(),
          path,
          operationId: op.operationId,
          summary: op.summary,
        });
      }
    }
  }
  return matches.slice(0, 25);
};
```

### Inspect Request & Response Schemas for an Operation

```javascript
async () => {
  const spec = await codemode.spec();
  const op = spec.paths["/repos/{owner}/{repo}/releases/{release_id}/assets"]?.post;
  return {
    summary: op?.summary,
    parameters: op?.parameters,
    requestBody: op?.requestBody,
    response201: op?.responses?.["201"],
  };
};
```

---

## 2. Listing and Summarizing Pull Requests

Paginate with `per_page=100` and `page`, fetch PR details in parallel if needed, and project only the fields the model needs:

```javascript
async () => {
  const owner = "octocat";
  const repo = "Hello-World";
  const allPrs = [];

  for (let page = 1; page <= 5; page += 1) {
    const batch = await codemode.request({
      method: "GET",
      path: `/repos/${owner}/${repo}/pulls`,
      query: { state: "open", sort: "updated", direction: "desc", per_page: 100, page },
    });
    allPrs.push(...batch);
    if (batch.length < 100) break;
  }

  return {
    openCount: allPrs.length,
    pullRequests: allPrs.map((pr) => ({
      number: pr.number,
      title: pr.title,
      author: pr.user?.login,
      draft: Boolean(pr.draft),
      labels: (pr.labels ?? []).map((l) => l.name),
      base: pr.base?.ref,
      head: pr.head?.ref,
      updatedAt: pr.updated_at,
    })),
  };
};
```

---

## 3. Creating a Release and Uploading an Asset (`$file`)

Requires `--files-dir <dir>` (or `GITHUB_FILES_DIR`). Passing `body: { $file: "dist/app.zip" }` reads raw bytes from `<files-dir>/dist/app.zip` on the host. `POST /repos/{owner}/{repo}/releases/{release_id}/assets` automatically routes to `uploads.github.com` (or `<origin>/api/uploads` on GHES):

```javascript
async () => {
  const owner = "octocat";
  const repo = "Hello-World";

  const release = await codemode.request({
    method: "POST",
    path: `/repos/${owner}/${repo}/releases`,
    body: {
      tag_name: "v1.2.0",
      name: "v1.2.0",
      body: "## Changes\n\n- Added Code Mode release packaging.",
      draft: true,
    },
  });

  const asset = await codemode.request({
    method: "POST",
    path: `/repos/${owner}/${repo}/releases/${release.id}/assets`,
    query: { name: "app.zip", label: "Release archive" },
    contentType: "application/zip",
    body: { $file: "dist/app.zip" },
  });

  return {
    releaseId: release.id,
    tagName: release.tag_name,
    htmlUrl: release.html_url,
    assetId: asset.id,
    assetName: asset.name,
    assetSize: asset.size,
  };
};
```

---

## 4. Updating a Repository File from a Local File (`$fileBase64`)

Requires `--files-dir <dir>`. `{ $fileBase64: "README.md" }` anywhere inside a JSON request body expands to the file's base64 string on the host (up to 100 MB; for multi-file commits or large blobs, use the Git Trees / Git Blobs API with `{ $fileBase64: ... }`):

```javascript
async () => {
  const owner = "octocat";
  const repo = "Hello-World";
  const filePath = "README.md";

  let existingSha;
  try {
    const current = await codemode.request({
      method: "GET",
      path: `/repos/${owner}/${repo}/contents/${filePath}`,
      query: { ref: "main" },
    });
    existingSha = current.sha;
  } catch (err) {
    if (!String(err).includes("404")) throw err;
  }

  const result = await codemode.request({
    method: "PUT",
    path: `/repos/${owner}/${repo}/contents/${filePath}`,
    body: {
      message: "docs: update README from local artifact",
      branch: "main",
      content: { $fileBase64: "README.md" },
      ...(existingSha ? { sha: existingSha } : {}),
    },
  });

  return {
    path: result.content?.path,
    sha: result.content?.sha,
    commitSha: result.commit?.sha,
  };
};
```

Without `--files-dir`, text files can still be updated by computing base64 directly inside sandbox code via `btoa(...)` (UTF-8 encoded) in `body.content`.

---

## 5. Downloading a Release Asset or Actions Run Logs (`saveTo` + `accept`)

Requires `--files-dir <dir>`. The host follows HTTPS `302` redirects (up to 3 hops, stripping `Authorization` on cross-origin storage hosts) and writes the bytes to `<files-dir>/<saveTo>`:

### Download a Release Asset

```javascript
async () => {
  return await codemode.request({
    method: "GET",
    path: "/repos/octocat/Hello-World/releases/assets/123456",
    accept: "application/octet-stream",
    saveTo: "downloads/app.zip",
  });
  // Returns: { savedTo: "downloads/app.zip", bytes: ..., contentType: "application/octet-stream" }
};
```

### Download Workflow Run Logs

```javascript
async () => {
  const runs = await codemode.request({
    method: "GET",
    path: "/repos/octocat/Hello-World/actions/runs",
    query: { per_page: 5, status: "completed" },
  });

  const latest = runs.workflow_runs?.[0];
  if (!latest) return { error: "No completed workflow runs found" };

  const saved = await codemode.request({
    method: "GET",
    path: `/repos/octocat/Hello-World/actions/runs/${latest.id}/logs`,
    saveTo: `logs/run-${latest.id}.zip`,
  });

  return { runId: latest.id, conclusion: latest.conclusion, ...saved };
};
```

### Download a Raw Repository File

```javascript
async () => {
  return await codemode.request({
    method: "GET",
    path: "/repos/octocat/Hello-World/contents/assets/logo.png",
    accept: "application/vnd.github.raw",
    saveTo: "downloads/logo.png",
  });
};
```

Allowed `accept` media types: `application/vnd.github+json`, `application/vnd.github.raw`, `application/vnd.github.raw+json`, `application/vnd.github.html+json`, `application/vnd.github.diff`, `application/vnd.github.patch`, `application/vnd.github.sha`, and `application/octet-stream`.

Without `--files-dir`, binary responses return `{ contentType, bytes, note: "binary omitted; use saveTo with --files-dir" }`.

---

## 6. Querying Projects v2 (and Discussions) via `POST /graphql`

Projects v2 and Discussions exist only in GitHub's GraphQL API. `POST /graphql` is routed automatically to `https://api.github.com/graphql` (or `https://<host>/api/graphql` on GHES). If GitHub returns HTTP 200 with a non-empty `errors` array, the requester throws `GitHubApiError`:

```javascript
async () => {
  const res = await codemode.request({
    method: "POST",
    path: "/graphql",
    body: {
      query: `
        query ListViewerProjects($first: Int!) {
          viewer {
            login
            projectsV2(first: $first) {
              nodes {
                id
                number
                title
                url
                closed
              }
            }
          }
        }
      `,
      variables: { first: 10 },
    },
  });

  return {
    viewer: res.data?.viewer?.login,
    projects: res.data?.viewer?.projectsV2?.nodes ?? [],
  };
};
```

> **Tip:** GraphQL queries (including named queries) succeed in `--read-only` mode, while `mutation` and `subscription` operations are blocked.
