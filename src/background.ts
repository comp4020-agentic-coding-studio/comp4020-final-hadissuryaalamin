import { waitUntil } from "@vercel/functions";

/** Local shutdown drains tasks; Vercel retains the invocation after the response. */
export class BackgroundTasks {
  private readonly tasks = new Set<Promise<void>>();
  run(task: Promise<void>): void {
    const tracked = task.catch(() => { console.error("Background job failed; queued work remains recoverable"); })
      .finally(() => { this.tasks.delete(tracked); });
    this.tasks.add(tracked);
    if (process.env.VERCEL === "1") waitUntil(tracked);
  }
  async close(): Promise<void> { await Promise.all([...this.tasks]); }
}
