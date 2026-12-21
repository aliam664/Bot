// Work after the response (EdgeRuntime.waitUntil); inline when the runtime has no such hook (tests).
//
//   await background(() => slowWork());   // production: returns at once; tests: waits for slowWork
// A failure is told to the admins (_shared/alert.ts).
import { reportError } from "../_shared/alert.ts";

export function background(task: () => Promise<unknown>, part = "background"): Promise<void> {
  const run = () =>
    task().then(() => undefined, async (e) => {
      console.error("fun background failure", String(e));
      await reportError("uhm-group-fun", part, e);
    });
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) {
    rt.waitUntil(run());
    return Promise.resolve();
  }
  return run();
}
