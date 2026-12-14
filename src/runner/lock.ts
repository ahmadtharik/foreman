import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import type { CycleLog } from "./cycle.ts";

export interface Lock {
  release(): void;
}

/** True if a process with this pid exists. EPERM means it exists but is not ours. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EACCES";
  }
}

function create(path: string): boolean {
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/**
 * Takes the lock file at `path` so only one runner runs. A lock left by a
 * process that is no longer alive is taken over. With `log`, the takeover is
 * written there (as action `lock`) instead of printed with console.warn.
 */
export function acquireLock(path: string, log?: CycleLog): Lock {
  if (!create(path)) {
    const held = readFileSync(path, "utf8").trim();
    const pid = Number(held);
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
      throw new Error(`Another runner is already running (pid ${pid}). Lock file: ${path}`);
    }
    const old = held || "unknown";
    if (log) log(null, "lock", `taking over ${path} left by pid ${old}, which is not running`);
    else console.warn(`Taking over lock ${path} left by pid ${old}, which is not running.`);
    unlinkSync(path);
    if (!create(path)) throw new Error(`Another runner took the lock first. Lock file: ${path}`);
  }
  const mine = String(process.pid);
  return {
    release() {
      try {
        if (readFileSync(path, "utf8").trim() === mine) unlinkSync(path);
      } catch {
        /* already gone */
      }
    },
  };
}
