// CM3 Calendar and ARI workspace (task T09c). Shows 14 days of availability,
// rates and restrictions for one property, updates rates/stop sell, and
// creates, edits and removes manual blocks. Every value from a record goes
// through ChannelManagerComponents.escape.

(function () {
  const C = window.ChannelManagerComponents;
  const api = window.ChannelManagerApi;

  const RANGE_DAYS = 14;
  const MAX_ARI_DAYS = 366;

  const BLOCK_KINDS = [
    { value: "maintenance", label: "Maintenance" },
    { value: "owner_stay", label: "Owner stay" },
    { value: "direct_booking", label: "Direct booking" },
    { value: "other", label: "Other" },
  ];

  const REGION_KEYS = ["header", "legend", "messages", "grid", "ratesForm", "blockForm", "blocks"];

  // -------------------------------------------------------------------------
  // Date helpers. A bare YYYY-MM-DD date is never passed through a local Date:
  // arithmetic runs in UTC and the local calendar day is read field by field.
  // -------------------------------------------------------------------------

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function localToday(now) {
    const date = new Date(typeof now === "function" ? now() : now);
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
  }

  function addDays(date, days) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
    if (!match) return String(date || "");
    const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) + days * 86400000;
    const next = new Date(ms);
    return next.getUTCFullYear() + "-" + pad2(next.getUTCMonth() + 1) + "-" + pad2(next.getUTCDate());
  }

  function daysBetween(start, end) {
    const from = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(start || ""));
    const to = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(end || ""));
    if (!from || !to) return 0;
    const fromMs = Date.UTC(Number(from[1]), Number(from[2]) - 1, Number(from[3]));
    const toMs = Date.UTC(Number(to[1]), Number(to[2]) - 1, Number(to[3]));
    return Math.round((toMs - fromMs) / 86400000);
  }

  // -------------------------------------------------------------------------
  // Pure display helpers
  // -------------------------------------------------------------------------

  function dayStatus(day) {
    if (!day) return "open";
    if (day.state === "booked") return "booked";
    if (day.state === "blocked") return "blocked";
    if (day.stop_sell) return "stop_sell";
    return "open";
  }

  function rateLabel(rate, currency) {
    const text = String(rate === null || rate === undefined ? "" : rate);
    if (!text) return "—";
    const trimmed = /^\d+\.00$/.test(text) ? text.slice(0, -3) : text;
    return (currency || "AUD") + " " + trimmed;
  }

  function minStayLabel(nights) {
    return (Number(nights) || 0) + "n min";
  }

  function blockKindLabel(kind) {
    const entry = BLOCK_KINDS.find((item) => item.value === kind);
    return entry ? entry.label : String(kind || "");
  }

  function blockTitle(block) {
    const kind = blockKindLabel(block && block.kind);
    const label = block && block.label ? String(block.label) : "";
    return label ? kind + ": " + label : kind;
  }

  function blockRangeLabel(block) {
    const nights = daysBetween(block.start_date, block.end_date);
    return C.dateLabel(block.start_date) + " to " + C.dateLabel(block.end_date) + " (" + C.nights(nights) + ")";
  }

  /** Blocks from the calendar response, ordered by start_date. */
  function calendarBlocks(state) {
    const blocks = state.calendar && Array.isArray(state.calendar.blocks) ? state.calendar.blocks : [];
    return blocks.slice().sort((a, b) => String(a.start_date || "").localeCompare(String(b.start_date || "")));
  }

  function queryParam(search, name) {
    try {
      return new URLSearchParams(String(search || "")).get(name) || "";
    } catch (error) {
      return "";
    }
  }

  /** The first connected property is selected by default; ?property=ID wins
   * when it names a property that exists. */
  function initialPropertyId(properties, search) {
    const list = Array.isArray(properties) ? properties : [];
    const param = queryParam(search, "property");
    if (param) {
      const match = list.find((property) => String(property.property_id) === String(param));
      if (match) return String(match.property_id);
    }
    const connected = list.find(
      (property) => property.connection_status && property.connection_status !== "not_connected",
    );
    return connected ? String(connected.property_id) : "";
  }

  // -------------------------------------------------------------------------
  // Validation. Both helpers are pure so the tests can call them directly.
  // -------------------------------------------------------------------------

  function validateRates(input) {
    const errors = {};
    const from = String(input.from === undefined || input.from === null ? "" : input.from).trim();
    const to = String(input.to === undefined || input.to === null ? "" : input.to).trim();
    const rateText = String(input.rate === undefined || input.rate === null ? "" : input.rate).trim();
    const minText = String(input.minStay === undefined || input.minStay === null ? "" : input.minStay).trim();
    if (!from) errors.from = "Choose a start date";
    if (!to) errors.to = "Choose an end date";
    if (from && to && to < from) errors.to = "The end date must not be before the start date";
    let rate;
    if (rateText) {
      rate = Number(rateText);
      if (!Number.isFinite(rate) || rate <= 0) errors.rate = "Enter a rate above 0";
    }
    let minStay;
    if (minText) {
      minStay = Number(minText);
      if (!Number.isInteger(minStay) || minStay < 1 || minStay > 365) {
        errors.min_stay = "Enter a whole number from 1 to 365";
      }
    }
    const hasChange = Boolean(rateText) || Boolean(minText) || Boolean(input.stopSellTouched);
    if (!hasChange) errors.rate = "Change a rate, a minimum stay or stop sell";
    if (from && to && to >= from && daysBetween(from, to) + 1 > MAX_ARI_DAYS) {
      errors.to = "Change at most " + MAX_ARI_DAYS + " days at a time";
    }
    const ok = Object.keys(errors).length === 0;
    const body = ok ? { start_date: from, end_date: to } : null;
    if (ok) {
      if (rateText) body.rate = rate;
      if (minText) body.min_stay_arrival = minStay;
      if (input.stopSellTouched) body.stop_sell = Boolean(input.stopSell);
    }
    return { ok, errors, body };
  }

  function validateBlock(input) {
    const errors = {};
    const start = String(input.start === undefined || input.start === null ? "" : input.start).trim();
    const end = String(input.end === undefined || input.end === null ? "" : input.end).trim();
    if (!start) errors.start = "Choose a start date";
    if (!end) errors.end = "Choose an end date";
    if (start && end && end <= start) errors.end = "The end date must be after the start date";
    const ok = Object.keys(errors).length === 0;
    const body = ok
      ? {
          start_date: start,
          end_date: end,
          kind: input.kind || "maintenance",
          label: String(input.label === undefined || input.label === null ? "" : input.label).trim(),
        }
      : null;
    return { ok, errors, body };
  }

  function saveMessage(error) {
    if (error && error.code === "booking_conflict") {
      const booking = error.details && error.details.booking;
      if (booking && booking.guest_name) {
        return (
          "These dates overlap " +
          booking.guest_name +
          "'s stay (" +
          C.dateLabel(booking.check_in_date) +
          " to " +
          C.dateLabel(booking.check_out_date) +
          ")."
        );
      }
      return "These dates overlap a guest's stay.";
    }
    if (error && error.code === "block_conflict") return "These dates overlap another block.";
    return api.messageFor(error);
  }

  // -------------------------------------------------------------------------
  // Markup
  // -------------------------------------------------------------------------

  function selectedProperty(state) {
    return (
      state.properties.find((property) => String(property.property_id) === String(state.propertyId)) || null
    );
  }

  function headerHtml(state) {
    const property = selectedProperty(state);
    const subtitle = property
      ? property.name + " · " + property.currency + " · " + C.dateLabel(state.from) + " to " + C.dateLabel(state.to)
      : "No property connected";
    const options =
      (state.propertyId ? "" : '<option value="" selected>Select a property</option>') +
      state.properties
        .map(
          (entry) =>
            '<option value="' + C.escape(entry.property_id) + '"' +
            (String(entry.property_id) === String(state.propertyId) ? " selected" : "") + ">" +
            C.escape(entry.name) + "</option>",
        )
        .join("");
    return (
      '<header class="cm-page-header cm-calendar-head">' +
      '<div class="cm-calendar-head-text"><h1>Calendar</h1>' +
      '<p class="cm-subtitle">' + C.escape(subtitle) + "</p></div>" +
      '<div class="cm-calendar-controls">' +
      '<div class="cm-field cm-property-field"><label class="visually-hidden" for="cm-calendar-property">Property</label>' +
      '<select id="cm-calendar-property" data-property>' +
      (options || '<option value="">No properties</option>') +
      "</select></div>" +
      '<div class="cm-range-nav" role="group" aria-label="Date range">' +
      '<button type="button" class="cm-btn" data-action="previous-range" aria-label="Previous 14 days">' +
      C.icon("back") + '<span class="cm-range-long">Previous 14 days</span>' +
      '<span class="cm-range-short" aria-hidden="true">Prev 14</span></button>' +
      '<button type="button" class="cm-btn" data-action="today-range" aria-label="Today">Today</button>' +
      '<button type="button" class="cm-btn" data-action="next-range" aria-label="Next 14 days">' +
      '<span class="cm-range-long">Next 14 days</span>' +
      '<span class="cm-range-short" aria-hidden="true">Next 14</span>' + C.icon("chevron") + "</button></div>" +
      "</div></header>"
    );
  }

  function legendHtml() {
    const entries = [
      ["open", "Open = can be sold"],
      ["booked", "Booked = guest staying"],
      ["blocked", "Blocked = manual block, closed on all OTAs"],
      ["stop_sell", "Stop sell = closed to OTA sale, rate kept"],
    ];
    return (
      '<ul class="cm-legend" aria-label="Calendar legend">' +
      entries
        .map(([kind, text]) => "<li>" + C.statusBadge(kind) + "<span>" + C.escape(text) + "</span></li>")
        .join("") +
      "</ul>"
    );
  }

  function messagesHtml(state) {
    let html = "";
    if (state.saved) {
      html += '<p class="cm-saved" role="status">' + C.icon("check") + "<span>Saved</span></p>";
    }
    if (state.syncPending) {
      html +=
        '<div class="cm-banner cm-banner-warning cm-sync-note" role="status">' +
        '<span class="cm-banner-icon">' + C.icon("alert") + "</span>" +
        '<div class="cm-banner-body"><strong>Saved here. Channex has not received the change yet and will be retried.</strong>' +
        (state.syncError ? "<p>" + C.escape(state.syncError) + "</p>" : "") +
        "</div></div>";
    }
    return html;
  }

  function noPropertyHtml(role) {
    if (role === "admin") {
      return (
        '<div class="cm-empty cm-no-property">' +
        '<span class="cm-empty-title">Connect a property to Channex first</span>' +
        '<p class="cm-empty-hint">Open Properties &amp; OTAs to connect a property to Channex.</p>' +
        '<a class="cm-btn primary" href="/cm-properties.html">' + C.icon("channels") +
        "<span>Properties &amp; OTAs</span></a></div>"
      );
    }
    return (
      '<div class="cm-empty cm-no-property">' +
      '<span class="cm-empty-title">No property is connected yet. Ask an Admin to connect one.</span></div>'
    );
  }

  function dayDetailHtml(day) {
    if (day.state === "booked" && day.booking) {
      return (
        '<p class="cm-day-detail">' + C.escape(day.booking.guest_name) + " · " +
        C.escape(day.booking.ota_name) + "</p>"
      );
    }
    if (day.state === "blocked" && day.block) {
      return '<p class="cm-day-detail">' + C.escape(blockTitle(day.block)) + "</p>";
    }
    if (day.stop_sell) return '<p class="cm-day-detail">Closed to OTA sale</p>';
    return "";
  }

  function dayTileHtml(day, property) {
    const status = dayStatus(day);
    return (
      '<article class="cm-day cm-day-' + status + '" data-date="' + C.escape(day.date) + '">' +
      '<h3 class="cm-day-date">' + C.escape(C.dateLabel(day.date)) + "</h3>" +
      C.statusBadge(status) +
      '<p class="cm-day-avail">Avail ' + C.escape(day.availability) + "</p>" +
      dayDetailHtml(day) +
      '<p class="cm-day-rate">' + C.escape(rateLabel(day.rate, property.currency)) + " · " +
      C.escape(minStayLabel(day.min_stay_arrival)) + "</p></article>"
    );
  }

  function gridHtml(state) {
    if (state.loading) return C.loading("Loading calendar...");
    if (state.error) return C.errorBanner(state.error, "Retry");
    if (!state.propertyId) return noPropertyHtml(state.role);
    const calendar = state.calendar;
    if (!calendar || !Array.isArray(calendar.days) || calendar.days.length === 0) {
      return C.empty("No dates in this range", "Move the range to see other dates.");
    }
    const property = calendar.property || selectedProperty(state) || {};
    return (
      '<div class="cm-calendar-grid">' +
      calendar.days.map((day) => dayTileHtml(day, property)).join("") +
      "</div>"
    );
  }

  function fieldErrorHtml(id, error) {
    return error ? '<p class="cm-field-error" id="' + id + '-error">' + C.escape(error) + "</p>" : "";
  }

  function describedBy(id, error) {
    return error ? ' aria-invalid="true" aria-describedby="' + id + '-error"' : "";
  }

  function dateFieldHtml(id, label, name, value, error) {
    return (
      '<div class="cm-field"><label for="' + id + '">' + C.escape(label) + "</label>" +
      '<input id="' + id + '" name="' + name + '" type="date" value="' + C.escape(value) + '"' +
      describedBy(id, error) + ">" + fieldErrorHtml(id, error) + "</div>"
    );
  }

  function numberFieldHtml(id, label, name, value, error, attrs) {
    const extra = attrs || {};
    return (
      '<div class="cm-field"><label for="' + id + '">' + C.escape(label) + "</label>" +
      '<input id="' + id + '" name="' + name + '" type="number" value="' + C.escape(value) + '"' +
      (extra.step ? ' step="' + extra.step + '"' : "") +
      (extra.min ? ' min="' + extra.min + '"' : "") +
      (extra.max ? ' max="' + extra.max + '"' : "") +
      (extra.inputmode ? ' inputmode="' + extra.inputmode + '"' : "") +
      describedBy(id, error) + ">" + fieldErrorHtml(id, error) + "</div>"
    );
  }

  function ratesFormHtml(state) {
    if (!state.propertyId) return "";
    const property = selectedProperty(state) || {};
    const currency = property.currency || "AUD";
    const errors = state.ratesErrors || {};
    return (
      '<section class="cm-cal-form-card" aria-labelledby="cm-rates-title">' +
      '<h2 class="cm-card-title" id="cm-rates-title">' + C.icon("tag") +
      "<span>Update rates &amp; restrictions</span></h2>" +
      '<form class="cm-cal-form" data-form="rates" novalidate>' +
      (state.ratesError ? C.errorBanner(state.ratesError) : "") +
      dateFieldHtml("cm-rates-from", "From", "from", state.rates.from, errors.from) +
      dateFieldHtml("cm-rates-to", "To", "to", state.rates.to, errors.to) +
      numberFieldHtml("cm-rates-rate", "Nightly rate (" + currency + ")", "rate", state.rates.rate, errors.rate, {
        step: "0.01",
        min: "0.01",
        inputmode: "decimal",
      }) +
      numberFieldHtml("cm-rates-min", "Minimum stay (nights)", "min_stay", state.rates.minStay, errors.min_stay, {
        step: "1",
        min: "1",
        max: "365",
        inputmode: "numeric",
      }) +
      '<button type="button" class="cm-switch" role="switch" aria-checked="' +
      (state.rates.stopSell ? "true" : "false") + '" data-action="toggle-stop-sell">' +
      '<span class="cm-switch-track" aria-hidden="true"><span class="cm-switch-knob"></span></span>' +
      "<span>Stop sell (close these dates to OTA sale)</span></button>" +
      '<div class="cm-form-actions"><button type="submit" class="cm-btn primary"' +
      (state.ratesSubmitting ? " disabled" : "") + ">" + C.icon("tag") +
      "<span>Update rates</span></button></div></form></section>"
    );
  }

  function kindOptions(selected) {
    return BLOCK_KINDS.map(
      (entry) =>
        '<option value="' + entry.value + '"' + (entry.value === selected ? " selected" : "") + ">" +
        entry.label + "</option>",
    ).join("");
  }

  function blockFormHtml(state) {
    if (!state.propertyId) return "";
    const editing = state.block.editingId !== null && state.block.editingId !== undefined;
    const errors = state.blockErrors || {};
    return (
      '<section class="cm-cal-form-card cm-block-card" aria-labelledby="cm-block-title">' +
      '<h2 class="cm-card-title" id="cm-block-title">' + C.icon("lock") +
      "<span>" + (editing ? "Edit block" : "Block dates") + "</span></h2>" +
      '<form class="cm-cal-form" data-form="block" novalidate>' +
      (state.blockError ? C.errorBanner(state.blockError) : "") +
      dateFieldHtml("cm-block-start", "Start (night in)", "start", state.block.start, errors.start) +
      dateFieldHtml("cm-block-end", "End (checkout, not blocked)", "end", state.block.end, errors.end) +
      '<div class="cm-field"><label for="cm-block-kind">Block type</label>' +
      '<select id="cm-block-kind" name="kind">' + kindOptions(state.block.kind) + "</select></div>" +
      '<div class="cm-field"><label for="cm-block-label">Label</label>' +
      '<input id="cm-block-label" name="label" type="text" maxlength="120" value="' +
      C.escape(state.block.label) + '"></div>' +
      '<div class="cm-form-actions"><button type="submit" class="cm-btn primary"' +
      (state.blockSubmitting ? " disabled" : "") + ">" + C.icon("lock") +
      "<span>" + (editing ? "Save block" : "Block dates") + "</span></button>" +
      (editing ? '<button type="button" class="cm-btn" data-action="cancel-edit">Cancel</button>' : "") +
      "</div></form></section>"
    );
  }

  function blockRowHtml(state, block) {
    const id = C.escape(block.id);
    const confirming = String(state.confirmUnblockId) === String(block.id);
    const actions = confirming
      ? '<div class="cm-block-confirm" role="group" aria-label="Unblock this block?">' +
        '<span class="cm-block-confirm-text">Unblock this block?</span>' +
        '<button type="button" class="cm-btn primary" data-action="confirm-unblock" data-block-id="' + id +
        '">Confirm</button>' +
        '<button type="button" class="cm-btn" data-action="cancel-unblock" data-block-id="' + id +
        '">Cancel</button></div>'
      : '<div class="cm-block-actions">' +
        '<button type="button" class="cm-btn" data-action="edit-block" data-block-id="' + id + '">' +
        C.icon("edit") + "<span>Edit</span></button>" +
        '<button type="button" class="cm-btn cm-btn-danger" data-action="unblock" data-block-id="' + id + '">' +
        C.icon("close") + "<span>Unblock</span></button></div>";
    return (
      '<li class="cm-block-row" data-block-row="' + id + '">' +
      '<div class="cm-block-text"><strong>' + C.escape(blockTitle(block)) + "</strong>" +
      "<span>" + C.escape(blockRangeLabel(block)) + "</span></div>" + actions + "</li>"
    );
  }

  function blocksHtml(state) {
    if (!state.propertyId || state.loading || state.error) return "";
    const blocks = calendarBlocks(state);
    const body = blocks.length
      ? '<ul class="cm-block-list">' + blocks.map((block) => blockRowHtml(state, block)).join("") + "</ul>"
      : '<p class="cm-blocks-empty">No blocks in this range.</p>';
    return (
      '<section class="cm-blocks" aria-labelledby="cm-blocks-title">' +
      '<h2 class="cm-blocks-title" id="cm-blocks-title">Active blocks in view</h2>' + body + "</section>"
    );
  }

  function pageRegions(state) {
    return {
      header: headerHtml(state),
      legend: legendHtml(),
      messages: messagesHtml(state),
      grid: gridHtml(state),
      ratesForm: ratesFormHtml(state),
      blockForm: blockFormHtml(state),
      blocks: blocksHtml(state),
    };
  }

  function pageMarkup(regions) {
    const region = (key) =>
      '<div class="cm-region" data-cm-region="' + key + '">' + (regions ? regions[key] : "") + "</div>";
    return (
      '<div class="cm-calendar">' +
      region("header") +
      region("legend") +
      region("messages") +
      region("grid") +
      '<div class="cm-calendar-forms">' +
      region("ratesForm") +
      '<div class="cm-calendar-block-col">' + region("blockForm") + region("blocks") + "</div>" +
      "</div></div>"
    );
  }

  function pageSkeletonHtml() {
    return pageMarkup(null);
  }

  function pageHtml(state) {
    return pageMarkup(pageRegions(state));
  }

  // -------------------------------------------------------------------------
  // Mount
  // -------------------------------------------------------------------------

  function mount(options) {
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    const now = typeof opts.now === "function" ? opts.now : () => Date.now();
    let root = opts.root || doc.getElementById("cm-calendar");
    if (!root) {
      root = doc.createElement("main");
      root.id = "cm-calendar";
      doc.body.appendChild(root);
    }
    root.classList.add("cm-page");

    const start = localToday(now);
    const state = {
      properties: [],
      propertyId: "",
      from: start,
      to: addDays(start, RANGE_DAYS - 1),
      calendar: null,
      loading: true,
      error: null,
      role: opts.role || "frontdesk",
      roleResolved: Boolean(opts.role),
      saved: false,
      syncPending: false,
      syncError: "",
      rates: { from: "", to: "", rate: "", minStay: "", stopSell: false, stopSellTouched: false },
      ratesErrors: {},
      ratesError: null,
      ratesSubmitting: false,
      block: { start: "", end: "", kind: "maintenance", label: "", editingId: null },
      blockErrors: {},
      blockError: null,
      blockSubmitting: false,
      confirmUnblockId: null,
      now,
    };

    let ratesDirty = true;
    let blockDirty = true;
    let blocksDirty = true;

    function captureFocus() {
      const active = doc.activeElement;
      if (!active || !active.tagName) return null;
      let key = null;
      if (active.id) key = "#" + active.id;
      else if (typeof active.getAttribute === "function") {
        for (const attr of ["data-action", "data-block-id", "data-property"]) {
          const value = active.getAttribute(attr);
          if (value) {
            key = "[" + attr + "='" + value + "']";
            break;
          }
        }
      }
      if (!key) return null;
      const info = { key: key, isText: false, start: null, end: null };
      // Date and number inputs have no text selection; setSelectionRange on
      // them throws, so only text-like fields keep a caret.
      if (active.matches && active.matches("input, textarea") && typeof active.selectionStart === "number") {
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
      if (info.isText && typeof el.setSelectionRange === "function") el.setSelectionRange(info.start, info.end);
    }

    function clearMessages() {
      state.saved = false;
      state.syncPending = false;
      state.syncError = "";
      render();
    }

    function render() {
      if (win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
        win.StayCrew.setBreadcrumb("Calendar");
      }
      if (!root.dataset.cmRegions) {
        root.innerHTML = pageSkeletonHtml();
        root.dataset.cmRegions = "1";
      }
      const focus = captureFocus();
      // A form region re-rendered from state must keep the values typed
      // into its inputs, so copy them into state first.
      if (ratesDirty) {
        const input = readRatesForm();
        state.rates = { ...state.rates, ...input };
      }
      const regions = pageRegions(state);
      for (const key of REGION_KEYS) {
        const el = root.querySelector('[data-cm-region="' + key + '"]');
        if (!el) continue;
        if (key === "ratesForm" && !ratesDirty) continue;
        if (key === "blockForm" && !blockDirty) continue;
        if (key === "blocks" && !blocksDirty) continue;
        const html = regions[key];
        if (el.innerHTML !== html) el.innerHTML = html;
      }
      ratesDirty = false;
      blockDirty = false;
      blocksDirty = false;
      const forms = root.querySelector(".cm-calendar-forms");
      if (forms) forms.hidden = !state.propertyId;
      restoreFocus(focus);
    }

    async function resolveRole() {
      if (opts.role) return opts.role;
      const session = win.StayCrewSession;
      if (session && typeof session.fetchSession === "function") {
        try {
          const identity = await session.fetchSession();
          if (identity && identity.role) return identity.role;
        } catch (error) {
          // Fall through to the shell role.
        }
      }
      const shellRole = doc.body && doc.body.dataset ? doc.body.dataset.role : "";
      if (shellRole === "admin") return "admin";
      return "frontdesk";
    }

    async function load() {
      state.loading = true;
      state.error = null;
      render();
      try {
        if (!state.roleResolved) {
          state.role = await resolveRole();
          state.roleResolved = true;
        }
        const propertiesPayload = await api.get("/api/channel-manager/properties");
        state.properties = (propertiesPayload && propertiesPayload.properties) || [];
        const previousPropertyId = state.propertyId;
        const known = state.properties.some(
          (property) => String(property.property_id) === String(state.propertyId),
        );
        if (!known) {
          state.propertyId = initialPropertyId(
            state.properties,
            win.location ? win.location.search : "",
          );
        }
        // The forms render only for a selected property, so a new selection
        // must rebuild them even when nothing else about them changed.
        if (state.propertyId !== previousPropertyId) {
          ratesDirty = true;
          blockDirty = true;
        }
        if (!state.propertyId) {
          state.calendar = null;
          return;
        }
        const payload = await api.get("/api/channel-manager/calendar", {
          propertyId: state.propertyId,
          from: state.from,
          to: state.to,
        });
        state.calendar = payload || null;
        state.error = null;
      } catch (error) {
        state.calendar = null;
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        blocksDirty = true;
        render();
      }
    }

    function shiftRange(days) {
      clearMessages();
      state.from = addDays(state.from, days);
      state.to = addDays(state.to, days);
      load();
    }

    function resetRange() {
      clearMessages();
      state.from = localToday(now);
      state.to = addDays(state.from, RANGE_DAYS - 1);
      load();
    }

    function selectProperty(value) {
      if (!value || value === state.propertyId) return;
      clearMessages();
      state.propertyId = value;
      state.ratesErrors = {};
      state.ratesError = null;
      state.blockErrors = {};
      state.blockError = null;
      state.confirmUnblockId = null;
      resetBlockForm();
      ratesDirty = true;
      load();
    }

    function valueOf(selector) {
      const el = root.querySelector(selector);
      return el ? String(el.value) : "";
    }

    function focusFirstError(formName) {
      const form = root.querySelector('[data-form="' + formName + '"]');
      if (!form) return;
      const invalid = form.querySelector('[aria-invalid="true"]');
      if (invalid) invalid.focus();
    }

    function readRatesForm() {
      return {
        from: valueOf("#cm-rates-from"),
        to: valueOf("#cm-rates-to"),
        rate: valueOf("#cm-rates-rate"),
        minStay: valueOf("#cm-rates-min"),
        stopSell: state.rates.stopSell,
        stopSellTouched: state.rates.stopSellTouched,
      };
    }

    function readBlockForm() {
      return {
        start: valueOf("#cm-block-start"),
        end: valueOf("#cm-block-end"),
        kind: valueOf("#cm-block-kind") || "maintenance",
        label: valueOf("#cm-block-label"),
      };
    }

    function applySaveResult(payload) {
      state.saved = true;
      state.syncPending = Boolean(payload && payload.sync_pending);
      state.syncError = payload && payload.sync_error ? String(payload.sync_error) : "";
    }

    async function submitRates() {
      clearMessages();
      const input = readRatesForm();
      state.rates = { ...state.rates, ...input };
      const result = validateRates(input);
      state.ratesErrors = result.errors;
      if (!result.ok) {
        state.ratesError = null;
        ratesDirty = true;
        render();
        focusFirstError("rates");
        return;
      }
      state.ratesSubmitting = true;
      state.ratesError = null;
      ratesDirty = true;
      render();
      try {
        const payload = await api.put("/api/channel-manager/ari", {
          property_id: Number(state.propertyId),
          ...result.body,
        });
        state.ratesSubmitting = false;
        state.ratesErrors = {};
        applySaveResult(payload);
        await load();
      } catch (error) {
        state.ratesSubmitting = false;
        state.ratesError = saveMessage(error);
        ratesDirty = true;
        render();
      }
    }

    function resetBlockForm() {
      state.block = { start: "", end: "", kind: "maintenance", label: "", editingId: null };
      state.blockErrors = {};
      state.blockError = null;
      blockDirty = true;
    }

    async function submitBlock() {
      clearMessages();
      const input = readBlockForm();
      state.block = { ...state.block, ...input };
      const result = validateBlock(input);
      state.blockErrors = result.errors;
      if (!result.ok) {
        state.blockError = null;
        blockDirty = true;
        render();
        focusFirstError("block");
        return;
      }
      state.blockSubmitting = true;
      state.blockError = null;
      blockDirty = true;
      render();
      const editingId = state.block.editingId;
      try {
        const payload =
          editingId !== null && editingId !== undefined
            ? await api.put("/api/channel-manager/blocks/" + encodeURIComponent(editingId), result.body)
            : await api.post("/api/channel-manager/blocks", {
                property_id: Number(state.propertyId),
                ...result.body,
              });
        state.blockSubmitting = false;
        state.blockErrors = {};
        applySaveResult(payload);
        resetBlockForm();
        await load();
      } catch (error) {
        state.blockSubmitting = false;
        state.blockError = saveMessage(error);
        blockDirty = true;
        render();
      }
    }

    function startEditBlock(blockId) {
      const blocks = calendarBlocks(state);
      const block = blocks.find((entry) => String(entry.id) === String(blockId));
      if (!block) return;
      state.block = {
        start: block.start_date,
        end: block.end_date,
        kind: block.kind,
        label: block.label || "",
        editingId: block.id,
      };
      state.blockErrors = {};
      state.blockError = null;
      state.confirmUnblockId = null;
      blockDirty = true;
      blocksDirty = true;
      render();
      const start = root.querySelector("#cm-block-start");
      if (start) start.focus();
    }

    function cancelEdit() {
      resetBlockForm();
      render();
    }

    function askUnblock(blockId) {
      state.confirmUnblockId = blockId;
      blocksDirty = true;
      render();
    }

    function cancelUnblock() {
      state.confirmUnblockId = null;
      blocksDirty = true;
      render();
    }

    async function confirmUnblock(blockId) {
      clearMessages();
      state.confirmUnblockId = null;
      blocksDirty = true;
      render();
      try {
        const payload = await api.del("/api/channel-manager/blocks/" + encodeURIComponent(blockId));
        applySaveResult(payload);
        await load();
      } catch (error) {
        state.blockError = saveMessage(error);
        blockDirty = true;
        render();
      }
    }

    function onClick(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const action = target.closest("[data-action]");
      if (!action) return;
      const name = action.getAttribute("data-action");
      const blockId = action.getAttribute("data-block-id");
      if (name === "previous-range") {
        shiftRange(-RANGE_DAYS);
        return;
      }
      if (name === "today-range") {
        resetRange();
        return;
      }
      if (name === "next-range") {
        shiftRange(RANGE_DAYS);
        return;
      }
      if (name === "retry") {
        load();
        return;
      }
      if (name === "toggle-stop-sell") {
        state.rates.stopSell = !state.rates.stopSell;
        state.rates.stopSellTouched = true;
        ratesDirty = true;
        render();
        return;
      }
      if (name === "edit-block") {
        startEditBlock(blockId);
        return;
      }
      if (name === "unblock") {
        askUnblock(blockId);
        return;
      }
      if (name === "cancel-unblock") {
        cancelUnblock();
        return;
      }
      if (name === "confirm-unblock") {
        confirmUnblock(blockId);
        return;
      }
      if (name === "cancel-edit") {
        cancelEdit();
      }
    }

    function onChange(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const select = target.closest("[data-property]");
      if (!select) return;
      selectProperty(select.value);
    }

    function onSubmit(event) {
      const form = event.target && event.target.closest ? event.target.closest("[data-form]") : null;
      if (!form) return;
      event.preventDefault();
      const name = form.getAttribute("data-form");
      if (name === "rates") submitRates();
      else if (name === "block") submitBlock();
    }

    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
    root.addEventListener("submit", onSubmit);

    function destroy() {
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      root.removeEventListener("submit", onSubmit);
    }

    return {
      state,
      load,
      render,
      destroy,
      shiftRange,
      resetRange,
      selectProperty,
      submitRates,
      submitBlock,
      startEditBlock,
      cancelEdit,
      askUnblock,
      cancelUnblock,
      confirmUnblock,
    };
  }

  window.ChannelManagerCalendar = {
    RANGE_DAYS,
    MAX_ARI_DAYS,
    BLOCK_KINDS,
    localToday,
    addDays,
    daysBetween,
    dayStatus,
    rateLabel,
    minStayLabel,
    blockKindLabel,
    blockTitle,
    blockRangeLabel,
    initialPropertyId,
    validateRates,
    validateBlock,
    saveMessage,
    pageHtml,
    mount,
  };
})();
