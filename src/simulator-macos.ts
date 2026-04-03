/**
 * Connect IQ Simulator interaction for macOS.
 * Uses CoreGraphics (via Swift) for window discovery, screencapture for screenshots,
 * and osascript for key sending. No native modules required.
 */

import { exec } from "child_process";
import { promisify } from "util";
import { tmpdir, homedir } from "os";
import { join, dirname } from "path";
import { readFile, unlink, readdir, mkdir, rm } from "fs/promises";
import { existsSync } from "fs";
import { randomUUID } from "crypto";

import type {
  WindowInfo,
  SimKey,
  TestStep,
  TestFrame,
  TestResult,
  InitCheck,
  InitResult,
  SimulatorPlatform,
} from "./simulator-types.js";

const execAsync = promisify(exec);

// ---------------------------------------------------------------------------
// Key code mapping (macOS key codes)
// ---------------------------------------------------------------------------

const KEY_CODE_MAP: Partial<Record<SimKey, number>> = {
  up: 126,
  down: 125,
  enter: 36,
  esc: 53,
  menu: 99, // F3
  back: 53, // same as esc
};

// ---------------------------------------------------------------------------
// Cached state (set by init, used by all methods)
// ---------------------------------------------------------------------------

let cachedSdkPath: string | null = null;
let cachedJavaPath: string | null = null;
let cachedWindow: WindowInfo | null = null;

// ---------------------------------------------------------------------------
// Window discovery via Swift + CoreGraphics
// ---------------------------------------------------------------------------

const SWIFT_FIND_SIMULATOR = `
import CoreGraphics
import Foundation

let windowList = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
var found = false
for w in windowList {
    guard let name = w["kCGWindowOwnerName"] as? String,
          name == "Connect IQ Device Simulator" else { continue }
    let wid = w["kCGWindowNumber"] as? Int ?? 0
    let pid = w["kCGWindowOwnerPID"] as? Int ?? 0
    let bounds = w["kCGWindowBounds"] as? [String: Any] ?? [:]
    let x = bounds["X"] as? Double ?? 0
    let y = bounds["Y"] as? Double ?? 0
    let width = bounds["Width"] as? Double ?? 0
    let height = bounds["Height"] as? Double ?? 0
    print("WindowID: \\(wid)")
    print("PID: \\(pid)")
    print("X: \\(x)")
    print("Y: \\(y)")
    print("Width: \\(width)")
    print("Height: \\(height)")
    found = true
    break
}
if !found { print("NOT_FOUND") }
`;

async function findSimulatorWindow(): Promise<WindowInfo | null> {
  let output: string;
  try {
    const result = await execAsync(`swift -e '${SWIFT_FIND_SIMULATOR}'`, {
      timeout: 15000,
      maxBuffer: 1 * 1024 * 1024,
    });
    output = result.stdout.trim();
  } catch {
    return null;
  }

  if (!output || output.includes("NOT_FOUND")) return null;

  const get = (key: string): string => {
    const match = output.match(new RegExp(`^${key}: (.+)$`, "m"));
    return match ? match[1].trim() : "";
  };

  const wid = get("WindowID");
  const pid = get("PID");
  const x = parseFloat(get("X")) || 0;
  const y = parseFloat(get("Y")) || 0;
  const width = parseFloat(get("Width")) || 0;
  const height = parseFloat(get("Height")) || 0;

  if (!wid || wid === "0") return null;

  // Get window title via AppleScript
  let title = "Connect IQ Device Simulator";
  try {
    const titleResult = await execAsync(
      `osascript -e 'tell application "System Events" to get name of first process whose unix id is ${pid}'`,
      { timeout: 5000 },
    );
    const t = titleResult.stdout.trim();
    if (t) title = t;
  } catch {
    // title stays as default
  }

  const left = Math.round(x);
  const top = Math.round(y);
  const right = Math.round(x + width);
  const bottom = Math.round(y + height);

  return {
    handle: wid,
    title,
    left,
    top,
    right,
    bottom,
    width: Math.round(width),
    height: Math.round(height),
  };
}

// ---------------------------------------------------------------------------
// SDK path detection
// ---------------------------------------------------------------------------

async function findSdkPath(): Promise<string | null> {
  const sdkBase = join(
    homedir(),
    "Library",
    "Application Support",
    "Garmin",
    "ConnectIQ",
    "Sdks",
  );
  if (!existsSync(sdkBase)) return null;

  let entries: string[];
  try {
    entries = await readdir(sdkBase);
  } catch {
    return null;
  }

  const sdkDirs = entries
    .filter((e) => e.startsWith("connectiq-sdk-mac-"))
    .sort()
    .reverse();

  for (const dir of sdkDirs) {
    const binDir = join(sdkBase, dir, "bin");
    if (existsSync(binDir)) return binDir;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Java path detection
// ---------------------------------------------------------------------------

async function findJavaPath(): Promise<string | null> {
  // 1. Check JAVA_HOME env
  if (process.env.JAVA_HOME) {
    const javaExe = join(process.env.JAVA_HOME, "bin", "java");
    if (existsSync(javaExe)) return javaExe;
  }

  // 2. Try /usr/libexec/java_home
  try {
    const { stdout } = await execAsync("/usr/libexec/java_home", { timeout: 5000 });
    const javaHome = stdout.trim();
    if (javaHome) {
      const javaExe = join(javaHome, "bin", "java");
      if (existsSync(javaExe)) return javaExe;
    }
  } catch {
    // not found
  }

  // 3. Scan /Library/Java/JavaVirtualMachines/
  const jvmBase = "/Library/Java/JavaVirtualMachines";
  if (existsSync(jvmBase)) {
    try {
      const entries = await readdir(jvmBase);
      const sorted = entries.sort().reverse();
      for (const dir of sorted) {
        const javaExe = join(jvmBase, dir, "Contents", "Home", "bin", "java");
        if (existsSync(javaExe)) return javaExe;
      }
    } catch {
      // skip
    }
  }

  // 4. Try which java
  try {
    const { stdout } = await execAsync("which java", { timeout: 5000 });
    const p = stdout.trim();
    if (p) return p;
  } catch {
    // not found
  }

  return null;
}

// ---------------------------------------------------------------------------
// Helper: ensure simulator window is cached
// ---------------------------------------------------------------------------

async function ensureWindow(): Promise<WindowInfo> {
  if (cachedWindow) return cachedWindow;
  const info = await findSimulatorWindow();
  if (!info) {
    throw new Error("Simulator window not found. Is the Connect IQ Simulator running?");
  }
  cachedWindow = info;
  return info;
}

// ---------------------------------------------------------------------------
// init()
// ---------------------------------------------------------------------------

async function init(): Promise<InitResult> {
  const checks: InitCheck[] = [];

  // Check osascript
  try {
    await execAsync("which osascript", { timeout: 5000 });
    checks.push({ name: "osascript", status: "ok", detail: "osascript found" });
  } catch {
    checks.push({ name: "osascript", status: "error", detail: "osascript not found in PATH" });
  }

  // Check screencapture
  try {
    await execAsync("which screencapture", { timeout: 5000 });
    checks.push({ name: "screencapture", status: "ok", detail: "screencapture found" });
  } catch {
    checks.push({
      name: "screencapture",
      status: "error",
      detail: "screencapture not found in PATH",
    });
  }

  // Check swift
  try {
    await execAsync("which swift", { timeout: 5000 });
    checks.push({ name: "swift", status: "ok", detail: "swift found" });
  } catch {
    checks.push({ name: "swift", status: "error", detail: "swift not found in PATH" });
  }

  // Test accessibility permissions
  try {
    await execAsync(
      `osascript -e 'tell application "System Events" to get name of first process'`,
      { timeout: 8000 },
    );
    checks.push({
      name: "accessibility",
      status: "ok",
      detail: "Accessibility permissions granted",
    });
  } catch (e: any) {
    checks.push({
      name: "accessibility",
      status: "error",
      detail: `Accessibility permissions missing or denied: ${e.message}`,
    });
  }

  // Test screen recording permissions
  const permTestFile = "/tmp/ciq_mcp_permtest.png";
  try {
    await execAsync(`screencapture -x ${permTestFile}`, { timeout: 8000 });
    let size = 0;
    try {
      const { size: s } = await import("fs").then((fs) =>
        fs.promises.stat(permTestFile),
      );
      size = s;
    } catch {
      // ignore stat errors
    }
    await unlink(permTestFile).catch(() => {});
    if (size > 0) {
      checks.push({
        name: "screen_recording",
        status: "ok",
        detail: "Screen Recording permissions granted",
      });
    } else {
      checks.push({
        name: "screen_recording",
        status: "warning",
        detail: "screencapture ran but produced empty file — Screen Recording may be denied",
      });
    }
  } catch (e: any) {
    checks.push({
      name: "screen_recording",
      status: "error",
      detail: `Screen Recording test failed: ${e.message}`,
    });
  }

  // Find SDK path
  cachedSdkPath = await findSdkPath();
  checks.push({
    name: "sdk",
    status: cachedSdkPath ? "ok" : "warning",
    detail: cachedSdkPath
      ? `SDK found at: ${cachedSdkPath}`
      : "SDK not found in ~/Library/Application Support/Garmin/ConnectIQ/Sdks/",
  });

  // Find Java path
  cachedJavaPath = await findJavaPath();
  checks.push({
    name: "java",
    status: cachedJavaPath ? "ok" : "warning",
    detail: cachedJavaPath ? `Java found at: ${cachedJavaPath}` : "Java not found",
  });

  // Find simulator window
  cachedWindow = await findSimulatorWindow();
  checks.push({
    name: "simulator_window",
    status: cachedWindow ? "ok" : "warning",
    detail: cachedWindow
      ? `Simulator window found: handle=${cachedWindow.handle}, size=${cachedWindow.width}x${cachedWindow.height}`
      : "Simulator window not found (launch the simulator first)",
  });

  return {
    platform: "darwin",
    sdkPath: cachedSdkPath,
    javaPath: cachedJavaPath,
    simulatorWindow: cachedWindow,
    checks,
  };
}

// ---------------------------------------------------------------------------
// sendKey()
// ---------------------------------------------------------------------------

async function sendKey(key: SimKey): Promise<string> {
  // open_widget: DOWN + DOWN + ENTER to navigate to and open the widget
  if (key === "open_widget") {
    await sendKey("down");
    await new Promise((r) => setTimeout(r, 300));
    await sendKey("down");
    await new Promise((r) => setTimeout(r, 300));
    await sendKey("enter");
    return "sent open_widget (down + down + enter)";
  }

  const keyCode = KEY_CODE_MAP[key];
  if (keyCode === undefined) {
    throw new Error(`Unknown key: ${key}. Valid keys: ${Object.keys(KEY_CODE_MAP).join(", ")}`);
  }

  // Re-discover window if not cached
  if (!cachedWindow) {
    cachedWindow = await findSimulatorWindow();
  }
  if (!cachedWindow) {
    throw new Error("Simulator window not found. Is the Connect IQ Simulator running?");
  }

  const script = `tell application "System Events"
    set frontmost of process "Connect IQ Device Simulator" to true
    delay 0.2
    key code ${keyCode}
end tell`;

  try {
    await execAsync(`osascript -e '${script}'`, { timeout: 10000 });
  } catch {
    // Retry once after re-discovering window
    cachedWindow = await findSimulatorWindow();
    if (!cachedWindow) {
      throw new Error("Simulator window lost. Please restart the simulator.");
    }
    await execAsync(`osascript -e '${script}'`, { timeout: 10000 });
  }

  return `sent ${key} (key code ${keyCode})`;
}

// ---------------------------------------------------------------------------
// sendKeySequence()
// ---------------------------------------------------------------------------

async function sendKeySequence(
  keys: Array<{ key: SimKey; delay?: number }>,
): Promise<string> {
  if (keys.length === 0) return "No keys to send.";

  // Validate all keys first
  for (const k of keys) {
    if (KEY_CODE_MAP[k.key] === undefined) {
      throw new Error(
        `Unknown key: ${k.key}. Valid keys: ${Object.keys(KEY_CODE_MAP).join(", ")}`,
      );
    }
  }

  if (!cachedWindow) {
    cachedWindow = await findSimulatorWindow();
  }
  if (!cachedWindow) {
    throw new Error("Simulator window not found. Is the Connect IQ Simulator running?");
  }

  // Build a single AppleScript that sends all keys with delays
  const keyStatements = keys
    .map((k) => {
      const keyCode = KEY_CODE_MAP[k.key];
      const delayMs = k.delay ?? 500;
      const delaySec = (delayMs / 1000).toFixed(3);
      return `    key code ${keyCode}\n    delay ${delaySec}`;
    })
    .join("\n");

  const script = `tell application "System Events"
    set frontmost of process "Connect IQ Device Simulator" to true
    delay 0.2
${keyStatements}
end tell`;

  await execAsync(`osascript -e '${script}'`, {
    timeout: 30000 + keys.length * 3000,
  });

  const summary = keys.map((k) => k.key).join(", ");
  return `sent sequence: ${summary}`;
}

// ---------------------------------------------------------------------------
// screenshot()
// ---------------------------------------------------------------------------

async function screenshot(): Promise<Buffer> {
  if (!cachedWindow) {
    cachedWindow = await findSimulatorWindow();
  }
  if (!cachedWindow) {
    throw new Error("Simulator window not found. Is the Connect IQ Simulator running?");
  }

  const tmpFile = join(tmpdir(), `ciq_screenshot_${randomUUID().slice(0, 8)}.png`);

  try {
    await execAsync(`screencapture -l ${cachedWindow.handle} "${tmpFile}"`, {
      timeout: 15000,
    });

    const buffer = await readFile(tmpFile);
    await unlink(tmpFile).catch(() => {});
    return buffer;
  } catch (e: any) {
    await unlink(tmpFile).catch(() => {});
    // Retry once after re-discovering window
    cachedWindow = await findSimulatorWindow();
    if (!cachedWindow) {
      throw new Error("Simulator window lost. Please restart the simulator.");
    }
    const tmpFile2 = join(tmpdir(), `ciq_screenshot_${randomUUID().slice(0, 8)}.png`);
    try {
      await execAsync(`screencapture -l ${cachedWindow.handle} "${tmpFile2}"`, {
        timeout: 15000,
      });
      const buffer = await readFile(tmpFile2);
      await unlink(tmpFile2).catch(() => {});
      return buffer;
    } catch (e2: any) {
      await unlink(tmpFile2).catch(() => {});
      throw new Error(`Screenshot failed: ${e2.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// testSequence()
// ---------------------------------------------------------------------------

async function testSequence(steps: TestStep[], outputDir?: string): Promise<TestResult> {
  const runId = randomUUID().slice(0, 8);
  const frameDir = outputDir ?? join(tmpdir(), `ciq_test_${runId}`);

  if (!existsSync(frameDir)) {
    await mkdir(frameDir, { recursive: true });
  }

  const log: string[] = [];
  const frames: TestFrame[] = [];
  let frameIndex = 0;

  log.push("=== Test sequence start ===");

  for (const step of steps) {
    if (step.action === "screenshot") {
      const safeName = `${String(frameIndex).padStart(2, "0")}_${step.label.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      frameIndex++;

      // Small settle delay before capture
      await new Promise((r) => setTimeout(r, 400));

      try {
        const buf = await screenshot();
        const filePath = join(frameDir, `${safeName}.png`);
        const { writeFile } = await import("fs/promises");
        await writeFile(filePath, buf);
        frames.push({ label: safeName, buffer: buf });
        log.push(`FRAME:${safeName}`);
      } catch (e: any) {
        log.push(`FRAME_ERROR:${safeName}:${e.message}`);
      }
    } else if (step.action === "key") {
      log.push(`KEY:${step.key}`);
      await sendKey(step.key);
      const delay = step.delay ?? 500;
      await new Promise((r) => setTimeout(r, delay));
    } else if (step.action === "wait") {
      await new Promise((r) => setTimeout(r, step.ms));
    } else if (step.action === "deploy_and_open") {
      log.push("DEPLOY:build");
      await buildApp({ projectPath: step.project_path, jungleFile: step.jungle_file, device: step.device });
      log.push("DEPLOY:push");
      await pushApp({ prgPath: step.prg_path, device: step.device, appSettings: step.app_settings });
      log.push("DEPLOY:open_widget");
      await sendKey("open_widget");
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  log.push("=== Test sequence done ===");

  // Clean up temp dir if we created it and no outputDir was specified
  if (!outputDir) {
    await rm(frameDir, { recursive: true, force: true }).catch(() => {});
  }

  return { log, frames };
}

// ---------------------------------------------------------------------------
// launchSimulator()
// ---------------------------------------------------------------------------

async function launchSimulator(sdkPath?: string): Promise<string> {
  const sdk = sdkPath ?? cachedSdkPath ?? (await findSdkPath());
  if (!sdk) {
    throw new Error(
      "SDK path not found. Pass sdk_path or install the Connect IQ SDK to ~/Library/Application Support/Garmin/ConnectIQ/Sdks/",
    );
  }

  // sdk is the bin dir; ConnectIQ.app lives inside it
  const appPath = join(sdk, "ConnectIQ.app");
  if (!existsSync(appPath)) {
    throw new Error(`ConnectIQ.app not found at ${appPath}`);
  }

  // Launch without waiting
  exec(`open "${appPath}"`);

  // Poll for window to appear (up to 10 seconds)
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const info = await findSimulatorWindow();
    if (info) {
      cachedWindow = info;
      return `Simulator launched: ${info.title} (${info.width}x${info.height})`;
    }
  }

  return "Simulator process started but window not detected yet. Try again in a few seconds.";
}

// ---------------------------------------------------------------------------
// buildApp()
// ---------------------------------------------------------------------------

async function buildApp(opts: {
  projectPath: string;
  jungleFile?: string;
  device?: string;
  sdkPath?: string;
}): Promise<string> {
  const sdk = opts.sdkPath ?? cachedSdkPath ?? (await findSdkPath());
  if (!sdk) {
    throw new Error(
      "SDK path not found. Pass sdk_path or install the Connect IQ SDK.",
    );
  }

  const java = cachedJavaPath ?? (await findJavaPath());
  if (!java) {
    throw new Error("Java not found. Install JDK and set JAVA_HOME.");
  }

  const device = opts.device ?? "fenix7";
  const monkeyc = join(sdk, "monkeyc");
  const jungleFile = opts.jungleFile ?? join(opts.projectPath, "monkey.jungle");
  const devKeyDer = join(opts.projectPath, "developer_key.der");
  const devKeyPlain = join(opts.projectPath, "developer_key");
  const devKey = existsSync(devKeyDer) ? devKeyDer : devKeyPlain;

  if (!existsSync(jungleFile)) {
    throw new Error(`jungle file not found at ${jungleFile}`);
  }

  const outDir = join(opts.projectPath, "build");
  if (!existsSync(outDir)) {
    await mkdir(outDir, { recursive: true });
  }

  const javaBinDir = dirname(java);
  const outFile = join(outDir, "app.prg");

  const cmd = `"${monkeyc}" -f "${jungleFile}" -d ${device} -o "${outFile}" -y "${devKey}" -w`;

  const { stdout, stderr } = await execAsync(cmd, {
    timeout: 120000,
    maxBuffer: 10 * 1024 * 1024,
    env: {
      ...process.env,
      PATH: `${javaBinDir}:${process.env.PATH ?? ""}`,
    },
  });

  return (stdout + "\n" + stderr).trim() || "Build completed successfully.";
}

// ---------------------------------------------------------------------------
// pushApp()
// ---------------------------------------------------------------------------

async function pushApp(opts: {
  prgPath: string;
  device?: string;
  sdkPath?: string;
  appSettings?: string;
}): Promise<string> {
  const sdk = opts.sdkPath ?? cachedSdkPath ?? (await findSdkPath());
  if (!sdk) {
    throw new Error("SDK path not found.");
  }

  const java = cachedJavaPath ?? (await findJavaPath());
  if (!java) {
    throw new Error("Java not found.");
  }

  const device = opts.device ?? "fenix7";
  const monkeydo = join(sdk, "monkeydo");

  if (!existsSync(opts.prgPath)) {
    throw new Error(`PRG file not found: ${opts.prgPath}`);
  }

  const javaBinDir = dirname(java);
  const appSettingsFlag = opts.appSettings ? ` -a "${opts.appSettings}"` : "";
  const cmd = `"${monkeydo}" "${opts.prgPath}" ${device}${appSettingsFlag}`;

  // monkeydo on macOS stays running after push — spawn detached and don't wait
  const { spawn } = await import("child_process");
  const child = spawn("bash", ["-c", cmd], {
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      PATH: `${javaBinDir}:${process.env.PATH ?? ""}`,
    },
  });
  child.unref();

  // Give it a moment to push the app
  await new Promise((r) => setTimeout(r, 2000));
  return "App pushed to simulator.";
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export default {
  init,
  sendKey,
  screenshot,
  testSequence,
  launchSimulator,
  buildApp,
  pushApp,
} satisfies SimulatorPlatform;
