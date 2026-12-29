/**
 * Cross-platform bridge/router for the Connect IQ Simulator.
 *
 * Dynamically loads the correct platform implementation (macOS or Windows),
 * and initializes it on first use.
 */

import type {
  SimulatorPlatform,
  InitResult,
  SimKey,
  ScreenshotCropOpts,
  TestStep,
  TestResult,
  BuildOpts,
  PushOpts,
  TouchOpts,
} from "./simulator-types.js";

export type {
  WindowInfo,
  SimKey,
  ScreenshotCropOpts,
  TestStep,
  TestFrame,
  TestResult,
  InitResult,
  InitCheck,
} from "./simulator-types.js";

export { VALID_KEYS } from "./simulator-types.js";

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

let platform: SimulatorPlatform | null = null;
let initialized = false;

// ---------------------------------------------------------------------------
// Platform loader
// ---------------------------------------------------------------------------

async function loadPlatform(): Promise<SimulatorPlatform> {
  if (platform) return platform;

  if (process.platform === "darwin") {
    platform = (await import("./simulator-macos.js")).default;
  } else if (process.platform === "win32") {
    platform = (await import("./simulator-windows.js")).default;
  } else {
    throw new Error(
      `Unsupported platform: ${process.platform}. Only macOS and Windows are supported.`,
    );
  }

  return platform;
}

// ---------------------------------------------------------------------------
// Lazy init: tools work without an explicit init() call
// ---------------------------------------------------------------------------

async function ready(): Promise<SimulatorPlatform> {
  if (!initialized) await init();
  return platform!;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function init(): Promise<InitResult> {
  const p = await loadPlatform();
  const result = await p.init();
  initialized = true;
  return result;
}

export async function sendKey(key: SimKey): Promise<string> {
  return (await ready()).sendKey(key);
}

export async function screenshot(opts?: ScreenshotCropOpts): Promise<Buffer> {
  return (await ready()).screenshot(opts);
}

export async function testSequence(steps: TestStep[], outputDir?: string): Promise<TestResult> {
  return (await ready()).testSequence(steps, outputDir);
}

export async function launchSimulator(sdkPath?: string): Promise<string> {
  return (await ready()).launchSimulator(sdkPath);
}

export async function buildApp(opts: BuildOpts): Promise<string> {
  return (await ready()).buildApp(opts);
}

export async function pushApp(opts: PushOpts): Promise<string> {
  return (await ready()).pushApp(opts);
}

const MAC_ONLY = "This tool is only implemented on macOS so far.";

export async function runTests(opts: BuildOpts): Promise<{ passed: boolean; text: string }> {
  const p = await ready();
  if (!p.runTests) throw new Error(MAC_ONLY);
  return p.runTests(opts);
}

export async function appLog(clear?: boolean): Promise<string> {
  const p = await ready();
  if (!p.appLog) throw new Error(MAC_ONLY);
  return p.appLog(clear);
}

export async function touch(opts: TouchOpts): Promise<string> {
  const p = await ready();
  if (!p.touch) throw new Error(MAC_ONLY);
  return p.touch(opts);
}

export async function pressButton(button: string, holdMs?: number, device?: string): Promise<string> {
  const p = await ready();
  if (!p.pressButton) throw new Error(MAC_ONLY);
  return p.pressButton(button, holdMs, device);
}
