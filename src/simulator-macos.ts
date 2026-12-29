/**
 * Connect IQ Simulator interaction for macOS.
 * Uses a small cached Swift helper for window discovery, permission checks and mouse
 * input, screencapture for screenshots, and osascript for keys. No native modules required.
 */

import { exec, spawn, type ChildProcess } from "child_process";
import { promisify } from "util";
import { tmpdir, homedir } from "os";
import { join, dirname } from "path";
import { readFile, unlink, readdir, mkdir, rm, truncate, writeFile } from "fs/promises";
import { existsSync, openSync, closeSync } from "fs";
import { randomUUID } from "crypto";

import type {
  WindowInfo,
  SimKey,
  ScreenshotCropOpts,
  TestStep,
  TestFrame,
  TestResult,
  InitCheck,
  InitResult,
  SimulatorPlatform,
  BuildOpts,
  PushOpts,
  TouchOpts,
} from "./simulator-types.js";
import { SCREENSHOT_MAX_WIDTH, SCREENSHOT_JPEG_QUALITY } from "./simulator-types.js";
import { loadGeometry } from "./device.js";
import { helper } from "./macos-helper.js";
import { NOT_CONNECTED, parseTestOutput } from "./monkeydo.js";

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
let cachedDevice: string | null = null;

// ---------------------------------------------------------------------------
// Window discovery via Swift + CoreGraphics
// ---------------------------------------------------------------------------

const FALLBACK =
  "Without it, drive the simulator another way, e.g. computer use on the app 'ConnectIQ' (com.garmin.connectiq.simulator).";

async function findSimulatorWindow(): Promise<WindowInfo | null> {
  const w = await helper("window").catch(() => null);
  if (!w?.id) return null;
  return {
    handle: String(w.id),
    title: w.onScreen ? "simulator" : "simulator (hidden or on another Space)",
    left: Math.round(w.x),
    top: Math.round(w.y),
    right: Math.round(w.x + w.width),
    bottom: Math.round(w.y + w.height),
    width: Math.round(w.width),
    height: Math.round(w.height),
  };
}

/** Turns a cryptic macOS failure into the reason the caller can act on. */
async function explain(need: "accessibility" | "screenRecording", e: any): Promise<Error> {
  const st = await helper("status").catch(() => null);
  if (st?.locked) return new Error("The Mac is locked: the simulator can only be captured or controlled when it is unlocked.");
  if (st?.displayAsleep) return new Error("The display is asleep: wake the Mac and try again.");
  if (st && !st[need]) {
    const name = need === "accessibility" ? "Accessibility" : "Screen & System Audio Recording";
    return new Error(`macOS denies ${name} to the app that runs this MCP server. The user can allow it in System Settings > Privacy & Security > ${name}, then restart that app. ${FALLBACK}`);
  }
  return e instanceof Error ? e : new Error(String(e));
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

  // The SDK chosen in the SDK Manager wins over the newest installed one.
  const current = await readFile(join(dirname(sdkBase), "current-sdk.cfg"), "utf-8").catch(() => "");
  if (current.trim() && existsSync(join(current.trim(), "bin"))) return join(current.trim(), "bin");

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

  // Ask macOS directly: a harmless System Events query succeeds even without Accessibility.
  try {
    const st = await helper("status");
    const usable = !st.locked && !st.displayAsleep;
    checks.push({
      name: "session",
      status: usable ? "ok" : "error",
      detail: st.locked ? "The Mac is locked: no keys or screenshots until it is unlocked" :
        st.displayAsleep ? "The display is asleep: no screenshots until it wakes" : "Unlocked, display on",
    });
    checks.push({
      name: "accessibility",
      status: st.accessibility ? "ok" : "error",
      detail: st.accessibility ? "Granted" : `Denied, so send_key, press_button and touch will fail. ${FALLBACK}`,
    });
    checks.push({
      name: "screen_recording",
      status: st.screenRecording ? "ok" : "error",
      detail: st.screenRecording ? "Granted" : `Denied, so screenshots will fail. ${FALLBACK}`,
    });
  } catch (e: any) {
    checks.push({ name: "helper", status: "error", detail: `Could not build or run the Swift helper: ${e.message}` });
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
  } catch (e: any) {
    if (/not allowed/.test(e.message)) throw await explain("accessibility", e);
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
// touch() / pressButton(): real mouse input at coordinates from the device definition
// ---------------------------------------------------------------------------

async function drag(device: string | undefined, pick: (g: Awaited<ReturnType<typeof loadGeometry>>) => number[], ms: number): Promise<void> {
  const name = device ?? cachedDevice;
  if (!name) throw new Error("Pass 'device', or build/push an app first so the device is known.");
  const [x1, y1, x2, y2] = pick(await loadGeometry(name));
  cachedWindow = await findSimulatorWindow(); // the user may have moved it
  if (!cachedWindow) throw new Error("Simulator window not found. Is the Connect IQ Simulator running?");
  const { left, top } = cachedWindow;
  try {
    // Mouse events go to whatever is on top at that point, so bring the simulator forward.
    await execAsync(`osascript -e 'tell application id "com.garmin.connectiq.simulator" to activate'`, { timeout: 10000 });
    await new Promise((r) => setTimeout(r, 200));
    await helper("drag", left + x1, top + y1, left + x2, top + y2, ms);
  } catch (e: any) {
    throw await explain("accessibility", e);
  }
}

async function touch(o: TouchOpts): Promise<string> {
  const x2 = o.to_x ?? o.x;
  const y2 = o.to_y ?? o.y;
  const moves = x2 !== o.x || y2 !== o.y;
  const ms = o.duration_ms ?? (moves ? 400 : 60);
  await drag(o.device, (g) => {
    for (const v of [o.x, x2]) if (v < 0 || v > g.display.width) throw new Error(`x must be 0-${g.display.width} (display pixels)`);
    for (const v of [o.y, y2]) if (v < 0 || v > g.display.height) throw new Error(`y must be 0-${g.display.height} (display pixels)`);
    return [g.display.x + o.x, g.display.y + o.y, g.display.x + x2, g.display.y + y2];
  }, ms);
  return moves ? `swiped ${o.x},${o.y} -> ${x2},${y2} in ${ms} ms` : `touched ${o.x},${o.y} for ${ms} ms`;
}

async function pressButton(button: string, holdMs = 60, device?: string): Promise<string> {
  await drag(device, (g) => {
    const b = g.buttons[button];
    if (!b) throw new Error(`No button '${button}'. This device has: ${Object.keys(g.buttons).join(", ")}`);
    return [b.x, b.y, b.x, b.y];
  }, holdMs);
  return `pressed ${button} for ${holdMs} ms`;
}

// ---------------------------------------------------------------------------
// screenshot() — capture, crop to display, resize, convert to JPEG
// ---------------------------------------------------------------------------

async function captureRaw(): Promise<string> {
  cachedWindow = await findSimulatorWindow();
  if (!cachedWindow) {
    throw new Error("Simulator window not found. Is the Connect IQ Simulator running?");
  }
  const tmpFile = join(tmpdir(), `ciq_screenshot_${randomUUID().slice(0, 8)}.png`);
  try {
    await execAsync(`screencapture -x -o -l ${cachedWindow.handle} "${tmpFile}"`, { timeout: 15000 });
    return tmpFile;
  } catch (e: any) {
    await unlink(tmpFile).catch(() => {});
    throw await explain("screenRecording", e);
  }
}

async function getImageDimensions(filePath: string): Promise<{ w: number; h: number }> {
  const { stdout } = await execAsync(`sips -g pixelWidth -g pixelHeight "${filePath}"`, { timeout: 5000 });
  const wMatch = stdout.match(/pixelWidth:\s*(\d+)/);
  const hMatch = stdout.match(/pixelHeight:\s*(\d+)/);
  return { w: parseInt(wMatch?.[1] ?? "0"), h: parseInt(hMatch?.[1] ?? "0") };
}

async function optimizeImage(srcPath: string, cropOpts?: ScreenshotCropOpts): Promise<Buffer> {
  const outPath = srcPath.replace(/\.png$/, ".jpg");
  try {
    // sips applies --resampleWidth before --crop regardless of CLI order,
    // so crop and resize must be separate invocations.
    if (cropOpts?.crop) {
      const device = cropOpts.device ?? cachedDevice;
      const { w } = await getImageDimensions(srcPath);
      if (device && w > 0 && cachedWindow) {
        const { display } = await loadGeometry(device);
        const px = w / cachedWindow.width; // 2 on Retina
        await execAsync(
          `sips --cropToHeightWidth ${Math.round(display.height * px)} ${Math.round(display.width * px)} --cropOffset ${Math.round(display.y * px)} ${Math.round(display.x * px)} "${srcPath}"`,
          { timeout: 10000 },
        );
      }
    }

    await execAsync(
      `sips --resampleWidth ${SCREENSHOT_MAX_WIDTH} -s format jpeg -s formatOptions ${SCREENSHOT_JPEG_QUALITY} "${srcPath}" --out "${outPath}"`,
      { timeout: 10000 },
    );
    const buffer = await readFile(outPath);
    await unlink(outPath).catch(() => {});
    await unlink(srcPath).catch(() => {});
    return buffer;
  } catch {
    const buffer = await readFile(srcPath);
    await unlink(srcPath).catch(() => {});
    return buffer;
  }
}

async function screenshot(opts?: ScreenshotCropOpts): Promise<Buffer> {
  const rawPath = await captureRaw();
  return optimizeImage(rawPath, opts);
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
        const buf = await screenshot({ crop: step.crop, device: step.device });
        const filePath = join(frameDir, `${safeName}.jpg`);
        await writeFile(filePath, buf);
        frames.push({ label: safeName, buffer: buf });
        log.push(`FRAME:${safeName}`);
      } catch (e: any) {
        log.push(`FRAME_ERROR:${safeName}: ${e.message}`);
      }
    } else if (step.action === "key") {
      log.push(`KEY:${step.key}`);
      await sendKey(step.key);
      const delay = step.delay ?? 500;
      await new Promise((r) => setTimeout(r, delay));
    } else if (step.action === "wait") {
      await new Promise((r) => setTimeout(r, step.ms));
    } else if (step.action === "touch") {
      log.push(`INPUT:${await touch(step)}`);
      await new Promise((r) => setTimeout(r, step.delay ?? 300));
    } else if (step.action === "button") {
      log.push(`INPUT:${await pressButton(step.button, step.hold_ms, step.device)}`);
      await new Promise((r) => setTimeout(r, step.delay ?? 300));
    } else if (step.action === "deploy_and_open") {
      // Build to the very file that is pushed, or a stale .prg gets tested.
      const prg = step.prg_path ?? join(step.project_path, "build", "app.prg");
      log.push(`DEPLOY:build ${prg}`);
      await buildApp({ projectPath: step.project_path, jungleFile: step.jungle_file, device: step.device, output: prg, developerKey: step.developer_key });
      log.push(`DEPLOY:${await pushApp({ prgPath: prg, device: step.device, appSettings: step.app_settings })}`);
      for (const k of step.open_keys ?? (["open_widget"] as const)) {
        log.push(`KEY:${k}`);
        await sendKey(k);
        await new Promise((r) => setTimeout(r, 300));
      }
      await new Promise((r) => setTimeout(r, 500));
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
  exec(`open -g "${appPath}"`);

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

// Parallel monkeyc runs in one project corrupt each other's intermediate files
// ("A critical error has occurred"), so builds queue up.
let buildQueue: Promise<unknown> = Promise.resolve();

function buildApp(opts: BuildOpts): Promise<string> {
  const result = buildQueue.then(() => compile(opts));
  buildQueue = result.catch(() => {});
  return result;
}

async function tools(sdkPath?: string): Promise<{ sdk: string; env: NodeJS.ProcessEnv }> {
  const sdk = sdkPath ?? cachedSdkPath ?? (await findSdkPath());
  if (!sdk) throw new Error("SDK path not found. Pass sdk_path or install the Connect IQ SDK.");
  const java = cachedJavaPath ?? (await findJavaPath());
  if (!java) throw new Error("Java not found. Install JDK and set JAVA_HOME.");
  return { sdk, env: { ...process.env, PATH: `${dirname(java)}:${process.env.PATH ?? ""}` } };
}

async function compile(opts: BuildOpts): Promise<string> {
  const { sdk, env } = await tools(opts.sdkPath);
  const device = opts.device ?? "fenix7";
  cachedDevice = device;
  const jungleFile = opts.jungleFile ?? join(opts.projectPath, "monkey.jungle");
  if (!existsSync(jungleFile)) throw new Error(`jungle file not found at ${jungleFile}`);

  const devKey = opts.developerKey ??
    ["developer_key.der", "developer_key"].map((f) => join(opts.projectPath, f)).find((f) => existsSync(f));
  if (!devKey || !existsSync(devKey)) {
    throw new Error(`Developer key not found: put developer_key in ${opts.projectPath} or pass developer_key.`);
  }

  const outFile = opts.output ?? join(opts.projectPath, "build", opts.unitTest ? "unit-tests.prg" : "app.prg");
  await mkdir(dirname(outFile), { recursive: true });

  const cmd = `"${join(sdk, "monkeyc")}" -f "${jungleFile}" -d ${device} -o "${outFile}" -y "${devKey}" -w${opts.unitTest ? " --unit-test" : ""}`;
  try {
    const { stdout, stderr } = await execAsync(cmd, { timeout: 120000, maxBuffer: 10 * 1024 * 1024, env });
    return `${(stdout + "\n" + stderr).trim()}\nOutput: ${outFile}`;
  } catch (e: any) {
    throw new Error(`Build failed:\n${`${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim() || e.message}`);
  }
}

// ---------------------------------------------------------------------------
// pushApp() / appLog() / runTests()
// ---------------------------------------------------------------------------

const APP_LOG = join(tmpdir(), `ciq_app_${process.pid}.log`);
let running: ChildProcess | null = null;

async function ensureSimulator(sdk: string): Promise<void> {
  if (!(await findSimulatorWindow())) await launchSimulator(sdk);
}

/** Runs monkeydo until it connects; output (System.println and crashes) goes to APP_LOG. */
async function monkeydo(args: string, sdk: string, env: NodeJS.ProcessEnv): Promise<ChildProcess> {
  for (let attempt = 0; attempt < 10; attempt++) {
    await writeFile(APP_LOG, "");
    const fd = openSync(APP_LOG, "a"); // append, so app_log(clear) can truncate a live log
    const child = spawn("bash", ["-c", `exec "${join(sdk, "monkeydo")}" ${args}`], {
      detached: true, stdio: ["ignore", fd, fd], env,
    });
    closeSync(fd);
    child.unref();
    const exited = new Promise((r) => child.once("exit", r));
    await Promise.race([exited, new Promise((r) => setTimeout(r, 2500))]);
    if (!(await appLog()).includes(NOT_CONNECTED)) return child;
    await new Promise((r) => setTimeout(r, 1000)); // the simulator is still starting
  }
  throw new Error(`${NOT_CONNECTED} after 10 attempts.`);
}

async function pushApp(opts: PushOpts): Promise<string> {
  const { sdk, env } = await tools(opts.sdkPath);
  if (!existsSync(opts.prgPath)) throw new Error(`PRG file not found: ${opts.prgPath}`);
  const device = opts.device ?? cachedDevice ?? "fenix7";
  cachedDevice = device;
  await ensureSimulator(sdk);
  if (running?.pid && running.exitCode === null) {
    try { process.kill(-running.pid); } catch { /* already gone */ }
  }
  const settings = opts.appSettings ? ` -a "${opts.appSettings}"` : "";
  running = await monkeydo(`"${opts.prgPath}" ${device}${settings}`, sdk, env);
  const log = (await appLog()).trim();
  return `App pushed to simulator (${device}).${log ? `\nApp log so far:\n${log}` : ""}`;
}

async function appLog(clear = false): Promise<string> {
  const text = await readFile(APP_LOG, "utf-8").catch(() => "");
  if (clear) await truncate(APP_LOG, 0).catch(() => {});
  return text;
}

async function runTests(opts: BuildOpts): Promise<{ passed: boolean; text: string }> {
  const { sdk, env } = await tools(opts.sdkPath);
  const output = opts.output ?? join(opts.projectPath, "build", "unit-tests.prg");
  await buildApp({ ...opts, output, unitTest: true });
  await ensureSimulator(sdk);
  const child = await monkeydo(`"${output}" ${opts.device ?? "fenix7"} -t`, sdk, env);
  let timedOut = false;
  if (child.exitCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        timedOut = true;
        try { process.kill(-child.pid!); } catch { /* already gone */ }
        resolve();
      }, 180000);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }
  const text = (await appLog()).trim();
  const { passed, summary } = parseTestOutput(text);
  // Long logs hide the verdict: keep the end, where the results table is.
  const shown = text.length > 6000 ? `[...]\n${text.slice(-6000)}` : text;
  return { passed: passed && !timedOut, text: `${timedOut ? "Timed out after 180 s. " : ""}${summary}\n\n${shown}` };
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
  runTests,
  appLog,
  touch,
  pressButton,
} satisfies SimulatorPlatform;
