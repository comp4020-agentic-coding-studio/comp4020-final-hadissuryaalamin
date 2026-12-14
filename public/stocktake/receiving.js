// S9 receive delivery (task T26). The Storekeeper enters what arrived, sees a
// Short preview, confirms short items before saving, and gets a saved summary
// with a return-to-count recheck message. Record values are escaped.

(function () {
  const C = window.StocktakeComponents;
  const api = window.StocktakeApi;

  function usesReceivingView(detail, role) {
    return Boolean(detail && role === "storekeeper" && detail.status === "incoming");
  }

  function formatDate(iso) {
    if (!iso) return "";
    if (window.StocktakeRequestView && window.StocktakeRequestView.formatDate) {
      return window.StocktakeRequestView.formatDate(iso);
    }
    return new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Sydney",
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(new Date(iso));
  }

  function noticeHtml(notice) {
    if (!notice) return "";
    const kind = notice.kind === "success" ? "ok" : notice.kind === "error" ? "error" : "";
    return '<p class="status ' + kind + '" role="status">' + C.escape(notice.text) + "</p>";
  }

  function errorHtml(errors, field) {
    return errors[field] ? C.fieldError("st-error-" + field, errors[field]) : "";
  }

  function receivedValue(state, line) {
    const value = state.received[line.id];
    return value === undefined || value === null ? "" : String(value);
  }

  function shortFor(line, value) {
    const raw = String(value === undefined || value === null ? "" : value).trim();
    if (raw === "") return 0;
    const received = Number(raw);
    if (!Number.isFinite(received)) return 0;
    return Math.max(0, Number(line.expected) - received);
  }

  function shortLines(detail, state) {
    return (detail.lines || [])
      .filter((line) => !line.finished)
      .map((line) => {
        const value = receivedValue(state, line);
        return { line, value, short: shortFor(line, value) };
      })
      // An explicit zero is a deliberate "nothing arrived", so it saves without
      // the Short confirmation that a partial delivery asks for.
      .filter((entry) => entry.value.trim() !== "" && Number(entry.value) > 0 && entry.short > 0);
  }

  function fullLines(detail, state) {
    return (detail.lines || [])
      .filter((line) => !line.finished)
      .map((line) => {
        const value = receivedValue(state, line);
        return { line, value, short: shortFor(line, value) };
      })
      .filter((entry) => entry.value.trim() !== "" && entry.short === 0)
      .map((entry) => entry.line.name);
  }

  function hasAnyValue(state) {
    return Object.keys(state.received).some((key) => String(state.received[key]).trim() !== "");
  }

  function setBreadcrumb(win, text) {
    if (win && win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
      win.StayCrew.setBreadcrumb(text);
    }
  }

  function lineHtml(line, state) {
    // FR-43: every order screen shows the item photo or its placeholder.
    const identity = C.itemIdentity(line);
    if (line.finished) {
      return (
        '<article class="st-receive-line st-finished" data-line-id="' + C.escape(line.id) + '">' +
        '<div class="st-receive-item">' + identity +
        '<small class="st-receive-expected">Expected ' + C.escape(line.expected) + "</small></div>" +
        '<span class="pill st-status st-received">Finished</span>' +
        "</article>"
      );
    }
    const value = receivedValue(state, line);
    const short = shortFor(line, value);
    return (
      '<article class="st-receive-line' + (short > 0 ? " st-card-short" : "") + '" data-line-id="' + C.escape(line.id) + '">' +
      '<div class="st-receive-item">' + identity +
      '<div class="st-receive-meta">' +
      '<small class="st-receive-expected">Expected ' + C.escape(line.expected) + "</small>" +
      '<span class="pill st-badge st-short" data-short-for="' + C.escape(line.id) + '"' + (short > 0 ? "" : " hidden") + ">" +
      (short > 0 ? "Short " + C.escape(short) : "") +
      "</span>" +
      "</div>" +
      errorHtml(state.errors, line.id) +
      "</div>" +
      '<div class="st-receive-qty">' +
      '<label for="st-received-' + C.escape(line.id) + '">Received</label>' +
      '<div class="st-receive-input-row">' +
      '<input id="st-received-' + C.escape(line.id) + '" type="number" inputmode="numeric" min="0" step="1" data-received="' +
      C.escape(line.id) + '" value="' + C.escape(value) + '" placeholder="—">' +
      "</div>" +
      "</div>" +
      "</article>"
    );
  }

  function saveButtonHtml() {
    return '<button type="button" class="primary" data-action="save-delivery">Save delivery</button>';
  }

  function backButtonHtml() {
    return (
      '<div class="st-back-row">' +
      '<button type="button" class="ghost st-back-orders" data-action="back-to-orders">' +
      '<svg class="st-back-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>' +
      "<span>Orders</span>" +
      "</button></div>"
    );
  }

  function entryHtml(detail, state) {
    const lines = detail.lines || [];
    const itemCount = lines.length + (lines.length === 1 ? " item" : " items");
    return (
      '<div class="st-receiving">' +
      backButtonHtml() +
      '<div class="st-receive-head"><h1>Receive delivery</h1>' +
      '<p class="st-count-meta">' + C.escape(detail.po_number || "No PO number") + " · " +
      C.escape(detail.supplier_name || "No supplier") + " · " + C.escape(itemCount) + "</p></div>" +
      noticeHtml(state.notice) +
      errorHtml(state.errors, "general") +
      '<div class="st-receive-lines">' + lines.map((line) => lineHtml(line, state)).join("") + "</div>" +
      '<p class="st-note st-receive-help">Enter what arrived. A short quantity shows before you save.</p>' +
      '<div class="st-receive-actions">' + saveButtonHtml() + "</div>" +
      "</div>"
    );
  }

  function confirmHtml(detail, state) {
    const short = shortLines(detail, state);
    const full = fullLines(detail, state);
    const count = short.length;
    const shortList = short
      .map(
        (entry) =>
          '<li><div class="st-short-item"><strong>' + C.escape(entry.line.name) + " (" + C.escape(entry.line.count_unit) + ")</strong>" +
          "<span>Expected " + C.escape(entry.line.expected) + ", received " + C.escape(entry.value) + "</span></div>" +
          '<strong class="st-short-count">Short ' + C.escape(entry.short) + "</strong></li>",
      )
      .join("");
    const fullNote = full.length
      ? '<p class="st-note">' + C.escape(full.join(", ")) + " arrived in full.</p>"
      : "";
    return (
      '<div class="st-receiving st-receiving-confirm">' +
      backButtonHtml() +
      '<div class="st-receive-head"><h1>Confirm delivery</h1>' +
      '<p class="st-count-meta">' + C.escape(detail.po_number || "No PO number") + " · " +
      C.escape(detail.supplier_name || "No supplier") + "</p></div>" +
      noticeHtml(state.notice) +
      C.infoBanner(count + (count === 1 ? " item arrived short." : " items arrived short.") + " Check them before saving.") +
      '<h2 class="st-receive-subhead">Short items</h2>' +
      '<ul class="st-short-list">' + shortList + "</ul>" +
      fullNote +
      '<div class="st-receive-actions">' +
      '<button type="button" class="ghost st-back-btn" data-action="back">Back</button>' +
      '<button type="button" class="primary" data-action="save-delivery">Save delivery</button>' +
      "</div>" +
      "</div>"
    );
  }

  function joinNames(names) {
    if (names.length <= 1) return names.join("");
    return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
  }

  function savedHtml(detail, state) {
    const saved = state.saved || { short: [], full: [] };
    const short = saved.short || [];
    const names = short.map((entry) => entry.name + " (" + entry.unit + ")");
    const shortText = short.length
      ? short.length + (short.length === 1 ? " item is" : " items are") + " recorded as Short: " +
        joinNames(names) + "."
      : "No items were short.";
    return (
      '<div class="st-receiving st-delivery-saved">' +
      backButtonHtml() +
      '<div class="st-saved-card"><div class="st-saved-check" aria-hidden="true">✓</div><h1>Delivery saved</h1>' +
      "<p>" + C.escape(detail.po_number || "No PO number") + " from " +
      C.escape(detail.supplier_name || "No supplier") + " is updated. " + C.escape(shortText) + "</p></div>" +
      C.infoBanner("If a count is open, check these items again before submitting it.") +
      '<div class="st-saved-actions"><button type="button" class="primary" data-action="back-to-count">Back to count</button></div>' +
      "</div>"
    );
  }

  function detailHtml(detail, options = {}) {
    const state = {
      received: options.received || {},
      confirm: Boolean(options.confirm),
      confirmed: Boolean(options.confirmed),
      errors: options.errors || {},
      notice: options.notice || null,
      saved: options.saved || null,
    };
    if (state.saved) return savedHtml(detail, state);
    if (state.confirm) return confirmHtml(detail, state);
    return entryHtml(detail, state);
  }

  function create(options = {}) {
    const doc = options.document || document;
    const win = options.window || window;
    const root = options.root;
    const role = options.role || "storekeeper";
    const state = {
      detail: null,
      received: {},
      confirm: false,
      confirmed: false,
      errors: {},
      notice: null,
      saved: null,
    };

    function paint() {
      const crumb = state.saved ? "Delivery saved" : state.confirm ? "Confirm delivery" : "Receive delivery";
      setBreadcrumb(win, crumb);
      root.innerHTML = detailHtml(state.detail, { role, ...state });
    }

    function render(detail) {
      if (detail !== undefined) {
        state.detail = detail;
        state.received = {};
        state.confirm = false;
        state.confirmed = false;
        state.errors = {};
        state.notice = null;
        state.saved = null;
      }
      paint();
    }

    function lineById(lineId) {
      return (state.detail.lines || []).find((line) => line.id === Number(lineId));
    }

    function setReceived(lineId, value) {
      const id = Number(lineId);
      state.received[id] = String(value === null || value === undefined ? "" : value);
      state.confirmed = false;
      const line = lineById(id);
      const pill = root.querySelector('[data-short-for="' + id + '"]');
      const card = root.querySelector('.st-receive-line[data-line-id="' + id + '"]');
      if (line) {
        const short = shortFor(line, state.received[id]);
        if (pill) {
          pill.textContent = short > 0 ? "Short " + short : "";
          pill.hidden = short <= 0;
        }
        if (card) card.classList.toggle("st-card-short", short > 0);
      }
    }

    function collect() {
      const entries = [];
      for (const line of state.detail.lines || []) {
        if (line.finished) continue;
        const raw = String(state.received[line.id] === undefined ? "" : state.received[line.id]).trim();
        if (raw === "") continue;
        const received = Number(raw);
        if (!Number.isInteger(received) || received < 0) {
          return { error: { lineId: line.id, message: "Enter a whole number of 0 or more." } };
        }
        entries.push({ line_id: line.id, received });
      }
      return { entries };
    }

    async function reload() {
      state.detail = await api.request("/api/stocktake/requests/" + encodeURIComponent(state.detail.id));
    }

    async function handleError(error) {
      const code = error && error.code;
      const details = (error && error.details) || {};
      state.confirm = false;
      if (code === "line_finished") {
        state.notice = { kind: "info", text: "That line is already finished. The request was reloaded." };
        try {
          await reload();
        } catch {
          // Keep the current detail when the reload also fails.
        }
        paint();
        return;
      }
      if (code === "not_incoming") {
        state.notice = { kind: "info", text: "This request is not waiting for delivery." };
        try {
          await reload();
        } catch {
          // Keep the current detail when the reload also fails.
        }
        paint();
        return;
      }
      if (code === "invalid_input") {
        const errors = {};
        for (const field of details.fields || []) errors[field.field] = field.message;
        state.errors = errors;
        state.notice = { kind: "error", text: api.messageFor(error) };
        paint();
        return;
      }
      state.notice = { kind: "error", text: code ? api.messageFor(error) : "Not saved. Try again." };
      paint();
    }

    function summaryFrom(detail) {
      const short = [];
      const full = [];
      for (const line of detail.lines || []) {
        if (line.received === null || line.received === undefined) continue;
        if (line.short > 0) {
          short.push({ name: line.name, unit: line.count_unit, expected: line.expected, received: line.received, short: line.short });
        } else {
          full.push(line.name);
        }
      }
      return { short, full };
    }

    async function save() {
      const collected = collect();
      if (collected.error) {
        state.errors = { [collected.error.lineId]: collected.error.message };
        paint();
        return;
      }
      if (collected.entries.length === 0) {
        state.errors = { general: "Enter at least one received quantity." };
        paint();
        return;
      }
      if (state.confirm) {
        state.confirmed = true;
        state.confirm = false;
      }
      const short = shortLines(state.detail, state);
      if (short.length > 0 && !state.confirmed) {
        state.confirm = true;
        state.errors = {};
        paint();
        return;
      }
      try {
        state.detail = await api.request("/api/stocktake/requests/" + encodeURIComponent(state.detail.id) + "/receive", {
          method: "POST",
          body: { lines: collected.entries },
        });
        state.saved = summaryFrom(state.detail);
        state.confirm = false;
        state.confirmed = false;
        state.errors = {};
        state.notice = null;
        paint();
        if (options.onChanged) options.onChanged(state.detail);
      } catch (error) {
        await handleError(error);
      }
    }

    function back() {
      state.confirm = false;
      state.confirmed = false;
      state.errors = {};
      paint();
    }

    function backToCount() {
      if (options.onBackToCount) options.onBackToCount();
      else if (win.location && win.location.assign) win.location.assign("/stocktake-count.html");
    }

    function handleClick(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const button = target.closest("[data-action]");
      if (!button) return;
      const action = button.getAttribute("data-action");
      if (action === "save-delivery") save();
      else if (action === "back") back();
      else if (action === "back-to-count") backToCount();
      else if (action === "back-to-orders") {
        if (!button.closest(".st-receiving")) return;
        if (options.onBack) options.onBack();
      }
    }

    function handleInput(event) {
      const target = event.target;
      if (!target || !target.hasAttribute || !target.hasAttribute("data-received")) return;
      setReceived(target.getAttribute("data-received"), target.value);
    }

    root.addEventListener("click", handleClick);
    root.addEventListener("input", handleInput);

    return {
      state,
      render,
      paint,
      setReceived,
      save,
      back,
      backToCount,
      handleClick,
      handleInput,
      destroy() {
        root.removeEventListener("click", handleClick);
        root.removeEventListener("input", handleInput);
      },
    };
  }

  function mount(options = {}) {
    return create(options);
  }

  window.StocktakeReceiving = {
    usesReceivingView,
    detailHtml,
    lineHtml,
    shortFor,
    create,
    mount,
  };
})();
