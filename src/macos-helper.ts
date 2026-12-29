/**
 * Small Swift helper, compiled once and cached: window lookup, honest permission
 * checks, and mouse input (tap, swipe, holding a watch button).
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { homedir } from "os";
import { join } from "path";
import { existsSync } from "fs";
import { mkdir, writeFile, rename } from "fs/promises";
import { createHash } from "crypto";

const run = promisify(execFile);

const SOURCE = `
import ApplicationServices
import Foundation

let args = CommandLine.arguments
func out(_ v: [String: Any]) { print(String(data: try! JSONSerialization.data(withJSONObject: v), encoding: .utf8)!) }

switch args[1] {
case "status":
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    out(["accessibility": AXIsProcessTrusted(),
         "screenRecording": CGPreflightScreenCaptureAccess(),
         "locked": (session?["CGSSessionScreenIsLocked"] as? Int ?? 0) == 1,
         "displayAsleep": CGDisplayIsAsleep(CGMainDisplayID()) != 0])
case "window":
    // All windows, not only on-screen ones: the simulator may be on another Space.
    let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    for w in list where w["kCGWindowOwnerName"] as? String == "Connect IQ Device Simulator" && w["kCGWindowLayer"] as? Int == 0 {
        guard let b = w["kCGWindowBounds"] as? [String: Any], let h = b["Height"] as? Double, h > 200 else { continue }
        out(["id": w["kCGWindowNumber"]!, "x": b["X"]!, "y": b["Y"]!, "width": b["Width"]!, "height": h,
             "onScreen": w["kCGWindowIsOnscreen"] as? Bool ?? false])
        exit(0)
    }
    out([:])
case "drag":
    // drag x1 y1 x2 y2 ms: press at the first point, move, release at the second after ms.
    guard AXIsProcessTrusted() else { FileHandle.standardError.write("NO_ACCESSIBILITY".data(using: .utf8)!); exit(3) }
    let v = args[2...6].map { Double($0)! }
    let from = CGPoint(x: v[0], y: v[1]), to = CGPoint(x: v[2], y: v[3])
    func post(_ t: CGEventType, _ p: CGPoint) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap) }
    post(.mouseMoved, from); usleep(50_000)
    post(.leftMouseDown, from)
    let steps = max(1, Int(v[4] / 20))
    for i in 1...steps {
        usleep(20_000)
        if from != to {
            let f = Double(i) / Double(steps)
            post(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f))
        }
    }
    post(.leftMouseUp, to)
default: exit(2)
}
`;

let ready: Promise<string> | null = null;

function helperPath(): Promise<string> {
  ready ??= (async () => {
    const dir = join(homedir(), "Library", "Caches", "connectiq-simulator-mcp");
    const bin = join(dir, `helper-${createHash("sha256").update(SOURCE).digest("hex").slice(0, 12)}`);
    if (!existsSync(bin)) {
      await mkdir(dir, { recursive: true });
      const tmp = `${bin}-${process.pid}`;
      await writeFile(`${tmp}.swift`, SOURCE);
      await run("swiftc", ["-O", `${tmp}.swift`, "-o", tmp], { timeout: 120000 });
      await rename(tmp, bin); // atomic: several sessions may start at once
    }
    return bin;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

export async function helper(...args: Array<string | number>): Promise<any> {
  const { stdout } = await run(await helperPath(), args.map(String), { timeout: 30000 });
  return stdout.trim() ? JSON.parse(stdout) : null;
}
