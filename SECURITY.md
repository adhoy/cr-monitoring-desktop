# Security & Distribution — KPI Monitor

Read this before publishing a build to anyone else's machine.

The application itself has no network client, no server, no auto-update channel,
and no way to execute another program (`child_process`, `shell.openExternal` and
`eval` are all absent, verified by audit). It cannot phone home and it cannot
accept an inbound connection. The risks that remain are almost entirely about
**how the installer travels to the user**, plus one inherent risk from parsing
untrusted files.

---

## 1. Threat model

The tool's normal job is to open CSV files that someone else produced — exported
from an OSS/EMS, forwarded by a colleague, downloaded from a share. So:

> **Every byte inside a Cell List, Formula KPI, or counter CSV is untrusted input.**

Three sinks were hardened against that (§29, §31, §33 in `CLAUDE.md`):

| Sink | Guard |
|------|-------|
| `SQL Formula` column → DuckDB SQL | `isSafeQuotedFormula` allowlist (`ALLOWED_FUNCS` + arithmetic only) |
| CSV header → SQL identifier | `quoteIdent` (doubles embedded `"`) |
| Cell/cluster names → exported CSV | `csvEsc` prefixes `'` on `= + - @` |
| Any file path from the renderer | `assertAuthorizedPath` (dialog-selected paths only) |

**Do not widen `ALLOWED_FUNCS`, and do not add a code path that reaches DuckDB or
`fs` without going through `quoteIdent` / `assertAuthorizedPath`.** Those three
functions are the entire boundary.

All of them now live in one place — `electron/security.ts` — and are covered by
`electron/security.test.ts` and `electron/pathGuard.test.ts`, which are written as
a record of the threat model: each block names the attack it prevents. CI runs
them on every pull request. Two rules follow:

- **Keep `electron/security.ts` pure.** No `electron` import, no I/O. That is what
  lets CI verify the boundary without compiling DuckDB (which needs ~9 GB of RAM —
  see §2.4), and therefore what keeps the checks running on every change.
- **`csvEsc` is duplicated on purpose** in `electron/security.ts` and
  `src/utils/csvExport.ts`, because the main process cannot import from `src/`.
  Change one, change both, and update both test files.

### Residual risk that cannot be allowlisted

A malicious CSV is still handed to DuckDB's **native** CSV parser, and
`duckdb.node` runs in the main process with full Node privileges. A memory-safety
bug in that parser would be remote-ish code execution with no JavaScript-level
guard in the way. The only mitigation is to keep `duckdb` current:

```bash
npm outdated duckdb
```

---

## 2. Publishing checklist

### 2.1 Code signing — do this if you possibly can

An unsigned installer cannot be distinguished from a trojanised copy of itself.
This is the single largest risk in shipping the app: anyone who intercepts or
re-uploads the `.exe` can add a payload, and the recipient has no way to tell.
It also trains your users to click through the SmartScreen "Unknown publisher"
warning, which is exactly the habit an attacker needs.

`electron-builder.yml` is already configured to sign; it just needs a
certificate, supplied via environment so nothing lands in git:

```powershell
$env:CSC_LINK = "C:\path\to\cert.pfx"
$env:CSC_KEY_PASSWORD = "…"
npm run build:win
```

An OV certificate still shows a SmartScreen prompt until the binary builds
reputation; an EV certificate does not. Either is a large improvement over none.

### 2.2 If you cannot sign yet — publish a checksum

```bash
npm run build:win
npm run checksums
```

This writes `release/SHA256SUMS.txt`. **Publish that hash through a different
channel than the installer.** A checksum file sitting next to the `.exe` on the
same file share protects against nothing — whoever can replace one can replace
the other. Put it in a wiki page, a pinned chat message, or the email body,
and have recipients verify:

```powershell
Get-FileHash '.\KPI Monitor Setup 1.9.0.exe' -Algorithm SHA256
```

### 2.3 Install location

The NSIS config sets `perMachine: true`, so the app installs to `Program Files`
and requires an admin token to write there.

This matters more than it looks. The default per-user location
(`%LOCALAPPDATA%\Programs\…`) is writable by **any process running as that user** —
no elevation needed. The app loads `app.asar` and an unpacked native `duckdb.node`
at every launch, so a per-user install hands ordinary malware a clean persistence
slot that runs under your application's name and icon. Do not set
`perMachine: false` or re-enable `allowToChangeInstallationDirectory` without
understanding that trade-off.

### 2.4 Keep Electron current

Electron majors go end-of-life quickly (roughly three supported at a time), and
an EOL Electron means an unpatched Chromium in the same process that holds the
preload IPC bridge. Check before each release:

```bash
npm outdated electron
```

Upgrading Electron changes the native ABI, so `duckdb` **must** be recompiled
afterwards or the app will fail to start:

```bash
npm i -D electron@latest
npm run rebuild
```

Two things to expect when you do (both learned the hard way during the 31 → 43
upgrade — see `CLAUDE.md` §33.1):

- **The C++ standard can change under you.** Electron's bundled `common.gypi`
  dictates it, and 43 moved to `-std:c++20`, which DuckDB's vendored ICU 66 does
  not compile under. `patches/duckdb+1.4.4.patch` pins `/std:c++17` for the duckdb
  target to work around it. If a future Electron breaks the build again, check
  that flag first.
- **The link step is enormous.** DuckDB links with `WholeProgramOptimization` +
  `/LTCG:INCREMENTAL`, measured at ~9 GB RAM and ~50 minutes of CPU on the dev
  machine. Budget for it, or turn LTCG off if the build host is small. This is
  build-time only — it says nothing about the app's runtime footprint.

---

## 3. Defences already in place (do not regress these)

- **`contextIsolation: true`, `nodeIntegration: false`** — the renderer has no
  direct Node access; everything crosses the narrow preload bridge.
- **Navigation locked to one URL** — `will-navigate` permits only the app's own
  `index.html`. It previously allowed any `file://`, which would have let a
  renderer bug load an attacker-dropped local HTML file *with the preload bridge
  attached*.
- **Popups denied** — `setWindowOpenHandler` returns `deny` unconditionally.
- **CSP in two places** — a `<meta>` tag in `index.html` *and* an
  `onHeadersReceived` header. The meta tag is the authoritative one, because the
  header hook is not a dependable carrier for `file://` documents. No remote
  origins appear in either: `connect-src 'self'` means a compromised renderer has
  no outbound channel.
- **Fonts are bundled**, not fetched from Google. Besides removing a per-launch
  callout to a third party, this keeps the app working on closed telco/OT
  networks.
- **Dialogs are defined in the main process** — the renderer names a *role*
  (`counter` / `cellList` / `formula` / `rawExport` / `chartExport`) and may
  suggest a filename, nothing more. Because a dialog's result becomes an
  authorised path, letting the renderer set the title and starting directory
  would let it socially-engineer the user into authorising, say, `~/.ssh/id_rsa`.
- **Build toolchain excluded from the package** — `duckdb`'s bundled `node-gyp`
  chain (the source of every `npm audit` finding in the production tree) is
  build-time only and is no longer shipped.

---

## 4. Reporting

Found something? Contact **adhy.permana05@gmail.com**.
