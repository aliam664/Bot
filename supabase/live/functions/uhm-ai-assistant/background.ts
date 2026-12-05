// Work after the response (EdgeRuntime.waitUntil); inline when the runtime has no such hook (tests).
export function background(task: () => Promise<unknown>): Promise<void> {
  const run = () => task().then(() => undefined, (e) => console.error("ai background failure", String(e)));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) {
    rt.waitUntil(run());
    return Promise.resolve();
  }
  return run();
}
