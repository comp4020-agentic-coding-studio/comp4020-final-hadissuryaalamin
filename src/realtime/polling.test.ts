import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source=readFileSync("public/realtime.js","utf8");
const settle=() => new Promise<void>((resolve) => setImmediate(resolve));
function harness() {
  const listeners=new Map<string,() => void>();
  const document={ hidden:false,addEventListener:(type:string,fn:() => void) => listeners.set(type,fn) };
  const window={ addEventListener:(type:string,fn:() => void) => listeners.set(type,fn) } as unknown as Window;
  let next=() => {};
  let state:unknown={ properties:[] };
  const fetch=vi.fn(async () => ({ ok:true,json:async () => state }));
  runInNewContext(source,{ document,window,fetch,AbortSignal,console,
    setTimeout:(fn:() => void) => { next=fn;return 1; },clearTimeout:() => {} });
  const api=window as unknown as { onRealtime:(type:string,fn:() => void) => void; onRealtimeStatus:(fn:(value:boolean) => void) => void };
  return { api,document,listeners,fetch,change:(value:unknown) => { state=value; },tick:() => next() };
}
describe("browser refresh across instances",() => {
  it("uses authenticated no-cache reads and refreshes once per changed snapshot",async () => {
    const h=harness();const refresh=vi.fn();h.api.onRealtime("refresh",refresh);
    await settle();expect(refresh).toHaveBeenCalledTimes(1);
    expect(h.fetch.mock.calls).toHaveLength(2);
    h.tick();await settle();expect(refresh).toHaveBeenCalledTimes(1);
    h.change({ owner:"another-instance" });h.tick();await settle();expect(refresh).toHaveBeenCalledTimes(2);
    const calls=h.fetch.mock.calls as unknown as [string,RequestInit][];
    expect(calls.every(([,init]) => init.credentials==="same-origin" && init.cache==="no-store")).toBe(true);
  });
  it("pauses while hidden and reconciles immediately on return",async () => {
    const h=harness();await settle();h.fetch.mockClear();
    h.document.hidden=true;h.tick();await settle();expect(h.fetch).not.toHaveBeenCalled();
    h.document.hidden=false;h.listeners.get("visibilitychange")!();await settle();expect(h.fetch).toHaveBeenCalledTimes(2);
  });
  it("marks failures disconnected and refreshes after recovery even if data is unchanged",async () => {
    const h=harness();const status=vi.fn();const refresh=vi.fn();h.api.onRealtimeStatus(status);h.api.onRealtime("refresh",refresh);
    await settle();h.fetch.mockRejectedValueOnce(new Error("offline"));h.tick();await settle();
    expect(status).toHaveBeenLastCalledWith(false);
    h.tick();await settle();expect(status).toHaveBeenLastCalledWith(true);expect(refresh).toHaveBeenCalledTimes(2);
  });
});
