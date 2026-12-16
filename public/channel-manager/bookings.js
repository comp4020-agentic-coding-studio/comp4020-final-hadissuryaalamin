// CM1 Bookings workspace (task T09b). Lists OTA reservations from Channex,
// filters them, syncs the revision feed and opens the CM2 detail drawer.
// Every value from a record goes through ChannelManagerComponents.escape.

(function () {
  const C = window.ChannelManagerComponents;
  const api = window.ChannelManagerApi;

  const WINDOWS = [
    { value: "upcoming", label: "Upcoming" },
    { value: "current", label: "Current stays" },
    { value: "checkouts", label: "Check-outs" },
    { value: "all", label: "All" },
  ];

  const STATUSES = [
    { value: "", label: "All statuses" },
    { value: "confirmed", label: "Confirmed" },
    { value: "modified", label: "Modified" },
    { value: "cancelled", label: "Cancelled" },
  ];

  const EMPTY_SUMMARY = {
    connected_properties: 0,
    total_properties: 0,
    arrivals_next_14_days: 0,
    conflicts: 0,
  };

  const EMPTY_SYNC = { last_synced_at: null, any_sync_error: false };

  const EMPTY_FILTERS = {
    propertyId: "",
    status: "",
    window: "upcoming",
    from: "",
    to: "",
    q: "",
    conflictOnly: false,
  };

  function statusFor(booking) {
    if (booking.has_conflict) return "conflict";
    if (booking.status === "cancelled") return "cancelled";
    if (booking.last_revision_type === "modified") return "modified";
    return "confirmed";
  }

  function guestCount(booking) {
    return (Number(booking.adults) || 0) + (Number(booking.children) || 0);
  }

  function guestLabel(booking) {
    const count = guestCount(booking);
    return count + " guest" + (count === 1 ? "" : "s");
  }

  function occupancyLabel(booking) {
    return (Number(booking.adults) || 0) + " adults, " + (Number(booking.children) || 0) + " children";
  }

  function stayLabel(booking) {
    return C.dateLabel(booking.check_in_date) + " to " + C.dateLabel(booking.check_out_date);
  }

  function nightsBetween(start, end) {
    const from = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(start || ""));
    const to = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(end || ""));
    if (!from || !to) return 0;
    const fromMs = Date.UTC(Number(from[1]), Number(from[2]) - 1, Number(from[3]));
    const toMs = Date.UTC(Number(to[1]), Number(to[2]) - 1, Number(to[3]));
    return Math.max(0, Math.round((toMs - fromMs) / 86400000));
  }

  function bookingNights(booking) {
    const value = Number(booking.nights);
    if (Number.isFinite(value) && value > 0) return value;
    return nightsBetween(booking.check_in_date, booking.check_out_date);
  }

  function buildQuery(filters) {
    const query = {};
    if (filters.propertyId) query.propertyId = String(filters.propertyId);
    if (filters.status) query.status = filters.status;
    if (filters.window) query.window = filters.window;
    if (filters.from) query.from = filters.from;
    if (filters.to) query.to = filters.to;
    if (filters.q) query.q = filters.q;
    if (filters.conflictOnly) query.conflictOnly = "true";
    return query;
  }

  function lastSyncedLabel(sync, now) {
    const value = sync && sync.last_synced_at;
    if (!value) return "Not synced yet";
    const time = Date.parse(value);
    if (Number.isNaN(time)) return "Not synced yet";
    const minutes = Math.max(0, Math.floor((now() - time) / 60000));
    if (minutes < 1) return "Last synced just now";
    if (minutes < 60) return "Last synced " + minutes + " min ago";
    if (minutes < 1440) return "Last synced " + Math.floor(minutes / 60) + " h ago";
    const days = Math.floor(minutes / 1440);
    return "Last synced " + days + (days === 1 ? " day ago" : " days ago");
  }

  function timestampLabel(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return C.escape(value);
    return C.escape(
      date.toLocaleString("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
  }

  function dateFilterLabel(filters) {
    if (filters.from && filters.to) return C.dateRange(filters.from, filters.to);
    if (filters.from) return "From " + C.dateLabel(filters.from);
    if (filters.to) return "To " + C.dateLabel(filters.to);
    return "Any dates";
  }

  function statCardsHtml(summary) {
    const connected = Number(summary.connected_properties) || 0;
    const total = Number(summary.total_properties) || 0;
    const arrivals = Number(summary.arrivals_next_14_days) || 0;
    const conflicts = Number(summary.conflicts) || 0;
    return (
      '<div class="cm-stat-grid">' +
      '<div class="cm-stat"><span class="cm-stat-label">Connected</span><span class="cm-stat-line"><span class="cm-stat-number">' +
      connected + '</span><span class="cm-stat-unit">of ' + total + ' properties</span></span></div>' +
      '<div class="cm-stat"><span class="cm-stat-label">Arrivals</span><span class="cm-stat-line"><span class="cm-stat-number">' +
      arrivals + '</span><span class="cm-stat-unit">next 14 days</span></span></div>' +
      '<div class="cm-stat' + (conflicts > 0 ? " cm-stat-danger" : "") + '"><span class="cm-stat-label">Conflicts</span><span class="cm-stat-line"><span class="cm-stat-number">' +
      conflicts + '</span><span class="cm-stat-unit">needs action</span></span></div>' +
      "</div>"
    );
  }

  function bannersHtml(state) {
    let html = "";
    if (state.sync && state.sync.any_sync_error) {
      html +=
        '<div class="cm-banner cm-banner-warning cm-sync-error" role="alert">' +
        '<span class="cm-banner-icon">' + C.icon("alert") + "</span>" +
        '<div class="cm-banner-body"><strong>Channex sync error</strong>' +
        "<p>Could not reach Channex. Bookings may be out of date.</p></div>" +
        '<button type="button" class="cm-btn primary" data-action="sync">' + C.icon("sync") +
        "<span>Retry sync</span></button></div>";
    }
    if (Number(state.summary.conflicts) > 0) {
      html +=
        '<div class="cm-banner cm-banner-error cm-conflict-banner" role="alert">' +
        '<span class="cm-banner-icon">' + C.icon("alert") + "</span>" +
        '<div class="cm-banner-body"><strong>Simultaneous OTA booking conflict</strong>' +
        "<p>Two OTA bookings overlap on the same nights. Contact one guest and cancel on the OTA.</p></div>" +
        '<button type="button" class="cm-btn primary" data-action="sync">' + C.icon("sync") +
        "<span>Sync bookings now</span></button></div>";
    }
    return html;
  }

  function syncPillHtml(state) {
    if (!state.syncing) return "";
    return (
      '<p class="cm-sync-pill" role="status">' + C.icon("sync") +
      "<span>Syncing bookings from Channex...</span></p>"
    );
  }

  function tabsHtml(state) {
    return (
      '<div class="cm-segmented cm-window-tabs" role="tablist" aria-label="Booking window">' +
      WINDOWS.map((entry) => {
        const active = state.filters.window === entry.value;
        const count = state.counts[entry.value];
        const label = entry.label + " (" + (count === null || count === undefined ? "–" : count) + ")";
        return (
          '<button type="button" role="tab" data-window="' + entry.value + '" aria-selected="' +
          (active ? "true" : "false") + '" tabindex="' + (active ? "0" : "-1") + '">' +
          C.escape(label) + "</button>"
        );
      }).join("") +
      "</div>"
    );
  }

  function filtersHtml(state) {
    const propertyOptions =
      '<option value="">All properties</option>' +
      state.properties
        .map(
          (property) =>
            '<option value="' + C.escape(property.property_id) + '"' +
            (String(state.filters.propertyId) === String(property.property_id) ? " selected" : "") + ">" +
            C.escape(property.name) + "</option>",
        )
        .join("");
    const statusOptions = STATUSES.map(
      (entry) =>
        '<option value="' + entry.value + '"' +
        (state.filters.status === entry.value ? " selected" : "") + ">" + entry.label + "</option>",
    ).join("");
    const datePanel = state.datePanelOpen
      ? '<div class="cm-date-panel" data-date-panel>' +
        '<div class="cm-field"><label for="cm-date-from">From</label><input id="cm-date-from" name="from" type="date" value="' +
        C.escape(state.filters.from) + '"></div>' +
        '<div class="cm-field"><label for="cm-date-to">To</label><input id="cm-date-to" name="to" type="date" value="' +
        C.escape(state.filters.to) + '"></div>' +
        '<div class="cm-date-actions"><button type="button" class="cm-btn primary" data-action="apply-dates">Apply</button>' +
        '<button type="button" class="cm-btn" data-action="clear-dates">Clear</button></div></div>'
      : "";
    return (
      '<div class="cm-filter-bar cm-bookings-filters">' +
      '<div class="cm-field"><label class="visually-hidden" for="cm-property-filter">Property</label>' +
      '<select id="cm-property-filter" data-filter="propertyId">' + propertyOptions + "</select></div>" +
      '<div class="cm-field"><label class="visually-hidden" for="cm-status-filter">Status</label>' +
      '<select id="cm-status-filter" data-filter="status">' + statusOptions + "</select></div>" +
      '<div class="cm-field cm-date-field"><span class="cm-field-label visually-hidden" id="cm-date-label">Date range</span>' +
      '<button type="button" class="cm-date-button" data-action="toggle-dates" aria-expanded="' +
      (state.datePanelOpen ? "true" : "false") + '" aria-labelledby="cm-date-label cm-date-value">' +
      C.icon("calendar") + '<span id="cm-date-value">' + C.escape(dateFilterLabel(state.filters)) + "</span>" +
      C.icon("chevron-down") + "</button>" + datePanel + "</div>" +
      '<button type="button" class="cm-switch" role="switch" aria-checked="' +
      (state.filters.conflictOnly ? "true" : "false") + '" data-action="toggle-conflicts">' +
      '<span class="cm-switch-track" aria-hidden="true"><span class="cm-switch-knob"></span></span>' +
      C.icon("alert") + "<span>Conflicts only</span></button>" +
      '<div class="cm-field cm-search-field"><label class="visually-hidden" for="cm-search">Search</label>' +
      '<span class="cm-search-wrap">' + C.icon("search") +
      '<input id="cm-search" type="search" data-search placeholder="Search guest or OTA code" ' +
      'aria-label="Search guest or OTA code" value="' + C.escape(state.filters.q) + '"></span></div>' +
      "</div>"
    );
  }

  function loadingHtml() {
    return (
      '<div class="cm-loading" role="status">' +
      '<span class="cm-skeleton"></span><span class="cm-skeleton"></span><span class="cm-skeleton"></span>' +
      '<p class="cm-loading-label">Loading bookings...</p></div>'
    );
  }

  function emptyHtml() {
    return (
      '<div class="cm-empty">' +
      '<span class="cm-empty-title">No bookings match these filters</span>' +
      '<p class="cm-empty-hint">Try another window, property or search.</p>' +
      '<button type="button" class="cm-btn" data-action="clear-filters">' + C.icon("close") +
      "<span>Clear filters</span></button></div>"
    );
  }

  function rowHtml(booking) {
    const status = statusFor(booking);
    const rowClass = status === "conflict" ? " cm-row-conflict" : status === "cancelled" ? " cm-row-cancelled" : "";
    const stay = stayLabel(booking);
    const openLabel = "Open booking for " + booking.guest_name + ", " + stay;
    return (
      '<tr class="cm-booking-row' + rowClass + '" data-booking-id="' +
      C.escape(booking.id) + '">' +
      '<td class="cm-cell-guest" data-label="Guest"><button type="button" class="cm-row-open" data-booking-id="' +
      C.escape(booking.id) + '" aria-label="' + C.escape(openLabel) + '">' + C.escape(booking.guest_name) +
      '</button><span class="cm-cell-sub">' + C.escape(guestLabel(booking)) + "</span></td>" +
      '<td class="cm-cell-property" data-label="Property">' + C.escape(booking.property_name) + "</td>" +
      '<td class="cm-cell-stay" data-label="Stay"><span>' + C.escape(stay) +
      '</span><span class="cm-cell-sub">' + C.escape(C.nights(bookingNights(booking))) + "</span></td>" +
      '<td class="cm-cell-channel" data-label="Channel">' + C.otaBadge(booking.ota_name) +
      '<span class="cm-res-code">' + C.escape(booking.ota_reservation_code || "No code") + "</span></td>" +
      '<td class="cm-cell-total" data-label="Total">' + C.money(booking.total_amount, booking.currency) + "</td>" +
      '<td class="cm-cell-status" data-label="Status">' + C.statusBadge(status) + "</td></tr>"
    );
  }

  function tableHtml(bookings) {
    return (
      '<div class="cm-table-wrap cm-bookings-wrap"><table class="cm-table cm-bookings-table">' +
      "<thead><tr><th scope=\"col\">Guest</th><th scope=\"col\">Property</th><th scope=\"col\">Stay</th>" +
      "<th scope=\"col\">Channel</th><th scope=\"col\">Total</th><th scope=\"col\">Status</th></tr></thead>" +
      "<tbody>" + bookings.map(rowHtml).join("") + "</tbody></table></div>"
    );
  }

  function contentHtml(state) {
    if (state.loading) return loadingHtml();
    if (state.error) return C.errorBanner(state.error, "Retry");
    if (!state.bookings || state.bookings.length === 0) return emptyHtml();
    return tableHtml(state.bookings);
  }

  function stayCardHtml(booking) {
    return (
      '<section class="cm-drawer-card"><h3 class="cm-drawer-card-title">Stay</h3>' +
      '<div class="cm-stay-tiles">' +
      '<div class="cm-stay-tile"><span>Check-in</span><strong>' + C.escape(C.dateLabel(booking.check_in_date)) + "</strong></div>" +
      '<div class="cm-stay-tile"><span>Check-out</span><strong>' + C.escape(C.dateLabel(booking.check_out_date)) + "</strong></div>" +
      "</div>" +
      '<dl class="cm-detail-rows">' +
      '<div class="cm-detail-row"><dt>' + C.icon("moon") + "Nights</dt><dd>" + C.escape(C.nights(bookingNights(booking))) + "</dd></div>" +
      '<div class="cm-detail-row"><dt>' + C.icon("users") + "Occupancy</dt><dd>" + C.escape(occupancyLabel(booking)) + "</dd></div>" +
      '<div class="cm-detail-row"><dt>' + C.icon("clock") + "Arrival hour</dt><dd>" +
      C.escape(booking.arrival_hour || "Not provided") + "</dd></div></dl></section>"
    );
  }

  function contactCardHtml(booking) {
    return (
      '<section class="cm-drawer-card"><h3 class="cm-drawer-card-title">Guest contact</h3>' +
      '<dl class="cm-detail-rows">' +
      '<div class="cm-detail-row"><dt>' + C.icon("user") + "Name</dt><dd>" + C.escape(booking.guest_name) + "</dd></div>" +
      '<div class="cm-detail-row"><dt>' + C.icon("mail") + "Email</dt><dd>" +
      C.escape(booking.guest_email || "Not provided") + "</dd></div>" +
      '<div class="cm-detail-row"><dt>' + C.icon("phone") + "Phone</dt><dd>" +
      C.escape(booking.guest_phone || "Not provided") + "</dd></div></dl>" +
      '<p class="cm-detail-note">Captured before Channex ack, shown in full for Frontdesk and Admin.</p></section>'
    );
  }

  function totalCardHtml(booking) {
    const nights = bookingNights(booking);
    const total = Number(booking.total_amount) || 0;
    const average = nights > 0 ? total / nights : total;
    const rates = Array.isArray(booking.nightly_rates) ? booking.nightly_rates : [];
    return (
      '<section class="cm-drawer-card"><h3 class="cm-drawer-card-title">Total</h3>' +
      '<p class="cm-detail-total">' + C.money(booking.total_amount, booking.currency) + "</p>" +
      '<dl class="cm-detail-rows cm-rate-rows">' +
      rates
        .map(
          (rate) =>
            '<div class="cm-detail-row"><dt>' + C.escape(C.dateLabel(rate.date)) + "</dt><dd>" +
            C.money(rate.amount, booking.currency) + "</dd></div>",
        )
        .join("") +
      '<div class="cm-detail-row cm-rate-average"><dt>Nightly average</dt><dd>' +
      C.money(average, booking.currency) + "</dd></div></dl></section>"
    );
  }

  function notesCardHtml(booking) {
    return (
      '<section class="cm-drawer-card"><h3 class="cm-drawer-card-title">Guest notes</h3>' +
      '<p class="cm-detail-text">' + C.escape(booking.notes || "No guest notes.") + "</p></section>"
    );
  }

  function syncCardHtml(booking) {
    const ack = booking.acked_at
      ? timestampLabel(booking.acked_at) + " " + C.statusBadge("acknowledged")
      : "Not acknowledged";
    return (
      '<section class="cm-drawer-card"><h3 class="cm-drawer-card-title">Channex sync</h3>' +
      '<dl class="cm-detail-rows">' +
      '<div class="cm-detail-row"><dt>Revision</dt><dd>' +
      C.escape("Rev " + (booking.latest_revision_id || "—")) + "</dd></div>" +
      '<div class="cm-detail-row"><dt>Received</dt><dd>' + timestampLabel(booking.revision_updated_at) + "</dd></div>" +
      '<div class="cm-detail-row"><dt>' + C.icon("check") + "ACK sent</dt><dd>" + ack + "</dd></div>" +
      "</dl></section>"
    );
  }

  function detailHtml(booking) {
    return (
      stayCardHtml(booking) +
      contactCardHtml(booking) +
      totalCardHtml(booking) +
      notesCardHtml(booking) +
      syncCardHtml(booking)
    );
  }

  function drawerHtml(state) {
    if (!state.drawer) return "";
    const drawer = state.drawer;
    const booking = drawer.booking;
    const title = booking ? booking.guest_name + " · " + booking.property_name : "Booking details";
    const sub = booking
      ? '<p class="cm-drawer-sub">' + C.escape(booking.ota_name) + " · " +
        C.escape(booking.ota_reservation_code || "No code") + " " + C.statusBadge(statusFor(booking)) + "</p>"
      : "";
    let body;
    if (drawer.loading) body = C.loading("Loading booking details...");
    else if (drawer.error) body = C.errorBanner(drawer.error, "Retry");
    else body = detailHtml(booking);
    return (
      '<div class="cm-scrim" data-action="close-drawer"></div>' +
      '<aside class="cm-drawer cm-booking-drawer" role="dialog" aria-modal="true" aria-labelledby="cm-booking-drawer-title">' +
      '<div class="cm-drawer-head"><div><h2 id="cm-booking-drawer-title">' + C.escape(title) + "</h2>" + sub + "</div>" +
      '<button type="button" class="cm-drawer-close" data-action="close-drawer" data-drawer-close ' +
      'aria-label="Close booking details">' + C.icon("close") + "</button></div>" +
      body + "</aside>"
    );
  }

  const REGION_KEYS = ["header", "stats", "banners", "tabs", "filters", "content", "drawer"];

  function pageRegions(state) {
    return {
      header:
        '<header class="cm-page-header cm-bookings-head"><div><h1>Bookings</h1>' +
        '<p class="cm-subtitle">Reservations from Booking.com, Trip.com and Airbnb, synced through Channex</p></div>' +
        '<span class="pill cm-sync-state"><span class="cm-sync-dot" aria-hidden="true"></span>' +
        C.escape(lastSyncedLabel(state.sync, state.now)) + "</span></header>",
      stats: statCardsHtml(state.summary),
      banners: bannersHtml(state) + syncPillHtml(state),
      tabs: tabsHtml(state),
      filters: filtersHtml(state),
      content: contentHtml(state),
      drawer: drawerHtml(state),
    };
  }

  function pageSkeletonHtml() {
    let html = '<div class="cm-bookings">';
    for (const key of REGION_KEYS) {
      html += '<div class="cm-region" data-cm-region="' + key + '"></div>';
    }
    return html + "</div>";
  }

  function pageHtml(state) {
    const regions = pageRegions(state);
    let html = '<div class="cm-bookings">';
    for (const key of REGION_KEYS) {
      html += '<div class="cm-region" data-cm-region="' + key + '">' + regions[key] + "</div>";
    }
    return html + "</div>";
  }

  function mount(options) {
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    const now = typeof opts.now === "function" ? opts.now : () => Date.now();
    let root = opts.root || doc.getElementById("cm-bookings");
    if (!root) {
      root = doc.createElement("main");
      root.id = "cm-bookings";
      doc.body.appendChild(root);
    }
    root.classList.add("cm-page");

    const state = {
      bookings: [],
      summary: { ...EMPTY_SUMMARY },
      sync: { ...EMPTY_SYNC },
      properties: [],
      filters: { ...EMPTY_FILTERS },
      counts: { upcoming: null, current: null, checkouts: null, all: null },
      loading: true,
      syncing: false,
      error: null,
      drawer: null,
      drawerReturnId: null,
      datePanelOpen: false,
      searchTimer: null,
      now,
    };

    function lockScroll() {
      if (doc.body) doc.body.style.overflow = "hidden";
    }

    function unlockScroll() {
      if (doc.body) doc.body.style.overflow = "";
    }

    function focusDrawer() {
      const drawer = root.querySelector(".cm-booking-drawer");
      if (!drawer) return;
      if (drawer.contains(doc.activeElement)) return;
      const close = drawer.querySelector("[data-drawer-close]");
      if (close) close.focus();
    }

    let filtersDirty = true;
    let lastPropertiesKey = "[]";

    function captureFocus() {
      const active = doc.activeElement;
      if (!active || !active.tagName) return null;
      let key = null;
      if (active.id) key = "#" + active.id;
      else if (typeof active.getAttribute === "function") {
        for (const attr of ["data-action", "data-window", "data-booking-id"]) {
          const value = active.getAttribute(attr);
          if (value) {
            key = "[" + attr + "='" + value + "']";
            break;
          }
        }
      }
      if (!key) return null;
      const info = { key: key, isText: false, start: null, end: null };
      if (active.matches && active.matches("input, textarea")) {
        info.isText = true;
        info.start = active.selectionStart;
        info.end = active.selectionEnd;
      }
      return info;
    }

    function restoreFocus(info) {
      if (!info) return;
      let el = null;
      if (info.key.charAt(0) === "#") el = doc.getElementById(info.key.slice(1));
      else if (info.key.charAt(0) === "[") el = doc.querySelector(info.key);
      if (!el) return;
      if (doc.activeElement !== el) el.focus();
      if (info.isText) el.setSelectionRange(info.start, info.end);
    }

    function render() {
      if (win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
        win.StayCrew.setBreadcrumb("Bookings");
      }
      if (!root.dataset.cmRegions) {
        root.innerHTML = pageSkeletonHtml();
        root.dataset.cmRegions = "1";
      }
      const focus = captureFocus();
      const regions = pageRegions(state);
      for (const key of REGION_KEYS) {
        const el = root.querySelector('[data-cm-region="' + key + '"]');
        if (!el) continue;
        if (key === "filters" && !filtersDirty) continue;
        const html = regions[key];
        if (el.innerHTML !== html) el.innerHTML = html;
      }
      filtersDirty = false;
      restoreFocus(focus);
      if (state.drawer) focusDrawer();
    }

    async function load() {
      state.loading = true;
      state.error = null;
      render();
      const windowRequests = WINDOWS.map((entry) =>
        api
          .get("/api/channel-manager/bookings", buildQuery({ ...state.filters, window: entry.value }))
          .then((result) => ({ result }))
          .catch((error) => ({ error })),
      );
      const propertiesRequest = api
        .get("/api/channel-manager/properties")
        .catch(() => ({ properties: [] }));
      try {
        const results = await Promise.all([...windowRequests, propertiesRequest]);
        const propertiesResult = results.pop();
        const nextProperties = (propertiesResult && propertiesResult.properties) || [];
        const nextPropertiesKey = JSON.stringify(nextProperties);
        if (nextPropertiesKey !== lastPropertiesKey) {
          lastPropertiesKey = nextPropertiesKey;
          filtersDirty = true;
        }
        state.properties = nextProperties;
        const activeIndex = WINDOWS.findIndex((entry) => entry.value === state.filters.window);
        const active = results[activeIndex];
        if (!active || active.error) throw active ? active.error : new Error("Request failed");
        const payload = active.result || {};
        state.bookings = payload.bookings || [];
        state.summary = payload.summary || { ...EMPTY_SUMMARY };
        state.sync = payload.sync || { ...EMPTY_SYNC };
        WINDOWS.forEach((entry, index) => {
          const result = results[index];
          state.counts[entry.value] = result && result.result ? (result.result.bookings || []).length : null;
        });
        state.error = null;
      } catch (error) {
        state.bookings = [];
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        render();
      }
    }

    async function syncNow() {
      if (state.syncing) return;
      state.syncing = true;
      state.error = null;
      render();
      try {
        await api.post("/api/channel-manager/bookings/sync", {});
        state.syncing = false;
        await load();
      } catch (error) {
        state.syncing = false;
        state.error = api.messageFor(error);
        render();
      }
    }

    async function openDrawer(id, force) {
      if (!force && state.drawer && state.drawer.id === id) return;
      state.drawerReturnId = id;
      state.drawer = { id, loading: true, booking: null, error: null };
      lockScroll();
      render();
      try {
        const detail = await api.get("/api/channel-manager/bookings/" + encodeURIComponent(id));
        if (!state.drawer || state.drawer.id !== id) return;
        state.drawer.booking = detail;
        state.drawer.loading = false;
        state.drawer.error = null;
      } catch (error) {
        if (!state.drawer || state.drawer.id !== id) return;
        state.drawer.loading = false;
        state.drawer.error = api.messageFor(error);
      }
      render();
    }

    function closeDrawer() {
      const returnId = state.drawerReturnId;
      state.drawer = null;
      state.drawerReturnId = null;
      unlockScroll();
      render();
      if (returnId !== null && returnId !== undefined) {
        const rows = root.querySelectorAll("tr[data-booking-id]");
        for (const row of rows) {
          if (row.getAttribute("data-booking-id") === String(returnId)) {
            const openButton = row.querySelector(".cm-row-open");
            if (openButton) openButton.focus();
            break;
          }
        }
      }
    }

    function selectWindow(value) {
      if (!value || value === state.filters.window) return;
      state.filters.window = value;
      load();
    }

    function clearFilters() {
      state.filters = { ...EMPTY_FILTERS };
      state.datePanelOpen = false;
      filtersDirty = true;
      if (state.searchTimer) {
        win.clearTimeout(state.searchTimer);
        state.searchTimer = null;
      }
      load();
    }

    function applyDates() {
      const from = root.querySelector('[data-date-panel] [name="from"]');
      const to = root.querySelector('[data-date-panel] [name="to"]');
      state.filters.from = from ? String(from.value) : "";
      state.filters.to = to ? String(to.value) : "";
      state.datePanelOpen = false;
      filtersDirty = true;
      load();
    }

    function clearDates() {
      state.filters.from = "";
      state.filters.to = "";
      state.datePanelOpen = false;
      filtersDirty = true;
      load();
    }

    function trapTab(event) {
      const drawer = root.querySelector(".cm-booking-drawer");
      if (!drawer) return;
      const focusable = Array.from(
        drawer.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      ).filter((element) => !element.disabled);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && doc.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && doc.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function onClick(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const action = target.closest("[data-action]");
      if (action) {
        const name = action.getAttribute("data-action");
        if (name === "sync") {
          syncNow();
          return;
        }
        if (name === "retry") {
          if (state.drawer) openDrawer(state.drawer.id, true);
          else load();
          return;
        }
        if (name === "clear-filters") {
          clearFilters();
          return;
        }
        if (name === "toggle-dates") {
          state.datePanelOpen = !state.datePanelOpen;
          filtersDirty = true;
          render();
          return;
        }
        if (name === "apply-dates") {
          applyDates();
          return;
        }
        if (name === "clear-dates") {
          clearDates();
          return;
        }
        if (name === "toggle-conflicts") {
          state.filters.conflictOnly = !state.filters.conflictOnly;
          filtersDirty = true;
          load();
          return;
        }
        if (name === "close-drawer") {
          closeDrawer();
          return;
        }
      }
      const tab = target.closest('[role="tab"][data-window]');
      if (tab) {
        selectWindow(tab.getAttribute("data-window"));
        return;
      }
      const row = target.closest("[data-booking-id]");
      if (row) openDrawer(row.getAttribute("data-booking-id"));
    }

    function onChange(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const select = target.closest("[data-filter]");
      if (!select) return;
      state.filters[select.getAttribute("data-filter")] = select.value;
      load();
    }

    function onInput(event) {
      const target = event.target;
      if (!target || !target.matches || !target.matches("[data-search]")) return;
      state.filters.q = target.value;
      if (state.searchTimer) win.clearTimeout(state.searchTimer);
      state.searchTimer = win.setTimeout(() => {
        state.searchTimer = null;
        load();
      }, 300);
    }

    function onKeydown(event) {
      if (state.drawer) {
        if (event.key === "Escape") {
          event.preventDefault();
          closeDrawer();
          return;
        }
        if (event.key === "Tab") {
          trapTab(event);
          return;
        }
      }
      const target = event.target;
      if (!target || !target.closest) return;
      const tab = target.closest('[role="tab"][data-window]');
      if (tab) {
        const tabs = Array.from(root.querySelectorAll('[role="tab"]'));
        const index = tabs.indexOf(tab);
        let next = null;
        if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
        else if (event.key === "ArrowLeft") next = tabs[(index - 1 + tabs.length) % tabs.length];
        else if (event.key === "Home") next = tabs[0];
        else if (event.key === "End") next = tabs[tabs.length - 1];
        if (next) {
          event.preventDefault();
          next.focus();
          selectWindow(next.getAttribute("data-window"));
        }
        return;
      }
      const openButton = target.closest(".cm-row-open");
      if (openButton && (event.key === "Enter" || event.key === " " || event.key === "Spacebar")) {
        event.preventDefault();
        openDrawer(openButton.getAttribute("data-booking-id"));
      }
    }

    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
    root.addEventListener("input", onInput);
    root.addEventListener("keydown", onKeydown);

    function destroy() {
      if (state.searchTimer) {
        win.clearTimeout(state.searchTimer);
        state.searchTimer = null;
      }
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      root.removeEventListener("input", onInput);
      root.removeEventListener("keydown", onKeydown);
      state.drawer = null;
      unlockScroll();
    }

    return { state, load, render, destroy, syncNow, openDrawer, closeDrawer, clearFilters };
  }

  window.ChannelManagerBookings = {
    WINDOWS,
    STATUSES,
    statusFor,
    buildQuery,
    lastSyncedLabel,
    pageHtml,
    mount,
  };
})();
