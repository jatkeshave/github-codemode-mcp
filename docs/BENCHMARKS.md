# Live Benchmarks: `@jatkeshave/github-codemode-mcp` vs Official GitHub MCP Server

Measured live on **2026-12-26** against a dedicated private fixture repository (`jatkeshave/github-codemode-mcp-bench-scratch`) comparing **`@jatkeshave/github-codemode-mcp`** (`dotcom` spec, `dist/cli.js`) head-to-head against **`ghcr.io/github/github-mcp-server:latest`** over `stdio` MCP.

## Brief

- **Target repo**: Private GitHub repository seeded with `README.md`, `docs/guide.md`, `src/app.js`, `src/utils.js`, `.github/workflows/ci.yml` (completed `success` run), branch `feat/sample-update`, open PR `#1` (comment + diff), 5 open issues (`#2`–`#6`, comments, labels, milestone `v0.2.0`), and release `v0.1.0` with attached asset `hello.txt`.
- **Official baseline**: `ghcr.io/github/github-mcp-server:latest` run with `--toolsets=default,actions,labels` (54 tools) — the minimal official toolset configuration that supports Actions workflows/runs and label queries in `P01`–`P18` and `W01`–`W14`.
- **Token estimator**: `Math.ceil(JSON.stringify(payload).length / 4)` for upfront `tools/list` schemas and `req + res` tool payloads.
- **Modeled agent input tokens**: `calls * upfrontSchemaTokens + ioTokens` (assumes uncached tool schema re-send per MCP call turn).
- **Errors**: `0` errors on Part 1 (`P01`–`P18`) and `0` errors on Part 2 (`W01`–`W14`). Cleanup confirmed `0` leftover open `[QA]` or `[BENCH]` issues.

---

## Summary Table

| Metric                                   |      `@jatkeshave/github-codemode-mcp` | Official (`default,actions,labels`) | Official (`--toolsets=all`) |            Delta (vs Bench Baseline) |
| ---------------------------------------- | -------------------------------------: | ----------------------------------: | --------------------------: | -----------------------------------: |
| Exposed MCP tools                        |            **2** (`search`, `execute`) |                                  54 |                          97 |                **96.3% fewer tools** |
| GitHub REST + GraphQL coverage           | **1,272 ops / 838 paths + `/graphql`** |                      Partial subset |              Partial subset |               Full OpenAPI + GraphQL |
| Upfront `tools/list` bytes               |                            **5,663 B** |                           149,029 B |                   283,361 B |                    **96.2% smaller** |
| Upfront `tools/list` tokens              |                          **1,416 tok** |                          37,258 tok |                  70,841 tok | **26.3× smaller** (`50.0×` vs `all`) |
| 10-turn schema tax (uncached)            |                         **14,160 tok** |                         372,580 tok |                 708,410 tok |                **358,420 tok saved** |
| Part 1 (`P01`–`P18`) pure I/O tokens     |                          **2,462 tok** |                           6,448 tok |                           — |                      **61.8% lower** |
| Part 1 modeled agent input tokens        |                         **27,950 tok** |                         677,092 tok |                           — |            **95.9% lower** (`24.2×`) |
| Part 1 median single-call latency        |                                 593 ms |                          **488 ms** |                           — |           +105 ms sandbox spawn cost |
| Part 2 (`W01`–`W14`, 11 supported) calls |                           **11 calls** |                            29 calls |                           — |          **62.1% fewer round-trips** |
| Part 2 pure I/O tokens (11 supported)    |                          **2,307 tok** |                          10,618 tok |                           — |                      **78.3% lower** |
| Part 2 modeled agent input tokens (11)   |                         **17,883 tok** |                       1,091,100 tok |                           — |            **98.4% lower** (`61.0×`) |
| Part 2 median workflow latency (11)      |                             **595 ms** |                            1,392 ms |                           — |                     **2.34× faster** |

### Official Toolset Upfront Context Matrix

| Configuration                                | Tools |     Bytes | Est. Tokens | 10-Turn Tax |
| -------------------------------------------- | ----: | --------: | ----------: | ----------: |
| `@jatkeshave/github-codemode-mcp` (`dotcom`) | **2** | **5,663** |   **1,416** |  **14,160** |
| Official `--read-only` (default toolsets)    |    28 |    74,071 |      18,518 |     185,180 |
| Official default (read + write)              |    48 |   133,279 |      33,320 |     333,200 |
| Official `--toolsets=default,actions,labels` |    54 |   149,029 |      37,258 |     372,580 |
| Official `--toolsets=all`                    |    97 |   283,361 |      70,841 |     708,410 |

---

## Visual Summary

![Upfront MCP Schema Context Comparison](./assets/benchmark-upfront-context.svg)

![Part 2 Multi-Step Workflow Modeled Agent Input Tokens](./assets/benchmark-workflow-comparison.svg)

![Honest Trade-Offs: Latency, Round-Trips, and API Coverage](./assets/benchmark-latency-and-parity.svg)

---

## Part 1: 1-to-1 Parity (`P01`–`P18`)

Single-operation reads comparing one projected Code Mode `execute` call against one official MCP tool call:

| ID                 | Scenario              |       CM ms |      Off ms | CM I/O tok | Off I/O tok | CM Modeled | Off Modeled | Notes                                 |
| ------------------ | --------------------- | ----------: | ----------: | ---------: | ----------: | ---------: | ----------: | ------------------------------------- |
| P01                | Authenticated user    |         587 |         579 |         71 |         130 |      1,487 |      37,388 |                                       |
| P02                | Repository metadata   |         604 |         525 |        105 |         190 |      1,521 |      37,448 | Official uses `search_repositories`   |
| P03                | List branches         |         546 |         383 |        119 |          83 |      1,535 |      37,341 |                                       |
| P04                | List tags             |         616 |         399 |         92 |          51 |      1,508 |      37,309 |                                       |
| P05                | List commits          |         625 |         388 |        271 |       1,444 |      1,687 |      38,702 | Official returns full commit metadata |
| P06                | Get single commit     |         519 |         339 |        125 |         291 |      1,541 |      37,549 |                                       |
| P07                | Get file contents     |         436 |       1,391 |        178 |         224 |      1,594 |      37,482 | Raw `accept` avoids base64 wrapper    |
| P08                | List directory        |         472 |       1,362 |        113 |         415 |      1,529 |      37,673 |                                       |
| P09                | List open issues      |         829 |         603 |        277 |         551 |      1,693 |      37,809 | Code Mode filters `!pull_request`     |
| P10                | Get single issue      |         579 |         854 |        130 |         287 |      1,546 |      37,545 |                                       |
| P11                | Issue comments        |         620 |         404 |        118 |         206 |      1,534 |      37,464 |                                       |
| P12                | List pull requests    |         523 |         425 |        129 |         325 |      1,545 |      37,583 |                                       |
| P13                | Get single PR         |         594 |         603 |        124 |         358 |      1,540 |      37,616 |                                       |
| P14                | PR changed files      |         627 |         507 |        114 |         241 |      1,530 |      37,499 |                                       |
| P15                | List releases         |         557 |         468 |        108 |         167 |      1,524 |      37,425 |                                       |
| P16                | Actions workflows     |         616 |         407 |        111 |         186 |      1,527 |      37,444 |                                       |
| P17                | Actions workflow runs |         723 |         447 |        150 |         549 |      1,566 |      37,807 |                                       |
| P18                | Search issues         |         591 |       1,209 |        127 |         750 |      1,543 |      38,008 |                                       |
| **Total / Median** | **18 / 18 supported** | **593 med** | **488 med** |  **2,462** |   **6,448** | **27,950** | **677,092** |                                       |

---

## Part 2: Multi-Step Workflows (`W01`–`W14`)

Real multi-step workflows comparing one batched `execute` script (with `Promise.all` where independent) against sequential official tool calls:

| ID                 | Workflow                                     | CM calls | Off calls |       CM ms |        Off ms | CM I/O tok | Off I/O tok | CM Modeled |   Off Modeled | Notes                                                        |
| ------------------ | -------------------------------------------- | -------: | --------: | ----------: | ------------: | ---------: | ----------: | ---------: | ------------: | ------------------------------------------------------------ |
| W01                | PR triage + files + comments                 |        1 |         3 |         595 |         1,250 |        216 |         767 |      1,632 |       112,541 |                                                              |
| W02                | Issue audit grouped by label                 |        1 |         2 |         720 |         1,023 |        157 |         988 |      1,573 |        75,504 |                                                              |
| W03                | Actions run + job diagnosis                  |        1 |         3 |         566 |         1,392 |        222 |       1,224 |      1,638 |       112,998 |                                                              |
| W04                | Release + asset inventory                    |        1 |         2 |         563 |           798 |        167 |       1,156 |      1,583 |        75,672 |                                                              |
| W05                | Branch + commit rollup                       |        1 |         2 |         515 |           869 |        281 |       1,128 |      1,697 |        75,644 |                                                              |
| W06                | Repo health & key files audit                |        1 |         4 |         519 |         5,113 |        217 |         801 |      1,633 |       149,833 | 4 files fetched in parallel                                  |
| W07                | Contributor & issue author summary           |        1 |         2 |         793 |           932 |        202 |       1,995 |      1,618 |        76,511 |                                                              |
| W08                | Cross-file import/export inspection          |        1 |         2 |         460 |         2,525 |        195 |         427 |      1,611 |        74,943 | Raw source read                                              |
| W09                | Label & milestone hygiene                    |        1 |       N/A |         537 |           N/A |        233 |         N/A |      1,649 |           N/A | Official lacks `list_milestones`                             |
| W10                | GraphQL nested viewer + repo query           |        1 |       N/A |         597 |           N/A |        184 |         N/A |      1,600 |           N/A | Official lacks raw `/graphql`                                |
| W11                | Release asset `saveTo` (`--files-dir`)       |        1 |       N/A |         658 |           N/A |        117 |         N/A |      1,533 |           N/A | Official lacks disk `saveTo`                                 |
| W12                | Code + issue cross-ref search                |        1 |         2 |         672 |         1,529 |        151 |         802 |      1,567 |        75,318 |                                                              |
| W13                | PR detail + linked issue comments            |        1 |         4 |         640 |         2,432 |        243 |       1,090 |      1,659 |       150,122 |                                                              |
| W14                | `[BENCH]` issue + comment write/update/close |        1 |         3 |       2,772 |         3,565 |        256 |         240 |      1,672 |       112,014 | Official lacks `delete_issue_comment`; cleaned via Code Mode |
| **Total / Median** | **11 / 14 supported**                        |   **11** |    **29** | **595 med** | **1,392 med** |  **2,307** |  **10,618** | **17,883** | **1,091,100** |                                                              |

---

## Methodology & Honest Trade-Offs

1. **Single-call sandbox latency (+105 ms median on Part 1)**: `NodeSandboxExecutor` spawns a fresh Node.js 22+ `--permission` child process with `env: {}` for every `search` and `execute` call. On simple 1-to-1 endpoints (`P03`–`P06`, `P11`–`P17`), the compiled Go binary in `ghcr.io/github/github-mcp-server` replies faster (**488 ms** vs **593 ms** median). Once a task needs 2+ API calls (`W01`–`W14`), parallel `Promise.all` inside one sandbox invocation flips the advantage (**595 ms** vs **1,392 ms** median, **2.34× faster**).
2. **Write-cycle token parity on `W14`**: When a workflow already returns small confirmation payloads (`W14`), pure I/O tokens are nearly identical (`256` vs `240` tok). The savings come from avoiding 3× schema re-sends (`1,672` vs `112,014` modeled tokens) and having `DELETE /issues/comments/{id}` available inside the same script.
3. **Uncached vs prompt-cached billing**: Real LLM APIs with prompt caching discount repeated tool schemas substantially after turn 1. Even with caching, a **1,416-token** schema leaves **35,842–69,425 tokens** more working context free on every conversation and eliminates 2–4× agent turn latency on multi-step workflows.
4. **Progressive discovery turn not billed in Part 1/2**: If an agent does not know an endpoint path, it spends one extra `search` call (`~1,416` modeled tokens + `~200` I/O tokens) before `execute`. Even including an occasional `search` call, total tokens stay an order of magnitude below the official server's upfront schema tax.
5. **Security & cleanup**: Live QA passed **30/30** checks (`preflight`, `stdio` JSON-RPC purity, `http` lifecycle + `400`/`404`, SSRF guards, sunset endpoint guards, sandbox isolation, `--files-dir` traversal/symlink rejection, `GITHUB_READ_ONLY=true` REST/GraphQL guards, infinite-loop `SIGKILL` timeout, and write round-trip cleanup with `0` leftover `[QA]`/`[BENCH]` items and `0` credential matches across all reports).
