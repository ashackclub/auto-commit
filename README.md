# Auto-Commit

AS Hack Club's Auto-Commit software. Watches the OneDrive `User Profiles!` folder and auto-commits changes to public GitHub repos in the [`ashackclub`](https://github.com/ashackclub) org.

## How it works

```
OneDrive "User Profiles!"  ──rsync──▶  nest (/root/as-autocommit/incoming)
  (Mac courier, launchd)                 │
                                         ▼
                              nest brain (this app)
                              ├─ proposals: new folders show up in the dashboard
                              ├─ "Make repo and track changes" creates the GitHub repo
                              ├─ commit engine: clusters saves, backdates commits
                              └─ dashboard on 127.0.0.1:4600 (SSH tunnel / cloudflared)
```

- **Mac agent** (`agent/index.js`) is deliberately dumb: it just mirrors the folder
  over SSH. If OneDrive API access ever becomes possible, delete it and have the
  nest poll Microsoft directly — nothing else changes.
- **Nest brain** (`server/`) holds all state (sqlite), runs the git engine, and
  serves the admin dashboard.

## The commits

- Title: `14:32 - 03/12/2026` (24h, UK date), with `(2)` when the minute repeats.
- Body: `Auto-Commited by AS Hack Club's Auto-Commit software. <file counts/names>`
- **Backdated**: each commit is stamped with the time the edit was actually made
  (`GIT_AUTHOR_DATE` / `GIT_COMMITTER_DATE`), so when the Mac catches up after being
  offline, several changes are released later but GitHub shows each edit's real time.
- Cadence: every 2 saves by default (configurable), plus a quiet-period mode.

Repo names are `<person-dashed>-<folder-dashed>`, lowercase, public — e.g.
`fiona-b-personal-art-website`.

## Running

```sh
node --test test/*.test.js   # tests (28)
node server/index.js         # nest brain (needs AC_DATA_DIR or config.json)
node agent/index.js          # Mac courier (config at ~/.as-autocommit/config.json)
```

Zero runtime dependencies — Node 22+ only (`node:sqlite`, `node:http`).

Dashboard: `ssh -L 4600:localhost:4600 mini-jacob@hackclub.app` then open
<http://localhost:4600>.

## Notes

- `Charles P/Boba Drops/.git` is a personal nested repo — the courier excludes all
  `.git` dirs and it is never touched.
- Only person-level **subfolders** become repos; loose files at person level are
  ignored.
