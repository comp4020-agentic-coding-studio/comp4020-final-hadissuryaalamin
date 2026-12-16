// CM4 Properties and OTAs (task T09d). Lists every StayCrew property with its
// Channex connection state, connects or links a property, registers the
// webhook, runs a 365-day resync and embeds the Channex channel mapping
// iframe. Every value from a record goes through
// ChannelManagerComponents.escape, and the one-time iframe URL never leaves
// the iframe src attribute.

(function () {
  const C = window.ChannelManagerComponents;
  const api = window.ChannelManagerApi;

  const REGION_KEYS = ["header", "list", "dialog"];

  // -------------------------------------------------------------------------
  // Pure display helpers
  // -------------------------------------------------------------------------

  function shortenId(value) {
    const text = String(value === null || value === undefined ? "" : value);
    if (!text) return "";
    if (text.length <= 8) return text;
    return text.slice(0, 4) + "..." + text.slice(-4);
  }

  function isLinked(property) {
    return Boolean(property) && property.connection_status !== "not_connected";
  }

  function hasWebhook(property) {
    return Boolean(property && property.channex_webhook_id);
  }

  function rateText(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return String(value === null || value === undefined ? "" : value);
    return Number.isInteger(number) ? String(number) : number.toFixed(2);
  }

  function minutesSince(value, now) {
    if (!value) return null;
    const time = Date.parse(value);
    if (Number.isNaN(time)) return null;
    return Math.max(0, Math.floor((now() - time) / 60000));
  }

  function relativeMinutes(minutes) {
    if (minutes === null) return "";
    if (minutes < 1) return "just now";
    if (minutes < 60) return minutes + " min ago";
    if (minutes < 1440) return Math.floor(minutes / 60) + " h ago";
    const days = Math.floor(minutes / 1440);
    return days + (days === 1 ? " day ago" : " days ago");
  }

  function lastSyncedLabel(value, now) {
    const minutes = minutesSince(value, now);
    if (minutes === null) return "Never synced";
    return "Last synced " + relativeMinutes(minutes);
  }

  function lastFailedLabel(value, now) {
    const minutes = minutesSince(value, now);
    if (minutes === null) return "Last sync failed";
    return "Last sync failed " + relativeMinutes(minutes);
  }

  function propertySummary(property, now) {
    const currency = property.currency || "AUD";
    const timezone = property.timezone || "Australia/Sydney";
    return (
      currency + " · " + timezone + " · Base rate " + currency + " " + rateText(property.base_rate) +
      " · Min stay " + C.nights(property.default_min_stay) + " · " + lastSyncedLabel(property.last_synced_at, now)
    );
  }

  function idsLine(property) {
    if (!isLinked(property)) return "No Channex property linked yet";
    const parts = [
      "Channex property " + (shortenId(property.channex_property_id) || "—"),
      "Room type " + (shortenId(property.channex_room_type_id) || "—"),
      "Rate plan " + (shortenId(property.channex_rate_plan_id) || "—"),
    ];
    return parts.join(" · ") + " · " + (hasWebhook(property) ? "Webhook registered" : "Webhook not registered");
  }

  function callbackUrl(location) {
    if (!location || location.protocol !== "https:") return "";
    return String(location.origin) + "/api/webhooks/channex";
  }

  function isHttpsUrl(value) {
    try {
      return new URL(value).protocol === "https:";
    } catch (error) {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Validation. Pure so the tests can call it directly.
  // -------------------------------------------------------------------------

  function validateConnect(input) {
    const mode = input.mode === "link" ? "link" : "create";
    const errors = {};
    const currency = String(input.currency === undefined || input.currency === null ? "" : input.currency).trim();
    const timezone = String(input.timezone === undefined || input.timezone === null ? "" : input.timezone).trim();
    const baseRateText = String(input.baseRate === undefined || input.baseRate === null ? "" : input.baseRate).trim();
    const minStayText = String(input.minStay === undefined || input.minStay === null ? "" : input.minStay).trim();
    const baseRate = Number(baseRateText);
    const minStay = Number(minStayText);
    if (mode !== "link") {
      if (!/^[A-Z]{3}$/.test(currency)) errors.currency = "Use three capital letters, for example AUD";
      if (!timezone) errors.timezone = "Enter a timezone";
      if (!baseRateText || !Number.isFinite(baseRate) || baseRate <= 0) errors.base_rate = "Enter a rate above 0";
      if (!minStayText || !Number.isInteger(minStay) || minStay < 1 || minStay > 365) {
        errors.min_stay = "Enter a whole number from 1 to 365";
      }
    }
    const settings = { currency, timezone, base_rate: baseRate, default_min_stay: minStay };
    let connect;
    if (mode === "link") {
      const propertyId = String(input.channexPropertyId === undefined || input.channexPropertyId === null ? "" : input.channexPropertyId).trim();
      const roomTypeId = String(input.roomTypeId === undefined || input.roomTypeId === null ? "" : input.roomTypeId).trim();
      const ratePlanId = String(input.ratePlanId === undefined || input.ratePlanId === null ? "" : input.ratePlanId).trim();
      if (!propertyId) errors.channex_property_id = "Enter the Channex property ID";
      if (!roomTypeId) errors.channex_room_type_id = "Enter the room type ID";
      if (!ratePlanId) errors.channex_rate_plan_id = "Enter the rate plan ID";
      connect = {
        mode: "link",
        channex_property_id: propertyId,
        channex_room_type_id: roomTypeId,
        channex_rate_plan_id: ratePlanId,
      };
    } else {
      connect = { mode: "create" };
    }
    const ok = Object.keys(errors).length === 0;
    return { ok, errors, settings, connect: ok ? connect : null };
  }

  // -------------------------------------------------------------------------
  // Markup
  // -------------------------------------------------------------------------

  function findProperty(state, propertyId) {
    return state.properties.find((property) => String(property.property_id) === String(propertyId)) || null;
  }

  function headerHtml() {
    return (
      '<header class="cm-page-header cm-properties-head"><div><h1>Properties &amp; OTAs</h1>' +
      '<p class="cm-subtitle">Connect each StayCrew property to Channex, then map Booking.com, Trip.com and Airbnb. Admin only.</p>' +
      "</div></header>"
    );
  }

  function infoBannerHtml(title, message) {
    return (
      '<div class="cm-banner cm-banner-info" role="status"><span class="cm-banner-icon">' + C.icon("info") + "</span>" +
      '<div class="cm-banner-body"><strong>' + C.escape(title) + "</strong><p>" + C.escape(message) + "</p></div></div>"
    );
  }

  function noticeHtml(notice) {
    if (!notice) return "";
    if (notice.kind === "warning") {
      return (
        '<div class="cm-banner cm-banner-warning cm-sync-note" role="status"><span class="cm-banner-icon">' +
        C.icon("alert") + "</span><span>" + C.escape(notice.text) + "</span></div>"
      );
    }
    if (notice.kind === "info") return infoBannerHtml("Channex is not configured", notice.text);
    if (notice.kind === "success") {
      return '<p class="cm-saved" role="status">' + C.icon("check") + "<span>" + C.escape(notice.text) + "</span></p>";
    }
    return C.errorBanner(notice.text);
  }

  function syncErrorHtml(property, now) {
    const detail = property.last_error ? String(property.last_error) : "Channex did not answer.";
    return C.errorBanner(lastFailedLabel(property.last_synced_at, now) + ": " + detail);
  }

  function actionButton(state, property, kind, label, iconName, primary, extra) {
    const id = String(property.property_id);
    const options = extra || {};
    const running =
      Boolean(options.running) || (state.action && state.action.propertyId === id && state.action.kind === kind);
    const disabled = running || Boolean(options.disabled);
    const content = running
      ? '<span role="status">' + C.escape(options.runningLabel || label + "...") + "</span>"
      : C.icon(iconName) + "<span>" + C.escape(label) + "</span>";
    return (
      '<button type="button" class="cm-btn' + (primary ? " primary" : "") + '" data-action="' + kind +
      '" data-property-id="' + C.escape(id) + '"' + (disabled ? " disabled" : "") + ">" + content + "</button>"
    );
  }

  function actionsHtml(state, property) {
    const linked = isLinked(property);
    const status = property.connection_status || "not_connected";
    const buttons = [];
    if (!linked) {
      buttons.push(actionButton(state, property, "connect", "Connect to Channex", "link", true));
      buttons.push(actionButton(state, property, "settings", "Settings", "edit", false));
    } else {
      if (status === "sync_error") {
        buttons.push(
          actionButton(state, property, "retry-sync", "Retry sync", "sync", true, { runningLabel: "Resyncing..." }),
        );
      } else {
        const otaOpen = Boolean(state.ota) && state.ota.propertyId === String(property.property_id);
        const otaLoading = otaOpen && state.ota.status === "loading";
        buttons.push(
          actionButton(state, property, "map-otas", "Map OTAs", "channels", true, {
            disabled: otaOpen,
            running: otaLoading,
            runningLabel: "Requesting...",
          }),
        );
      }
      buttons.push(
        actionButton(state, property, "resync", "365d Resync", "sync", false, { runningLabel: "Resyncing..." }),
      );
      if (!hasWebhook(property)) {
        buttons.push(
          actionButton(state, property, "register-webhook", "Register webhook", "link", false, {
            disabled: !callbackUrl(window.location),
            runningLabel: "Registering...",
          }),
        );
      }
      buttons.push(actionButton(state, property, "settings", "Settings", "edit", false));
    }
    const note =
      linked && !hasWebhook(property) && !callbackUrl(window.location)
        ? '<p class="cm-https-note">Webhook registration needs an https address</p>'
        : "";
    return '<div class="cm-property-actions">' + buttons.join("") + note + "</div>";
  }

  function otaPanelHtml(state, property) {
    const id = String(property.property_id);
    const ota = state.ota;
    const badge =
      ota.status === "ready"
        ? '<span class="pill cm-token-badge">' + C.icon("key") + "<span>One-time token ready</span></span>"
        : "";
    let body;
    if (ota.status === "loading") {
      body =
        '<div class="cm-loading" role="status"><span class="cm-skeleton"></span><span class="cm-skeleton"></span>' +
        '<p class="cm-loading-label">Requesting a one-time token from Channex...</p></div>';
    } else if (ota.status === "ready") {
      body =
        '<div class="cm-ota-frame-wrap"><iframe class="cm-ota-frame" src="' + C.escape(ota.iframeUrl) +
        '" title="' + C.escape("Channex channel mapping for " + property.name) +
        '" sandbox="allow-forms allow-scripts allow-same-origin allow-popups" referrerpolicy="no-referrer"></iframe></div>' +
        '<div class="cm-ota-actions"><button type="button" class="cm-btn" data-action="close-ota">' +
        C.icon("close") + "<span>Close</span></button></div>";
    } else if (ota.status === "unconfigured") {
      body = infoBannerHtml(
        "Channex is not configured",
        "Channex is not configured on the server. Ask the person who runs the server to set the Channex API key, then reload this page.",
      );
    } else {
      body =
        '<div class="cm-banner cm-banner-error" role="alert"><span class="cm-banner-icon">' + C.icon("alert") + "</span>" +
        '<div class="cm-banner-body"><strong>Could not load Channex</strong>' +
        "<p>Channex did not answer. Your property settings are safe. Try again.</p></div>" +
        '<button type="button" class="cm-btn primary" data-action="ota-retry" data-property-id="' + C.escape(id) + '">' +
        C.icon("sync") + "<span>Retry</span></button></div>";
    }
    return (
      '<section class="cm-ota-panel" aria-labelledby="cm-ota-title-' + C.escape(id) + '">' +
      '<div class="cm-ota-head"><div><h3 class="cm-ota-title" id="cm-ota-title-' + C.escape(id) + '">' +
      C.icon("channels") + "<span>" + C.escape("Channex Hosted Channels · " + property.name) + "</span></h3>" +
      '<p class="cm-ota-sub">Connect and map OTA channels in Channex. A one-time token signs you in, and it is valid for one use only.</p>' +
      "</div>" + badge + "</div>" + body + "</section>"
    );
  }

  function cardHtml(state, property) {
    const id = String(property.property_id);
    const status = property.connection_status || "not_connected";
    const notice = state.notices[id];
    const ota = state.ota && state.ota.propertyId === id ? otaPanelHtml(state, property) : "";
    return (
      '<article class="cm-property-card cm-property-' + C.escape(status) + '" data-property-card="' + C.escape(id) + '">' +
      '<div class="cm-property-top"><div class="cm-property-body">' +
      '<div class="cm-property-head"><h2 class="cm-property-name">' + C.icon("building") +
      "<span>" + C.escape(property.name) + "</span></h2>" + C.statusBadge(status) + "</div>" +
      '<p class="cm-property-meta">' + C.escape(propertySummary(property, state.now)) + "</p>" +
      '<p class="cm-property-ids">' + C.escape(idsLine(property)) + "</p>" +
      "</div>" + actionsHtml(state, property) + "</div>" +
      (status === "sync_error" ? syncErrorHtml(property, state.now) : "") +
      noticeHtml(notice) + ota + "</article>"
    );
  }

  function listHtml(state) {
    if (state.loading) return C.loading("Loading properties...");
    if (state.error) return C.errorBanner(state.error, "Retry");
    if (!state.properties.length) return C.empty("No properties yet", "Add a property in StayCrew first.");
    return '<div class="cm-property-list">' + state.properties.map((property) => cardHtml(state, property)).join("") + "</div>";
  }

  function fieldErrorHtml(id, error) {
    return error ? '<p class="cm-field-error" id="' + id + '-error">' + C.escape(error) + "</p>" : "";
  }

  function describedBy(id, error) {
    return error ? ' aria-invalid="true" aria-describedby="' + id + '-error"' : "";
  }

  function dialogCurrency(state) {
    const dialog = state.dialog;
    if (!dialog) return "AUD";
    let currency = String((dialog.form && dialog.form.currency) || "");
    if (!/^[A-Z]{3}$/.test(currency)) {
      const property = findProperty(state, dialog.propertyId);
      if (property && property.currency) currency = String(property.currency);
      else currency = "AUD";
    }
    return currency;
  }

  function textFieldHtml(id, label, name, value, error, attrs) {
    const extra = attrs || {};
    return (
      '<div class="cm-field' + (extra.wide ? " cm-field-wide" : "") + '"><label for="' + id + '">' + C.escape(label) + "</label>" +
      '<input id="' + id + '" name="' + name + '" type="text" value="' + C.escape(value) + '"' +
      (extra.maxlength ? ' maxlength="' + extra.maxlength + '"' : "") +
      ' autocomplete="' + (extra.autocomplete || "off") + '"' +
      (extra.initial ? " data-dialog-initial" : "") +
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

  function settingsFieldsHtml(form, errors, currency) {
    const rateLabel = "Base nightly rate (" + (currency || "AUD") + ")";
    return (
      textFieldHtml("cm-connect-currency", "Currency", "currency", form.currency, errors.currency, {
        maxlength: 3,
        initial: true,
      }) +
      textFieldHtml("cm-connect-timezone", "Timezone", "timezone", form.timezone, errors.timezone) +
      numberFieldHtml("cm-connect-rate", rateLabel, "base_rate", form.baseRate, errors.base_rate, {
        step: "0.01",
        min: "0.01",
        inputmode: "decimal",
      }) +
      numberFieldHtml("cm-connect-min", "Default minimum stay (nights)", "min_stay", form.minStay, errors.min_stay, {
        step: "1",
        min: "1",
        max: "365",
        inputmode: "numeric",
      })
    );
  }

  function linkFieldsHtml(form, errors) {
    return (
      textFieldHtml("cm-connect-property-id", "Channex Property ID", "channex_property_id", form.channexPropertyId, errors.channex_property_id, {
        wide: true,
        initial: true,
      }) +
      textFieldHtml("cm-connect-room-type-id", "Room Type ID", "channex_room_type_id", form.roomTypeId, errors.channex_room_type_id) +
      textFieldHtml("cm-connect-rate-plan-id", "Rate Plan ID", "channex_rate_plan_id", form.ratePlanId, errors.channex_rate_plan_id)
    );
  }

  function modeSwitchHtml(mode) {
    const option = (value, label) =>
      '<label class="cm-mode-option' + (mode === value ? " cm-mode-active" : "") + '">' +
      '<input type="radio" name="connect-mode" value="' + value + '" id="cm-connect-mode-' + value + '"' +
      (mode === value ? " checked" : "") + "><span>" + label + "</span></label>";
    return (
      '<fieldset class="cm-mode-switch"><legend class="visually-hidden">Connection mode</legend>' +
      option("create", "Create new in Channex") + option("link", "Link existing") + "</fieldset>"
    );
  }

  function infoNoteHtml() {
    return (
      '<div class="cm-banner cm-banner-info"><span class="cm-banner-icon">' + C.icon("info") + "</span>" +
      "<span>StayCrew creates 1 Property, 1 Room Type and 1 Rate Plan in Channex, then pushes 365 days of rates and availability.</span></div>"
    );
  }

  function dialogHtml(state) {
    if (!state.dialog) return "";
    const dialog = state.dialog;
    const property = findProperty(state, dialog.propertyId);
    const name = property ? property.name : "this property";
    const settingsMode = dialog.mode === "settings";
    const form = dialog.form;
    const errors = dialog.errors || {};
    const title = settingsMode ? "Settings" : "Connect " + name;
    const sub = settingsMode ? name : "StayCrew property to Channex";
    const modeSwitch = settingsMode ? "" : modeSwitchHtml(form.mode);
    const currency = dialogCurrency(state);
    const fields = settingsMode
      ? settingsFieldsHtml(form, errors, currency)
      : form.mode === "link"
        ? linkFieldsHtml(form, errors)
        : settingsFieldsHtml(form, errors, currency);
    const note = !settingsMode && form.mode === "create" ? infoNoteHtml() : "";
    const httpsNote =
      !settingsMode && !callbackUrl(window.location)
        ? '<p class="cm-dialog-note">Webhook registration needs an https address</p>'
        : "";
    const errorHtml = dialog.error
      ? dialog.errorKind === "info"
        ? infoBannerHtml("Channex is not configured", dialog.error)
        : C.errorBanner(dialog.error)
      : "";
    const submitLabel = settingsMode ? "Save settings" : "Connect to Channex";
    const submitIcon = settingsMode ? "check" : "link";
    const submitContent = dialog.submitting
      ? '<span role="status">' + (settingsMode ? "Saving..." : "Connecting...") + "</span>"
      : C.icon(submitIcon) + "<span>" + submitLabel + "</span>";
    return (
      '<div class="cm-dialog" data-dialog>' +
      '<div class="cm-dialog-box cm-connect-dialog" role="dialog" aria-modal="true" aria-labelledby="cm-connect-title" data-dialog-box>' +
      '<div class="cm-dialog-head"><div><h2 id="cm-connect-title">' + C.escape(title) + "</h2>" +
      '<p class="cm-dialog-sub">' + C.escape(sub) + "</p></div>" +
      '<button type="button" class="cm-dialog-close" data-action="close-dialog" aria-label="Close dialog">' +
      C.icon("close") + "</button></div>" +
      '<form class="cm-connect-form" data-form="connect" novalidate>' +
      errorHtml + modeSwitch + note +
      '<div class="cm-connect-fields">' + fields + "</div>" + httpsNote +
      '<div class="cm-dialog-actions">' +
      '<button type="button" class="cm-btn" data-action="close-dialog">Cancel</button>' +
      '<button type="submit" id="cm-connect-submit" class="cm-btn primary"' + (dialog.submitting ? " disabled" : "") + ">" +
      submitContent + "</button></div></form></div></div>"
    );
  }

  function pageRegions(state) {
    return {
      header: headerHtml(),
      list: listHtml(state),
      dialog: dialogHtml(state),
    };
  }

  function pageMarkup(regions) {
    const region = (key) =>
      '<div class="cm-region" data-cm-region="' + key + '">' + (regions ? regions[key] : "") + "</div>";
    return '<div class="cm-properties">' + region("header") + region("list") + region("dialog") + "</div>";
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
    let root = opts.root || doc.getElementById("cm-properties");
    if (!root) {
      root = doc.createElement("main");
      root.id = "cm-properties";
      doc.body.appendChild(root);
    }
    root.classList.add("cm-page");

    const state = {
      properties: [],
      loading: true,
      error: null,
      action: null,
      notices: {},
      dialog: null,
      dialogReturn: null,
      ota: null,
      now,
    };

    let listDirty = true;
    let dialogDirty = false;

    function captureFocus() {
      const active = doc.activeElement;
      if (!active || !active.tagName) return null;
      let key = null;
      if (active.id) key = "#" + active.id;
      else if (typeof active.getAttribute === "function") {
        const action = active.getAttribute("data-action");
        const propertyId = active.getAttribute("data-property-id");
        if (action && propertyId) key = '[data-action="' + action + '"][data-property-id="' + propertyId + '"]';
        else if (action) key = '[data-action="' + action + '"]';
        else if (propertyId) key = '[data-property-id="' + propertyId + '"]';
      }
      if (!key) return null;
      const info = { key: key, isText: false, start: null, end: null };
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

    function focusDialog() {
      const box = root.querySelector("[data-dialog-box]");
      if (!box) return;
      if (box.contains(doc.activeElement)) return;
      const initial = box.querySelector("[data-dialog-initial]") || box.querySelector("input, select, button");
      if (initial) initial.focus();
    }

    function trapDialogTab(event) {
      const box = root.querySelector("[data-dialog-box]");
      if (!box) return;
      const focusable = Array.from(
        box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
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

    function markListDirty() {
      if (state.ota && state.ota.status === "ready") return;
      listDirty = true;
    }

    function render() {
      if (win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
        win.StayCrew.setBreadcrumb("Properties & OTAs");
      }
      if (!root.dataset.cmRegions) {
        root.innerHTML = pageSkeletonHtml();
        root.dataset.cmRegions = "1";
      }
      const focus = captureFocus();
      // A dialog re-rendered from state must keep the values typed into its
      // inputs, so copy them into state first. The mode switch keeps the mode
      // the user just chose, not the one still shown in the old DOM.
      if (dialogDirty && state.dialog && root.querySelector("[data-dialog-box]")) {
        const input = readDialogForm();
        state.dialog.form = { ...state.dialog.form, ...input, mode: state.dialog.form.mode };
      }
      // The currency typed into the dialog field is picked up on the next
      // render; the label follows it then.
      if (state.dialog) {
        const currencyInput = root.querySelector("#cm-connect-currency");
        if (currencyInput) state.dialog.form.currency = String(currencyInput.value);
      }
      const regions = pageRegions(state);
      for (const key of REGION_KEYS) {
        const el = root.querySelector('[data-cm-region="' + key + '"]');
        if (!el) continue;
        if (key === "list" && !listDirty) continue;
        if (key === "dialog" && !dialogDirty) continue;
        const html = regions[key];
        if (el.innerHTML !== html) el.innerHTML = html;
      }
      listDirty = false;
      dialogDirty = false;
      restoreFocus(focus);
      if (state.dialog) focusDialog();
    }

    async function load() {
      state.loading = true;
      state.error = null;
      markListDirty();
      render();
      try {
        const payload = await api.get("/api/channel-manager/properties");
        state.properties = (payload && payload.properties) || [];
        state.error = null;
      } catch (error) {
        state.properties = [];
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        markListDirty();
        render();
      }
    }

    function setNotice(propertyId, kind, text) {
      state.notices[String(propertyId)] = { kind: kind, text: text };
    }

    function clearNotice(propertyId) {
      delete state.notices[String(propertyId)];
    }

    function readDialogForm() {
      const form = state.dialog ? state.dialog.form : {};
      const value = (id, fallback) => {
        const el = root.querySelector("#" + id);
        return el ? String(el.value) : String(fallback === undefined || fallback === null ? "" : fallback);
      };
      const checked = root.querySelector('input[name="connect-mode"]:checked');
      return {
        mode: checked ? checked.value : form.mode || "create",
        currency: value("cm-connect-currency", form.currency),
        timezone: value("cm-connect-timezone", form.timezone),
        baseRate: value("cm-connect-rate", form.baseRate),
        minStay: value("cm-connect-min", form.minStay),
        channexPropertyId: value("cm-connect-property-id", form.channexPropertyId),
        roomTypeId: value("cm-connect-room-type-id", form.roomTypeId),
        ratePlanId: value("cm-connect-rate-plan-id", form.ratePlanId),
      };
    }

    function focusFirstDialogError() {
      const box = root.querySelector("[data-dialog-box]");
      if (!box) return;
      const invalid = box.querySelector('[aria-invalid="true"]');
      if (invalid) invalid.focus();
    }

    function focusPropertyCardAction(propertyId) {
      const card = root.querySelector('[data-property-card="' + C.escape(String(propertyId)) + '"]');
      if (!card) return;
      const first = card.querySelector("button[data-action]");
      if (first) first.focus();
    }

    function openDialog(mode, propertyId) {
      const property = findProperty(state, propertyId);
      if (!property) return;
      closeOta();
      state.dialogReturn = {
        action: mode === "settings" ? "settings" : "connect",
        propertyId: String(propertyId),
      };
      state.dialog = {
        mode: mode,
        propertyId: String(propertyId),
        form: {
          mode: "create",
          currency: property.currency || "AUD",
          timezone: property.timezone || "Australia/Sydney",
          baseRate: rateText(property.base_rate),
          minStay: String(
            property.default_min_stay === null || property.default_min_stay === undefined
              ? 1
              : property.default_min_stay,
          ),
          channexPropertyId: property.channex_property_id || "",
          roomTypeId: property.channex_room_type_id || "",
          ratePlanId: property.channex_rate_plan_id || "",
        },
        errors: {},
        error: null,
        errorKind: null,
        submitting: false,
      };
      dialogDirty = true;
      render();
    }

    function closeDialog(options) {
      const settings = options || {};
      const returnFocus = state.dialogReturn;
      state.dialog = null;
      state.dialogReturn = null;
      dialogDirty = true;
      render();
      if (settings.focus !== false && returnFocus) {
        const selector =
          '[data-action="' + returnFocus.action + '"][data-property-id="' + returnFocus.propertyId + '"]';
        const el = root.querySelector(selector);
        if (el) el.focus();
      }
    }

    function switchMode(value) {
      if (!state.dialog) return;
      const input = readDialogForm();
      state.dialog.form = { ...state.dialog.form, ...input, mode: value };
      state.dialog.errors = {};
      state.dialog.error = null;
      state.dialog.errorKind = null;
      dialogDirty = true;
      render();
    }

    async function submitDialog() {
      if (!state.dialog || state.dialog.submitting) return;
      const dialog = state.dialog;
      const input = readDialogForm();
      state.dialog.form = { ...state.dialog.form, ...input, mode: state.dialog.form.mode };
      const settingsMode = dialog.mode === "settings";
      const result = validateConnect(settingsMode ? { ...input, mode: "create" } : input);
      state.dialog.errors = result.errors;
      state.dialog.error = null;
      state.dialog.errorKind = null;
      if (!result.ok) {
        dialogDirty = true;
        render();
        focusFirstDialogError();
        return;
      }
      state.dialog.submitting = true;
      dialogDirty = true;
      render();
      const propertyId = dialog.propertyId;
      let connectResult = null;
      try {
        await api.put(
          "/api/channel-manager/properties/" + encodeURIComponent(propertyId) + "/settings",
          result.settings,
        );
        if (!state.dialog || state.dialog !== dialog) return;
        if (!settingsMode) {
          const body = { ...result.connect };
          const callback = callbackUrl(win.location);
          if (callback) body.callback_url = callback;
          connectResult = await api.post(
            "/api/channel-manager/properties/" + encodeURIComponent(propertyId) + "/connect",
            body,
          );
        }
        if (!state.dialog || state.dialog !== dialog) return;
        closeDialog({ focus: false });
        if (connectResult && connectResult.sync_pending) {
          setNotice(propertyId, "warning", "Saved here. Channex has not received the change yet and will be retried.");
        } else {
          setNotice(propertyId, "success", settingsMode ? "Settings saved" : "Connected to Channex");
        }
        await load();
        focusPropertyCardAction(propertyId);
      } catch (error) {
        if (!state.dialog || state.dialog !== dialog) return;
        state.dialog.submitting = false;
        state.dialog.error = api.messageFor(error);
        state.dialog.errorKind = error && error.code === "channex_unconfigured" ? "info" : "error";
        dialogDirty = true;
        render();
      }
    }

    function closeOta() {
      if (!state.ota) return;
      state.ota = null;
      listDirty = true;
    }

    async function requestOtaToken(propertyId) {
      const id = String(propertyId);
      if (!state.ota || state.ota.propertyId !== id) return;
      state.ota.status = "loading";
      state.ota.iframeUrl = "";
      state.ota.error = null;
      listDirty = true;
      render();
      try {
        const payload = await api.post(
          "/api/channel-manager/properties/" + encodeURIComponent(id) + "/iframe-token",
          {},
        );
        if (!state.ota || state.ota.propertyId !== id) return;
        const url = payload && payload.iframe_url ? String(payload.iframe_url) : "";
        if (!url || !isHttpsUrl(url)) {
          state.ota.status = "error";
          state.ota.error = "Channex did not answer.";
        } else {
          state.ota.status = "ready";
          state.ota.iframeUrl = url;
        }
      } catch (error) {
        if (!state.ota || state.ota.propertyId !== id) return;
        if (error && error.code === "channex_unconfigured") {
          state.ota.status = "unconfigured";
          state.ota.error = api.messageFor(error);
        } else {
          state.ota.status = "error";
          state.ota.error = api.messageFor(error);
        }
      }
      listDirty = true;
      render();
    }

    function openOta(propertyId) {
      if (state.dialog) return;
      if (!findProperty(state, propertyId)) return;
      state.ota = { propertyId: String(propertyId), status: "loading", iframeUrl: "", error: null };
      requestOtaToken(propertyId);
    }

    async function runResync(propertyId, kind) {
      if (state.action) return;
      const id = String(propertyId);
      closeOta();
      clearNotice(id);
      state.action = { propertyId: id, kind: kind };
      markListDirty();
      render();
      try {
        const payload = await api.post(
          "/api/channel-manager/properties/" + encodeURIComponent(id) + "/resync",
          {},
        );
        state.action = null;
        if (payload && payload.sync_pending) {
          setNotice(id, "warning", "Saved here. Channex has not received the change yet and will be retried.");
        } else {
          setNotice(id, "success", "Resynced");
        }
        await load();
      } catch (error) {
        state.action = null;
        setNotice(id, error && error.code === "channex_unconfigured" ? "info" : "error", api.messageFor(error));
        markListDirty();
        render();
      }
    }

    async function runWebhook(propertyId) {
      if (state.action) return;
      const id = String(propertyId);
      const callback = callbackUrl(win.location);
      if (!callback) return;
      closeOta();
      clearNotice(id);
      state.action = { propertyId: id, kind: "register-webhook" };
      markListDirty();
      render();
      try {
        await api.post("/api/channel-manager/properties/" + encodeURIComponent(id) + "/webhook", {
          callback_url: callback,
        });
        state.action = null;
        setNotice(id, "success", "Webhook registered");
        await load();
      } catch (error) {
        state.action = null;
        setNotice(id, error && error.code === "channex_unconfigured" ? "info" : "error", api.messageFor(error));
        markListDirty();
        render();
      }
    }

    function onClick(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const action = target.closest("[data-action]");
      if (!action) return;
      const name = action.getAttribute("data-action");
      const propertyId = action.getAttribute("data-property-id");
      if (name === "retry") {
        load();
        return;
      }
      if (name === "connect") {
        openDialog("connect", propertyId);
        return;
      }
      if (name === "settings") {
        openDialog("settings", propertyId);
        return;
      }
      if (name === "map-otas") {
        openOta(propertyId);
        return;
      }
      if (name === "resync") {
        runResync(propertyId, "resync");
        return;
      }
      if (name === "retry-sync") {
        runResync(propertyId, "retry-sync");
        return;
      }
      if (name === "register-webhook") {
        runWebhook(propertyId);
        return;
      }
      if (name === "close-ota") {
        closeOta();
        render();
        return;
      }
      if (name === "ota-retry") {
        requestOtaToken(propertyId);
        return;
      }
      if (name === "close-dialog") {
        closeDialog();
      }
    }

    function onChange(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const radio = target.closest('input[name="connect-mode"]');
      if (!radio || !state.dialog) return;
      switchMode(radio.value);
    }

    function onSubmit(event) {
      const form = event.target && event.target.closest ? event.target.closest("[data-form]") : null;
      if (!form) return;
      event.preventDefault();
      if (form.getAttribute("data-form") === "connect") submitDialog();
    }

    function onKeydown(event) {
      if (!state.dialog) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
        return;
      }
      if (event.key === "Tab") trapDialogTab(event);
    }

    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
    root.addEventListener("submit", onSubmit);
    root.addEventListener("keydown", onKeydown);

    function destroy() {
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      root.removeEventListener("submit", onSubmit);
      root.removeEventListener("keydown", onKeydown);
    }

    return {
      state,
      load,
      render,
      destroy,
      openDialog,
      closeDialog,
      openOta,
      closeOta,
      requestOtaToken,
      runResync,
      runWebhook,
      submitDialog,
    };
  }

  window.ChannelManagerProperties = {
    shortenId,
    isLinked,
    hasWebhook,
    rateText,
    lastSyncedLabel,
    lastFailedLabel,
    propertySummary,
    idsLine,
    callbackUrl,
    validateConnect,
    pageHtml,
    mount,
  };
})();
