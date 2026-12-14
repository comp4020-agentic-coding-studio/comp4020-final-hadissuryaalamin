// S7 pending request and S8 incoming request (task T25). Purchasing approves,
// drops lines with a reason, rejects, and lowers confirmed quantities with
// optional evidence. Every record value is escaped before it reaches innerHTML.

(function () {
  const C = window.StocktakeComponents;
  const api = window.StocktakeApi;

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

  function money(price) {
    if (price === null || price === undefined) return "No price";
    return "$" + Number(price).toFixed(2);
  }

  function stockOf(line) {
    return (line.shelf || 0) + (line.storage || 0);
  }

  // FR-11 and FR-35: name each increase so the applied percentage is readable.
  function increaseLabel(line) {
    const parts = [];
    if ((line.high_to_pct || 0) > 0) parts.push("High TO +" + line.high_to_pct + "%");
    if ((line.cover_pct || 0) > 0) parts.push("Weekend cover +" + line.cover_pct + "%");
    return parts.join(" · ");
  }

  function parBreakdown(line) {
    if (line.par === null || line.par === undefined) return "No PAR";
    const parts = [];
    if ((line.high_to_pct || 0) > 0) parts.push("High TO " + line.high_to_pct + "%");
    if ((line.cover_pct || 0) > 0) parts.push("Weekend cover " + line.cover_pct + "%");
    return "PAR " + line.par + (parts.length ? " + " + parts.join(" + ") : "") + " = " + line.effective_par;
  }

  function usesPurchasingView(detail, role) {
    return Boolean(
      detail &&
        role === "purchasing" &&
        (detail.status === "pending" || detail.status === "incoming" || detail.status === "replaced"),
    );
  }

  function noticeHtml(notice) {
    if (!notice) return "";
    const kind = notice.kind === "success" ? "ok" : notice.kind === "error" ? "error" : "";
    return '<p class="status ' + kind + '" role="status">' + C.escape(notice.text) + "</p>";
  }

  function errorHtml(errors, field) {
    return errors[field] ? C.fieldError("st-error-" + field, errors[field]) : "";
  }

  function dropFormHtml(line, state) {
    const id = "st-drop-reason-" + line.id;
    const reason = state.dropForm === line.id ? state.dropReason : "";
    return (
      '<div class="st-drop-form">' +
      '<label for="' + id + '">Reason for dropping (required)</label>' +
      '<textarea id="' + id + '" data-drop-reason="' + C.escape(line.id) + '">' + C.escape(reason) + "</textarea>" +
      '<p class="st-note">Drop stays off until you type a reason.</p>' +
      errorHtml(state.errors, "drop") +
      '<div class="st-form-actions">' +
      '<button type="button" class="ghost" data-action="cancel-drop">Cancel</button>' +
      '<button type="button" class="primary" data-action="confirm-drop" data-line-id="' + C.escape(line.id) + '"' +
      (String(reason).trim() ? "" : " disabled") +
      ">Drop item</button>" +
      "</div></div>"
    );
  }

  function droppedHtml(line, reason) {
    return (
      '<div class="st-dropped">' +
      '<span class="pill st-status st-rejected">Dropped</span>' +
      "<p>Reason: " + C.escape(reason) + "</p>" +
      '<button type="button" class="ghost" data-action="restore-line" data-line-id="' + C.escape(line.id) + '">Restore item</button>' +
      "</div>"
    );
  }

  function setBreadcrumb(win, text) {
    if (win && win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
      win.StayCrew.setBreadcrumb(text);
    }
  }

  function lineIdentityHtml(line, options = {}) {
    const name = C.escape(line.name);
    const unit = line.count_unit ? C.escape(line.count_unit) : "";
    const category = line.category ? C.escape(line.category) : "";
    const meta = [unit, category].filter(Boolean).join(" · ");
    const photo = line.image_id
      ? '<img class="st-photo" src="/api/stocktake/images/' + encodeURIComponent(line.image_id) + '" alt="" loading="lazy" decoding="async">'
      : "";
    const increase = options.increase ? '<span class="st-increase">' + C.escape(options.increase) + "</span>" : "";
    return (
      '<div class="who-cell st-item">' + photo + "<span><strong>" + name + "</strong>" +
      (meta ? "<small>" + meta + "</small>" : "") + increase + "</span></div>"
    );
  }

  function pendingLineHtml(line, state, readOnly) {
    const dropped = state.drops[line.id];
    const dropForm = state.dropForm === line.id;
    const dropControl = readOnly
      ? ""
      : dropped
        ? droppedHtml(line, dropped)
        : dropForm
          ? dropFormHtml(line, state)
          : '<button type="button" class="ghost st-drop-button" data-action="open-drop" data-line-id="' + C.escape(line.id) + '">Drop</button>';
    return (
      '<article class="st-request-line st-purchasing-line" data-line-id="' + C.escape(line.id) + '">' +
      '<div class="st-purchasing-cell st-cell-item">' + lineIdentityHtml(line, { increase: increaseLabel(line) }) + "</div>" +
      '<div class="st-purchasing-cell st-cell-stock"><span class="st-qty-label">Stock</span><span class="st-qty-value">' +
      C.escape(stockOf(line)) + "</span>" +
      '<span class="st-shelf-note">Shelf ' + C.escape(line.shelf || 0) + " + storage " + C.escape(line.storage || 0) + "</span></div>" +
      '<div class="st-purchasing-cell st-cell-incoming"><span class="st-qty-label">Incoming</span><span class="st-qty-value">' +
      C.escape(line.incoming || 0) + "</span></div>" +
      '<div class="st-purchasing-cell st-cell-par"><span class="st-qty-label">PAR and increase</span>' +
      '<span class="st-qty-value st-par">' + C.escape(parBreakdown(line)) + "</span></div>" +
      '<div class="st-purchasing-cell st-cell-order"><span class="st-qty-label">Order</span><span class="st-qty-value st-order-value">' +
      C.escape(line.requested) + "</span></div>" +
      '<div class="st-purchasing-cell st-cell-price"><span class="st-qty-label">Unit price</span><span class="st-qty-value">' +
      C.escape(money(line.price)) + (line.price === null || line.price === undefined ? "" : " per " + C.escape(line.count_unit)) + "</span></div>" +
      (dropControl ? '<div class="st-purchasing-cell st-cell-action">' + dropControl + "</div>" : "") +
      "</article>"
    );
  }

  function adjustmentsHtml(line) {
    if (!line.adjustments || line.adjustments.length === 0) {
      return '<span class="st-muted st-no-adjustment">No adjustment</span>';
    }
    return (
      '<ul class="st-adjustments">' +
      line.adjustments
        .map(
          (adjustment) =>
            '<li class="st-adjustment">' +
            (adjustment.image_id
              ? '<a class="st-evidence-thumb" href="/api/stocktake/images/' + encodeURIComponent(adjustment.image_id) + '" target="_blank" rel="noopener">' +
                '<img src="/api/stocktake/images/' + encodeURIComponent(adjustment.image_id) + '" alt="Evidence photo" loading="lazy" decoding="async">' +
                "<span>Evidence photo</span></a>"
              : "") +
            '<div class="st-adjustment-text">' +
            '<p class="st-adj-title"><strong>Reduced from ' + C.escape(adjustment.from) + " to " + C.escape(adjustment.to) + "</strong></p>" +
            '<p class="st-adj-reason">Reason: ' + C.escape(adjustment.reason) + "</p>" +
            '<p class="st-note st-adj-note">Takes effect now. No second approval.</p>' +
            "</div>" +
            "</li>",
        )
        .join("") +
      "</ul>"
    );
  }

  function evidenceHtml(line, state) {
    const imageId = state.evidence[line.id];
    const status = state.evidenceState[line.id];
    if (status === "uploading") return '<p class="st-note" role="status">Uploading photo…</p>';
    if (status === "failed") return '<p class="status error" role="status">Upload failed. Try again.</p>';
    if (imageId) {
      return (
        '<div class="st-evidence-attached"><p><strong>Photo attached</strong></p>' +
        '<p class="st-note">Shown on the order with your reason.</p>' +
        '<button type="button" class="ghost" data-action="remove-evidence" data-line-id="' + C.escape(line.id) + '">Remove</button></div>'
      );
    }
    return '<p class="st-note">No photo attached.</p>';
  }

  function adjustFormHtml(line, state) {
    return (
      '<div class="st-adjust-form">' +
      '<p class="st-requested">Requested <strong>' + C.escape(line.requested) + "</strong></p>" +
      '<label for="st-adjust-quantity">New confirmed quantity</label>' +
      '<input id="st-adjust-quantity" type="number" inputmode="numeric" min="0" step="1" value="' +
      C.escape(state.adjustQuantity) + '">' +
      '<p class="st-note">Zero is allowed when nothing is coming.</p>' +
      errorHtml(state.errors, "adjustQuantity") +
      '<label for="st-adjust-reason">Reason (required)</label>' +
      '<input id="st-adjust-reason" type="text" value="' + C.escape(state.adjustReason) + '">' +
      errorHtml(state.errors, "adjustReason") +
      '<label for="st-adjust-evidence">Evidence image (optional)</label>' +
      '<input id="st-adjust-evidence" type="file" accept="image/jpeg" data-evidence-file="' + C.escape(line.id) + '">' +
      evidenceHtml(line, state) +
      '<div class="st-form-actions">' +
      '<button type="button" class="ghost" data-action="cancel-adjust">Cancel</button>' +
      '<button type="button" class="primary" data-action="save-adjust" data-line-id="' + C.escape(line.id) + '">Save</button>' +
      "</div></div>"
    );
  }

  function incomingLineHtml(line, state) {
    const adjustForm = state.adjustForm === line.id;
    const adjusted = Boolean(line.adjustments && line.adjustments.length > 0);
    const confirmedVal =
      line.confirmed !== null && line.confirmed !== undefined
        ? line.confirmed
        : line.expected !== null && line.expected !== undefined
          ? line.expected
          : "—";
    const control = line.finished
      ? '<p class="st-note">Finished</p>'
      : adjustForm
        ? adjustFormHtml(line, state)
        : '<button type="button" class="ghost st-adjust-button" data-action="open-adjust" data-line-id="' + C.escape(line.id) + '">Adjust quantity</button>';
    const badges =
      (line.finished ? '<span class="pill st-status st-received">Finished</span>' : "") +
      (adjusted ? '<span class="pill st-status st-pending st-adjusted">Adjusted</span>' : "");
    return (
      '<article class="st-request-line st-purchasing-line st-incoming-line" data-line-id="' + C.escape(line.id) + '">' +
      '<div class="st-purchasing-cell st-cell-item">' +
      '<div class="st-item-row">' + lineIdentityHtml(line, { increase: increaseLabel(line) }) +
      (badges ? '<div class="st-incoming-badges">' + badges + "</div>" : "") +
      "</div></div>" +
      '<div class="st-purchasing-cell st-cell-requested"><span class="st-qty-label">Requested</span><span class="st-qty-value">' +
      C.escape(line.requested) + "</span></div>" +
      '<div class="st-purchasing-cell st-cell-confirmed"><span class="st-qty-label">Confirmed</span><span class="st-qty-value' +
      (adjusted ? " st-confirmed-adjusted" : "") + '">' +
      C.escape(confirmedVal) + "</span></div>" +
      '<div class="st-purchasing-cell st-cell-adjustment' + (adjusted ? "" : " st-empty-adjustment") + '">' +
      adjustmentsHtml(line) + "</div>" +
      '<div class="st-purchasing-cell st-cell-action">' + control + "</div>" +
      "</article>"
    );
  }

  function rejectFormHtml(state) {
    return (
      '<div class="st-reject-form">' +
      '<label for="st-reject-reason">Reason for rejecting (required)</label>' +
      '<textarea id="st-reject-reason">' + C.escape(state.rejectReason) + "</textarea>" +
      errorHtml(state.errors, "reject") +
      '<div class="st-form-actions">' +
      '<button type="button" class="ghost" data-action="cancel-reject">Cancel</button>' +
      '<button type="button" class="primary" data-action="confirm-reject"' +
      (String(state.rejectReason).trim() ? "" : " disabled") +
      ">Reject request</button>" +
      "</div></div>"
    );
  }

  function replacedHtml(detail) {
    if (detail.latest_request_id) {
      return (
        '<div class="st-replaced">' +
        "<p>A newer count replaced this request. Open the latest.</p>" +
        '<button type="button" class="primary" data-action="open-latest">Open latest request</button>' +
        "</div>"
      );
    }
    return (
      '<div class="st-replaced">' +
      "<p>No newer request is pending. Return to Orders.</p>" +
      '<button type="button" class="ghost" data-action="back-to-orders">Return to Orders</button>' +
      "</div>"
    );
  }

  function decidedHtml(detail) {
    const who = detail.decided_by ? detail.decided_by.username : "someone";
    return (
      '<p class="st-note" role="status">Someone already decided this request. Status: ' +
      C.escape(detail.status) + ". Decided by " + C.escape(who) + ".</p>"
    );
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

  function detailHtml(detail, options = {}) {
    const state = {
      drops: options.drops || {},
      dropForm: options.dropForm === undefined ? null : options.dropForm,
      dropReason: options.dropReason || "",
      rejectForm: Boolean(options.rejectForm),
      rejectReason: options.rejectReason || "",
      adjustForm: options.adjustForm === undefined ? null : options.adjustForm,
      adjustQuantity: options.adjustQuantity || "",
      adjustReason: options.adjustReason || "",
      evidence: options.evidence || {},
      evidenceState: options.evidenceState || {},
      errors: options.errors || {},
      notice: options.notice || null,
    };
    const supplier = detail.supplier_name || "No supplier";
    const po = detail.po_number || "No PO number";
    const title = detail.po_number || supplier;
    const subLead = detail.po_number ? supplier : po;
    const lines = detail.lines || [];
    const itemCount = lines.length + (lines.length === 1 ? " item" : " items");
    const readOnly = Boolean(detail.read_only);
    const replaced = detail.status === "replaced";
    const decided = detail.status !== "pending" && detail.status !== "incoming" && !replaced;
    const allDropped = lines.length > 0 && lines.every((line) => state.drops[line.id]);
    const highTo = lines.some((line) => (line.high_to_pct || 0) > 0);
    const coverLine = lines.find((line) => (line.cover_pct || 0) > 0);
    const pending = detail.status === "pending";
    const pendingStyle = pending || replaced;
    const badge = readOnly
      ? '<span class="pill st-status st-no_supplier">Needs a supplier</span>'
      : pending
        ? '<span class="pill st-status st-pending">Pending approval</span>'
        : C.statusBadge(detail.status);

    const body = pendingStyle
      ? '<div class="st-purchasing-table">' +
        '<div class="st-purchasing-thead" aria-hidden="true">' +
        "<span>Item</span><span>Stock</span><span>Incoming</span><span>PAR and increase</span>" +
        "<span>Order</span><span>Unit price</span><span>Action</span></div>" +
        lines.map((line) => pendingLineHtml(line, state, readOnly || replaced)).join("") +
        "</div>"
      : '<div class="st-purchasing-table st-incoming-table">' +
        '<div class="st-purchasing-thead st-incoming-thead" aria-hidden="true">' +
        "<span>Item</span><span>Requested</span><span>Confirmed</span><span>Adjustment</span><span>Action</span></div>" +
        lines.map((line) => incomingLineHtml(line, state)).join("") +
        "</div>";

    const actions =
      (pending || replaced) && !readOnly
        ? '<div class="st-purchasing-actions">' +
          '<button type="button" class="ghost st-reject-trigger" data-action="open-reject">Reject</button>' +
          '<button type="button" class="primary" data-action="approve"' +
          (replaced || allDropped ? " disabled" : "") +
          ">Approve order</button>" +
          "</div>"
        : "";

    const banners =
      (readOnly
        ? '<div class="st-banner st-banner-danger st-readonly" role="note">' +
          '<span class="st-banner-icon" aria-hidden="true">i</span>' +
          "<span>Approval unavailable until the Admin assigns a supplier.</span></div>"
        : "") +
      (pendingStyle && highTo ? C.warningBanner("High TO is on") : "") +
      (pendingStyle && coverLine
        ? C.warningBanner("Weekend cover +" + coverLine.cover_pct + "% on " + supplier)
        : "");

    return (
      '<div class="st-request-detail st-purchasing">' +
      backButtonHtml() +
      '<div class="st-request-head">' +
      "<h1>" + C.escape(title) + "</h1>" +
      '<div class="st-request-subrow">' +
      '<p class="st-count-meta">' + C.escape(subLead) + " · Created " + C.escape(formatDate(detail.created_at)) +
      " · " + C.escape(itemCount) + "</p>" +
      '<div class="st-request-badges">' + badge + "</div>" +
      "</div></div>" +
      noticeHtml(state.notice) +
      errorHtml(state.errors, "general") +
      banners +
      (replaced ? replacedHtml(detail) : "") +
      (decided ? decidedHtml(detail) : "") +
      '<div class="st-request-lines">' + body + "</div>" +
      (state.rejectForm ? rejectFormHtml(state) : "") +
      actions +
      "</div>"
    );
  }

  function create(options = {}) {
    const doc = options.document || document;
    const win = options.window || window;
    const root = options.root;
    const role = options.role || "purchasing";
    const state = {
      detail: null,
      drops: {},
      dropForm: null,
      dropReason: "",
      rejectForm: false,
      rejectReason: "",
      adjustForm: null,
      adjustQuantity: "",
      adjustReason: "",
      evidence: {},
      evidenceState: {},
      errors: {},
      notice: null,
    };

    function paint() {
      if (state.detail) {
        setBreadcrumb(win, "Orders / " + (state.detail.po_number || state.detail.supplier_name || "No supplier"));
      }
      root.innerHTML = detailHtml(state.detail, { role, ...state });
    }

    function render(detail) {
      if (detail !== undefined) {
        state.detail = detail;
        state.drops = {};
        state.dropForm = null;
        state.dropReason = "";
        state.rejectForm = false;
        state.rejectReason = "";
        state.adjustForm = null;
        state.adjustQuantity = "";
        state.adjustReason = "";
        state.evidence = {};
        state.evidenceState = {};
        state.errors = {};
        state.notice = null;
      }
      paint();
    }

    function lineById(lineId) {
      return (state.detail.lines || []).find((line) => line.id === Number(lineId));
    }

    function openDrop(lineId) {
      state.dropForm = Number(lineId);
      state.dropReason = "";
      state.errors = {};
      paint();
    }

    function setDropReason(lineId, value) {
      state.dropReason = String(value === null || value === undefined ? "" : value);
      const button = root.querySelector('[data-action="confirm-drop"][data-line-id="' + Number(lineId) + '"]');
      if (button) button.disabled = !state.dropReason.trim();
    }

    function confirmDrop(lineId) {
      const reason = state.dropReason.trim();
      if (!reason) {
        state.errors = { drop: "Type a reason before dropping this item." };
        paint();
        return;
      }
      state.drops[Number(lineId)] = reason;
      state.dropForm = null;
      state.dropReason = "";
      state.errors = {};
      paint();
    }

    function restoreLine(lineId) {
      delete state.drops[Number(lineId)];
      paint();
    }

    function openReject() {
      state.rejectForm = true;
      state.errors = {};
      paint();
    }

    function setRejectReason(value) {
      state.rejectReason = String(value === null || value === undefined ? "" : value);
      const button = root.querySelector('[data-action="confirm-reject"]');
      if (button) button.disabled = !state.rejectReason.trim();
    }

    async function reload() {
      state.detail = await api.request("/api/stocktake/requests/" + encodeURIComponent(state.detail.id));
    }

    async function handleError(error, context = {}) {
      const code = error && error.code;
      const details = (error && error.details) || {};
      if (code === "request_replaced") {
        state.detail = {
          ...state.detail,
          status: "replaced",
          latest_request_id: details.latest_request_id === undefined ? null : details.latest_request_id,
        };
        state.drops = {};
        state.dropForm = null;
        state.rejectForm = false;
        state.adjustForm = null;
        state.notice = { kind: "info", text: "A newer count replaced this request." };
        paint();
        return;
      }
      if (code === "already_decided") {
        state.detail = {
          ...state.detail,
          status: details.status || "incoming",
          decided_by: details.decided_by || null,
        };
        state.drops = {};
        state.dropForm = null;
        state.rejectForm = false;
        state.adjustForm = null;
        state.notice = {
          kind: "info",
          text:
            "Someone already decided this request. Status: " +
            (details.status || "incoming") +
            ". Decided by " +
            (details.decided_by ? details.decided_by.username : "someone") +
            ".",
        };
        paint();
        return;
      }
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
      if (code === "image_unavailable") {
        if (context.lineId !== undefined) delete state.evidence[Number(context.lineId)];
        state.notice = {
          kind: "error",
          text: "That evidence photo can no longer be used. Upload the evidence photo again.",
        };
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
      state.notice = { kind: "error", text: api.messageFor(error) };
      paint();
    }

    async function approve() {
      if (!state.detail || state.detail.read_only) return;
      if (state.detail.status === "replaced") {
        state.errors = { general: "A newer count replaced this request." };
        paint();
        return;
      }
      const lines = state.detail.lines || [];
      const drops = Object.keys(state.drops).map((lineId) => ({
        line_id: Number(lineId),
        reason: state.drops[lineId],
      }));
      if (lines.length > 0 && drops.length >= lines.length) {
        state.errors = { general: "Keep at least one item, or reject the request." };
        paint();
        return;
      }
      try {
        state.detail = await api.request("/api/stocktake/requests/" + encodeURIComponent(state.detail.id) + "/approve", {
          method: "POST",
          body: { drops },
        });
        state.drops = {};
        state.dropForm = null;
        state.errors = {};
        state.notice = {
          kind: "success",
          text: "Order approved. Place it with the supplier outside StayCrew.",
        };
        paint();
        if (options.onChanged) options.onChanged(state.detail);
      } catch (error) {
        await handleError(error);
      }
    }

    async function confirmReject() {
      const reason = state.rejectReason.trim();
      if (!reason) {
        state.errors = { reject: "Type a reason before rejecting this request." };
        paint();
        return;
      }
      try {
        state.detail = await api.request("/api/stocktake/requests/" + encodeURIComponent(state.detail.id) + "/reject", {
          method: "POST",
          body: { reason },
        });
        state.rejectForm = false;
        state.rejectReason = "";
        state.errors = {};
        state.notice = { kind: "success", text: "Request rejected." };
        paint();
        if (options.onChanged) options.onChanged(state.detail);
      } catch (error) {
        await handleError(error);
      }
    }

    function openAdjust(lineId) {
      state.adjustForm = Number(lineId);
      state.adjustQuantity = "";
      state.adjustReason = "";
      state.errors = {};
      paint();
    }

    function setAdjustQuantity(value) {
      state.adjustQuantity = String(value === null || value === undefined ? "" : value);
    }

    function setAdjustReason(value) {
      state.adjustReason = String(value === null || value === undefined ? "" : value);
    }

    async function saveAdjust(lineId) {
      const line = lineById(lineId);
      if (!line) return;
      const raw = String(state.adjustQuantity).trim();
      if (raw === "") {
        state.errors = { adjustQuantity: "Enter the new confirmed quantity." };
        paint();
        return;
      }
      const quantity = Number(raw);
      if (!Number.isInteger(quantity) || quantity < 0) {
        state.errors = { adjustQuantity: "Enter a whole number of 0 or more." };
        paint();
        return;
      }
      if (quantity >= line.expected) {
        state.errors = { adjustQuantity: "The new quantity must be below " + line.expected + "." };
        paint();
        return;
      }
      const reason = state.adjustReason.trim();
      if (!reason) {
        state.errors = { adjustReason: "Type a reason for the reduction." };
        paint();
        return;
      }
      const body = { quantity, reason };
      if (state.evidence[line.id]) body.evidence_image_id = state.evidence[line.id];
      try {
        state.detail = await api.request(
          "/api/stocktake/requests/" + encodeURIComponent(state.detail.id) + "/lines/" + encodeURIComponent(line.id) + "/confirmed",
          { method: "PUT", body },
        );
        state.adjustForm = null;
        state.adjustQuantity = "";
        state.adjustReason = "";
        state.errors = {};
        state.notice = { kind: "success", text: "Quantity updated. It takes effect now, with no second approval." };
        paint();
        if (options.onChanged) options.onChanged(state.detail);
      } catch (error) {
        await handleError(error, { lineId: line.id });
      }
    }

    async function attachEvidence(lineId, file) {
      const id = Number(lineId);
      state.evidenceState[id] = "uploading";
      paint();
      try {
        const response = await win.fetch(
          "/api/stocktake/requests/" + encodeURIComponent(state.detail.id) + "/lines/" + encodeURIComponent(id) + "/evidence",
          {
            method: "POST",
            credentials: "same-origin",
            headers: { accept: "application/json", "content-type": "image/jpeg" },
            body: file,
          },
        );
        let body = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }
        if (!response.ok) throw new api.StocktakeApiError(response.status, body);
        state.evidence[id] = body.image_id;
        state.evidenceState[id] = "attached";
        paint();
      } catch (error) {
        state.evidenceState[id] = "failed";
        state.notice = { kind: "error", text: api.messageFor(error) };
        paint();
      }
    }

    function removeEvidence(lineId) {
      delete state.evidence[Number(lineId)];
      delete state.evidenceState[Number(lineId)];
      paint();
    }

    function handleClick(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const button = target.closest("[data-action]");
      if (!button) return;
      const action = button.getAttribute("data-action");
      const lineId = button.getAttribute("data-line-id");
      if (action === "open-drop") openDrop(lineId);
      else if (action === "cancel-drop") {
        state.dropForm = null;
        state.dropReason = "";
        state.errors = {};
        paint();
      } else if (action === "confirm-drop") confirmDrop(lineId);
      else if (action === "restore-line") restoreLine(lineId);
      else if (action === "open-reject") openReject();
      else if (action === "cancel-reject") {
        state.rejectForm = false;
        state.errors = {};
        paint();
      } else if (action === "confirm-reject") confirmReject();
      else if (action === "approve") approve();
      else if (action === "open-latest") {
        if (options.onOpenRequest) options.onOpenRequest(state.detail.latest_request_id);
      } else if (action === "back-to-orders") {
        if (!button.closest(".st-purchasing")) return;
        if (options.onBack) options.onBack();
      } else if (action === "open-adjust") openAdjust(lineId);
      else if (action === "cancel-adjust") {
        state.adjustForm = null;
        state.adjustQuantity = "";
        state.adjustReason = "";
        state.errors = {};
        paint();
      } else if (action === "save-adjust") saveAdjust(lineId);
      else if (action === "remove-evidence") removeEvidence(lineId);
    }

    function handleInput(event) {
      const target = event.target;
      if (!target) return;
      if (target.hasAttribute && target.hasAttribute("data-drop-reason")) {
        setDropReason(target.getAttribute("data-drop-reason"), target.value);
      } else if (target.id === "st-reject-reason") {
        setRejectReason(target.value);
      } else if (target.id === "st-adjust-quantity") {
        setAdjustQuantity(target.value);
      } else if (target.id === "st-adjust-reason") {
        setAdjustReason(target.value);
      }
    }

    async function handleChange(event) {
      const target = event.target;
      if (!target || !target.hasAttribute || !target.hasAttribute("data-evidence-file")) return;
      const file = target.files && target.files[0];
      if (!file) return;
      const lineId = target.getAttribute("data-evidence-file");
      let prepared = file;
      if (win.StocktakeImages && win.StocktakeImages.toJpeg) {
        try {
          prepared = await win.StocktakeImages.toJpeg(file, "evidence");
        } catch {
          prepared = file;
        }
      }
      await attachEvidence(lineId, prepared);
    }

    root.addEventListener("click", handleClick);
    root.addEventListener("input", handleInput);
    root.addEventListener("change", handleChange);

    return {
      state,
      render,
      paint,
      approve,
      confirmReject,
      openDrop,
      setDropReason,
      confirmDrop,
      restoreLine,
      openReject,
      setRejectReason,
      openAdjust,
      setAdjustQuantity,
      setAdjustReason,
      saveAdjust,
      attachEvidence,
      removeEvidence,
      handleClick,
      handleInput,
      handleChange,
      destroy() {
        root.removeEventListener("click", handleClick);
        root.removeEventListener("input", handleInput);
        root.removeEventListener("change", handleChange);
      },
    };
  }

  function mount(options = {}) {
    return create(options);
  }

  window.StocktakePurchasing = {
    usesPurchasingView,
    detailHtml,
    pendingLineHtml,
    incomingLineHtml,
    parBreakdown,
    increaseLabel,
    stockOf,
    create,
    mount,
  };
})();
