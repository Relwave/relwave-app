<div align="center">

<img src="public/wave.png" alt="RelWave Logo" width="160" />

# RelWave

**The Local-First Database Client for Modern Developers.**

_RelWave brings the power of native Git versioning, visual ER diagrams, and seamless schema management into one blazingly fast desktop application. Built for developers who demand more._

[![Version](https://img.shields.io/badge/version-1.5.5-0066ff?style=for-the-badge&logo=semver)](https://github.com/Relwave/relwave-app/releases)
[![License](https://img.shields.io/badge/license-MIT-00cc66?style=for-the-badge)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-1f2937?style=for-the-badge&logo=windows)](https://github.com/Relwave/relwave-app/releases)
[![Tauri](https://img.shields.io/badge/built%20with-Tauri-FFC131?style=for-the-badge&logo=tauri)](https://tauri.app/)

<br/>

<a href="https://www.producthunt.com/products/relwave?utm_source=badge-follow&utm_medium=badge&utm_source=badge-relwave" target="_blank"><img src="https://api.producthunt.com/widgets/embed-image/v1/follow.svg?product_id=1261972&theme=dark" alt="RelWave - A&#0032;local&#0045;first&#0032;database&#0032;client&#0032;with&#0032;Git&#0045;powered&#0032;workflows | Product Hunt" style="width: 250px; height: 54px;" width="250" height="54" /></a>

<br/>

[**🚀 Quick Start**](INSTALLATION.md) &nbsp;•&nbsp; [**📥 Download Now**](https://github.com/Relwave/relwave-app/releases) &nbsp;•&nbsp; [**📖 Documentation**](https://github.com/Relwave/relwave-app/wiki)

<br/>
<br/>

<img src="public/dashboard.png" alt="RelWave SQL Workspace" width="900" />

</div>

<br />

## ✨ Why RelWave?

**RelWave** isn't just another database query tool. It's a cohesive development environment where **schema exploration, visual modeling, and version control** collide. Built on a native bridge architecture, it delivers the raw power of low-level database drivers with the elegance of a modern React interface.

<div align="center">
<table>
  <tr>
    <td align="center" width="25%">
      <br />
      <img src="https://raw.githubusercontent.com/PKief/vscode-material-icon-theme/main/icons/database.svg" width="48" />
      <br />
      <br />
      <b>Native Core</b>
      <br />
      <br />
      Direct connections via native drivers (PostgreSQL, MySQL, SQLite, DuckDB, ClickHouse, MongoDB). Zero browser overhead. Pure speed.
    </td>
    <td align="center" width="25%">
      <br />
      <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@latest/icons/git/git-original.svg" width="48" />
      <br />
      <br />
      <b>Git Integrated</b>
      <br />
      <br />
      First-class Git support. Automated schema drift diffing, dialect-aware migration generation, commit, and branch workflows.
    </td>
    <td align="center" width="25%">
      <br />
      <img src="https://raw.githubusercontent.com/PKief/vscode-material-icon-theme/main/icons/lock.svg" width="48" />
      <br />
      <br />
      <b>Secure & Private</b>
      <br />
      <br />
      Local-first design. Encrypted credentials stored securely with AES-256-CBC and OS keyring for SSH. Privacy-preserving query literal redaction.
    </td>
    <td align="center" width="25%">
      <br />
      <img src="https://raw.githubusercontent.com/PKief/vscode-material-icon-theme/main/icons/visualstudio.svg" width="48" />
      <br />
      <br />
      <b>Visual First</b>
      <br />
      <br />
      Interactive ER Diagrams, Execution Plan (EXPLAIN) hierarchy, Index Health panel, and AI Performance Copilot built right in.
    </td>
  </tr>
</table>
</div>

<br />

## 🛠️ Technology Stack

RelWave is built using a modern, high-performance tech stack ensuring both a buttery-smooth UI and robust backend operations.

<div align="center">
<br />
<img src="https://skillicons.dev/icons?i=tauri,rust,react,ts,nodejs,tailwind,git,postgres,mysql,sqlite,mongodb&perline=11" />
<br />
<br />
<i>Powered by Tauri, React 19, and a high-speed Node.js Bridge.</i>
</div>

<br />

## 🚀 Quick Start

### 📥 Download

For a full setup guide, see [INSTALLATION.md](INSTALLATION.md).

| OS          | Format               | Link                                                                  |
| :---------- | :------------------- | :-------------------------------------------------------------------- |
| **Windows** | `.exe` / `.msi`      | [Download Installer](https://github.com/Relwave/relwave-app/releases) |
| **Linux**   | `.deb` / `.AppImage` | [Download Package](https://github.com/Relwave/relwave-app/releases)   |

### 💻 Development Setup

Want to build RelWave from source? It's easy:

```bash
# Clone the repository
git clone https://github.com/Relwave/relwave-app.git
cd relwave-app

# Install dependencies (Main App & Node Bridge)
pnpm install
pnpm --dir bridge install

# Build the Bridge
pnpm bridge:package

# Launch development environment
pnpm tauri dev
```

> **Note:** If you need custom bridge database values, copy `bridge/.env.example` to `bridge/.env` and adjust your local settings.

<br />

## 🏗️ Architecture

RelWave uses a **three-layer bridge architecture**. React owns the user experience, Tauri/Rust provides the native desktop shell and process boundary, and the dedicated Node.js bridge performs database, Git, filesystem, monitoring, and AI work. Requests and responses travel between the frontend and bridge as newline-delimited JSON-RPC messages over Tauri-managed stdio pipes.

<img width="1565" height="518" alt="image" src="https://github.com/user-attachments/assets/defdc3b7-7555-40ac-bf97-b1cb9420b325" />

The request path is **React UI -> Tauri command -> Node.js JSON-RPC handler -> service -> database, Git, local storage, monitoring, or LLM provider**. Responses return through the same boundary in reverse. Long-running SQL queries additionally stream `query.result`, `query.progress`, and `query.done` notifications back to the React client. The Node.js bridge contains the database connectors (PostgreSQL, MySQL/MariaDB, SQLite, DuckDB, ClickHouse, MongoDB), Git service, AI services, monitoring services, project stores, credential access, and SSH tunnel handling.

<br />

## 🤝 Contributing

We absolutely love contributions! Whether it's a bug fix, a new database driver, or a UI enhancement, your help makes RelWave better for everyone.

Check out our full contributing guide in [CONTRIBUTING.md](CONTRIBUTING.md).

1. **Fork** the project.
2. **Create** your feature branch: `git checkout -b feature/amazing-feature`
3. **Commit** your changes: `git commit -m 'feat: add amazing feature'`
4. **Push** to the branch: `git push origin feature/amazing-feature`
5. **Open** a Pull Request.

<br />

---

<div align="center">
  <b>Built with ❤️ by the RelWave team.</b><br /><br />
  <a href="https://github.com/Relwave/relwave-app/issues">Report Bug</a> · 
  <a href="https://github.com/Relwave/relwave-app/issues">Request Feature</a>
</div>
