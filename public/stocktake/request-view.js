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

  function qtyCell(label, value) {
    const shown = value === null || value === undefined ? "—" : value;
    return (
      '<span class="st-qty-label">' + label + "</span>" +
      '<span class="st-qty-value">' + C.escape(shown) + "</span>"
    );
  }

  // FR-11 and FR-35: name each increase so the applied percentage is readable.
  function increaseLabel(line) {
    const parts = [];
    if ((line.high_to_pct || 0) > 0) parts.push("High TO +" + line.high_to_pct + "%");
    if ((line.cover_pct || 0) > 0) parts.push("Weekend cover +" + line.cover_pct + "%");
    return parts.join(" · ");
  }

  function adjustmentHtml(adjustment) {
    const evidence = adjustment.image_id
      ? '<a class="st-evidence" href="/api/stocktake/images/' + encodeURIComponent(adjustment.image_id) + '" target="_blank" rel="noopener">Evidence photo</a>'
      : "";
    return (
      '<li class="st-adjustment">' +
      "<p><strong>Reduced from " + C.escape(adjustment.from) + " to " + C.escape(adjustment.to) + "</strong></p>" +
      '<p class="st-note">Reason: ' + C.escape(adjustment.reason) + "</p>" +
      evidence +
      "</li>"
    );
  }

  function lineHtml(line) {
    const dropped = line.drop_reason
      ? '<div class="st-dropped"><span class="pill st-status st-rejected">Dropped</span>' +
        "<p>Reason: " + C.escape(line.drop_reason) + "</p></div>"
      : "";
    const adjustments = line.adjustments && line.adjustments.length
      ? '<ul class="st-adjustments">' + line.adjustments.map(adjustmentHtml).join("") + "</ul>"
      : "";
    const reason = dropped || adjustments
      ? '<div class="st-reason">' + dropped + adjustments + "</div>"
      : '<span class="st-muted">—</span>';
    return (
      '<tr class="st-request-line">' +
      '<td class="st-cell-item">' +
      C.itemIdentity(line, { increase: increaseLabel(line) }) +
      '<p class="st-price">' + C.escape(money(line.price)) + "</p>" +
      "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Requested", line.requested) + "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Confirmed", line.confirmed) + "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Received", line.received) + "</td>" +
      '<td class="st-cell-qty">' + qtyCell("Short", line.short) + "</td>" +
      '<td class="st-cell-reason">' + reason + "</td>" +
      "</tr>"
    );
  }

  function timelineHtml(timeline) {
    const entries = (timeline || [])
      .map(
        (entry) =>
          "<li>" +
          '<time datetime="' + C.escape(entry.at) + '">' + C.escape(formatDate(entry.at)) + "</time>" +
          "<p>" + C.escape(entry.text) + "</p>" +
          (entry.by ? "<small>" + C.escape(entry.by.username) + "</small>" : "") +
          "</li>",
      )
      .join("");
    return '<section class="st-timeline"><h2>Timeline</h2><ol>' + entries + "</ol></section>";
  }

  function detailHtml(detail, options = {}) {
    const supplier = detail.supplier_name || "No supplier";
    const po = detail.po_number || "No PO number";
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
      ? '<p class="st-readonly">Read only. Admin must assign a supplier before this list can be ordered.</p>'
      : "";
    const reject = detail.reject_reason
      ? '<p class="st-reject">Reason: ' + C.escape(detail.reject_reason) + "</p>"
      : "";
    return (
      '<div class="st-request-detail">' +
      '<div class="st-request-head"><div><h1>' + C.escape(supplier) + "</h1>" +
      '<p class="st-count-meta">' + C.escape(po) + " · Created " + C.escape(formatDate(detail.created_at)) + "</p></div>" +
      '<div class="st-request-badges">' + C.statusBadge(detail.status) + partly + shortBadge + "</div></div>" +
      readOnly +
      reject +
      '<div class="st-request-table-wrap"><table class="st-request-table">' +
      "<thead><tr>" +
      '<th scope="col">Item</th>' +
      '<th scope="col">Requested</th>' +
      '<th scope="col">Confirmed</th>' +
      '<th scope="col">Received</th>' +
      '<th scope="col">Short</th>' +
      '<th scope="col">Reason and evidence</th>' +
      "</tr></thead>" +
      "<tbody>" + (detail.lines || []).map(lineHtml).join("") + "</tbody>" +
      "</table></div>" +
      timelineHtml(detail.timeline) +
      "</div>"
    );
  }

  window.StocktakeRequestView = { detailHtml, lineHtml, timelineHtml, formatDate, money, increaseLabel };
})();
