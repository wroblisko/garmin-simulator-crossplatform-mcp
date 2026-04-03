#!/usr/bin/env node

/**
 * MCP server for Garmin Connect IQ Simulator.
 *
 * Tools:
 *   init             – initialize the server (MUST be called first)
 *   send_key         – send a single key press (up/down/enter/esc/menu/back)
 *   send_key_sequence– send multiple keys with delays
 *   screenshot       – capture the simulator window as PNG
 *   test_sequence    – interleaved keys + screenshots for visual testing
 *   launch_simulator – start the CIQ simulator
 *   build_app        – compile a Connect IQ project
 *   push_app         – push a .prg to the running simulator
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as sim from "./simulator.js";

const server = new McpServer(
  { name: "connectiq-simulator", version: "0.1.0" },
  {
    instructions: `
Garmin Connect IQ Simulator MCP server. Allows building, deploying, and interactively testing CIQ widgets/apps directly in the simulator.

## Required first step
Always call init() before anything else. It detects the platform, SDK path, Java path, simulator window, and verifies permissions. If the simulator is not running yet, call launch_simulator() first, then init().

## Fastest workflow: build → deploy → open widget
Use test_sequence() with a deploy_and_open step as the first action. This single call handles build, push, navigation into the widget, and captures screenshots — all in one round-trip:

  test_sequence([
    { "action": "deploy_and_open", "project_path": "/abs/path/to/project", "prg_path": "/abs/path/to/project/build/App.prg" },
    { "action": "screenshot", "label": "initial" },
    { "action": "key", "key": "down", "delay": 500 },
    { "action": "screenshot", "label": "after_down" }
  ])

You can also call build_app(), push_app(), and send_key() separately, but test_sequence() is faster and returns all screenshots inline.

## Jungle files and build targets
A Connect IQ project can have multiple .jungle files controlling what gets compiled:
- monkey.jungle — default project file, used when no jungle_file is specified
- :testonly target — build with a jungle file that includes unit tests (e.g. monkey_test.jungle or a file that adds the tests/ source folder). Pass it as jungle_file in build_app() or in the deploy_and_open step.
- :notest target — build the release version without tests, usually the default monkey.jungle

Example: to run unit tests, pass jungle_file pointing to the test jungle, e.g.:
  { "action": "deploy_and_open", "project_path": "/path/project", "prg_path": "/path/project/build/AppTest.prg", "jungle_file": "/path/project/monkey_test.jungle" }

The prg_path must match what the build actually produces — check the build output for the exact filename.

## App settings injection (-a flag)
Use app_settings in push_app() or deploy_and_open to inject a settings file into the simulator via monkeydo -a.
Format: "local/path/dev-settings.json:GARMIN/Settings/app-settings.json"
The left side is a local file path, the right side is the destination path on the simulated device.
Example: push_app({ prg_path: "...", app_settings: "dev-settings.json:GARMIN/Settings/app-settings.json" })

## Key reference
up, down, enter, esc, menu, back — standard watch buttons
open_widget — shortcut that sends DOWN + DOWN + ENTER to navigate from the watch face into the first widget in the list
`,
  },
);

// ── init ────────────────────────────────────────────────────────────────────

server.tool(
  "init",
  `Initialize the simulator MCP server. You MUST call this tool before using any other tool in this server.
What it does: detects platform (macOS/Windows), finds Connect IQ SDK and Java paths, locates the running simulator window, and verifies permissions (accessibility, screen recording on macOS).
Returns a status report with all discovered paths and check results.
If any check fails, the report will explain what's missing and how to fix it.`,
  {},
  async () => {
    try {
      const result = await sim.init();
      const lines = [`Platform: ${result.platform}`];
      lines.push(`SDK: ${result.sdkPath ?? "not found"}`);
      lines.push(`Java: ${result.javaPath ?? "not found"}`);
      lines.push(
        `Simulator: ${result.simulatorWindow ? result.simulatorWindow.title + " (" + result.simulatorWindow.width + "x" + result.simulatorWindow.height + ")" : "not found"}`,
      );
      lines.push("");
      lines.push("Checks:");
      for (const c of result.checks) {
        const icon = c.status === "ok" ? "[OK]" : c.status === "warning" ? "[WARN]" : "[ERROR]";
        lines.push(`  ${icon} ${c.name}: ${c.detail}`);
      }
      const hasErrors = result.checks.some((c) => c.status === "error");
      if (hasErrors) {
        lines.push("\nSome checks failed. Functionality may be limited.");
      }
      return { content: [{ type: "text", text: lines.join("\n") }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── send_key ────────────────────────────────────────────────────────────────

server.tool(
  "send_key",
  "Send a single key press to the Garmin Connect IQ Simulator. Requires 'init' first. Keys: up (scroll up), down (scroll down), enter (select/tap), esc (back), menu (open menu, mapped to F3), back (same as esc), open_widget (press DOWN + DOWN + ENTER to navigate to and open the widget — use after push_app).",
  { key: z.enum(["up", "down", "enter", "esc", "menu", "back", "open_widget"]).describe("Key to send") },
  async ({ key }) => {
    if (!sim.isInitialized()) {
      return {
        content: [
          {
            type: "text",
            text: "Error: Server not initialized. Call the 'init' tool first to detect platform, SDK, Java, and simulator window.",
          },
        ],
        isError: true,
      };
    }
    try {
      const result = await sim.sendKey(key);
      return { content: [{ type: "text", text: result }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── screenshot ──────────────────────────────────────────────────────────────

server.tool(
  "screenshot",
  "Capture a screenshot of the Garmin Connect IQ Simulator window. Returns a PNG image. Requires 'init' first. Use this to visually verify the current state of the watch UI.",
  {},
  async () => {
    if (!sim.isInitialized()) {
      return {
        content: [
          {
            type: "text",
            text: "Error: Server not initialized. Call the 'init' tool first to detect platform, SDK, Java, and simulator window.",
          },
        ],
        isError: true,
      };
    }
    try {
      const buffer = await sim.screenshot();
      return {
        content: [
          {
            type: "image",
            data: buffer.toString("base64"),
            mimeType: "image/png",
          },
        ],
      };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── test_sequence ───────────────────────────────────────────────────────────

const stepSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("screenshot"),
    label: z.string().describe("Name for this screenshot (e.g. 'after_enter', 'main_screen')"),
  }),
  z.object({
    action: z.literal("key"),
    key: z.enum(["up", "down", "enter", "esc", "menu", "back", "open_widget"]),
    delay: z.number().optional().describe("Delay in ms after key press (default 500)"),
  }),
  z.object({
    action: z.literal("wait"),
    ms: z.number().describe("Milliseconds to wait"),
  }),
  z.object({
    action: z.literal("deploy_and_open"),
    project_path: z.string().describe("Absolute path to the CIQ project directory (contains monkey.jungle)"),
    prg_path: z.string().describe("Absolute path to the compiled .prg file to push"),
    jungle_file: z.string().optional().describe("Path to .jungle file (defaults to monkey.jungle in project_path)"),
    device: z.string().optional().describe("Target device (default: fenix7)"),
    app_settings: z
      .string()
      .optional()
      .describe(
        "Optional -a flag value for monkeydo: inject an app settings file. Format: 'local/dev-settings.json:GARMIN/Settings/app-settings.json'",
      ),
  }),
]);

server.tool(
  "test_sequence",
  `Run an interleaved sequence of key presses, screenshots, and deploy operations. Requires 'init' first.
Each step is one of:
  - {"action":"deploy_and_open","project_path":"/path/widget","prg_path":"/path/widget/App.prg"} – build, push, and open the widget (PREFERRED starting step)
  - {"action":"screenshot","label":"name"} – capture the simulator screen
  - {"action":"key","key":"enter","delay":500} – send a key and wait; use "open_widget" to navigate into the widget (DOWN+DOWN+ENTER)
  - {"action":"wait","ms":1000} – pause
Returns all captured screenshots as inline images so you can visually verify each UI state transition.`,
  {
    steps: z
      .union([z.array(stepSchema), z.string()])
      .describe(
        'Ordered list of actions. Pass as a JSON array, e.g. [{"action":"screenshot","label":"start"},{"action":"key","key":"down","delay":500}]',
      ),
    output_dir: z
      .string()
      .optional()
      .describe("Optional directory to save screenshots (temp dir if omitted)"),
  },
  async ({ steps: stepsRaw, output_dir }) => {
    if (!sim.isInitialized()) {
      return {
        content: [
          {
            type: "text",
            text: "Error: Server not initialized. Call the 'init' tool first to detect platform, SDK, Java, and simulator window.",
          },
        ],
        isError: true,
      };
    }
    let steps: sim.TestStep[];
    try {
      steps = typeof stepsRaw === "string" ? JSON.parse(stepsRaw) : stepsRaw;
    } catch {
      return { content: [{ type: "text", text: "Error: steps must be a valid JSON array." }], isError: true };
    }
    try {
      const result = await sim.testSequence(steps, output_dir);
      const content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> = [];

      // Build interleaved text + image response
      for (const line of result.log) {
        if (line.startsWith("FRAME:")) {
          const label = line.slice(6);
          const frame = result.frames.find((f) => f.label === label);
          content.push({ type: "text", text: `📸 ${label}` });
          if (frame) {
            content.push({
              type: "image",
              data: frame.buffer.toString("base64"),
              mimeType: "image/png",
            });
          }
        } else if (line.startsWith("KEY:")) {
          content.push({ type: "text", text: `⌨️  Sent key: ${line.slice(4)}` });
        }
      }

      if (output_dir) {
        content.push({
          type: "text",
          text: `\nScreenshots saved to: ${output_dir}`,
        });
      }

      content.push({
        type: "text",
        text: `\n✅ Sequence complete: ${result.frames.length} screenshots captured.`,
      });

      return { content: content as any };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── launch_simulator ────────────────────────────────────────────────────────

server.tool(
  "launch_simulator",
  "Launch the Connect IQ Simulator if it's not already running. Auto-detects SDK path or accepts a custom one. Requires 'init' first.",
  {
    sdk_path: z
      .string()
      .optional()
      .describe("Path to SDK bin directory (auto-detected if omitted)"),
  },
  async ({ sdk_path }) => {
    if (!sim.isInitialized()) {
      return {
        content: [
          {
            type: "text",
            text: "Error: Server not initialized. Call the 'init' tool first to detect platform, SDK, Java, and simulator window.",
          },
        ],
        isError: true,
      };
    }
    try {
      const result = await sim.launchSimulator(sdk_path);
      return { content: [{ type: "text", text: result }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── build_app ───────────────────────────────────────────────────────────────

server.tool(
  "build_app",
  "Build (compile) a Garmin Connect IQ app project using monkeyc. Requires 'init' first. Auto-detects SDK and Java paths from init. Pass project_path pointing to the directory containing monkey.jungle, or specify jungle_file directly.",
  {
    project_path: z.string().describe("Absolute path to the CIQ project directory"),
    jungle_file: z.string().optional().describe("Path to .jungle file (defaults to monkey.jungle in project_path)"),
    device: z.string().optional().describe("Target device (default: fenix7)"),
    sdk_path: z.string().optional().describe("Path to SDK bin directory (auto-detected if omitted)"),
  },
  async ({ project_path, jungle_file, device, sdk_path }) => {
    if (!sim.isInitialized()) {
      return {
        content: [
          {
            type: "text",
            text: "Error: Server not initialized. Call the 'init' tool first to detect platform, SDK, Java, and simulator window.",
          },
        ],
        isError: true,
      };
    }
    try {
      const result = await sim.buildApp({
        projectPath: project_path,
        jungleFile: jungle_file,
        device,
        sdkPath: sdk_path,
      });
      return { content: [{ type: "text", text: result }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── push_app ────────────────────────────────────────────────────────────────

server.tool(
  "push_app",
  "Push a compiled .prg file to the running Garmin Connect IQ Simulator using monkeydo. Requires 'init' first. The simulator must be running. Pass the absolute path to the .prg file (usually in the build/ subdirectory after build_app). After pushing, the simulator returns to the watch face — call 'open_widget' to navigate into the widget (sends DOWN to select it, then ENTER to open it). Use app_settings to inject a settings file via the monkeydo -a flag (format: 'local/path.json:GARMIN/Settings/app-settings.json').",
  {
    prg_path: z.string().describe("Absolute path to the compiled .prg file"),
    device: z.string().optional().describe("Target device (default: fenix7)"),
    sdk_path: z.string().optional().describe("Path to SDK bin directory (auto-detected if omitted)"),
    app_settings: z
      .string()
      .optional()
      .describe(
        "Optional -a flag value for monkeydo: inject an app settings file. Format: 'local/dev-settings.json:GARMIN/Settings/app-settings.json'",
      ),
  },
  async ({ prg_path, device, sdk_path, app_settings }) => {
    if (!sim.isInitialized()) {
      return {
        content: [
          {
            type: "text",
            text: "Error: Server not initialized. Call the 'init' tool first to detect platform, SDK, Java, and simulator window.",
          },
        ],
        isError: true,
      };
    }
    try {
      const result = await sim.pushApp({
        prgPath: prg_path,
        device,
        sdkPath: sdk_path,
        appSettings: app_settings,
      });
      return { content: [{ type: "text", text: result }] };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── Start ───────────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
