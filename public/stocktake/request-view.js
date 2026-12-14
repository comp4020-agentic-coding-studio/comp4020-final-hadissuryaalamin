// S10 request detail (task T24). Read-only view of one request: quantities,
// dropped lines, reduction reasons, evidence and the permanent timeline. Every
// record value goes through StocktakeComponents.escape before innerHTML.

(function () {
  const C = window.StocktakeComponents;

  function formatDate(iso) {
    if (!iso) return "";
    // en-AU inserts a comma ("Thu, 17 Dec"); the screens show "Thu 17 Dec".
    const parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Sydney",
      weekday: "short",
      day: "numeric",
      month: "short",
    }).formatToParts(new Date(iso));
    const part = (type) => (parts.find((entry) => entry.type === type) || {}).value || "";
    return part("weekday") + " " + part("day") + " " + part("month");
  }

  function money(price) {
    if (price === null || price === undefined) return "No price";
    return "$" + Number(price).toFixed(2);
  }

  function qtyCell(label, value, valueClass) {
    const shown = value === null || value === undefined ? "—" : value;
    const cls = valueClass ? "st-qty-value " + valueClass : "st-qty-value";
    return (
      '<span class="st-qty-label">' + label + "</span>" +
      '<span class="' + cls + '">' + C.escape(shown) + "</span>"
    );
  }

  // FR-11 and FR-35: name each increase so the applied percentage is readable.
  function increaseLabel(line) {
    const parts = [];
    if ((line.high_to_pct || 0) > 0) parts.push("High TO +" + line.high_to_pct + "%");
    if ((line.cover_pct || 0) > 0) parts.push("Weekend cover +" + line.cover_pct + "%");
    return parts.join(" · ");
  }

  function lineIdentityHtml(line) {
    const name = C.escape(line.name);
    const unit = line.count_unit ? C.escape(line.count_unit) : "";
    const noPrice = line.price === null || line.price === undefined ? "No price" : "";
    const meta = [unit, noPrice].filter(Boolean).join(" · ");
    const photo = line.image_id
      ? '<img class="st-photo" src="/api/stocktake/images/' + encodeURIComponent(line.image_id) + '" alt="" loading="lazy" decoding="async">'
      : "";
    const inc = increaseLabel(line);
    const increase = inc ? '<span class="st-increase">' + C.escape(inc) + "</span>" : "";
    return (
      '<div class="who-cell st-item">' + photo + "<span><strong>" + name + "</strong>" +
      (meta ? "<small>" + meta + "</small>" : "") + increase + "</span></div>"
    );
  }

  function adjustmentHtml(adjustment) {
    const thumb = adjustment.image_id
      ? '<a class="st-evidence-thumb" href="/api/stocktake/images/' + encodeURIComponent(adjustment.image_id) + '" target="_blank" rel="noopener">' +
        '<img src="/api/stocktake/images/' + encodeURIComponent(adjustment.image_id) + '" alt="Evidence photo" loading="lazy" decoding="async">' +
        "<span>Evidence photo</span></a>"
      : "";
    return (
      '<li class="st-adjustment">' +
      thumb +
      '<div class="st-adjustment-text">' +
      "<p><strong>Reduced from " + C.escape(adjustment.from) + " to " + C.escape(adjustment.to) + "</strong></p>" +
      '<p class="st-adj-reason">Reason: ' + C.escape(adjustment.reason) + "</p>" +
      "</div>" +
      "</li>"
    );
  }

  function lineHtml(line, detail) {
    const isDropped = Boolean(line.drop_reason);
    const approvedStatus = detail && ["incoming", "received", "closed"].includes(detail.status);
    const confirmedVal = isDropped
      ? null
      : line.confirmed !== null && line.confirmed !== undefined
        ? line.confirmed
        : approvedStatus && line.expected !== null && line.expected !== undefined
          ? line.expected
          : null;
    const receivedVal = isDropped ? null : line.received;
    const shortVal = isDropped ? null : line.short;
    const shortClass = !isDropped && Number(line.short) > 0 ? "st-short-value" : "";

    const dropped = isDropped
      ? '<div class="st-dropped-inline"><span class="pill st-status st-closed st-dropped-pill">Dropped</span>' +
        "<p>Reason: " + C.escape(line.drop_reason) + "</p></div>"
      : "";
    const adjustments = line.adjustments && line.adjustments.length
      ? '<ul class="st-adjustments">' + line.adjustments.map(adjustmentHtml).join("") + "</ul>"
      : "";
    const hasReason = Boolean(dropped || adjustments);
    const reason = hasReason
      ? '<div class="st-reason">' + dropped + adjustments + "</div>"
      : '<span class="st-muted st-no-changes">No changes</span>';

    return (
      '<tr class="st-request-line' + (isDropped ? " st-line-dropped" : "") + '">' +
      '<td class="st-cell-item">' + lineIdentityHtml(line) + "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Requested", line.requested) + "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Confirmed", confirmedVal) + "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Received", receivedVal) + "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Short", shortVal, shortClass) + "</td>" +
      '<td class="st-cell-reason' + (hasReason ? "" : " st-empty-reason") + '">' + reason + "</td>" +
      "</tr>"
    );
  }

  function timelineHtml(timeline) {
    const entries = (timeline || [])
      .map(
        (entry) =>
          "<li>" +
          '<span class="st-timeline-dot" aria-hidden="true"></span>' +
          '<div class="st-timeline-entry">' +
          '<p class="st-timeline-text">' + C.escape(entry.text) + "</p>" +
          '<small class="st-timeline-meta"><time datetime="' + C.escape(entry.at) + '">' + C.escape(formatDate(entry.at)) + "</time>" +
          (entry.by ? " · " + C.escape(entry.by.username) : "") + "</small>" +
          "</div>" +
          "</li>",
      )
      .join("");
    return '<section class="st-timeline"><h2>Timeline</h2><ol>' + entries + "</ol></section>";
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
    const supplier = detail.supplier_name || "No supplier";
    const po = detail.po_number || "No PO number";
    const title = detail.po_number || supplier;
    const subLead = detail.po_number ? supplier : po;
    const partly = detail.partly_received
      ? '<span class="pill st-status st-incoming">Partly received</span>'
      : "";
    const shortTotal = (detail.lines || []).reduce(
      (sum, line) => sum + (Number(line.short) || 0),
      0,
    );
    const shortBadge = shortTotal > 0
      ? '<span class="pill st-status st-short">Short ' + C.escape(shortTotal) + "</span>"
      : "";
    const readOnly = detail.read_only
      ? '<div class="st-banner st-banner-danger st-readonly" role="note">' +
        '<span class="st-banner-icon" aria-hidden="true">i</span>' +
        "<span>Read only. Admin must assign a supplier before this list can be ordered.</span></div>"
      : "";
    const reject = detail.reject_reason
      ? '<p class="st-reject">Reason: ' + C.escape(detail.reject_reason) + "</p>"
      : "";
    return (
      '<div class="st-request-detail">' +
      backButtonHtml() +
      '<div class="st-request-head">' +
      "<h1>" + C.escape(title) + "</h1>" +
      '<div class="st-request-subrow">' +
      '<p class="st-count-meta">' + C.escape(subLead) + " · Created " + C.escape(formatDate(detail.created_at)) + " · Read only</p>" +
      '<div class="st-request-badges">' + C.statusBadge(detail.status) + partly + shortBadge + "</div>" +
      "</div></div>" +
      readOnly +
      reject +
      '<div class="st-request-body">' +
      '<div class="st-request-table-wrap"><table class="st-request-table">' +
      "<thead><tr>" +
      '<th scope="col">Item</th>' +
      '<th scope="col">Requested</th>' +
      '<th scope="col">Confirmed</th>' +
      '<th scope="col">Received</th>' +
      '<th scope="col">Short</th>' +
      '<th scope="col">Reason and evidence</th>' +
      "</tr></thead>" +
      "<tbody>" + (detail.lines || []).map((line) => lineHtml(line, detail)).join("") + "</tbody>" +
      "</table></div>" +
      timelineHtml(detail.timeline) +
      "</div>" +
      "</div>"
    );
  }

  window.StocktakeRequestView = { detailHtml, lineHtml, timelineHtml, formatDate, money, increaseLabel };
})();
