/**
 * Runs a full garbage collection. `gc` is exposed to the test workers by `--expose-gc` (see
 * `execArgv` in vite.config.ts).
 *
 * Several passes, a macrotask apart: the target of a WeakRef stays alive until the end of the job
 * that last dereferenced it.
 */
export async function forceGarbageCollection(): Promise<void> {
  const { gc } = globalThis as { gc?: () => void };
  if (!gc) throw new Error('gc() is not exposed: run the tests with --expose-gc');

  for (let pass = 0; pass < 6; pass++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    gc();
  }
}
