// S6 orders list (task T24). Role-specific default filter, search, request
// navigation and a visible-page refresh that never overwrites an active input.

(function () {
  const C = window.StocktakeComponents;
  const api = window.StocktakeApi;

  const TABS = [
    { value: "pending", label: "Pending" },
    { value: "incoming", label: "Incoming" },
    { value: "history", label: "History" },
    { value: "all", label: "All" },
  ];

  const ROLE_LABELS = {
    admin: "Admin",
    storekeeper: "Storekeeper",
    purchasing: "Purchasing",
  };

  function defaultStatusFor(role) {
    return role === "purchasing" ? "pending" : "all";
  }

  function formatToday() {
    const parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Sydney",
      weekday: "long",
      day: "numeric",
      month: "long",
    }).formatToParts(new Date());
    const part = (type) => (parts.find((entry) => entry.type === type) || {}).value || "";
    return part("weekday") + " " + part("day") + " " + part("month");
  }

  function formatDate(iso) {
    if (!iso) return "";
    const parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Sydney",
      weekday: "short",
      day: "numeric",
      month: "short",
    }).formatToParts(new Date(iso));
    const part = (type) => (parts.find((entry) => entry.type === type) || {}).value || "";
    return part("weekday") + " " + part("day") + " " + part("month");
  }

  function setBreadcrumb(win, text) {
    if (win && win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
      win.StayCrew.setBreadcrumb(text);
    }
  }

  function requestCardHtml(request) {
    const supplier = request.supplier_name || "No supplier";
    const po = request.po_number || "No PO number";
    const itemCount = request.line_count + (Number(request.line_count) === 1 ? " item" : " items");
    const partly = request.partly_received
      ? '<span class="pill st-status st-incoming">Partly received</span>'
      : "";
    // Pending requests read as "Pending approval" in the list.
    const badge =
      request.status === "pending"
        ? '<span class="pill st-status st-pending">Pending approval</span>'
        : C.statusBadge(request.status);
    const reject =
      request.status === "rejected" && request.reject_reason
        ? '<span class="st-request-reject">Reason: ' + C.escape(request.reject_reason) + "</span>"
        : "";
    return (
      '<button type="button" class="st-request-card" data-action="open-request" data-request-id="' +
      C.escape(request.id) + '">' +
      '<span class="st-request-main">' +
      '<span class="st-request-title">' +
      '<span class="st-request-po">' + C.escape(po) + "</span>" +
      '<span class="st-request-sep" aria-hidden="true"> · </span>' +
      '<strong class="st-request-supplier">' + C.escape(supplier) + "</strong>" +
      "</span>" +
      '<span class="st-request-sub">' + C.escape(po) + " · " + C.escape(itemCount) + "</span>" +
      reject +
      "</span>" +
      '<span class="st-request-items">' + C.escape(itemCount) + "</span>" +
      '<span class="st-request-created">' + C.escape(formatDate(request.created_at)) + "</span>" +
      '<span class="st-request-meta">' + badge + partly + "</span>" +
      "</button>"
    );
  }

  function listHtml(response, options = {}) {
    const status = options.status || "all";
    const counts = (response && response.counts) || { pending: 0, incoming: 0 };
    const requests = (response && response.requests) || [];
    const tabs = C.tabs(
      TABS.map((tab) => ({
        value: tab.value,
        label:
          tab.value === "pending"
            ? "Pending " + counts.pending
            : tab.value === "incoming"
              ? "Incoming " + counts.incoming
              : tab.label,
      })),
      status,
    );
    const error = options.error
      ? '<p class="status error" role="status">' + C.escape(options.error) + "</p>"
      : "";
    const note =
      status === "pending"
        ? '<p class="st-note">A request replaced by a newer count is hidden from this list.</p>'
        : "";
    const body = requests.length
      ? '<div class="st-request-table-card">' +
        '<div class="st-request-columns" aria-hidden="true"><span>PO and supplier</span><span>Items</span><span>Created</span><span>Status</span></div>' +
        '<div class="st-request-list">' + requests.map(requestCardHtml).join("") + "</div>" +
        "</div>"
      : C.empty("No requests", "Nothing matches this filter.");
    const roleLabel = ROLE_LABELS[options.role] || "";
    const subtitle = [roleLabel, formatToday()].filter(Boolean).join(" · ");
    return (
      '<div class="st-orders">' +
      '<div class="st-orders-head"><div><h1>Orders</h1>' +
      '<p class="st-count-meta">' + C.escape(subtitle) + "</p></div></div>" +
      '<div class="st-toolbar"><label class="st-search">' +
      '<span class="st-search-icon" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" focusable="false"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
      "</span>" +
      '<input id="st-order-search" type="search" placeholder="Search PO number" value="' +
      C.escape(options.query || "") + '"></label></div>' +
      tabs +
      error +
      body +
      note +
      "</div>"
    );
  }

  function urlFor(status, query) {
    const params = [];
    if (status && status !== "all") params.push("status=" + encodeURIComponent(status));
    if (query) params.push("q=" + encodeURIComponent(query));
    return "/api/stocktake/requests" + (params.length ? "?" + params.join("&") : "");
  }

  function mount(options = {}) {
    const doc = options.document || document;
    const win = options.window || window;
    const root = options.root || doc.getElementById("stocktake-orders");
    const role = options.role || "storekeeper";
    const state = {
      status: defaultStatusFor(role),
      query: "",
      role,
      list: null,
      detail: null,
      dirty: false,
      error: null,
      loading: false,
    };
    let searchTimer = null;
    const purchasing =
      window.StocktakePurchasing && window.StocktakePurchasing.mount
        ? window.StocktakePurchasing.mount({
            root,
            document: doc,
            window: win,
            role,
            onOpenRequest: (id) => openRequest(id),
            onBack: () => back(),
            onChanged: (detail) => {
              state.detail = detail;
              state.dirty = true;
            },
          })
        : null;
    const receiving =
      window.StocktakeReceiving && window.StocktakeReceiving.mount
        ? window.StocktakeReceiving.mount({
            root,
            document: doc,
            window: win,
            role,
            onBack: () => back(),
            onChanged: (detail) => {
              state.detail = detail;
              state.dirty = true;
            },
          })
        : null;

    function render() {
      if (state.detail) {
        if (purchasing && window.StocktakePurchasing.usesPurchasingView(state.detail, state.role)) {
          purchasing.render(state.detail);
        } else if (receiving && window.StocktakeReceiving.usesReceivingView(state.detail, state.role)) {
          receiving.render(state.detail);
        } else {
          setBreadcrumb(win, "Orders / " + (state.detail.po_number || state.detail.supplier_name || "No supplier"));
          root.innerHTML = window.StocktakeRequestView.detailHtml(state.detail, { role: state.role });
        }
        return;
      }
      setBreadcrumb(win, "Orders");
      root.innerHTML = listHtml(state.list, {
        status: state.status,
        query: state.query,
        role: state.role,
        error: state.error,
      });
    }

    async function load() {
      state.loading = true;
      try {
        state.list = await api.request(urlFor(state.status, state.query));
        state.error = null;
      } catch (error) {
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        render();
      }
    }

    async function search(query) {
      state.query = String(query === null || query === undefined ? "" : query).trim();
      await load();
    }

    async function openRequest(id) {
      try {
        state.detail = await api.request("/api/stocktake/requests/" + encodeURIComponent(id));
        state.dirty = false;
        state.error = null;
      } catch (error) {
        state.error = api.messageFor(error);
      }
      render();
    }

    function back() {
      if (!state.detail) return;
      const needsRefresh = state.dirty;
      state.detail = null;
      state.dirty = false;
      if (needsRefresh) {
        load();
      } else {
        render();
      }
    }

    function setStatus(status) {
      if (status === state.status) return;
      state.status = status;
      state.query = "";
      load();
    }

    function isEditing() {
      const active = doc.activeElement;
      return Boolean(active && root.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
    }

    async function refresh() {
      if (state.detail || isEditing()) return;
      await load();
    }

    root.addEventListener("click", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const backBtn = target.closest('[data-action="back-to-orders"]');
      if (backBtn) {
        back();
        return;
      }
      const card = target.closest('[data-action="open-request"]');
      if (card) {
        openRequest(card.getAttribute("data-request-id"));
        return;
      }
      const tab = target.closest(".st-tabs button[data-value]");
      if (tab) setStatus(tab.getAttribute("data-value"));
    });

    root.addEventListener("input", (event) => {
      if (!event.target || event.target.id !== "st-order-search") return;
      state.query = event.target.value;
      if (searchTimer !== null) win.clearTimeout(searchTimer);
      searchTimer = win.setTimeout(() => {
        searchTimer = null;
        load();
      }, 250);
    });

    const poller = api.refresh(refresh, { document: doc, window: win });

    return {
      state,
      load,
      search,
      openRequest,
      back,
      refresh,
      setStatus,
      render,
      destroy() {
        poller.destroy();
        if (purchasing && purchasing.destroy) purchasing.destroy();
        if (receiving && receiving.destroy) receiving.destroy();
        if (searchTimer !== null) win.clearTimeout(searchTimer);
      },
    };
  }

  window.StocktakeOrders = { defaultStatusFor, listHtml, requestCardHtml, mount, urlFor };
})();
