/**
 * Shared types and interface for cross-platform simulator control.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WindowInfo {
  handle: string; // CGWindowID on macOS, HWND on Windows
  title: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export type SimKey = "up" | "down" | "enter" | "esc" | "menu" | "back" | "open_widget";

export const VALID_KEYS: SimKey[] = ["up", "down", "enter", "esc", "menu", "back", "open_widget"];

export interface ScreenshotCropOpts {
  crop?: boolean;
  device?: string;
}

export interface TouchOpts {
  /** Watch display pixels, 0,0 = top-left of the display. */
  x: number;
  y: number;
  to_x?: number;
  to_y?: number;
  duration_ms?: number;
  device?: string;
}

export interface BuildOpts {
  projectPath: string;
  jungleFile?: string;
  device?: string;
  sdkPath?: string;
  /** Where to write the .prg (default: <project>/build/app.prg). */
  output?: string;
  developerKey?: string;
  unitTest?: boolean;
}

export interface PushOpts {
  prgPath: string;
  device?: string;
  sdkPath?: string;
  appSettings?: string;
}

export type TestStep =
  | { action: "screenshot"; label: string; crop?: boolean; device?: string }
  | { action: "key"; key: SimKey; delay?: number }
  | { action: "wait"; ms: number }
  | ({ action: "touch"; delay?: number } & TouchOpts)
  | { action: "button"; button: string; hold_ms?: number; device?: string; delay?: number }
  | { action: "deploy_and_open"; project_path: string; prg_path?: string; jungle_file?: string; device?: string; app_settings?: string; developer_key?: string; open_keys?: SimKey[] };

export interface TestFrame {
  label: string;
  buffer: Buffer;
}

export interface TestResult {
  log: string[];
  frames: TestFrame[];
}

export interface InitCheck {
  name: string;
  status: "ok" | "warning" | "error";
  detail: string;
}

export interface InitResult {
  platform: string;
  sdkPath: string | null;
  javaPath: string | null;
  simulatorWindow: WindowInfo | null;
  checks: InitCheck[];
}

// ---------------------------------------------------------------------------
// Screenshot crop presets per device
// ---------------------------------------------------------------------------

/**
 * Crop region for extracting the circular display from a no-shadow window
 * screenshot. All values are fractions (0-1) relative to the captured image.
 */
export interface DeviceCropPreset {
  centerX: number;
  centerY: number;
  /** Display diameter as fraction of image width. */
  sizeRatio: number;
}

/**
 * Empirically measured crop presets, used on Windows only. macOS reads the exact
 * geometry from the SDK (device.ts).
 */
export const DEVICE_CROP_PRESETS: Record<string, DeviceCropPreset> = {
  fenix7:      { centerX: 0.5, centerY: 0.5, sizeRatio: 0.636 },
  fenix7s:     { centerX: 0.5, centerY: 0.5, sizeRatio: 0.636 },
  fenix7x:     { centerX: 0.5, centerY: 0.5, sizeRatio: 0.636 },
  fenix7xpro:  { centerX: 0.5, centerY: 0.5, sizeRatio: 0.636 },
};

export const SCREENSHOT_MAX_WIDTH = 480;
export const SCREENSHOT_JPEG_QUALITY = 80;

// ---------------------------------------------------------------------------
// Platform interface
// ---------------------------------------------------------------------------

export interface SimulatorPlatform {
  /** Run all checks, find paths, cache everything. Return status report. */
  init(): Promise<InitResult>;

  // Simulator interaction
  sendKey(key: SimKey): Promise<string>;
  screenshot(opts?: ScreenshotCropOpts): Promise<Buffer>;
  testSequence(steps: TestStep[], outputDir?: string): Promise<TestResult>;

  // SDK operations (use cached paths from init, fall back to params)
  launchSimulator(sdkPath?: string): Promise<string>;
  buildApp(opts: BuildOpts): Promise<string>;
  pushApp(opts: PushOpts): Promise<string>;

  // macOS only for now
  runTests?(opts: BuildOpts): Promise<{ passed: boolean; text: string }>;
  appLog?(clear?: boolean): Promise<string>;
  touch?(opts: TouchOpts): Promise<string>;
  pressButton?(button: string, holdMs?: number, device?: string): Promise<string>;
}
