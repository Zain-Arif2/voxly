# Voxly

Voxly is a Windows desktop voice assistant for dictation, AI-assisted writing, and meeting notes. Your workspace and meeting data are kept locally in your Windows user-data folder.

## Features

- Dictate text into the active app, or use Assistant and Prompt modes to draft or reshape text.
- Record a meeting when you click Record, then review its transcript, notes, and generated English summary.
- View meeting history, manage personalization, and use the built-in shortcut and notch controls.
- Connect Google for Calendar visibility and confirmation-gated Gmail drafts. Optional MCP tools are configured by the user.

## Technology

Electron, React, TypeScript, electron-vite, SQLite (`node:sqlite`), and Groq for audio transcription and text generation.

```mermaid
flowchart LR
  R[Renderer: React UI] <-->|typed IPC| P[Preload: isolated bridge]
  P <-->|validated IPC| M[Main: Electron services]
  M -->|read and write| DB[(SQLite in userData)]
  M -->|transcription and generation| G[Groq API]
```

## Development

Requirements: Node.js and npm for the versions supported by the lockfile.

```powershell
npm install
Copy-Item .env.example .env
# Add your own provider values to .env, then:
npm run dev
```

The development app reads `.env` from the project directory. A packaged app reads configuration only from `.env` in its user-data directory; it never loads configuration from the installation directory. See [`.env.example`](./.env.example) for supported settings.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development app |
| `npm run typecheck` | Run the TypeScript checker |
| `npm run build` | Build and type-check the application |
| `npm run test:unit` | Run mocked unit tests |
| `npm run test:e2e` | Run mocked Electron end-to-end tests |
| `npm run dist:dir` | Build an unpacked Windows x64 app in `release/win-unpacked` |
| `npm run dist` | Build the Windows x64 NSIS installer in `release` |

## Privacy and security

- Provider keys are read and used in the Electron main process; they are not exposed to the renderer.
- Google session tokens are encrypted using Electron `safeStorage`.
- Gmail integration creates drafts only; Voxly does not send, delete, or edit existing messages.
- A meeting recording starts only when you click Record. Audio is sent to Groq for transcription and summarization.
- The SQLite database and application logs are stored under Electron's per-user `userData` directory. Additive migrations preserve existing data.

The Windows installer is currently unsigned. Windows SmartScreen may show a warning when you first run it; verify that the installer is named `Voxly-Setup-0.1.0.exe` and that it came from the expected Voxly release before choosing to continue.
