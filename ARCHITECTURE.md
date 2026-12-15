# LiveGrid Architecture

LiveGrid is a **local-first visual website editor**. It imports a web project into a
workspace, runs it on your machine, shows the live site inside an iframe, and lets you
edit it three ways:

1. **Visual tools** — select an element in the preview and move, resize, edit text, or add elements.
2. **Direct source editing** — browse/search files, preview them read-only, or edit and save them.
3. **AI tool loop** — describe a change; a model edits whitelisted frontend files through tools.

Every change is written to disk and committed to the project's own Git history. Nothing
leaves the machine except the optional AI request and the optional pull-request push.

---

## 1. System at a glance

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Browser                                                                      │
│                                                                              │
│  React SPA (Home · Editor · Settings)                    Preview iframe       │
│  http://127.0.0.1:5173  ──┐                          http://127.0.0.1:4848   │
│                           │                                   │              │
│       fetch /api/*        │ WebSocket /ws                     │ proxied HTML │
└───────────────────────────┼───────────────────────────────────┼──────────────┘
                            │                                   │
                  Vite dev proxy (dev only)                     │
                            │                                   │
┌───────────────────────────▼───────────────────────────────────▼──────────────┐
│ Fastify bridge  :4700                                                        │
│                                                                              │
│  HTTP API        WS bus          store.ts        projects.ts                 │
│  quick.ts        ai.ts           gitops.ts       locate.ts                   │
│  pr.ts           runner.ts ─────────────────┐    util.ts                     │
└─────────────────────────────────────────────┼────────────────────────────────┘
                                              │ spawn / static server
                     ┌────────────────────────▼──────────────────────┐
                     │ Project runtime (one per project)             │
                     │  host dev server  · static server             │
                     │  Python server    · Docker compose            │
                     │  127.0.0.1:<free port>                        │
                     └────────────────────────┬──────────────────────┘
                                              │
┌─────────────────────────────────────────────▼────────────────────────────────┐
│ Preview proxy  :4848                                                         │
│  /p/:projectId/*  →  runtime target                                          │
│  injects overlay.js into HTML, strips frame-blocking headers, proxies WS      │
└──────────────────────────────────────────────────────────────────────────────┘

Disk:
  data/state.json      project registry + settings metadata
  data/settings.json   AI base URL / model / API key (git-ignored)
  workspaces/<slug>-<id>/   imported project + its .git history
```

In a production build (`npm run build && npm start`) Fastify also serves `dist/` on
`:4700`, so the SPA, API, and WebSocket share one origin and Vite is not used.

### Ports

| Port | Process | Purpose |
|------|---------|---------|
| `5173` | Vite | Dev UI; proxies `/api` and `/ws` to `4700` |
| `4700` | Fastify bridge | REST API, WebSocket log/event bus, static `dist/` in prod |
| `4848` | Preview proxy | Stable iframe origin; maps project → runtime port |
| `5xxxx` | Project runtime | Actual dev/static/python/docker server, chosen free port |

---

## 2. Repository layout

```
editUdaan/
├─ server/                 Node/TypeScript bridge (Fastify)
│  ├─ index.ts             Composition root: all HTTP routes, WS, startup
│  ├─ store.ts             In-memory project registry, JSON persistence
│  ├─ projects.ts          Import (git clone / local copy), stack detection
│  ├─ runner.ts            Runtime lifecycle for 4 run modes, port discovery, logs
│  ├─ preview.ts           Reverse proxy + overlay injection
│  ├─ bus.ts               WebSocket fan-out + per-project ring log buffer
│  ├─ gitops.ts            Git init, commits, checkpoints, diff, undo
│  ├─ quick.ts             Deterministic visual edits (move/resize/text/add)
│  ├─ locate.ts            File listing, source locating, code search
│  ├─ ai.ts                OpenAI-compatible tool-calling edit loop
│  ├─ pr.ts                Branch push + GitHub pull request
│  └─ util.ts              Paths, ports, safe join, exec helpers
├─ src/                    React 19 SPA
│  ├─ main.tsx             React root
│  ├─ App.tsx              Top bar, project registry, Home ⇄ Editor switch
│  ├─ api.ts               Typed fetch client for the bridge
│  ├─ styles.css           Single stylesheet: tokens, layout, components
│  ├─ lib/utils.ts         Formatting + clipboard helpers
│  └─ components/
│     ├─ Home.tsx              Project list, import, demo, run/delete
│     ├─ Editor.tsx            Orchestrator: toolbar, canvas, inspector, changes
│     ├─ FileTree.tsx          File tree + Files/Code keyword search
│     ├─ FileViewer.tsx        Read-only preview + editable source + find-in-file
│     ├─ DiffView.tsx          Commit diff rendering
│     ├─ AddElementModal.tsx   Insert element form
│     ├─ ConfirmDialog.tsx     Styled replacement for window.confirm
│     ├─ SettingsModal.tsx     AI provider settings
│     └─ Toasts.tsx            Toast stack + Spinner
├─ shared/types.ts         Types shared verbatim by client and server
├─ public/overlay.js       Injected into the previewed site (selection + gestures)
├─ data/                   Persisted state (git-ignored)
├─ workspaces/             Imported projects (git-ignored)
├─ sample-app/             Demo project template
├─ dist/                   Vite production build
└─ ARCHITECTURE.md
```

---

## 3. Frontend

### 3.1 Layer model

```
App.tsx
  ├─ top bar: brand, active project, run status, settings
  ├─ Home            project cards, import form, demo
  └─ Editor          one instance per active project (`key={project.id}`)
       ├─ Toolbar        run/stop, port, mode, undo, devices, zoom
       ├─ FileTree       sidebar tabs: Files | Changes, search Files/Code
       ├─ Preview        iframe → :4848/p/:id/, overlay message bridge
       ├─ Inspector      selected element: text, position, size, layout,
       │                 "Likely source" rows (preview / edit)
       ├─ Changes        commits list, diff view, undo latest
       └─ Modals         FileViewer, DiffView, AddElementModal,
                         SettingsModal, ConfirmDialog
```

There is **no global store** (no Redux/Zustand). `App.tsx` owns the project list and
active project; `Editor.tsx` owns editor-local state. Server state is refreshed by
explicit calls plus a 3-second project poll. Theme colors and spacing live as CSS
custom properties in `styles.css` (`--bg`, `--panel`, `--lime`, `--line`, `--mono`…).

### 3.2 API client

`src/api.ts` is a thin typed wrapper:

```ts
api.projects()                     api.system()          api.settings()
api.importProject(input)           api.demo()            api.run(id, port, docker)
api.stop(id)                       api.stopAll()         api.logs(id)          api.files(id)
api.file(id, path)                 api.saveFile(...)     api.search(id, q)
api.locate(id, body)               api.quickMove(...)    api.quickResize(...)
api.quickText(...)                 api.quickAdd(...)     api.ai(id, instruction, selection)
api.changes(id)                    api.diff(id, hash)    api.undo(id)
api.checkpoint(id)                 api.pr(id)            api.deleteProject(id)
```

### 3.3 Preview overlay contract

The preview proxy injects `public/overlay.js` into every HTML response. The overlay is
plain ES5, framework-agnostic, and communicates with the editor by `postMessage`:

| Direction | Message | Meaning |
|-----------|---------|---------|
| editor → frame | `lg:config` | mode (`edit`/`interact`), grid, placement target |
| editor → frame | `lg:reload` | reload the preview document |
| frame → editor | `lg:ready` | DOM ready; title + URL |
| frame → editor | `lg:selected` | element description (`ElementInfo`) |
| frame → editor | `lg:selection-cleared` | Escape or deselect |
| frame → editor | `lg:text` | inline text edit result + page path |
| frame → editor | `lg:move` / `lg:resize` / `lg:place` | gesture results |

The editor sends config on iframe `load` and again after 300 ms, because some sites
navigate or hydrate late. Element descriptions include a CSS selector, tag, id, classes,
text, HTML, bounding rect, viewport, parent info, DOM path, and computed
position/display — enough for both the inspector and source locating.

---

## 4. Backend

### 4.1 Module responsibilities

| Module | Responsibility |
|--------|----------------|
| `index.ts` | Fastify setup, `safe()` error wrapper, all routes, WS upgrade, static `dist/`, startup (`detectDocker`, preview proxy, listen) |
| `store.ts` | Loads `state.json`/`settings.json` once into memory; mutators persist synchronously; run state is reset to `idle` on boot |
| `projects.ts` | `importProject` (local path copy or `git clone`), branch validation, `importDemo`, stack detection, Docker detection, `refreshProjectStack` |
| `runner.ts` | Mode selection, dependency install, spawn/static server, log streaming, free-port selection and auto-detection of the port the dev server prints, stop/cleanup, background Docker prebuild. `isProjectRunning` and `MAX_CONCURRENT_RUNS` (from `shared/limits.ts`) enforce the 2-dev-server ceiling; `/api/projects/stop-all` stops every live runtime |
| `preview.ts` | HTTP proxy (`http-proxy`) with `selfHandleResponse`; resolves project from `/p/:id/` or `lg_pid` cookie; injects overlay; decompresses gzip/deflate/br bodies to inject; strips X-Frame-Options/CSP; proxies WebSockets |
| `bus.ts` | Tracks WS clients, broadcasts events, keeps last 600 log lines per project, replays on connect |
| `gitops.ts` | `git init`, `.git/info/exclude` for build dirs, stage/commit, `checkpoint:`, `livedit:` commits, diff, list, undo (`reset --hard HEAD~1`), branch/remote helpers |
| `quick.ts` | Deterministic edits: parse HTML, locate the target, rewrite only the needed markup/style, preserve surrounding formatting, commit as `livedit:` |
| `locate.ts` | Project file listing with ignore globs, language detection, source candidate scoring (text/classes/tag/selector), snippet preview, code search with per-file caps |
| `ai.ts` | OpenAI-compatible `/chat/completions` tool loop (max 9 rounds), checkpoint before editing, rollback on failure, step reporting |
| `pr.ts` | Read `origin`, obtain GitHub credential from Git Credential Manager, detect repo write access; push `HEAD` to `livedit/<slug>-<ts>` on `origin` or the signed-in user's fork, reuse an open LiveGrid PR for the project when present, then create/update the upstream PR via GitHub API |
| `util.ts` | `ROOT`, `WORKSPACES_DIR`, `DATA_DIR`, `safeJoin`, slug/unique dir, free-port checks, `execFileSafe`, ANSI stripping, `urlResponds` |

### 4.2 Run modes

`runner.startProject` re-detects the stack, then picks:

| Condition | Mode | How it runs |
|-----------|------|-------------|
| Docker requested + compose file + Docker available | `docker` | `docker compose up -d --build`, resolve published port via `docker compose ps` |
| `stack.isStatic` | `static` | Built-in Node static file server on a free port |
| Python project without `package.json` | `python` | Detected entry (`app.py`, `main.py`, Streamlit); creates a venv under `workspaces/.venvs` and installs `requirements.txt` when present |
| Otherwise | `host` | Package manager + dev/start/serve script; waits for `urlResponds`; parses the actual port from logs |

`startProject` supports a user-chosen port (1024–65535) or a free port. After startup,
`broadcast({ type: 'preview-ready', projectId })` tells the editor to remount the iframe.
Logs are streamed line-by-line to the WS bus with ANSI codes stripped.

### 4.3 Persistence and data model

`Project` (shared/types.ts):

```ts
interface Project {
  id: string
  name: string
  dir: string                 // absolute workspace path
  source: string              // git URL or local path
  branch: string | null
  createdAt: string
  stack: StackInfo            // framework, language, package manager, scripts...
  run: RunState               // status, mode, port, url, error, startedAt
}
```

`state.json` stores `{ projects: Project[] }`; `settings.json` stores
`{ baseUrl, model, apiKey }`. Both live under `data/` and are git-ignored. Run state is
**not** durable: on boot every project starts `idle`, and the runner re-detects the stack
when started.

### 4.4 Git model

LiveGrid treats Git as the undo/history backbone, not as an optional integration:

- Import initializes a repo if needed and creates an initial commit.
- `checkpoint:` commits preserve pre-AI/pre-manual state.
- Every accepted edit becomes a `livedit:` commit (`livedit: edit <path>`,
  `livedit: <instruction>` for AI edits, `livedit: move …`, `livedit: text …`, etc.).
- Undo verifies the latest commit is a `livedit:` commit, then hard-resets one commit.
  The undone commit remains reachable by hash and in `git reflog`, so it is recoverable.
- Workspace commits are authored as `LiveGrid <livedit@localhost>` via `-c` flags, so
  they never depend on the user's global Git identity.

---

## 5. Key flows

### 5.1 Import → run → preview

```mermaid
sequenceDiagram
  participant U as User
  participant UI as React SPA
  participant B as Bridge :4700
  participant R as Runner
  participant P as Preview proxy :4848
  participant S as Project server

  U->>UI: Import repo / local folder
  UI->>B: POST /api/projects/import
  B->>B: clone or copy into workspaces/
  B->>B: detect stack, git init + initial commit
  B-->>UI: Project
  opt compose project
    B->>R: prebuildDocker() in background
  end
  U->>UI: Run (+ optional port)
  UI->>B: POST /api/projects/:id/run
  B->>R: startProject
  R->>S: install + spawn / static serve
  S-->>R: listens on <port>
  R-->>B: broadcast preview-ready
  B-->>UI: WS event
  UI->>P: iframe /p/:id/?lg=n
  P->>S: proxy request
  S-->>P: HTML
  P->>P: inject overlay.js, strip CSP/XFO
  P-->>UI: editable page
```

### 5.2 Visual edit (move / resize / text / add)

```mermaid
sequenceDiagram
  participant O as overlay.js
  participant UI as Editor
  participant B as Bridge
  participant Q as quick.ts
  participant G as gitops
  participant F as Workspace files

  O->>UI: lg:move / lg:resize / lg:text / lg:place
  UI->>B: POST /api/projects/:id/quick/*
  B->>Q: apply primitive
  Q->>F: locate source, rewrite minimal fragment
  Q->>G: commitAll("livedit: …")
  G-->>Q: commit hash
  Q-->>B: { commit, message, ... }
  B-->>UI: result
  UI->>UI: toast, refresh changes, reload iframe
```

`quickText` is page-aware: it stores the page path from the overlay and anchors the
replacement with the element's markup, which prevents editing the wrong repeated header
or footer on multi-page static sites.

### 5.3 AI edit loop

```mermaid
sequenceDiagram
  participant UI as Editor
  participant B as Bridge
  participant A as ai.ts
  participant L as LLM provider
  participant G as git

  UI->>B: POST /api/projects/:id/ai {instruction, selection}
  B->>G: checkpointIfDirty("before AI edit")
  B->>G: rev-parse HEAD (rollback base)
  loop max 9 rounds
    A->>L: POST /chat/completions (tools)
    L-->>A: tool_calls or final text
    A->>A: executeTool(...)
  end
  alt success
    A->>G: commitAll("livedit: <instruction>")
  else error
    A->>G: reset --hard <base>
  end
  A-->>UI: {steps, summary, commit}
```

AI tools are deliberately narrow: `list_files`, `read_file`, `search_code`,
`write_file`, `finish`. Writes are restricted by extension allowlist
(HTML/CSS/JS/TS/JSX/TSX/Vue/Svelte/Astro/MDX) and a blocklist (`node_modules`, `.git`,
build output, `server`, `backend`, `api`, database dirs…). The model never gets a shell.

### 5.4 Undo

```mermaid
sequenceDiagram
  participant UI as Editor
  participant D as ConfirmDialog
  participant B as Bridge
  participant G as gitops
  participant F as Files

  UI->>D: open styled confirmation
  D-->>UI: confirm
  UI->>B: POST /api/projects/:id/undo
  B->>G: undoLastEdit()
  G->>G: assert HEAD subject starts with "livedit:"
  G->>F: git reset --hard HEAD~1
  G-->>B: message
  B-->>UI: result
  UI->>UI: toast, refresh changes + iframe
```

Both undo entry points (toolbar and Changes tab) open `ConfirmDialog` first. The dialog
owns busy/error state, so a failed undo stays visible without a second popup.

### 5.5 Source search and direct file editing

- `GET /api/projects/:id/search?q=` walks code extensions (ignoring `node_modules`,
  build dirs, lock files, `.min.*`), returns up to 80 `{path, line, preview}` matches
  with a 6-per-file cap. The sidebar `Code` tab renders `file:line` rows; clicking
  previews the file, the pencil opens the editor at that file.
- `GET /api/projects/:id/file?path=` returns content + language for preview.
- `POST /api/projects/:id/file/save` validates the path with `safeJoin`, rejects binary
  content, writes UTF-8, and commits `livedit: edit <path>`.
- `FileViewer` supports read-only preview, an `Edit` switch, and in-file find (Ctrl+F)
  with match counts, highlights, next/previous, and scroll-to-match in both views.

---

## 6. API surface

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | Liveness + preview port |
| GET | `/ws` | WebSocket: logs, preview/ready events |
| GET | `/api/system` | Docker availability |
| GET | `/api/ports/free` | Pick a free port |
| GET/PUT | `/api/settings` | Read public settings / save provider config |
| GET | `/api/projects` | List projects |
| POST | `/api/projects/import` | Import git URL or local folder |
| POST | `/api/projects/demo` | Import bundled sample |
| GET | `/api/projects/:id` | One project |
| POST | `/api/projects/:id/run` | Start (`port`, `docker`) |
| POST | `/api/projects/:id/stop` | Stop runtime |
| GET | `/api/projects/:id/logs` | Buffered logs |
| GET | `/api/projects/:id/files` | File tree |
| GET | `/api/projects/:id/search?q=` | Code-content search |
| GET | `/api/projects/:id/file?path=` | Read file |
| POST | `/api/projects/:id/file/save` | Write + commit file |
| POST | `/api/projects/:id/locate` | Rank likely source files for an element |
| POST | `/api/projects/:id/quick/move` | Move element |
| POST | `/api/projects/:id/quick/resize` | Resize element |
| POST | `/api/projects/:id/quick/text` | Edit text (page-scoped) |
| POST | `/api/projects/:id/quick/add` | Insert element |
| POST | `/api/projects/:id/ai` | AI edit loop |
| GET | `/api/projects/:id/changes` | Commits + dirty state |
| GET | `/api/projects/:id/diff?hash=` | Show commit diff |
| POST | `/api/projects/:id/undo` | Undo latest `livedit:` commit |
| POST | `/api/projects/:id/pr` | Push branch + open PR |
| DELETE | `/api/projects/:id` | Stop, remove workspace, unregister |
| POST | `/api/projects/:id/checkpoint` | Manual snapshot commit |

All errors are returned as `{ "error": "message" }` with status `400` by the `safe()`
wrapper; the client surfaces those messages in toasts or inline dialog errors.

---

## 7. Design decisions and tradeoffs

| Decision | Why | Cost |
|----------|-----|------|
| Single Node process for API + orchestration | Simple local install, shared in-memory state | A crash stops all runtimes |
| JSON files instead of a database | Zero setup, inspectable, easy backup | Whole-file writes, single-user only |
| Git for every edit | Real undo, diffs, PRs, recoverable history | Commit noise; large repos are slower |
| Preview proxy instead of injecting into source | Works for any framework without touching user HTML; stable origin | Must decompress/re-inject HTML; strips security headers |
| Deterministic quick edits before AI | Fast, free, predictable for common operations | Requires source locating heuristics |
| iframe + `postMessage` overlay | Framework-agnostic, no build integration | Cross-origin rules; overlay lives in parent page |
| In-memory runtime map, `state.json` registry | Cheap lifecycle management | Run state lost on restart |
| Bind to `127.0.0.1` with no auth | Local-only by design | Not safe to expose on a network |
| API key in `data/settings.json` | No OS keychain dependency | Plaintext at rest (git-ignored) |

### Security boundaries

- Bridge and preview proxy bind loopback only.
- `safeJoin` confines all file reads/writes to the project workspace.
- AI writes are extension-whitelisted and path-blocklisted; no shell tool.
- Preview proxy strips `X-Frame-Options` and CSP **only** for proxied project pages, so
  the editor can frame them.
- Request body limit is 12 MB; logs are capped at 600 lines per project.
- `.git/info/exclude` keeps `node_modules`, `dist`, `.next`, etc. out of commits.

---

## 8. Known gaps

- Docker mode is implemented but untested on this machine (Docker not installed).
- OpenCode/AI calls depend on provider billing; a `402`/`429` surfaces as an edit error.
- No automated test suite; verification is typecheck + build + headless browser checks.
- Single user, no auth, no multi-window conflict handling.
- Search indexes on demand (no persistent index); very large repos will be slower.

---

## 9. Where to extend

| Change | Touch |
|--------|-------|
| New REST endpoint | `server/index.ts` route + `src/api.ts` method + shared types |
| New visual edit primitive | `server/quick.ts` + a route + overlay gesture message + Editor handler |
| New AI tool | `server/ai.ts`: tool schema, `executeTool` branch, prompt guidance |
| Support another file type | `server/locate.ts` extensions + `server/ai.ts` allowlist |
| New run mode | `server/runner.ts`: mode selection + `start*` function + `RunMode` type |
| UI panel or dialog | `src/components/*` + styles in `src/styles.css` |
| Change theme | CSS custom properties at the top of `src/styles.css` |

