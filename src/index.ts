#!/usr/bin/env node

/**
 * MCP server for Garmin Connect IQ Simulator.
 *
 * Tools:
 *   init             – initialize the server (MUST be called first)
 *   send_key         – send a single key press (up/down/enter/esc/menu/back)
 *   screenshot       – capture the simulator window or just the watch display
 *   test_sequence    – interleaved keys + screenshots for visual testing
 *   launch_simulator – start the CIQ simulator
 *   build_app        – compile a Connect IQ project
 *   push_app         – push a .prg to the running simulator
 *   run_tests        – build and run (:test) functions, return pass/fail
 *   app_log          – read what the app printed with System.println
 *   touch            – tap, long-press or swipe the watch display
 *   press_button     – press or hold a physical watch button
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as sim from "./simulator.js";

const server = new McpServer(
  { name: "connectiq-simulator", version: "0.1.0" },
  {
    instructions: `
Garmin Connect IQ Simulator MCP server: build, deploy, unit-test and interactively test CIQ apps in the simulator.

## Start
Call init() once to see SDK, Java, permissions and whether the Mac is locked. Other tools initialize themselves and start the simulator when needed. If init reports Accessibility or Screen Recording as denied, keys, touch and screenshots cannot work: use computer use on the app "ConnectIQ" for those, and keep using build_app, push_app, run_tests and app_log, which need no permissions.

## SAFETY: open_widget ends with ENTER
deploy_and_open presses DOWN, DOWN, ENTER by default. In an app that opens straight to its first screen, that ENTER activates the first item. Never run a build with real credentials against real devices (gates, locks, garage doors): use a fake server or a build without network code. Pass open_keys: [] to press nothing, or the exact keys: an app with a glance, alone in the glance list, opens with ["down", "enter"] (a second DOWN skips past it).

## Fastest checks first
1. run_tests() for logic: no permissions or screenshots needed. The simulator closes itself after a test run and is restarted on the next call.
2. test_sequence() with deploy_and_open for screens: build, push, keys, touches and screenshots in one call. Its result ends with the app's own log.
3. app_log() for System.println output and crashes.

  test_sequence([
    { "action": "deploy_and_open", "project_path": "/abs/project", "device": "fenix7x", "open_keys": [] },
    { "action": "button", "button": "enter", "hold_ms": 900 },
    { "action": "touch", "x": 140, "y": 140 },
    { "action": "screenshot", "label": "result", "crop": true }
  ])

## Jungle files
monkey.jungle is the default. Pass jungle_file for variants (other tokens, a tests/ source folder) and output or prg_path to keep their .prg files apart. The built file is always the one pushed.

## App settings injection (-a flag)
app_settings format: "local/path/dev-settings.json:GARMIN/Settings/app-settings.json" (local file, then path on the simulated device).

## Keys and buttons
send_key: up, down, enter, esc, menu, back as short presses. press_button: real press of the drawn button for hold_ms; ids come from the device (usually enter, up, down, esc; START is enter, BACK is esc).
`,
  },
);

// ── init ────────────────────────────────────────────────────────────────────

server.tool(
  "init",
  `Initialize the simulator MCP server. Call it first to see what works on this machine; other tools initialize themselves when needed.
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
  "Send a single key press to the Garmin Connect IQ Simulator. Keys: up (scroll up), down (scroll down), enter (select/tap), esc (back), menu (open menu, mapped to F3), back (same as esc), open_widget (press DOWN + DOWN + ENTER to navigate to and open the widget — use after push_app).",
  { key: z.enum(["up", "down", "enter", "esc", "menu", "back", "open_widget"]).describe("Key to send") },
  async ({ key }) => {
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
  `Capture a screenshot of the Garmin Connect IQ Simulator window. Returns a JPEG image (resized to 480px).
Pass crop=true and device (e.g. "fenix7") to crop to just the circular watch display — much smaller image, focused on the UI content. On macOS any installed device works; on Windows only fenix7, fenix7s, fenix7x, fenix7xpro.`,
  {
    crop: z.boolean().optional().describe("Crop to just the watch display circle (needs the device: passed here or known from the last build/push)"),
    device: z.string().optional().describe("Device name for crop preset lookup (e.g. 'fenix7'). Falls back to the last device used in build_app."),
  },
  async ({ crop, device }) => {
    try {
      const buffer = await sim.screenshot({ crop, device });
      return {
        content: [
          {
            type: "image",
            data: buffer.toString("base64"),
            mimeType: "image/jpeg",
          },
        ],
      };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── test_sequence ───────────────────────────────────────────────────────────

const touchShape = {
  x: z.number().describe("Display pixel, 0 = left edge of the watch display"),
  y: z.number().describe("Display pixel, 0 = top edge of the watch display"),
  to_x: z.number().optional().describe("Swipe end x"),
  to_y: z.number().optional().describe("Swipe end y"),
  duration_ms: z.number().max(20000).optional().describe("Contact time (default 60 for a tap, 400 for a swipe); use ~1000 for a long press"),
  device: z.string().optional().describe("Device id (default: the last one built or pushed)"),
};

const buttonShape = {
  button: z.string().describe("Button id from the device definition, usually enter (START), up, down, esc (BACK)"),
  hold_ms: z.number().max(20000).optional().describe("How long to hold it (default 60)"),
  device: z.string().optional().describe("Device id (default: the last one built or pushed)"),
};

const stepSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("screenshot"),
    label: z.string().describe("Name for this screenshot (e.g. 'after_enter', 'main_screen')"),
    crop: z.boolean().optional().describe("Crop to the watch display circle (needs the device)"),
    device: z.string().optional().describe("Device for crop preset (e.g. 'fenix7'). Falls back to deploy_and_open device."),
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
    action: z.literal("touch"),
    ...touchShape,
    delay: z.number().optional().describe("Delay in ms afterwards (default 300)"),
  }),
  z.object({
    action: z.literal("button"),
    ...buttonShape,
    delay: z.number().optional().describe("Delay in ms afterwards (default 300)"),
  }),
  z.object({
    action: z.literal("deploy_and_open"),
    project_path: z.string().describe("Absolute path to the CIQ project directory (contains monkey.jungle)"),
    prg_path: z.string().optional().describe("Where to build the .prg that is then pushed (default: <project>/build/app.prg)"),
    developer_key: z.string().optional().describe("Path to the developer key (default: developer_key[.der] in project_path)"),
    open_keys: z.array(z.enum(["up", "down", "enter", "esc", "menu", "back", "open_widget"])).optional()
      .describe("Keys to press after the push. Default [\"open_widget\"] = DOWN, DOWN, ENTER, which can activate the first item of an app that opens directly; [] presses nothing"),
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
  `Run an interleaved sequence of key presses, screenshots, and deploy operations.
Each step is one of:
  - {"action":"deploy_and_open","project_path":"/path/widget","device":"fenix7x","open_keys":[]} – build, push, then press open_keys (default DOWN, DOWN, ENTER: see SAFETY)
  - {"action":"screenshot","label":"name"} – capture the simulator screen
  - {"action":"key","key":"enter","delay":500} – send a key and wait; use "open_widget" to navigate into the widget (DOWN+DOWN+ENTER)
  - {"action":"touch","x":140,"y":140} – tap; add to_x/to_y for a swipe or duration_ms for a long press (macOS)
  - {"action":"button","button":"enter","hold_ms":900} – hold a physical button (macOS)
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
              mimeType: "image/jpeg",
            });
          }
        } else if (line.startsWith("KEY:")) {
          content.push({ type: "text", text: `⌨️  Sent key: ${line.slice(4)}` });
        } else if (/^(INPUT|DEPLOY|FRAME_ERROR):/.test(line)) {
          content.push({ type: "text", text: line });
        }
      }

      if (output_dir) {
        content.push({
          type: "text",
          text: `\nScreenshots saved to: ${output_dir}`,
        });
      }

      const failed = result.log.filter((l) => l.startsWith("FRAME_ERROR:")).length;
      const appLog = (await sim.appLog().catch(() => "")).trim();
      if (appLog) content.push({ type: "text", text: `App log:\n${appLog.slice(-4000)}` });
      content.push({
        type: "text",
        text: failed
          ? `\n❌ ${failed} screenshot(s) failed, ${result.frames.length} captured.`
          : `\n✅ Sequence complete: ${result.frames.length} screenshots captured.`,
      });

      return { content: content as any, isError: failed > 0 };
    } catch (e: any) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  },
);

// ── launch_simulator ────────────────────────────────────────────────────────

server.tool(
  "launch_simulator",
  "Launch the Connect IQ Simulator if it's not already running. Auto-detects SDK path or accepts a custom one.",
  {
    sdk_path: z
      .string()
      .optional()
      .describe("Path to SDK bin directory (auto-detected if omitted)"),
  },
  async ({ sdk_path }) => {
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
  "Build (compile) a Garmin Connect IQ app project using monkeyc. Auto-detects SDK and Java paths from init. Pass project_path pointing to the directory containing monkey.jungle, or specify jungle_file directly.",
  {
    project_path: z.string().describe("Absolute path to the CIQ project directory"),
    jungle_file: z.string().optional().describe("Path to .jungle file (defaults to monkey.jungle in project_path)"),
    device: z.string().optional().describe("Target device (default: fenix7)"),
    output: z.string().optional().describe("Where to write the .prg (default: build/app.prg in project_path)"),
    developer_key: z.string().optional().describe("Path to the developer key (default: developer_key[.der] in project_path)"),
    sdk_path: z.string().optional().describe("Path to SDK bin directory (auto-detected if omitted)"),
  },
  async ({ project_path, jungle_file, device, output, developer_key, sdk_path }) => {
    try {
      const result = await sim.buildApp({
        projectPath: project_path,
        jungleFile: jungle_file,
        device,
        output,
        developerKey: developer_key,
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
  "Push a compiled .prg file to the running Garmin Connect IQ Simulator using monkeydo. Starts the simulator if needed and waits until it accepts the app. Pass the absolute path to the .prg file (usually in the build/ subdirectory after build_app). After pushing, an app with a glance shows the glance list and needs DOWN, then ENTER; one without opens directly. Its System.println output is available from app_log. Use app_settings to inject a settings file via the monkeydo -a flag (format: 'local/path.json:GARMIN/Settings/app-settings.json').",
  {
    prg_path: z.string().describe("Absolute path to the compiled .prg file"),
    device: z.string().optional().describe("Target device (default: the last one built, else fenix7)"),
    sdk_path: z.string().optional().describe("Path to SDK bin directory (auto-detected if omitted)"),
    app_settings: z
      .string()
      .optional()
      .describe(
        "Optional -a flag value for monkeydo: inject an app settings file. Format: 'local/dev-settings.json:GARMIN/Settings/app-settings.json'",
      ),
  },
  async ({ prg_path, device, sdk_path, app_settings }) => {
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

// ── run_tests, app_log, touch, press_button ─────────────────────────────────

const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });
const guarded = async (fn: () => Promise<ReturnType<typeof reply>>) => {
  try { return await fn(); } catch (e: any) { return reply(`Error: ${e.message}`, true); }
};

server.tool(
  "run_tests",
  "Build with --unit-test, run every (:test) function in the simulator and return PASSED/FAILED with the output. Needs no macOS permissions. Point jungle_file at a jungle whose sourcePath includes the tests. The simulator closes after each run and is restarted automatically. macOS only.",
  {
    project_path: z.string().describe("Absolute path to the CIQ project directory"),
    jungle_file: z.string().optional().describe("Jungle that includes the tests (default: monkey.jungle)"),
    device: z.string().optional().describe("Target device (default: fenix7)"),
    developer_key: z.string().optional().describe("Path to the developer key (default: developer_key[.der] in project_path)"),
  },
  ({ project_path, jungle_file, device, developer_key }) => guarded(async () => {
    const r = await sim.runTests({ projectPath: project_path, jungleFile: jungle_file, device, developerKey: developer_key });
    return reply(r.text, !r.passed);
  }),
);

server.tool(
  "app_log",
  "Read what the last pushed app printed with System.println, including crashes. macOS only.",
  { clear: z.boolean().optional().describe("Empty the log after reading, so the next read shows only new lines") },
  ({ clear }) => guarded(async () => reply((await sim.appLog(clear)).trim() || "(empty)")),
);

server.tool(
  "touch",
  "Tap, long-press or swipe the watch display, in display pixels. Needs Accessibility and brings the simulator to the front. macOS only.",
  touchShape,
  (o) => guarded(async () => reply(await sim.touch(o))),
);

server.tool(
  "press_button",
  "Press or hold a physical watch button by clicking it on the drawn watch, so onKeyPressed/onKeyReleased timing is real. Needs Accessibility and brings the simulator to the front. macOS only.",
  buttonShape,
  ({ button, hold_ms, device }) => guarded(async () => reply(await sim.pressButton(button, hold_ms, device))),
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
