# Codex workflow

- After a code change, run `npm run verify` for the standard frontend build and
  Git diff checks. It explicitly disables Git's pager, so it is safe in an
  interactive terminal.
- Do not use `npm run dev` or `npm run tauri dev` as a completion check: both
  are development servers and are expected to keep running until interrupted.
- Run an additional targeted test or Rust check when the modified code needs it.
