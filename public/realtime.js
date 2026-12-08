// Authenticated polling refreshes pages across independent app instances.
// Hidden pages pause; returning to the page immediately reconciles its data.
(function () {
  const handlers = new Map();
  const statusHandlers = new Set();
  let connected = false;
  let previous;
  let lastStockSession;
  let polling = false;
  let timer;

  function dispatch(type, data) {
    for (const handler of handlers.get(type) || []) {
      try { handler(data); } catch (err) { console.error("realtime handler error for", type, err); }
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
      const stockType = document.body?.dataset.stocktakeType;
      const stock = document.body?.dataset.page === "stock" && (stockType === "stock" || stockType === "capital_linen");
      const orders = document.body?.dataset.page === "orders";
      const startedAt = Date.now();
      const urls = stock ? [`/api/stock/items?type=${stockType}`, `/api/stock/sessions/current?type=${stockType}`]
        : orders ? ["/api/orders", "/api/soiled-linen"] : ["/api/properties", "/api/leaderboard"];
      const responses = await Promise.all(urls.map((url) =>
        fetch(url, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) })));
      if (responses.some((response) => !response.ok)) throw new Error("refresh unavailable");
      const data = await Promise.all(responses.map((response) => response.json()));
      const recovered = !connected;
      if (stock) {
        const [{ items }, current] = data;
        const { session } = current;
        const latest = session ? current : await fetch(`/api/stock/shortfall?type=${stockType}`, {
          credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000),
        }).then((response) => {
          if (!response.ok) throw new Error("refresh unavailable");
          return response.json();
        });
        const finished = lastStockSession?.type === stockType && lastStockSession.id != null && session === null;
        lastStockSession = { type: stockType, id: session?.id };
        setConnected(true);
        dispatch(finished ? "stock-order" : "stock-count", {
          type: stockType, items, session, shortfall: latest.shortfall, shortfallSession: latest.session_id ?? null, schedule: current.schedule, startedAt,
        });
        return;
      }
      setConnected(true);
      if (orders) {
        const [orderData, { reports }] = data;
        dispatch("stock-order", { orders: orderData.orders, reports, startedAt });
        return;
      }
      const current = JSON.stringify(data);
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
