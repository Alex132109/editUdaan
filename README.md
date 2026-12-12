# LiveGrid

**A local, AI-powered visual editor for real websites.**

Paste a GitHub repository (or point at a local folder), and LiveGrid clones it, installs it, runs it, and opens the live site inside a visual editor. Select elements, drag them on a grid, resize them, edit copy, or ask an AI agent to make bigger changes — then review the real source diff and the git commit it created.

Everything runs on your machine. No database, no hosted backend, no account.

![LiveGrid editor](docs/editor.png)

## Features

- **Clone and run any frontend repo** — GitHub URL, `owner/repo`, or a local folder. Detects static HTML, Vite, Next.js, CRA, Vue, Svelte, Astro, and more, plus Python/Streamlit apps.
- **Live preview** — the real running site is proxied into the editor, with the visual overlay injected automatically.
- **Visual editing**
  - Click to select any element and inspect its selector, size, position, and likely source file.
  - Drag to move with optional grid snapping.
  - Resize with the corner handle.
  - Double-click text to edit it in place.
  - Insert buttons, headings, text, links, images, and dividers from the **Add** palette.
- **Real code changes** — quick edits append scoped CSS rules or update static HTML; every change lands in the project's source and is committed as `livedit: …`.
- **AI edits** — connect any OpenAI-compatible chat-completions provider. The agent can list/read/search/write frontend files, with checkpoints and automatic rollback if it fails.
- **Git history built in** — the Changes tab shows every edit, its diff, and a one-click undo for LiveGrid commits.
- **Edit any file directly** — the pencil button on each file in the left-hand tree opens an editable panel; **Save** writes the file and commits it as `livedit: edit …`.
- **Request a PR** — from the Changes tab, push your LiveGrid commits to a `livedit/…` branch and open a pull request on GitHub (repos you have write access to).
- **Docker support** — projects with a Compose file can run in containers when Docker is installed. Otherwise LiveGrid falls back to the host toolchain.
- **Python apps** — Streamlit (and other `requirements.txt`) projects get their own virtual environment under `workspaces/.venvs`, dependencies installed on first run, and a free port.

![LiveGrid home](docs/home.png)

## Requirements

- **Node.js 20+** and **npm**
- **Git**
- **Python 3** *(optional)* — required only for Streamlit/Python projects; LiveGrid creates the virtual environment for you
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
3. Click **Import & open**. LiveGrid clones into `./workspaces`.
4. If the project has a Compose file and Docker is available, the run dialog offers Docker mode. Otherwise it installs dependencies (if needed) and starts the project's dev/start script on a free local port. Python projects are detected from `requirements.txt`: LiveGrid builds a virtual environment, runs `pip install -r requirements.txt`, and launches the Streamlit entry file.

Imported repos keep their git history. LiveGrid adds local commits only; it does not push to your remote.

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
| `No dev/start/serve script found` | The repo has no runnable JS script. Python projects need a `requirements.txt` (and ideally an `app.py`/`main.py`) so LiveGrid can detect and run them. |
| Python app will not start | Install Python 3 and make sure it is on `PATH`. Dependencies are installed into `workspaces/.venvs/<project>`, not into the repo. |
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
