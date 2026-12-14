// Shared Stocktake markup helpers (task T21). Every value that comes from a
// record goes through escape() before it reaches innerHTML.

(function () {
  const ENTITIES = { "&": "\u0026amp;", "<": "\u0026lt;", ">": "\u0026gt;", '"': "\u0026quot;", "'": "\u0026#39;" };

  function escape(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, (char) => ENTITIES[char]);
  }

  // Crisp inline camera icon for photo placeholders. Decorative: the wrapping
  // element carries the accessible "No photo" name.
  const CAMERA_ICON =
    '<svg class="st-photo-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.6A1.5 1.5 0 0 1 9.97 3.7h4.06a1.5 1.5 0 0 1 1.27.7l1 1.6h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/>' +
    '<circle cx="12" cy="12.5" r="3.2"/>' +
    "</svg>";

  const WARN_ICON =
    '<svg class="st-status-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>' +
    '<path d="M12 9v4M12 17h.01"/>' +
    "</svg>";

  const CHECK_ICON =
    '<svg class="st-status-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="m5 12 4.5 4.5L19 7"/>' +
    "</svg>";

  const CART_ICON =
    '<svg class="st-status-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M1.5 5h1.7l2.2 11"/><path d="M4 9h16l-2 7H5.4"/><circle cx="8.5" cy="19.5" r="1.5"/><circle cx="16" cy="19.5" r="1.5"/>' +
    "</svg>";

  const INLINE_ICONS = {
    camera: CAMERA_ICON,
    warn: WARN_ICON,
    check: CHECK_ICON,
    cart: CART_ICON,
  };

  function icon(name) {
    return INLINE_ICONS[name] || "";
  }

  const STATUS_LABELS = {
    pending: "Pending",
    pending_approval: "Pending approval",
    approved: "Approved",
    incoming: "Incoming",
    received: "Received",
    closed: "Closed",
    rejected: "Rejected",
    replaced: "Replaced",
    short: "Short",
    ok: "OK",
    order: "Order",
    active: "Active",
    no_supplier: "No supplier",
  };

  function statusBadge(status, labelOverride) {
    const key = String(status === null || status === undefined ? "" : status).toLowerCase();
    const label = labelOverride !== undefined ? String(labelOverride) : STATUS_LABELS[key] || String(status === null || status === undefined ? "" : status);
    const leading = key === "no_supplier" ? WARN_ICON : "";
    return '<span class="pill st-status st-' + escape(key) + '">' + leading + escape(label) + "</span>";
  }

  function banner(message, variant) {
    const kind = variant === "amber" || variant === "warning" ? "st-banner-amber" : "st-banner-info";
    return (
      '<div class="st-banner ' + kind + '" role="note">' +
      '<span class="st-banner-icon" aria-hidden="true">i</span>' +
      "<span>" + escape(message) + "</span>" +
      "</div>"
    );
  }

  function infoBanner(message) {
    return banner(message, "info");
  }

  function warningBanner(message) {
    return banner(message, "amber");
  }

  function itemIdentity(item, options = {}) {
    const name = escape(item.name);
    const unit = item.count_unit ? escape(item.count_unit) : "";
    const category = item.category ? escape(item.category) : "";
    const meta = [unit, category].filter(Boolean).join(" · ");
    const photo = item.image_id
      ? '<img class="st-photo" src="/api/stocktake/images/' + encodeURIComponent(item.image_id) + '" alt="" loading="lazy" decoding="async">'
      : '<span class="st-photo st-photo-empty" role="img" aria-label="No photo">' +
        CAMERA_ICON +
        '<span class="st-photo-empty-label">No photo</span></span>';
    const increase = options.increase ? '<span class="st-increase">' + escape(options.increase) + "</span>" : "";
    return (
      '<div class="who-cell st-item">' + photo + "<span><strong>" + name + "</strong>" +
      (meta ? "<small>" + meta + "</small>" : "") + increase + "</span></div>"
    );
  }

  function quantityPreview(line) {
    const onHand = line.on_hand === null || line.on_hand === undefined ? 0 : line.on_hand;
    const incoming = line.incoming === null || line.incoming === undefined ? 0 : line.incoming;
    const par = line.effective_par === null || line.effective_par === undefined ? 0 : line.effective_par;
    const order = line.preview_order === null || line.preview_order === undefined ? 0 : line.preview_order;
    const pct = par > 0 ? Math.min(100, Math.round((onHand / par) * 100)) : 0;
    return (
      '<div class="st-preview">' +
      '<div class="stat-bar" role="progressbar" aria-label="Stock against PAR" aria-valuemin="0" aria-valuemax="' + escape(par) + '" aria-valuenow="' + escape(onHand) + '"><i style="width:' + pct + '%"></i></div>' +
      '<dl class="kv">' +
      "<div><dt>On hand</dt><dd>" + escape(onHand) + "</dd></div>" +
      "<div><dt>Incoming</dt><dd>" + escape(incoming) + "</dd></div>" +
      "<div><dt>Expected stock</dt><dd>" + escape(par) + "</dd></div>" +
      "</dl>" +
      '<p class="st-order">To order <strong>' + escape(order) + "</strong></p>" +
      "</div>"
    );
  }

  function saveStatus(state, message) {
    const states = { saving: ["Saving…", ""], saved: ["Saved", "ok"], unsaved: ["Not saved", "error"] };
    const entry = states[state] || [String(state === null || state === undefined ? "" : state), ""];
    const text = message === undefined ? entry[0] : message;
    return '<p class="status ' + entry[1] + '" role="status" aria-live="polite">' + escape(text) + "</p>";
  }

  function fieldError(id, message) {
    if (!message) return "";
    return '<p class="st-field-error" id="' + escape(id) + '" role="alert">' + escape(message) + "</p>";
  }

  function stepper(options) {
    const id = escape(options.id);
    const label = escape(options.label);
    const name = escape(options.name || options.id);
    const value = options.value === null || options.value === undefined ? "" : escape(options.value);
    const describedBy = options.describedBy ? ' aria-describedby="' + escape(options.describedBy) + '"' : "";
    return (
      '<div class="st-stepper">' +
      '<label for="' + id + '">' + label + "</label>" +
      '<div class="st-stepper-row">' +
      '<button type="button" class="ghost st-step" data-step="-1" aria-label="Decrease ' + label + '">−</button>' +
      '<input id="' + id + '" name="' + name + '" type="number" inputmode="numeric" min="0" step="1" value="' + value + '"' + describedBy + ">" +
      '<button type="button" class="primary st-step" data-step="1" aria-label="Increase ' + label + '">+</button>' +
      "</div></div>"
    );
  }

  function switchControl(options) {
    const name = options.name ? ' name="' + escape(options.name) + '"' : "";
    return (
      '<label class="st-switch">' +
      '<input type="checkbox" role="switch" id="' + escape(options.id) + '"' + name + (options.checked ? " checked" : "") + ">" +
      "<span>" + escape(options.label) + "</span>" +
      "</label>"
    );
  }

  function tabs(items, current) {
    return (
      '<div class="segmented st-tabs" role="group">' +
      items.map((item) => {
        const pressed = item.value === current;
        const count = item.count === undefined ? "" : ' <span class="st-count">' + escape(item.count) + "</span>";
        return '<button type="button" data-value="' + escape(item.value) + '" aria-pressed="' + (pressed ? "true" : "false") + '">' + escape(item.label) + count + "</button>";
      }).join("") +
      "</div>"
    );
  }

  function empty(title, note) {
    return '<div class="empty st-empty"><strong>' + escape(title) + "</strong>" + (note ? "<p>" + escape(note) + "</p>" : "") + "</div>";
  }

  function actionBar(html) {
    return '<div class="st-action-bar">' + html + "</div>";
  }

  function dialog(options) {
    const titleId = "st-dialog-title-" + Math.random().toString(36).slice(2, 8);
    const element = document.createElement("div");
    element.className = "st-dialog";
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-modal", "true");
    element.setAttribute("aria-labelledby", titleId);
    element.hidden = true;
    const actions = options.actions || [{ label: "Close" }];
    element.innerHTML =
      '<div class="st-dialog-box">' +
      '<div class="st-dialog-head"><h2 id="' + titleId + '">' + escape(options.title) + "</h2>" +
      '<button type="button" class="ghost st-dialog-close" aria-label="Close">×</button></div>' +
      '<div class="st-dialog-body">' + (options.body || "") + "</div>" +
      '<div class="st-dialog-actions">' +
      actions
        .map((action) => {
          const value = action.value === undefined ? action.label : action.value;
          return '<button type="button" class="' + (action.primary ? "primary" : "ghost") + '" data-value="' + escape(value) + '">' + escape(action.label) + "</button>";
        })
        .join("") +
      "</div></div>";

    let returnFocus = null;
    const focusables = () =>
      Array.from(element.querySelectorAll("button, input, select, textarea, [href], [tabindex]")).filter(
        (node) => !node.disabled && node.getAttribute("tabindex") !== "-1",
      );

    function close() {
      element.hidden = true;
      if (returnFocus && returnFocus.focus) returnFocus.focus();
      returnFocus = null;
    }

    function open() {
      returnFocus = document.activeElement;
      if (!element.isConnected) document.body.appendChild(element);
      element.hidden = false;
      const first = focusables()[0];
      if (first) first.focus();
    }

    element.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "Tab") return;
      const list = focusables();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    element.addEventListener("click", (event) => {
      const target = event.target;
      if (target === element || (target.classList && target.classList.contains("st-dialog-close"))) {
        close();
        return;
      }
      const button = target.closest ? target.closest("button[data-value]") : null;
      if (button && options.onAction) options.onAction(button.getAttribute("data-value"));
    });

    return { element, open, close };
  }

  function photoViewer(options) {
    return dialog({
      title: options.title || "Photo",
      body: '<img class="st-viewer-image" src="' + escape(options.src) + '" alt="' + escape(options.alt || "") + '">',
      actions: [{ label: "Close" }],
    });
  }

  window.StocktakeComponents = {
    escape,
    icon,
    statusBadge,
    banner,
    infoBanner,
    warningBanner,
    itemIdentity,
    quantityPreview,
    saveStatus,
    fieldError,
    stepper,
    switchControl,
    tabs,
    empty,
    actionBar,
    dialog,
    photoViewer,
  };
})();
