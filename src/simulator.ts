/**
 * Cross-platform bridge/router for the Connect IQ Simulator.
 *
 * Dynamically loads the correct platform implementation (macOS or Windows),
 * tracks initialization state, and guards all operations behind an init gate.
 */

import type {
  SimulatorPlatform,
  InitResult,
  SimKey,
  TestStep,
  TestResult,
} from "./simulator-types.js";

export type {
  WindowInfo,
  SimKey,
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
// Init gate
// ---------------------------------------------------------------------------

function requireInit(): void {
  if (!initialized) {
    throw new Error(
      "Server not initialized. Call the 'init' tool first to detect platform, SDK, Java, and simulator window.",
    );
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function isInitialized(): boolean {
  return initialized;
}

export async function init(): Promise<InitResult> {
  const p = await loadPlatform();
  const result = await p.init();
  initialized = true;
  return result;
}

export async function sendKey(key: SimKey): Promise<string> {
  requireInit();
  return platform!.sendKey(key);
}


export async function screenshot(): Promise<Buffer> {
  requireInit();
  return platform!.screenshot();
}

export async function testSequence(
  steps: TestStep[],
  outputDir?: string,
): Promise<TestResult> {
  requireInit();
  return platform!.testSequence(steps, outputDir);
}

export async function launchSimulator(sdkPath?: string): Promise<string> {
  requireInit();
  return platform!.launchSimulator(sdkPath);
}

export async function buildApp(opts: {
  projectPath: string;
  jungleFile?: string;
  device?: string;
  sdkPath?: string;
}): Promise<string> {
  requireInit();
  return platform!.buildApp(opts);
}

export async function pushApp(opts: {
  prgPath: string;
  device?: string;
  sdkPath?: string;
  appSettings?: string;
}): Promise<string> {
  requireInit();
  return platform!.pushApp(opts);
}
