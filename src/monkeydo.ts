/** Helpers around monkeydo's text output. */

export const NOT_CONNECTED = "Unable to connect to simulator";

export function parseTestOutput(output: string): { passed: boolean; summary: string } {
  const summary = output.match(/^(PASSED|FAILED) \(.*\)$/m)?.[0];
  return {
    passed: summary?.startsWith("PASSED") ?? false,
    summary: summary ?? "No test summary: the app crashed, timed out, or has no (:test) functions.",
  };
}
