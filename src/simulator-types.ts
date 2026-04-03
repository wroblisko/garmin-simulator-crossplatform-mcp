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

export type TestStep =
  | { action: "screenshot"; label: string }
  | { action: "key"; key: SimKey; delay?: number }
  | { action: "wait"; ms: number }
  | { action: "deploy_and_open"; project_path: string; prg_path: string; jungle_file?: string; device?: string; app_settings?: string };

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
// Platform interface
// ---------------------------------------------------------------------------

export interface SimulatorPlatform {
  /** Run all checks, find paths, cache everything. Return status report. */
  init(): Promise<InitResult>;

  // Simulator interaction
  sendKey(key: SimKey): Promise<string>;
  screenshot(): Promise<Buffer>;
  testSequence(steps: TestStep[], outputDir?: string): Promise<TestResult>;

  // SDK operations (use cached paths from init, fall back to params)
  launchSimulator(sdkPath?: string): Promise<string>;
  buildApp(opts: { projectPath: string; jungleFile?: string; device?: string; sdkPath?: string }): Promise<string>;
  pushApp(opts: { prgPath: string; device?: string; sdkPath?: string; appSettings?: string }): Promise<string>;
}
