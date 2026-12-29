/**
 * Device geometry read from the SDK's own simulator.json, so button and screen
 * coordinates are right for every installed device instead of hand-measured ones.
 * All results are in points relative to the simulator window's top-left corner.
 */

import { homedir } from "os";
import { join } from "path";
import { readFile } from "fs/promises";

export interface Rect { x: number; y: number; width: number; height: number }
export interface DeviceGeometry { display: Rect; buttons: Record<string, { x: number; y: number }> }

/** Height of the macOS title bar above the watch image. */
const TITLE_BAR = 28;

export async function loadGeometry(
  device: string,
  devicesDir = join(homedir(), "Library", "Application Support", "Garmin", "ConnectIQ", "Devices"),
): Promise<DeviceGeometry> {
  let raw: any;
  try {
    raw = JSON.parse(await readFile(join(devicesDir, device, "simulator.json"), "utf-8"));
  } catch {
    throw new Error(`Device '${device}' is not installed (no simulator.json in ${devicesDir}). Install it in the SDK Manager.`);
  }
  const d = raw.display.location;
  const buttons: DeviceGeometry["buttons"] = {};
  for (const k of raw.keys ?? []) {
    buttons[k.id] = {
      x: k.location.x + k.location.width / 2,
      y: k.location.y + k.location.height / 2 + TITLE_BAR,
    };
  }
  return { display: { x: d.x, y: d.y + TITLE_BAR, width: d.width, height: d.height }, buttons };
}
