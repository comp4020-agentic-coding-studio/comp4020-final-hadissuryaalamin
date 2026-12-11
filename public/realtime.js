// Authenticated polling refreshes pages across independent app instances.
// Hidden pages pause; returning to the page immediately reconciles its data.
(function () {
  const handlers = new Map();
  const statusHandlers = new Set();
  let connected = false;
  let previous;
  let polling = false;
  let timer;

  function dispatch(type) {
    for (const handler of handlers.get(type) || []) {
      try { handler(); } catch (err) { console.error("realtime handler error for", type, err); }
    }
  }
  function setConnected(next) {
    if (connected === next) return;
    connected = next;
    for (const handler of statusHandlers) handler(connected);
  }
  async function poll() {
    clearTimeout(timer);
    if (document.hidden || polling) return;
    polling = true;
    try {
      const responses = await Promise.all(["/api/properties", "/api/leaderboard"].map((url) =>
        fetch(url, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) })));
      if (responses.some((response) => !response.ok)) throw new Error("refresh unavailable");
      const current = JSON.stringify(await Promise.all(responses.map((response) => response.json())));
      const recovered = !connected;
      setConnected(true);
      if (recovered || current !== previous) {
        previous = current;
        dispatch("refresh");
      }
    } catch {
      setConnected(false);
    } finally {
      polling = false;
      if (!document.hidden) timer = setTimeout(poll, 10000);
    }
  }
  window.onRealtimeStatus = function (handler) {
    statusHandlers.add(handler);
    handler(connected);
  };
  window.onRealtime = function (type, handler) {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(handler);
  };
  document.addEventListener("visibilitychange", () => {
    clearTimeout(timer);
    if (!document.hidden) { previous = undefined; void poll(); }
  });
  window.addEventListener("online", () => { previous = undefined; void poll(); });
  void poll();
})();
