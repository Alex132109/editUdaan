# LiveGrid

**A local, AI-powered visual editor for real websites.**

Paste a GitHub repository (or point at a local folder), and LiveGrid clones it, installs it, runs it, and opens the live site inside a visual editor. No repo? Snapshot a single live page to HTML and edit that instead — nothing runs but a static file server. Select elements, drag them on a grid, resize them, edit copy, or ask an AI agent to make bigger changes — then review the real source diff and the git commit it created.

Everything runs on your machine. No database, no hosted backend, no account.

![LiveGrid editor](docs/editor.png)

## Features

- **Clone and run any frontend repo** — GitHub URL, `owner/repo`, or a local folder. Detects static HTML, Vite, React, Next.js, Vue, Angular, Svelte/SvelteKit, Nuxt, Astro, and Node scripts, plus Python (Django, Flask, FastAPI, Streamlit, plain) and Spring Boot (Maven/Gradle).
- **Confirm once, run every time** — when the framework, app folder, entry file, or command is ambiguous (especially in monorepos), a setup screen shows what was detected, lets you fix it, and saves the confirmed run configuration on the project so it is reused on restarts.
- **Website snapshot** — paste one live URL and get an editable local HTML copy with no clone and no dependency install; export the edited page as HTML.
- **Live import progress** — each workspace card fills a blue bar for the repository download and then the dependency install, with elapsed time, the latest git/npm line, and a **Ready** marker when setup finishes.
- **Resource guard** — LiveGrid keeps at most 2 dev servers alive at once. The top-bar **N running** menu lists every live site with its uptime and a Stop button, and **Stop all** frees them in one click.
- **Live preview** — the real running site is proxied into the editor, with the visual overlay injected automatically.
- **Visual editing**
  - Click to select any element and inspect its selector, size, position, and likely source file.
  - Open a source preview from **Likely source**, then hit **Edit** (or the pencil on the row) to change it.
  - Drag to move with optional grid snapping.
  - Resize with the corner handle.
  - Double-click text to edit it in place.
  - Insert buttons, headings, text, links, images, and dividers from the **Add** palette.
- **Real code changes** — quick edits append scoped CSS rules or update static HTML; every change lands in the project's source and is committed as `livedit: …`.
- **AI edits** — connect any OpenAI-compatible chat-completions provider. The agent can list/read/search/write frontend files, with checkpoints and automatic rollback if it fails.
- **Git history built in** — the Changes tab shows every edit, its diff, and a one-click undo for LiveGrid commits.
- **Edit any file directly** — the pencil button on each file in the left-hand tree opens an editable panel; **Save** writes the file and commits it as `livedit: edit …`. Use the search button (Ctrl+F) inside the source panel to find a word, with match counts, highlighting, and next/previous navigation.
- **Keyword code search** — switch the left-hand search to **Code** to find a keyword inside the project's components and source files. Results show the file, line, and a highlighted snippet; click to preview or use the pencil to edit.
- **Request a PR** — from the Changes tab, push your LiveGrid commits to a `livedit/…` branch and open a pull request on GitHub. If your account only has read access, LiveGrid forks the repository, pushes to your fork, and opens the pull request upstream. Requesting again updates the same open PR instead of creating duplicates, and the PR link stays available in the Changes tab.
- **Docker support** — projects with a Compose file can run in containers when Docker is installed. Otherwise LiveGrid falls back to the host toolchain.
- **Python apps** — Streamlit, Django, Flask, FastAPI, and plain scripts get their own virtual environment under `workspaces/.venvs`, dependencies installed on first run, and a free port.
- **Java / Spring Boot** — `pom.xml` or Gradle builds run through `mvnw`/`gradlew` (or the installed Maven/Gradle) with Spring Boot on the chosen port.

![LiveGrid home](docs/home.png)

## Requirements

- **Node.js 20+** and **npm**
- **Git**
- **Python 3** *(optional)* — required only for Python projects; LiveGrid creates the virtual environment for you
- **Java 17+ with Maven or Gradle** *(optional)* — required only for Spring Boot/Java projects; wrapper scripts (`mvnw`/`gradlew`) are used when present
- **Docker Desktop** *(optional)* — for containerized projects and safer execution of untrusted repos
- **AI provider** *(optional)* — needed for AI edits and for adding elements to framework projects. Quick move/resize/text edits work without a key on static HTML.

Tested on Windows 11 with Node 24, npm 11, and Git 2.53. Docker was not installed on the test machine, so the Docker path is implemented but unverified locally.

## Quick start

```bash
npm install
npm run dev
```

Open **http://127.0.0.1:5173**.

On the home screen, click **Try the built-in demo site** to import the bundled Launchpad landing page, then press **Run** and switch to **Edit**.

Production-style run:

```bash
npm run build
npm start
```

Then open **http://127.0.0.1:4700**. (`dist/` must exist first; `npm run build` creates it.)

## Using the editor

| Action | How |
| --- | --- |
| Select an element | **Edit** mode, click it in the preview |
| Move | Drag the element; snap to the chosen grid size |
| Resize | Drag the square handle at the bottom-right |
| Edit text | Double-click text inside the preview, type, press Enter |
| Add an element | **+ Add** → choose a type → click a spot in the preview |
| Zoom around the site | **Interact** mode passes clicks through to the real page |
| Undo an edit | Changes tab → **Undo latest edit**, or the toolbar undo button |
| Reload preview | Toolbar reload button |

The **Inspect** panel shows the selected element, its selector, size, position, and likely source file/line. Drags are written as reviewable CSS offsets; for layout-aware refactors, ask the AI agent to clean them up.

## Importing a repository

1. Paste a GitHub URL such as `https://github.com/user/project`, or shorthand `user/project`.
2. Optionally set a branch and a workspace name.
3. Click **Import & set up**. LiveGrid clones into `./workspaces` in the background and inspects the repository. A single app with a confident framework, folder, and start command installs npm/pnpm/yarn/bun dependencies automatically and saves its run configuration. If several apps or an unclear entry/command are found, the card stops at **Needs setup** and nothing is installed yet.
4. Click the finished card. Confident projects run directly. A **Needs setup** card opens the confirmation screen, where you pick the app and press **Confirm and Run**. Python projects build a virtual environment and install from `requirements.txt`/`pyproject.toml` on the first run; Java projects use their Maven/Gradle wrapper.
5. Leaving a workspace does **not** stop its dev server, so LiveGrid caps concurrent runs at 2 (see `shared/limits.ts`). The **N running** pill in the top bar lets you see uptime and stop individual sites, and **Stop all** frees every dev server at once. Starting a third project is blocked until one is stopped.

Imported repos keep their git history. LiveGrid adds local commits only; it does not push to your remote.

## Stack detection and confirmation

Detection runs in `server/detect.ts` before install:

1. Scan the repository (up to three levels deep, skipping `node_modules`, build output, docs, and fixtures).
2. Identify Node apps from `package.json` scripts/plugins, Python apps from `requirements.txt`, `pyproject.toml`, `Pipfile`, `manage.py`, `app.py`, `main.py`, `wsgi.py`, or `asgi.py`, Spring Boot from `pom.xml`/`build.gradle`, static HTML from `index.html`, and Docker Compose from its compose file.
3. Pick the package manager from the nearest lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`), and choose the app folder, entry file, and dev command.
4. Check confidence. A single high-confidence app is imported silently. If the app list is empty, several apps exist, or the framework/entry/command is only a guess, the project becomes **Needs setup**.

The setup screen pre-fills what was found and lets you change the framework, project folder, run mode (Node, Python, Java, static, Docker Compose), package manager, package script or entry file, custom command, and optional port. It shows every detected app so a monorepo frontend and backend are never silently ignored. **Confirm and Run** saves the choice on the project (by project ID, in `data/projects.json`), applies it, and starts the app; **Save only** stores it without running.

Saved configurations are reused on every restart. LiveGrid asks again only when the saved folder, entry file, manifest, or command disappears or no longer validates. The custom command field is tokenized and restricted to normal toolchain binaries (`npm`, `pnpm`, `yarn`, `bun`, `node`, `python`, `uvicorn`, `flask`, `streamlit`, `java`, `mvn`, `gradle`, `docker`); shell operators such as `&&`, `|`, or `;` are rejected.

## Snapshotting a live page

When you want to redesign a page you don't have the repo for, use **Snapshot** instead of importing:

1. Open the **Snapshot** tab on Home and paste the full URL of one page, e.g. `https://example.com/pricing`.
2. LiveGrid downloads that page's HTML, saves it as `workspaces/<name>/index.html`, and strips `<script>` tags and inline handlers so the snapshot is inert. CSS, fonts, and images keep loading from the original site via a `<base>` tag.
3. Open the card and press **Run** — the snapshot is served by the built-in static runner. There is no clone, no `npm install`, no dev server, and nothing is sent back to the real site.
4. Edit it like any project: drag elements, resize, double-click text, use the AI tab. Edits become local git commits in the snapshot workspace, so undo and the Changes diff work the same way.
5. In the Changes tab, click **Download HTML** to export the edited page as a single file.

Snapshot limits:

- Only the page you paste is saved. Other pages, JS-driven content, and bot-protected/Cloudflare sites may be missing or refuse the fetch.
- `Request PR` is hidden for snapshots because there is no repository behind them. Deploying the HTML file is up to you.

## AI provider

Open **Settings** (gear icon) and set:

- **Base URL** — any OpenAI-compatible endpoint, e.g. `https://api.openai.com/v1`
- **Model** — e.g. `gpt-4o-mini`, or a local model name
- **API key** — stored locally in `data/settings.json`

`localhost`/`127.0.0.1` endpoints are allowed without a key, so local model servers work. In the **AI** tab, describe a change (optionally with an element selected) and run it. The agent reads the relevant files, writes only frontend source files, creates a checkpoint, and commits the result. If it errors, the workspace is rolled back.

> **Note:** the API key is stored in plain text in `data/settings.json`. That file is git-ignored, but don't commit it.

## How it works

```
Editor UI (React + Vite)       http://127.0.0.1:5173
        │  REST + WebSocket
Local bridge (Fastify)         http://127.0.0.1:4700
        │
        ├── project runner     static server / host npm / docker compose
        └── preview proxy      http://127.0.0.1:4848/p/<projectId>/
                 │  strips frame-blocking headers, injects public/overlay.js
                 ▼
        the cloned project running locally
```

- The preview is cross-origin, so `overlay.js` and the editor communicate with `postMessage`.
- `lg_pid` cookies route proxied assets, HMR, and WebSockets back to the correct project.
- Quick edits are deterministic:
  - move/resize → scoped CSS rule appended to the project stylesheet
  - text/add → static HTML rewritten with parse5, preserving the original formatting around the change
- AI edits run a small tool loop (`list_files`, `read_file`, `search_code`, `write_file`, `finish`) against frontend files only.
- Every successful change is a git commit prefixed with `livedit:`. Undo is a hard reset of the latest `livedit:` commit only.

## Project layout

```
server/        Fastify bridge, preview proxy, runners, quick edits, AI agent, git
src/           React editor UI
public/        injected overlay.js
shared/        types shared between server and UI
sample-app/    bundled Launchpad demo
docs/          screenshots
data/          local state and settings (ignored)
workspaces/    cloned projects (ignored)
```

## Scope and limitations

- **Frontend only.** LiveGrid intentionally refuses to edit backend, server, database, migration, `.env`, `package.json`, or lockfiles.
- Detection covers the stacks listed above. Other frameworks can still run by choosing the folder and a custom command in setup, as long as the binary is allowed.
- Quick text/add edits are aimed at static HTML. Framework projects use the AI agent for structural changes so the output matches components and styling conventions.
- The cloned project's dev server runs on your machine. Only import repositories you trust, and prefer Docker for anything unfamiliar.
- Docker mode requires a `docker-compose`/`compose` file; Dockerfiles without Compose fall back to host mode.
- Edits are committed locally in the workspace, not pushed to GitHub.
- Some sites block framing or rely on service workers; the proxy strips common frame headers, but complex apps may still need adjustments.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Ports already in use | LiveGrid uses `4700`, `5173`, and `4848`. Stop the conflicting process; `5173` is strict. |
| Preview is blank | Check the project's terminal log in the editor console. Make sure the dev server responds on its port. |
| `npm install` fails | Install the project's required package manager (pnpm/yarn) or use its Docker setup. |
| `No dev/start/serve script found` | The repo has no runnable JS script. Open setup and enter a custom command, or add a `dev`/`start`/`serve` script. |
| Python app will not start | Install Python 3 and make sure it is on `PATH`. Confirm the entry file and framework (Django/Flask/FastAPI/Streamlit/plain) in setup. Dependencies are installed into `workspaces/.venvs/<project>`, not into the repo. |
| Spring Boot app will not start | Install Java 21+ and Maven or Gradle, or keep the project's `mvnw`/`gradlew` wrapper. Check that `pom.xml`/`build.gradle` is in the selected folder. |
| Setup keeps appearing | The saved folder, entry file, or manifest was moved or deleted. Confirm the setup again after restoring it. |
| Docker not detected | Start Docker Desktop, then reload; projects still run on the host without it. |
| AI request fails | Check base URL, model name, key, and that the provider exposes `/chat/completions`. Local endpoints need no key. |
| Undo is disabled | Only commits whose message starts with `livedit:` can be undone. |

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Bridge (4700) + Vite UI (5173) with hot reload |
| `npm run build` | Type-check and build the UI into `dist/` |
| `npm start` | Run the bridge, serving `dist/` when built |
| `npm run typecheck` | TypeScript check only |

---

Built as a local-first alternative to hosted visual builders. Your repo, your machine, your git history.

