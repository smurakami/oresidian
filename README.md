<p align="center">
  <img src="docs/assets/oresidian-icon.png" width="160" alt="Oresidian icon">
</p>

# Oresidian

### Another Obsidian viewer for vimmers.

[日本語版](README.ja.md)

Oresidian is a local-first home for people who would rather keep their hands on the keyboard. It reads and writes your existing Obsidian vault as plain Markdown, then lets a single, Vim-native logical cursor move through it without asking the browser where your attention should be.

Your notes should outlive an app, welcome an AI, and remain yours to reshape. Oresidian is built around that belief: a vault of ordinary files, close at hand, ready for your own habits and tools.

> **Project status:** Oresidian is an early-stage work in progress. It is usable for development and experimentation, but its interface and behavior may change.

## Name & icon

**Ore** carries two ideas. It plays on a Japanese prefix that evokes a one-of-a-kind piece, specially customized for oneself, and on the English word *ore*: raw material that grows in value as it is refined and polished.

The icon is inspired by Jiro-style ramen, a distinctly Japanese style of ramen assembled and served with toppings freely customized to each guest's preference at the counter. It is a small reminder that a tool can arrive with a shape, then become your own.

## A small manifesto

- **Let the keyboard carry the whole journey.** From reading and moving to editing and saving, Oresidian is shaped around Vim muscle memory and deliberate, keyboard-first flow.
- **Keep a vault an AI can understand.** Your knowledge stays in local, human-readable Markdown: simple for people to own, easy for AI tools to inspect and work alongside.
- **Make the application itself your own.** Oresidian is designed to be open to modification: anyone can adapt the app to their own way of thinking. Its web-based frontend architecture makes that customization approachable with familiar web technologies.
- **See the structure, not just the source.** Tables, code blocks, block quotes, math, frontmatter, lists, images, links, and Obsidian wiki embeds are rendered as parts of a living document.

## Features today

- Vim-style Normal and Visual modes, with `h`, `j`, `k`, `l`, word motions, find motions, page motions, and document motions
- A logical cursor that can move through physical Markdown lines, including blank lines
- Inline editing powered by CodeMirror with `i`, `a`, `I`, and `A`; save with `Esc` or `Cmd/Ctrl+S`
- Table navigation and cell editing with Vim keys
- Rendering for frontmatter, headings, lists, tasks, block quotes, links, images, tables, code blocks, math, and footnotes
- Safe resolution of standard Markdown images and Obsidian wiki embeds inside the vault
- Direct vault reading and atomic Markdown saves through Rust IPC, with revision-conflict detection
- Vault switching and persistent app settings

## Getting started

### Prerequisites

- Node.js 24 or later
- Rust stable
- macOS Command Line Tools (on macOS)

### Install and run

```bash
npm install
npm run tauri dev
```

On first launch, choose the folder that contains your Obsidian vault. You can switch vaults later from the sidebar.

The selected vault path and theme are stored in the app's global `.oresidian/settings.json`. On macOS, this is normally located at:

```text
~/Library/Application Support/app.oresidian.desktop/.oresidian/settings.json
```

For development or CI, set `ORESIDIAN_VAULT_PATH` to temporarily override the selected vault. `VIMSIDIAN_VAULT_PATH` is also accepted during the migration period.

## Keyboard basics

| Action | Keys |
| --- | --- |
| Move | `h` `j` `k` `l`, arrow keys |
| Move by word | `w` `b` `e` `ge`, `W` `B` `E` `gE` |
| Line and document motions | `0` `^` `$`, `gg`, `G` |
| Find in line | `f` `F` `t` `T`, then `;` or `,` |
| Enter editing | `i` `a` `I` `A` |
| Save an edit | `Esc` or `Cmd/Ctrl+S` |
| Enter a table or expand an image | `Enter` |
| Toggle a task (current fixture) | `x` or `Space` |
| Enter Visual mode | `v` or `V` |

See the in-app keyboard help for the complete keymap.

## Development

```bash
npm run verify
npm run lint
npm run test
npm run test:e2e
cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

`npm run verify` runs the frontend build and Git diff checks. Do not use the development-server commands as a completion check; they intentionally keep running.

## Design principles

- Markdown is canonical data; any future SQLite index is a rebuildable derivative.
- Normal and Visual mode state does not depend on DOM focus.
- Insert mode alone delegates focus to the editing surface.
- New notes created by Oresidian are placed under `Inbox/`.
- Automated tests use anonymized fixtures, never a real vault.

## Documentation

- [Architecture](docs/architecture.md)
- [Design decisions](docs/decisions.md)
- [Implementation status](docs/IMPLEMENTATION_STATUS.md)
- [Implementation handoff](CODEX_IMPLEMENTATION_HANDOFF.md)
