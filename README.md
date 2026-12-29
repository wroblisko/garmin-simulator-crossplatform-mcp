# garmin-simulator-crossplatform-mcp

Cross-platform MCP server for automating the **Garmin Connect IQ Simulator** on **Windows and macOS**.

Send keys, take screenshots, build apps, and push them to the simulator – all from an AI assistant (Claude Code, Cursor, etc.) via the [Model Context Protocol](https://modelcontextprotocol.io).

> **Forked from** [thomaszipf/connectiq-simulator-mcp](https://github.com/thomaszipf/connectiq-simulator-mcp) with macOS support and workflow improvements.

## Tools

| Tool | Description |
|------|-------------|
| `init` | Reports SDK/Java paths, simulator window, permissions and whether the Mac is locked. Other tools initialize themselves |
| `send_key` | Send a key press: `up`, `down`, `enter`, `esc`, `menu`, `back`, `open_widget` |
| `test_sequence` | **Preferred.** Interleaved deploy/key/screenshot steps in one call |
| `screenshot` | Capture the simulator window as PNG |
| `launch_simulator` | Start the CIQ Simulator (auto-detects SDK path) |
| `build_app` | Compile a Connect IQ project with `monkeyc` |
| `push_app` | Push a `.prg` with `monkeydo`; starts the simulator and waits for it if needed |
| `run_tests` | Build with `--unit-test`, run the `(:test)` functions, return PASSED/FAILED (macOS) |
| `app_log` | Read what the app printed with `System.println`, including crashes (macOS) |
| `touch` | Tap, long-press or swipe the display, in display pixels (macOS) |
| `press_button` | Press or hold a physical watch button for a given time (macOS) |

`build_app`, `push_app`, `run_tests` and `app_log` need no macOS permissions.

> **Careful with `open_widget`:** it ends with ENTER, which activates the first item of an app that opens directly. Never run a build with real credentials for gates or locks. In `deploy_and_open`, pass `open_keys: []` or the exact keys, e.g. `["down", "enter"]` for an app with a glance.

### Key Reference

| Key | Effect |
|-----|--------|
| `open_widget` | DOWN + DOWN + ENTER — navigate from watch face into a widget (use after push) |
| `up` / `down` | Scroll through lists |
| `enter` | Select / confirm |
| `esc` / `back` | Go back |
| `menu` | Open menu (F3) |

## Requirements

**Both platforms:**
- Node.js >= 18
- Garmin Connect IQ SDK installed via the SDK Manager
- Java JDK (auto-detected from `JAVA_HOME` or common paths)

**macOS:**
- Accessibility permission for the app that runs the server (keys, `touch`, `press_button`)
- Screen Recording permission for the same app (screenshots)
- `swiftc` available (a small helper is compiled once into `~/Library/Caches/connectiq-simulator-mcp`)

**Windows:**
- Windows 10/11 (uses Win32 APIs via PowerShell)
- PowerShell (included with Windows)

## Installation

```bash
git clone https://github.com/wroblisko/garmin-simulator-crossplatform-mcp.git
cd garmin-simulator-crossplatform-mcp
npm install
npm run build
```

## Configuration

### Claude Code (global)

Add to `~/.claude.json`:

```json
{
  "mcpServers": {
    "connectiq-simulator": {
      "command": "node",
      "args": ["/path/to/garmin-simulator-crossplatform-mcp/dist/index.js"]
    }
  }
}
```

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "connectiq-simulator": {
      "command": "node",
      "args": ["/path/to/garmin-simulator-crossplatform-mcp/dist/index.js"]
    }
  }
}
```

## How It Works

The server auto-detects the platform on `init` and routes all calls to the appropriate implementation.

**macOS:**
- Window discovery, permission checks, mouse input: cached Swift helper
- Button and display coordinates: the SDK's own `simulator.json` of each device
- Key sending: `osascript` → System Events `key code`
- Screenshots: `screencapture -l <windowId>`
- Build/push: shells out to `monkeyc` / `monkeydo`

**Windows:**
- Window detection: PowerShell + Win32 `GetWindowRect`
- Key sending: PowerShell `SetForegroundWindow` + `SendKeys.SendWait`
- Screenshots: PowerShell `Graphics.CopyFromScreen`
- Build/push: shells out to `monkeyc.bat` / `monkeydo.bat`

## Recommended Workflow

Logic first with `run_tests`, then screens. The preferred way to build, deploy and verify is a single `test_sequence` call with `deploy_and_open`:

```json
{
  "steps": [
    {
      "action": "deploy_and_open",
      "project_path": "/path/to/widget",
      "prg_path": "/path/to/widget/App.prg",
      "device": "fenix7",
      "open_keys": ["down", "enter"]
    },
    { "action": "screenshot", "label": "initial_view" },
    { "action": "key", "key": "down", "delay": 500 },
    { "action": "screenshot", "label": "after_scroll" }
  ]
}
```

`deploy_and_open` combines `build_app` → `push_app` → `open_keys` in one step. Without `open_keys` it presses `open_widget` (DOWN, DOWN, ENTER).

### Manual workflow

```
1. init
2. run_tests         project_path, optional: jungle_file, device
3. build_app         project_path, optional: jungle_file, device, output
4. push_app          prg_path (starts the simulator if needed)
5. send_key          down, then enter
6. screenshot / test_sequence / app_log
```

## License

MIT — see [LICENSE](LICENSE)
