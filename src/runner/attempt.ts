import type { CycleLog } from "./cycle.ts";

/** Runs `fn` and logs the action; on error logs the failure and returns false. */
export async function attempt(
  log: CycleLog,
  n: number,
  action: string,
  reason: string,
  fn: () => Promise<void>,
): Promise<boolean> {
  try {
    await fn();
    log(n, action, reason);
    return true;
  } catch (e) {
    log(n, `${action} failed`, (e as Error).message);
    return false;
  }
}
