import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BatchSpanProcessor, InMemorySpanExporter, TracerProvider } from "@opentelemetry/sdk-trace";
import { createAssistantTelemetry } from "./telemetry.ts";

let exporter: InMemorySpanExporter;
let provider: TracerProvider;
let telemetry: ReturnType<typeof createAssistantTelemetry>;

beforeEach(() => {
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter, scheduledDelayMillis: 60_000 })] });
  telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
});
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); await provider.shutdown(); });

it("flushes actual buffered observations and continues recording subsequent requests", async () => {
  const shutdown = vi.spyOn(provider, "shutdown");
  await telemetry.observe("assistant.request", { synthetic: true }, () => "first");
  expect(exporter.getFinishedSpans()).toEqual([]);
  await telemetry.flush();
  expect(exporter.getFinishedSpans()).toHaveLength(1);
  await telemetry.observe("assistant.request", { synthetic: true }, () => "second");
  await telemetry.flush();
  expect(exporter.getFinishedSpans()).toHaveLength(2);
  expect(shutdown).not.toHaveBeenCalled();
});

it("does not invoke provider lifecycle methods when disabled", async () => {
  const flush = vi.spyOn(provider, "forceFlush");
  const shutdown = vi.spyOn(provider, "shutdown");
  const disabled = createAssistantTelemetry(provider, {});
  await disabled.flush(); await disabled.shutdown();
  expect(flush).not.toHaveBeenCalled(); expect(shutdown).not.toHaveBeenCalled();
});

it("shares one in-flight flush across concurrent callers without starting new work on timeout", async () => {
  vi.useFakeTimers();
  let reject!: (error: Error) => void;
  const flush = vi.spyOn(provider, "forceFlush").mockImplementation(() => new Promise<void>((_, fail) => { reject = fail; }));
  const first = telemetry.flush();
  const second = telemetry.flush();
  await vi.advanceTimersByTimeAsync(2_000);
  await Promise.all([first, second]);
  expect(flush).toHaveBeenCalledExactlyOnceWith({ timeoutMillis: 2_000 });
  const third = telemetry.flush();
  await vi.advanceTimersByTimeAsync(2_000);
  await third;
  expect(flush).toHaveBeenCalledTimes(1);
  reject(new Error("SYNTHETIC_PRIVATE_LATE_EXPORT_FAILURE"));
  await vi.advanceTimersByTimeAsync(0);
  flush.mockResolvedValue(undefined);
  await telemetry.flush();
  expect(flush).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["throw", "reject"])("swallows a provider lifecycle %s without logging private details", async (failure) => {
  const error = new Error("SYNTHETIC_PRIVATE_LIFECYCLE_FAILURE");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const fail = () => { if (failure === "throw") throw error; return Promise.reject(error); };
  vi.spyOn(provider, "forceFlush").mockImplementation(fail);
  vi.spyOn(provider, "shutdown").mockImplementation(fail);
  await expect(telemetry.flush()).resolves.toBeUndefined();
  await expect(telemetry.shutdown()).resolves.toBeUndefined();
  expect(log).not.toHaveBeenCalled();
});

it("drains buffered observations on owner shutdown once and stops recording", async () => {
  const exported = vi.spyOn(exporter, "export");
  const shutdown = vi.spyOn(provider, "shutdown");
  await telemetry.observe("assistant.request", { synthetic: true }, () => {});
  const first = telemetry.shutdown();
  expect(telemetry.shutdown()).toBe(first);
  await first;
  expect(shutdown).toHaveBeenCalledTimes(1);
  expect(exported).toHaveBeenCalledTimes(1);
  const work = vi.fn(() => "still returns reply");
  await expect(telemetry.observe("assistant.request", {}, work)).resolves.toBe("still returns reply");
  await telemetry.flush();
  expect(work).toHaveBeenCalledTimes(1);
  expect(exported).toHaveBeenCalledTimes(1);
});

it("bounds shutdown waiting even if a provider never settles", async () => {
  vi.useFakeTimers();
  const shutdown = vi.spyOn(provider, "shutdown").mockImplementation(() => new Promise(() => {}));
  const first = telemetry.shutdown();
  await vi.advanceTimersByTimeAsync(2_000);
  await first;
  await telemetry.shutdown();
  expect(shutdown).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
