# 15. Build, Deployment & Operations Guide — NEXUS AI

**Status:** Draft Specification  
**Target Environment:** Windows 11 (x64)

---

## 1. Development Environment Setup (Planned Post-Approval)

### Prerequisites

| Tool | Recommended Version | Purpose |
|---|---|---|
| Windows 11 | 22H2+ (64-bit) | Primary target OS (WASAPI, UIA, DPAPI) |
| Node.js | 20 LTS or 22 LTS | `apps/backend`, `apps/desktop`, `services/browser-worker` |
| PNPM | 9.x+ | Monorepo package manager |
| Python | 3.11 or 3.12 | `services/voice-worker` & `services/desktop-worker` |
| Ollama | Latest Windows release | Local offline LLM fallback (`127.0.0.1:11434`) |
| Git | Latest | Version control & developer workflow tests |
| Visual Studio Build Tools | 2022 (C++ Desktop) | Required if native Node addons (`better-sqlite3`) compile locally |

### Planned Repository Layout

```text
nexus-ai/
├── apps/
│   ├── desktop/            # Electron + React + TypeScript UI
│   └── backend/            # Node.js Core Orchestrator, Policy Engine, DB
├── services/
│   ├── voice-worker/       # Python LiveKit Agents + Wake-Word + MossClient
│   ├── desktop-worker/     # Python Windows UIA + Screen/OCR + FS/Terminal
│   └── browser-worker/     # Node.js Playwright Worker
├── packages/
│   ├── shared-types/       # Shared TS DTOs, WS event & tool schemas
│   └── database/           # SQLite/Postgres schema & migrations
└── docs/                   # Engineering documentation (current phase)
```

---

## 2. Environment Variables (`.env.example` Template)

Secrets must **never** be committed to git. In packaged Windows builds, sensitive keys are stored via Electron `safeStorage` (Windows DPAPI) rather than plaintext `.env` files.

| Variable | Required | Default / Example | Description |
|---|---|---|---|
| `MOSS_PROJECT_ID` | Yes (Online) | *(from Moss Portal)* | Moss project identifier |
| `MOSS_PROJECT_KEY` | Yes (Online) | *(from Moss Portal)* | Moss project secret key |
| `MOSS_INFERENCE_BASE_URL` | Optional | `https://inference.moss.dev/v1` | Moss Inference API base URL |
| `MOSS_MODEL` | Optional | `moss/fastlane-1` | Default Moss model ID |
| `OLLAMA_BASE_URL` | Optional | `http://127.0.0.1:11434` | Local Ollama endpoint |
| `OLLAMA_MODEL` | Optional | `TBD-007` | Default local fallback model |
| `LIVEKIT_URL` | Yes (Voice) | `ws://127.0.0.1:7880` or Cloud URL (`TBD-002`) | LiveKit server address |
| `LIVEKIT_API_KEY` / `SECRET` | Yes (Voice) | *(local dev or cloud key)* | LiveKit room auth |
| `STT_PROVIDER_API_KEY` | Conditional | *(TBD-003)* | Required if using cloud STT |
| `TTS_PROVIDER_API_KEY` | Conditional | *(TBD-003)* | Required if using cloud TTS |
| `NEXUS_DB_PATH` | Optional | `%LOCALAPPDATA%\NexusAI\data\nexus.db` | SQLite database file path |
| `NEXUS_LOG_LEVEL` | Optional | `info` | `debug`, `info`, `warn`, `error` |

---

## 3. Local & Cloud Services Startup

1. **Local Services:**
   - Ensure Ollama daemon is running (`127.0.0.1:11434`) with the configured fallback model pulled.
   - If using local self-hosted LiveKit Server (`TBD-002`), launch `livekit-server --dev` or bundled binary on `127.0.0.1:7880`.
2. **Cloud Services:**
   - Verify outbound TLS access to `https://inference.moss.dev/v1` and valid `MOSS_PROJECT_ID`/`MOSS_PROJECT_KEY`.
   - Verify STT/TTS cloud API keys (if cloud STT/TTS is selected in `TBD-003`).
3. **Application Startup Sequence (Supervisor in Electron Main):**
   - Acquire Windows single-instance lock.
   - Generate 256-bit `LOCAL_SESSION_TOKEN` in memory.
   - Start `apps/backend` → wait for `/health` & SQLite migrations complete.
   - Start `services/voice-worker`, `services/desktop-worker`, and `services/browser-worker`.
   - Open Electron renderer window and load authenticated WebSocket bootstrap.

---

## 4. Windows Installer & Packaging (Milestone 13)

- **Packager:** `electron-builder` targeting Windows 11 x64 NSIS `.exe` installer (`TBD-010`: evaluate MSIX for Microsoft Store / signed enterprise distribution).
- **Bundled Runtimes:** Embed portable Python runtime + pre-built wheel dependencies for `voice-worker` and `desktop-worker` inside `resources/python/` so end users do not manually install Python.
- **Playwright Browser:** Either bundle Chromium binaries or run an automated first-launch download step with progress UI.
- **App Data Directories:**
  - Database & browser profile: `%LOCALAPPDATA%\NexusAI\`
  - Logs: `%LOCALAPPDATA%\NexusAI\logs\`

---

## 5. Logging, Updates & Uninstallation

- **Structured Logging:** JSON-lines rotating logs (`nexus-backend.log`, `voice-worker.log`, `desktop-worker.log`, max 10 MB × 5 files). Strict middleware scrubs `Bearer` tokens, API keys, and sensitive file contents.
- **Updates:** Manual installer check or `electron-updater` release channel (`TBD-010` requires code signing for silent auto-updates on Windows).
- **Uninstallation:** Standard Windows "Installed Apps" / NSIS uninstaller removes application binaries cleanly and prompts the user whether to **keep** or **delete** `%LOCALAPPDATA%\NexusAI\` (user memories, DB, and DPAPI settings).

---

## 6. Troubleshooting Guide

| Symptom | Likely Cause | Resolution |
|---|---|---|
| Voice Orb stuck in `ERROR_NO_MIC` | Windows Microphone Privacy toggle off or wrong input device | Enable desktop app mic access in Windows Settings → Privacy → Microphone; select device in NEXUS Settings |
| Immediate switch to `OFFLINE (Ollama)` while online | Invalid `MOSS_PROJECT_ID`/`MOSS_PROJECT_KEY` or firewall blocking `inference.moss.dev` | Re-enter Moss Portal keys in Settings; inspect redacted HTTP status in Activity/Logs |
| `"Cannot interact with active window"` | Target app running as Administrator (Windows UIPI block) | Run target app as normal user or complete elevated step manually |
| Ollama fallback fails with connection refused | Ollama service not started or fallback model not pulled | Launch Ollama desktop/service and pull configured fallback model |
| Playwright browser fails to launch | Chromium binary missing or corrupted profile lock | Run Playwright browser repair from Settings or clear stale lock in `%LOCALAPPDATA%\NexusAI\browser-profile` |
