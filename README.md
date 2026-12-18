<div align="center">

<img src="public/wave.png" alt="RelWave Logo" width="120" />

# RelWave

Local-first desktop database client for SQL, document, and key-value workflows.

[![Version](https://img.shields.io/badge/version-1.5.5-0066ff?style=flat-square)](https://github.com/Relwave/relwave-app/releases)
[![License](https://img.shields.io/badge/license-MIT-00cc66?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-1f2937?style=flat-square)](https://github.com/Relwave/relwave-app/releases)
[![Tauri](https://img.shields.io/badge/tauri-2.x-FFC131?style=flat-square)](https://tauri.app/)

[Website](https://relwave.tech) · [Releases](https://github.com/Relwave/relwave-app/releases) · [Installation](INSTALLATION.md) · [Architecture](ARCHITECTURE.md)

<br />

<img src="public/dashboard.png" alt="RelWave Workspace" width="900" />

</div>

## Supported Engines

PostgreSQL, MySQL, MariaDB, SQLite, DuckDB, ClickHouse, MongoDB, and Redis.

For downloads, feature overviews, and comparisons, visit [relwave.tech](https://relwave.tech).

## Development Setup

```bash
# Clone the repository
git clone https://github.com/Relwave/relwave-app.git
cd relwave-app

# Install dependencies (frontend and Node.js bridge)
pnpm install
pnpm --dir bridge install

# Build the bridge
pnpm bridge:package

# Launch the Tauri development app
pnpm tauri dev
```

For custom bridge configuration, copy `bridge/.env.example` to `bridge/.env`.

### Verification

```bash
pnpm test
pnpm --dir bridge test
npx tsc --noEmit
```

## Architecture

RelWave runs a tri-layer desktop architecture: a React 19 + TypeScript frontend inside a Tauri 2 (Rust) shell, communicating with a standalone Node.js 22 bridge process over newline-delimited JSON-RPC 2.0 (`stdin` / `stdout`).

See [ARCHITECTURE.md](ARCHITECTURE.md), [DECISION.md](DECISION.md), and [FEATURES.md](FEATURES.md) for technical details.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines and pull request workflow.

- [Report a Bug](https://github.com/Relwave/relwave-app/issues)
- [Request a Feature](https://github.com/Relwave/relwave-app/issues)
- [MIT License](LICENSE)
