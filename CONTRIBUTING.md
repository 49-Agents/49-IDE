# Contributing to 49Agents

We welcome contributions! Before you get started, please read and agree to
the guidelines below.

## Contributor License Agreement (CLA)

Before your contribution can be accepted, you must agree to our
[Contributor License Agreement](CLA.md). This is required because 49Agents
is licensed under BSL 1.1, and we need to maintain the ability to offer
commercial licenses.

**By signing the CLA, you grant the 49Agents organization the right to
relicense your contributions under any terms, including proprietary or
commercial licenses.** Please read the full [CLA](CLA.md) before
contributing.

When you open a pull request for the first time, you will be asked to sign
the CLA by commenting on the PR. This is a one-time requirement.

## How to Contribute

1. **Fork the repository** and create your branch from `main`.
2. **Make your changes** with clear, descriptive commits.
3. **Test your changes** thoroughly before submitting (see
   [Running tests](#running-tests)).
4. **Open a pull request** with a clear description of what your changes do.

## Development Setup

### Prerequisites

- Node.js 22, as in `.nvmrc` (`cloud/package.json` allows 18 or later)
- tmux and ttyd, which the agent uses to run terminals. On macOS:
  `brew install tmux ttyd`. On Linux: tmux from your package manager, ttyd
  from its [releases page](https://github.com/tsl0922/ttyd/releases).

### Install and build

```bash
(cd cloud && npm install)
(cd agent && npm install)
(cd cloud && npm run build)
```

`desktop/` has its own dependencies; install them only if you work on the
macOS app. `./49ctl setup` also runs these steps, then asks how to run.

### Repository layout

- `cloud/src/`: the Express server and WebSocket relay
- `cloud/src-client/`: browser client source, not served directly
- `cloud/public/`: served files (HTML pages, `styles.css`, built `*.min.js`)
- `agent/`: the `49-agent` process that drives tmux and ttyd on each machine
- `desktop/`: the macOS tray app; `49ctl`: setup and process manager

### Building the client

After changing anything under `cloud/src-client/`, rebuild:

```bash
cd cloud && npm run build
```

This writes `cloud/public/app.min.js` and a few smaller `*.min.js` files.
Only `app.min.js` is committed: include it in your pull request, and leave
it out if you did not change client source. `styles.css` and the HTML pages
are served as they are and need no build; server and agent changes need
only a restart.

### Running locally

The normal way, as in the README:

```bash
./49ctl setup    # once
./49ctl start    # cloud server and agent; also status, logs, stop
```

If 49Agents already runs on your machine, start a separate instance on
another port so your real one is untouched:

```bash
cd cloud && PORT=2418 node src/index.js
```

Its database is `data/tc-2418.db` under the directory you start it from,
here `cloud/data/`. In a second terminal, from the repository root, start an
agent for it:

```bash
TC_CLOUD_URL=ws://localhost:2418 node agent/bin/49-agent.js start
```

It keeps its config and token in `~/.49agents/instances/localhost-2418/` and
its terminals on its own tmux server (`tmux -L localhost-2418`).
[AGENTS.md](AGENTS.md) covers how to remove an instance afterwards.

For UI work without real terminals, `./49ctl dev 2418` starts only a cloud
server (state in `.49agents/dev-2418/`, stop with `./49ctl dev-stop 2418`);
open `http://localhost:2418/?dev=true` for a panel of placeholder panes.

### Running tests

```bash
(cd cloud && npm test)
(cd agent && npm test)
(cd desktop && npm test)    # control panel logic, no install needed
```

The Playwright suite in `cloud/e2e/` drives the client on two emulated
phones. It starts its own server on port 1099 (set `E2E_PORT` to change it)
with its own database, and takes several minutes:

```bash
cd cloud
npx playwright install chromium    # once
npm run test:e2e
```

## Code Guidelines

- Keep changes focused — one feature or fix per PR.
- Follow the existing code style and conventions.
- Include comments only where the logic isn't self-evident.

## Commits and Pull Requests

- Branch from `main` in your fork, one branch per fix or feature.
- Write commit subjects in the imperative, for example "Guard the relay
  against oversized payloads". Leave a blank line, then explain why the
  change is needed.
- Keep each commit a working step.
- Open the pull request with the template: describe the change and how you
  tested it, tick the type of change, and confirm the CLA.

## Reporting Issues

Use GitHub Issues to report bugs or request features. Include:
- A clear description of the problem or feature
- Steps to reproduce (for bugs)
- Expected vs actual behavior

## License

By contributing to 49Agents, you agree that your contributions will be
licensed under the terms described in our [CLA](CLA.md) and that the
project is distributed under the [Business Source License 1.1](LICENSE).
