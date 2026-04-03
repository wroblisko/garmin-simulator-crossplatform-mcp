/**
 * Windows platform implementation of SimulatorPlatform.
 * Uses PowerShell + Win32 APIs – no native modules needed.
 */

import { exec } from "child_process";
import { promisify } from "util";
import { tmpdir } from "os";
import { join } from "path";
import { readFile, writeFile, unlink, readdir, mkdir, rm } from "fs/promises";
import { randomUUID } from "crypto";
import { existsSync } from "fs";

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
// Key map
// ---------------------------------------------------------------------------

const KEY_MAP: Partial<Record<SimKey, string>> = {
  up: "{UP}",
  down: "{DOWN}",
  enter: "{ENTER}",
  esc: "{ESCAPE}",
  menu: "{F3}",
  back: "{ESCAPE}",
};

// ---------------------------------------------------------------------------
// Module-level cache
// ---------------------------------------------------------------------------

let cached: WindowInfo | null = null;
let cachedSdkPath: string | null = null;
let cachedJavaPath: string | null = null;

// ---------------------------------------------------------------------------
// PowerShell runner
// ---------------------------------------------------------------------------

async function runPs(script: string): Promise<string> {
  const tmp = join(tmpdir(), `ciq_mcp_${randomUUID().slice(0, 8)}.ps1`);
  await writeFile(tmp, script, "utf-8");
  try {
    const { stdout } = await execAsync(
      `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -File "${tmp}"`,
      { maxBuffer: 50 * 1024 * 1024, timeout: 30000 },
    );
    return stdout.trim();
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Cached window handle helpers
// ---------------------------------------------------------------------------

async function ensureHandle(): Promise<WindowInfo> {
  if (cached) return cached;
  const info = await findSimulator();
  if (!info) throw new Error("Simulator window not found. Is the CIQ Simulator running?");
  return info;
}

/** Re-discover the handle if a PS call fails (simulator may have restarted). */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    cached = null;
    await findSimulator();
    return await fn();
  }
}

// ---------------------------------------------------------------------------
// Window discovery
// ---------------------------------------------------------------------------

async function findSimulator(): Promise<WindowInfo | null> {
  const script = [
    'Add-Type @"',
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class W {",
    '    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    "    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }",
    "}",
    '"@',
    "",
    '$procs = Get-Process -Name "simulator" -ErrorAction SilentlyContinue',
    "if (-not $procs) { Write-Output \"null\"; exit }",
    "$found = $false",
    "foreach ($p in $procs) {",
    "    if ($p.MainWindowHandle -ne [IntPtr]::Zero) {",
    "        $h = $p.MainWindowHandle",
    "        $rect = New-Object W+RECT",
    "        [W]::GetWindowRect($h, [ref]$rect) | Out-Null",
    "        $info = @{",
    '            handle = $h.ToInt64().ToString()',
    "            title = $p.MainWindowTitle",
    "            left = $rect.Left",
    "            top = $rect.Top",
    "            right = $rect.Right",
    "            bottom = $rect.Bottom",
    "            width = $rect.Right - $rect.Left",
    "            height = $rect.Bottom - $rect.Top",
    "        }",
    "        ConvertTo-Json $info -Compress",
    "        $found = $true",
    "        break",
    "    }",
    "}",
    'if (-not $found) { Write-Output "null" }',
  ].join("\r\n");

  const output = await runPs(script);
  if (!output || output === "null") {
    cached = null;
    return null;
  }
  cached = JSON.parse(output) as WindowInfo;
  return cached;
}

// ---------------------------------------------------------------------------
// SDK / Java path detection
// ---------------------------------------------------------------------------

async function findSdkPath(): Promise<string | null> {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const sdkBase = join(appData, "Garmin", "ConnectIQ", "Sdks");
  if (!existsSync(sdkBase)) return null;

  const entries = await readdir(sdkBase);
  const sdkDirs = entries
    .filter((e) => e.startsWith("connectiq-sdk-"))
    .sort()
    .reverse();

  for (const dir of sdkDirs) {
    const binDir = join(sdkBase, dir, "bin");
    if (existsSync(binDir)) return binDir;
  }
  return null;
}

async function findJavaPath(): Promise<string | null> {
  // Check JAVA_HOME
  if (process.env.JAVA_HOME) {
    const javaExe = join(process.env.JAVA_HOME, "bin", "java.exe");
    if (existsSync(javaExe)) return javaExe;
  }

  // Check common install paths
  const bases = [
    "C:\\Program Files\\Eclipse Adoptium",
    "C:\\Program Files\\Java",
    "C:\\Program Files\\OpenJDK",
  ];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    const entries = await readdir(base);
    for (const dir of entries.sort().reverse()) {
      const javaExe = join(base, dir, "bin", "java.exe");
      if (existsSync(javaExe)) return javaExe;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Screenshot capture helper
// ---------------------------------------------------------------------------

async function _captureWindow(info: WindowInfo): Promise<Buffer> {
  const outFile = join(tmpdir(), `ciq_screenshot_${randomUUID().slice(0, 8)}.png`);
  const outFileEscaped = outFile.replace(/\\/g, "\\\\");

  const script = [
    'Add-Type @"',
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class W {",
    '    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    "    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }",
    "}",
    '"@',
    "Add-Type -AssemblyName System.Drawing",
    `$hwnd = [IntPtr]::new([long]${info.handle})`,
    "$rect = New-Object W+RECT",
    "[W]::GetWindowRect($hwnd, [ref]$rect) | Out-Null",
    "$w = $rect.Right - $rect.Left",
    "$h = $rect.Bottom - $rect.Top",
    "$bmp = New-Object System.Drawing.Bitmap($w, $h)",
    "$gfx = [System.Drawing.Graphics]::FromImage($bmp)",
    "$gfx.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))",
    "$gfx.Dispose()",
    `$bmp.Save("${outFileEscaped}")`,
    "$bmp.Dispose()",
    'Write-Output "ok"',
  ].join("\r\n");

  await runPs(script);
  const buffer = await readFile(outFile);
  await unlink(outFile).catch(() => {});
  return buffer;
}

// ---------------------------------------------------------------------------
// SimulatorPlatform implementation
// ---------------------------------------------------------------------------

async function init(): Promise<InitResult> {
  const checks: InitCheck[] = [];

  // Check PowerShell availability
  try {
    await execAsync('powershell -Command "echo ok"', { timeout: 10000 });
    checks.push({ name: "powershell", status: "ok", detail: "PowerShell is available." });
  } catch (e) {
    checks.push({
      name: "powershell",
      status: "error",
      detail: `PowerShell not available: ${(e as Error).message}`,
    });
  }

  // Find and cache SDK path
  cachedSdkPath = await findSdkPath();
  if (cachedSdkPath) {
    checks.push({ name: "sdk", status: "ok", detail: `SDK found at ${cachedSdkPath}` });
  } else {
    checks.push({
      name: "sdk",
      status: "warning",
      detail: "Connect IQ SDK not found in %APPDATA%\\Garmin\\ConnectIQ\\Sdks. Pass sdk_path explicitly.",
    });
  }

  // Find and cache Java path
  cachedJavaPath = await findJavaPath();
  if (cachedJavaPath) {
    checks.push({ name: "java", status: "ok", detail: `Java found at ${cachedJavaPath}` });
  } else {
    checks.push({
      name: "java",
      status: "warning",
      detail: "Java not found. Install JDK and set JAVA_HOME, or ensure it is in a standard location.",
    });
  }

  // Find and cache simulator window
  const simulatorWindow = await findSimulator();
  if (simulatorWindow) {
    checks.push({
      name: "simulator",
      status: "ok",
      detail: `Simulator window found: "${simulatorWindow.title}" (${simulatorWindow.width}x${simulatorWindow.height})`,
    });
  } else {
    checks.push({
      name: "simulator",
      status: "warning",
      detail: "Simulator window not found. Launch the CIQ Simulator before sending keys or taking screenshots.",
    });
  }

  return {
    platform: "windows",
    sdkPath: cachedSdkPath,
    javaPath: cachedJavaPath,
    simulatorWindow,
    checks,
  };
}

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

  const mapped = KEY_MAP[key];
  if (!mapped) throw new Error(`Unknown key: ${key}. Valid: ${Object.keys(KEY_MAP).join(", ")}`);

  return withRetry(async () => {
    const info = await ensureHandle();
    const script = [
      'Add-Type @"',
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class W {",
      '    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
      "}",
      '"@',
      "Add-Type -AssemblyName System.Windows.Forms",
      `[W]::SetForegroundWindow([IntPtr]::new([long]${info.handle})) | Out-Null`,
      "Start-Sleep -Milliseconds 200",
      `[System.Windows.Forms.SendKeys]::SendWait("${mapped}")`,
      "Start-Sleep -Milliseconds 300",
      `Write-Output "sent ${key} (${mapped})"`,
    ].join("\r\n");

    return await runPs(script);
  });
}

async function sendKeySequence(
  keys: Array<{ key: SimKey; delay?: number }>,
): Promise<string> {
  return withRetry(async () => {
    const info = await ensureHandle();
    const steps = keys.map((k) => {
      const mapped = KEY_MAP[k.key];
      if (!mapped) throw new Error(`Unknown key: ${k.key}`);
      const delay = k.delay ?? 500;
      return [
        `[System.Windows.Forms.SendKeys]::SendWait("${mapped}")`,
        `Start-Sleep -Milliseconds ${delay}`,
        `Write-Output "  sent ${k.key}"`,
      ].join("\r\n");
    });

    const script = [
      'Add-Type @"',
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class W {",
      '    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
      "}",
      '"@',
      "Add-Type -AssemblyName System.Windows.Forms",
      `[W]::SetForegroundWindow([IntPtr]::new([long]${info.handle})) | Out-Null`,
      "Start-Sleep -Milliseconds 200",
      ...steps,
      'Write-Output "sequence complete"',
    ].join("\r\n");

    return await runPs(script);
  });
}

async function screenshot(): Promise<Buffer> {
  return withRetry(async () => {
    const info = await ensureHandle();
    return _captureWindow(info);
  });
}

async function testSequence(
  steps: TestStep[],
  outputDir?: string,
): Promise<TestResult> {
  const runId = randomUUID().slice(0, 8);
  const frameDir = outputDir ?? join(tmpdir(), `ciq_test_${runId}`);
  const frameDirEscaped = frameDir.replace(/\\/g, "\\\\");

  const allLog: string[] = ["=== Test sequence start ==="];
  const allFrames: TestFrame[] = [];
  let frameIndex = 0;

  // Split steps into segments separated by deploy_and_open steps
  const segments: TestStep[][] = [];
  let current: TestStep[] = [];
  for (const step of steps) {
    if (step.action === "deploy_and_open") {
      segments.push(current);
      segments.push([step]);
      current = [];
    } else {
      current.push(step);
    }
  }
  segments.push(current);

  const psHeader = (hwnd: string) => [
    'Add-Type @"',
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class W {",
    '    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
    '    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    "    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }",
    "}",
    '"@',
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "",
    `$outDir = "${frameDirEscaped}"`,
    "if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }",
    "",
    `$hwnd = [IntPtr]::new([long]${hwnd})`,
    "[W]::SetForegroundWindow($hwnd) | Out-Null",
    "Start-Sleep -Milliseconds 300",
    "",
    "function Snap($name) {",
    "    Start-Sleep -Milliseconds 400",
    "    $rect = New-Object W+RECT",
    "    [W]::GetWindowRect($hwnd, [ref]$rect) | Out-Null",
    "    $w = $rect.Right - $rect.Left",
    "    $h = $rect.Bottom - $rect.Top",
    "    $bmp = New-Object System.Drawing.Bitmap($w, $h)",
    "    $gfx = [System.Drawing.Graphics]::FromImage($bmp)",
    "    $gfx.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))",
    "    $gfx.Dispose()",
    '    $file = Join-Path $outDir "$name.png"',
    "    $bmp.Save($file)",
    "    $bmp.Dispose()",
    '    Write-Output "FRAME:$name"',
    "}",
    "",
  ];

  for (const segment of segments) {
    if (segment.length === 0) continue;

    // deploy_and_open segment (always a single step)
    if (segment[0].action === "deploy_and_open") {
      const step = segment[0];
      allLog.push("DEPLOY:build");
      await buildApp({ projectPath: step.project_path, jungleFile: step.jungle_file, device: step.device });
      allLog.push("DEPLOY:push");
      await pushApp({ prgPath: step.prg_path, device: step.device, appSettings: step.app_settings });
      allLog.push("DEPLOY:open_widget");
      await sendKey("open_widget");
      await new Promise((r) => setTimeout(r, 800));
      continue;
    }

    // PS script segment
    const info = await ensureHandle();
    const lines = psHeader(info.handle);

    for (const step of segment) {
      if (step.action === "screenshot") {
        const safeName = `${String(frameIndex).padStart(2, "0")}_${step.label.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
        lines.push(`Snap "${safeName}"`);
        frameIndex++;
      } else if (step.action === "key") {
        const delay = step.delay ?? 500;
        if (step.key === "open_widget") {
          lines.push('Write-Output "KEY:open_widget"');
          for (const k of ["down", "down", "enter"] as const) {
            const m = KEY_MAP[k]!;
            lines.push("[W]::SetForegroundWindow($hwnd) | Out-Null");
            lines.push("Start-Sleep -Milliseconds 100");
            lines.push(`[System.Windows.Forms.SendKeys]::SendWait("${m}")`);
            lines.push("Start-Sleep -Milliseconds 300");
          }
          lines.push(`Start-Sleep -Milliseconds ${delay}`);
        } else {
          const mapped = KEY_MAP[step.key];
          if (!mapped) throw new Error(`Unknown key: ${step.key}`);
          lines.push(`Write-Output "KEY:${step.key}"`);
          lines.push("[W]::SetForegroundWindow($hwnd) | Out-Null");
          lines.push("Start-Sleep -Milliseconds 100");
          lines.push(`[System.Windows.Forms.SendKeys]::SendWait("${mapped}")`);
          lines.push(`Start-Sleep -Milliseconds ${delay}`);
        }
      } else if (step.action === "wait") {
        lines.push(`Start-Sleep -Milliseconds ${step.ms}`);
      }
    }

    lines.push("", 'Write-Output "=== segment done ==="');
    const script = lines.join("\r\n");
    const timeout = 30000 + segment.length * 3000;
    const tmp = join(tmpdir(), `ciq_test_${runId}_${segments.indexOf(segment)}.ps1`);
    await writeFile(tmp, script, "utf-8");

    let stdout: string;
    try {
      const result = await execAsync(
        `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -File "${tmp}"`,
        { maxBuffer: 50 * 1024 * 1024, timeout },
      );
      stdout = result.stdout.trim();
    } finally {
      await unlink(tmp).catch(() => {});
    }

    const segLog = stdout.split(/\r?\n/).filter(Boolean);
    allLog.push(...segLog);

    const frameLabels = segLog.filter((l) => l.startsWith("FRAME:")).map((l) => l.slice(6));
    for (const label of frameLabels) {
      const filePath = join(frameDir, `${label}.png`);
      try {
        const buffer = await readFile(filePath);
        allFrames.push({ label, buffer });
        if (!outputDir) await unlink(filePath).catch(() => {});
      } catch {
        // Frame file missing – skip
      }
    }
  }

  allLog.push("=== Test sequence done ===");

  if (!outputDir) {
    await rm(frameDir, { recursive: true, force: true }).catch(() => {});
  }

  return { log: allLog, frames: allFrames };
}

async function launchSimulator(sdkPath?: string): Promise<string> {
  const sdk = sdkPath ?? cachedSdkPath ?? (await findSdkPath());
  if (!sdk) throw new Error("SDK path not found. Pass sdk_path or install the Connect IQ SDK.");
  const simExe = join(sdk, "simulator.exe");
  if (!existsSync(simExe)) throw new Error(`simulator.exe not found at ${simExe}`);

  // Launch and don't wait
  exec(`start "" "${simExe}"`, { shell: "cmd.exe" });

  // Wait for window to appear
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const info = await findSimulator();
    if (info) return `Simulator launched: ${info.title} (${info.width}x${info.height})`;
  }
  return "Simulator process started but window not detected yet. Try find_simulator in a few seconds.";
}

async function buildApp(opts: {
  projectPath: string;
  jungleFile?: string;
  device?: string;
  sdkPath?: string;
}): Promise<string> {
  const sdk = opts.sdkPath ?? cachedSdkPath ?? (await findSdkPath());
  if (!sdk) throw new Error("SDK path not found. Pass sdk_path or install the Connect IQ SDK.");

  const java = cachedJavaPath ?? (await findJavaPath());
  if (!java) throw new Error("Java not found. Install JDK and set JAVA_HOME.");

  const device = opts.device ?? "fenix7";
  const monkeyc = join(sdk, "monkeyc.bat");
  const jungleFile = opts.jungleFile ?? join(opts.projectPath, "monkey.jungle");
  const devKeyDer = join(opts.projectPath, "developer_key.der");
  const devKeyPlain = join(opts.projectPath, "developer_key");
  const devKey = existsSync(devKeyDer) ? devKeyDer : devKeyPlain;

  if (!existsSync(jungleFile)) throw new Error(`jungle file not found at ${jungleFile}`);

  const outDir = join(opts.projectPath, "build");
  if (!existsSync(outDir)) {
    await mkdir(outDir, { recursive: true });
  }

  const javaDir = join(java, "..");
  const cmd = `cmd.exe /C "set PATH=${javaDir};%PATH% && "${monkeyc}" -f "${jungleFile}" -d ${device} -o "${join(outDir, "app.prg")}" -y "${devKey}" -w"`;

  const { stdout, stderr } = await execAsync(cmd, {
    timeout: 120000,
    maxBuffer: 10 * 1024 * 1024,
  });

  return (stdout + "\n" + stderr).trim() || "Build completed successfully.";
}

async function pushApp(opts: {
  prgPath: string;
  device?: string;
  sdkPath?: string;
  appSettings?: string;
}): Promise<string> {
  const sdk = opts.sdkPath ?? cachedSdkPath ?? (await findSdkPath());
  if (!sdk) throw new Error("SDK path not found.");

  const java = cachedJavaPath ?? (await findJavaPath());
  if (!java) throw new Error("Java not found.");

  const device = opts.device ?? "fenix7";
  const monkeydo = join(sdk, "monkeydo.bat");

  if (!existsSync(opts.prgPath)) throw new Error(`PRG file not found: ${opts.prgPath}`);

  const javaDir = join(java, "..");
  const appSettingsFlag = opts.appSettings ? ` -a "${opts.appSettings}"` : "";
  const cmd = `cmd.exe /C "set PATH=${javaDir};%PATH% && "${monkeydo}" "${opts.prgPath}" ${device}${appSettingsFlag}"`;

  const { stdout, stderr } = await execAsync(cmd, {
    timeout: 60000,
    maxBuffer: 10 * 1024 * 1024,
  });

  return (stdout + "\n" + stderr).trim() || "App pushed to simulator.";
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
