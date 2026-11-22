import { describe, expect, it, vi } from "vitest";
import { waitUntil } from "@vercel/functions";
import { BackgroundTasks } from "./background.ts";
vi.mock("@vercel/functions",()=>({ waitUntil:vi.fn() }));

describe("background task lifecycle",()=>{
  it("registers work with Vercel and waits for completion during local shutdown",async ()=>{
    vi.stubEnv("VERCEL","1");
    let finish:() => void=()=>{};
    const pending=new Promise<void>((resolve)=>{ finish=resolve; });
    const tasks=new BackgroundTasks();tasks.run(pending);
    expect(waitUntil).toHaveBeenCalled();
    let closed=false;
    const shutdown=tasks.close().then(()=>{ closed=true; });
    await Promise.resolve();expect(closed).toBe(false);
    finish();await shutdown;expect(closed).toBe(true);vi.unstubAllEnvs();
  });
  it("handles failures without emitting private error details",async ()=>{
    const log=vi.spyOn(console,"error").mockImplementation(()=>{});
    const tasks=new BackgroundTasks();tasks.run(Promise.reject(new Error("private fixture payload")));
    await tasks.close();expect(JSON.stringify(log.mock.calls)).not.toContain("private fixture payload");
    expect(log).toHaveBeenCalled();log.mockRestore();
  });
});
