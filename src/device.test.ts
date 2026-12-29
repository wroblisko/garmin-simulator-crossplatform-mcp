import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { loadGeometry } from "./device.js";
import { parseTestOutput } from "./monkeydo.js";

test("geometry is offset by the title bar and centred on each button", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ciq-dev-"));
  await mkdir(join(dir, "fenix7x"));
  await writeFile(join(dir, "fenix7x", "simulator.json"), JSON.stringify({
    display: { location: { x: 76, y: 141, width: 280, height: 280 } },
    keys: [{ id: "enter", location: { x: 373, y: 154, width: 50, height: 62 } }],
  }));
  const g = await loadGeometry("fenix7x", dir);
  assert.deepEqual(g.display, { x: 76, y: 169, width: 280, height: 280 });
  assert.deepEqual(g.buttons.enter, { x: 398, y: 213 });
  await assert.rejects(loadGeometry("nope", dir), /not installed/);
});

test("unit test output: pass, failure and no result are told apart", () => {
  assert.equal(parseTestOutput("x PASS\nPASSED (passed=5, failed=0, errors=0)").passed, true);
  assert.equal(parseTestOutput("x ERROR\nFAILED (passed=6, failed=0, errors=1)").passed, false);
  assert.equal(parseTestOutput("app crashed before the summary").passed, false);
});
