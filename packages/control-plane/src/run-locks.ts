import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Marks a handler call as in progress for as long as its process lives. Each run holds a lock on its own small
 * file, and the operating system drops the lock when the process ends, however it ends. A process id cannot do
 * this: ids are reused quickly, and containers often all run as process 1.
 */
export class RunLocks {
  private readonly held = new Map<string, DatabaseSync>();

  constructor(private readonly dataDir: string) {}

  private file(runId: string): string {
    return join(this.dataDir, `control-plane-${runId}.lock`);
  }

  /** Take the lock before the run becomes visible to other processes. */
  acquire(runId: string): void {
    const lock = new DatabaseSync(this.file(runId));
    lock.exec("BEGIN EXCLUSIVE");
    this.held.set(runId, lock);
  }

  release(runId: string): void {
    this.held.get(runId)?.close();
    this.held.delete(runId);
    this.discard(runId);
  }

  /** Runs `work` and, when it throws, releases every lock that it took. */
  undoOnError<T>(work: () => T): T {
    const before = new Set(this.held.keys());
    try {
      return work();
    } catch (error) {
      for (const runId of [...this.held.keys()]) if (!before.has(runId)) this.release(runId);
      throw error;
    }
  }

  /** False when the process that started the run is gone. */
  isHeld(runId: string): boolean {
    if (this.held.has(runId)) return true;
    const file = this.file(runId);
    if (!existsSync(file)) return false;
    const probe = new DatabaseSync(file, { timeout: 0 });
    try {
      probe.exec("BEGIN IMMEDIATE");
      probe.exec("ROLLBACK");
      return false;
    } catch {
      return true;
    } finally {
      probe.close();
    }
  }

  /** Removes the file of a finished or lost run. A file that cannot be removed now does no harm. */
  discard(runId: string): void {
    try {
      rmSync(this.file(runId), { force: true });
    } catch {
      // Another process is probing it.
    }
  }
}
