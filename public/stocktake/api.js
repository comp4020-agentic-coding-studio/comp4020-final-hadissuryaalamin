// Same-origin Stocktake transport (task T21). Every page uses this so error
// codes, cancellation and the 30-second refresh behave the same everywhere.

(function () {
  class StocktakeApiError extends Error {
    constructor(status, body) {
      super((body && body.error) || "Request failed");
      this.name = "StocktakeApiError";
      this.status = status;
      this.code = (body && body.code) || "request_failed";
      // The server spreads typed details at the top level (contracts section 8);
      // a nested `details` object is also accepted.
      const rest = body ? { ...body } : {};
      delete rest.error;
      delete rest.code;
      delete rest.details;
      this.details = { ...rest, ...((body && body.details) || {}) };
    }
  }

  const MESSAGES = {
    invalid_input: "Check the highlighted fields.",
    not_found: "That record no longer exists.",
    request_replaced: "A newer count replaced this request.",
    already_decided: "Someone already decided this request.",
    not_incoming: "This request is not waiting for delivery.",
    line_finished: "That line is already finished.",
    line_changed: "Someone changed this line. Reload it.",
    count_submitted: "This count was already submitted.",
    count_discarded: "This count was discarded.",
    cannot_discard: "This count cannot be discarded.",
    image_unavailable: "That photo is no longer available.",
    name_taken: "That name is already used.",
    image_too_large: "The photo is larger than 4 MB.",
    image_type: "Choose a complete JPEG photo.",
    count_empty: "Add at least one item first.",
    count_incomplete: "Some items or photos are missing.",
    supplier_required: "Choose a supplier first.",
    no_lines_left: "Every line was dropped.",
    stocktake_unavailable: "Stocktake is unavailable right now.",
    image_storage_unavailable: "Photo storage is unavailable right now.",
  };

  function messageFor(error) {
    return MESSAGES[error && error.code] || "Something went wrong. Try again.";
  }

  async function request(path, options = {}) {
    const headers = { accept: "application/json", ...(options.headers || {}) };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(path, {
      method: options.method || "GET",
      credentials: "same-origin",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) throw new StocktakeApiError(response.status, body);
    return body;
  }

  // Keeps the control visibly busy and always restores it, so a failed action
  // never leaves a dead button behind.
  async function pending(button, action) {
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    }
    try {
      return await action();
    } finally {
      if (button) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
      }
    }
  }

  // Refreshes while the page is visible and again when it regains focus
  // (design section 12). Hidden pages stop polling.
  function refresh(action, options = {}) {
    const doc = options.document || document;
    const win = options.window || window;
    const interval = options.interval || 30000;
    let timer = null;
    const visible = () => doc.visibilityState !== "hidden";
    const tick = () => {
      if (visible()) action();
    };
    const stop = () => {
      if (timer !== null) {
        win.clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      stop();
      timer = win.setInterval(tick, interval);
    };
    const onVisibility = () => {
      if (visible()) {
        tick();
        start();
      } else {
        stop();
      }
    };
    const onFocus = () => tick();
    doc.addEventListener("visibilitychange", onVisibility);
    win.addEventListener("focus", onFocus);
    start();
    return {
      start,
      stop,
      tick,
      destroy() {
        stop();
        doc.removeEventListener("visibilitychange", onVisibility);
        win.removeEventListener("focus", onFocus);
      },
    };
  }

  window.StocktakeApi = { request, pending, refresh, messageFor, StocktakeApiError };
})();
