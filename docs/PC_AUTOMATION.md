# 06. Windows PC Automation Specification — NEXUS AI

**Status:** Draft Specification  
**Target OS:** Windows 11 (x64)  
**Workers:** `services/desktop-worker` (Python + Win UIA) & `services/browser-worker` (Node.js + Playwright)

---

## 1. Separation of Control & Execution

NEXUS AI enforces a strict separation between **AI planning** (`apps/backend`) and **OS/browser execution** (`services/desktop-worker` and `services/browser-worker`):

- Workers have **zero** LLM credentials and make **zero** autonomous decisions.
- Workers execute only signed, schema-validated JSON-RPC requests dispatched by the Backend Policy Engine.
- Workers run as standard-privilege (non-administrator) processes by default.

---

## 2. Windows Application Control & Windows UI Automation (UIA)

`services/desktop-worker` relies on **Windows UI Automation (UIA)** (via Python `uiautomation` / `comtypes`) as the primary mechanism for inspecting and driving Windows 11 applications, avoiding fragile hardcoded screen coordinates whenever possible.

### Capabilities

- **Window Discovery & Focus:** Enumerate top-level windows (`hwnd`, process name, PID, title, bounding rect), bring target windows to foreground safely, minimize/maximize/restore.
- **Accessibility Tree Inspection:** Traverse UIA control trees up to bounded depth, extracting `AutomationId`, `Name`, `ControlType`, `IsEnabled`, and supported patterns (`InvokePattern`, `ValuePattern`, `SelectionItemPattern`, `ScrollPattern`).
- **Semantic Targeting:** Locate controls deterministically using `(windowHandle, automationId)` or `(controlType, name)` rather than raw pixel guesses.
- **Structured Input Patterns:** Prefer UIA `Invoke()` and `SetValue()` over simulated keystrokes when supported by the target control.

---

## 3. Keyboard & Mouse Automation

When a UI framework lacks full UIA pattern support (e.g., custom Electron canvases or legacy Win32 widgets), `desktop-worker` provides bounded Win32 `SendInput` wrappers:

- **Mouse Actions:** Move cursor smoothly or directly to verified control bounding-box centers, single/double left click, right click, drag (bounded), and scroll.
- **Keyboard Actions:** Text typing (Unicode `SendInput` for non-ASCII safety), bounded key chords (e.g., `Ctrl+S`, `Ctrl+C`, `Alt+Tab`), and **guaranteed modifier-key release** (`finally` block releases `Ctrl`, `Alt`, `Shift`, `Win` on any error or abort).
- **DPI Awareness:** Worker process declares Per-Monitor v2 DPI awareness (`SetProcessDpiAwarenessContext`) so multi-monitor scaling (100%, 125%, 150%) aligns accurately between UIA rectangles and screen captures.

---

## 4. Screen Inspection

Screen inspection enables NEXUS to understand visual state when UIA metadata is incomplete:

- **Capture Method:** Fast region/window capture via `mss` or Windows Graphics Capture API (`TBD` benchmark in Milestone 7).
- **OCR Layer:** Local text extraction (Windows Media OCR `winrt.windows.media.ocr` or Tesseract `TBD`) returning text blocks + bounding boxes.
- **VLM Fallback (`TBD-008`):** Optional cropped screenshot inspection for MVP-plus/Full Product when UIA + OCR cannot disambiguate visual elements; requires explicit user privacy consent before sending screenshots to any cloud model.
- **Credential & Sensitive Window Masking:** Before capturing or returning screen data, `desktop-worker` checks active window process/title against sensitive exclusions (e.g., Windows Security UAC prompts, password managers like 1Password/Bitwarden, private/incognito banking tabs, `.env` editors if configured) and redacts or refuses capture.

---

## 5. File Management

File operations run inside `desktop-worker` under strict path canonicalization (`os.path.realpath` + symlink/junction resolution):

- **Allowed Workspace Roots (Configurable in Settings):** Default allowlist covers user-approved directories (e.g., `%USERPROFILE%\Documents`, `%USERPROFILE%\Downloads`, `%USERPROFILE%\Desktop`, and explicitly registered project folders).
- **Hard-Blocked Paths (Never Accessible):** `C:\Windows`, `C:\Program Files`, `C:\Program Files (x86)`, SAM/registry hives, SSH/PGP private key directories (`~/.ssh`, `~/.gnupg`), browser credential stores (`AppData\Local\Google\Chrome\User Data\...`), and NEXUS's own credential/database internals.
- **Supported Operations:** `list_dir`, `stat`, `read_text` (size-capped), `search_glob`, `write_file` (approval gated for overwrites/new external files), `move_file`, `copy_file`, and `delete_file` (**always `CRITICAL` / Recycle Bin preferred over permanent unlink**).

---

## 6. Terminal & Developer Workflow Operations

Developer productivity commands run through `terminal.run_allowlisted` rather than unconstrained `powershell -Command <arbitrary>`:

- **Non-Interactive Execution:** Spawned via `subprocess` with `shell=False` wherever possible, explicit executable + argument arrays, captured `stdout`/`stderr` (size-capped), explicit working-directory validation, and strict execution timeouts (default 30s, configurable up to 120s for test suites).
- **Tiered Command Policy:**
  - `LOW` (auto-allowed inside registered project repos): `git status`, `git diff`, `git log -n ...`, `node -v`, `python --version`, `dir`/`ls`.
  - `MEDIUM` (session-allowable or confirm): `pnpm test`, `pytest`, `pnpm build`, `git branch`.
  - `HIGH` (explicit approval required): `git commit`, `git push`, `pnpm install`, `pip install`, package removals, scripts modifying repo state.
  - `DENIED / CRITICAL`: `format`, `diskpart`, `reg delete`, `bcdedit`, `Invoke-Expression` / encoded PowerShell (`-EncodedCommand`), privilege escalation (`runas`), disabling Defender/firewall.

---

## 7. Application Launching & Browser Integration

### Application Launching (`app.launch`)

- Resolves applications via an explicit **Application Registry** (Start Menu shortcuts, registered `.exe` paths, Windows URI schemes, or PATH-resolved safe binaries like `code`, `wt`, `explorer`).
- Never executes arbitrary downloaded binaries in `Downloads` or `Temp` without `CRITICAL` user confirmation.

### Browser Integration (`services/browser-worker` — Playwright)

- Runs a dedicated **Playwright Chromium** instance using an isolated NEXUS browser profile (`%LOCALAPPDATA%\NexusAI\browser-profile`) so user banking/primary sessions remain isolated unless explicitly imported/authenticated by the user.
- **Capabilities:** Open/switch tabs, navigate (`http://` / `https://` only; `file://` and `javascript:` blocked), extract clean structured DOM/accessibility snapshots, click/type into elements, wait for network/selectors, and capture page screenshots.
- **Sensitive Gate:** Form submissions (`POST`), login/credential entry, checkout/payment pages, and file downloads require explicit human confirmation in the Electron UI.

---

## 8. Local Worker Architecture & Restricted Execution

```mermaid
flowchart LR
    BE["apps/backend\nPolicy Engine"] -->|"Authenticated Loopback RPC\n+ Signed Action Envelope"| DW["services/desktop-worker\n(Python Standard User)"]
    BE -->|"Authenticated Loopback RPC\n+ Signed Action Envelope"| BW["services/browser-worker\n(Node.js + Playwright)"]
    DW --> UIA["Windows UIA / SendInput"]
    DW --> FS["Canonicalized FS Sandbox"]
    DW --> TERM["shell=False Subprocess Runner"]
    BW --> CHROMIUM["Isolated Playwright Chromium"]
```

- **Heartbeat & Watchdog:** Both workers emit periodic heartbeats. If a worker hangs during an action, `apps/backend` cancels the request and terminates/respawns the worker process.
- **Emergency Stop Hook:** On `E-Stop`, `apps/backend` sends an immediate abort frame and—if unacknowledged within 150ms—terminates the worker OS process tree (`taskkill /T /F` / `TerminateProcess`) and resets keyboard modifier states.

---

## 9. Supported Operations Summary & Limitations

### Supported in MVP

- Focus, launch, inspect, click, and type in standard Win32, WPF, UWP, and Electron desktop apps exposing UIA.
- Read/organize files inside user-approved folders.
- Run developer CLI workflows (`git`, `pnpm`, `python`, `pytest`) inside approved project roots.
- Navigate, research, extract content, and fill/submit approved forms in Playwright Chromium.

### Known Windows 11 Limitations

1. **Elevated (Admin) Windows & UAC:** Because `desktop-worker` runs as a standard user for safety, Windows UIPI (User Interface Privilege Isolation) blocks inspecting or sending input to Administrator-elevated windows or UAC secure desktops. NEXUS detects UIPI elevation and informs the user to perform elevated steps manually.
2. **Owner-Drawn / Game / Canvas UIs:** Applications rendered purely via DirectX/OpenGL/WebGL without UIA accessibility trees (e.g., games, remote desktop clients, some creative suites) cannot be targeted semantically via UIA and rely on limited OCR or post-MVP VLM support.
3. **DRM / Protected Content:** Protected media windows return black frames to screen capture APIs by OS design.
4. **Anti-Bot / CAPTCHA Websites:** Playwright automation will never bypass CAPTCHAs or anti-bot gates; when encountered, NEXUS pauses and hands control to the user in the visible browser window.
