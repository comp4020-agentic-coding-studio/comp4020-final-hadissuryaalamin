// S5 count result (task T23). The saved submission response, grouped by
// supplier, with PO numbers and the shortages that wait for the next order day.

(function () {
  const C = window.StocktakeComponents;

  function formatDate(iso) {
    const date = new Date(String(iso) + "T00:00:00Z");
    return new Intl.DateTimeFormat("en-AU", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(date);
  }

  function requestHtml(request) {
    const supplier = request.supplier_name || "No supplier";
    const meta = request.lines.length + (request.lines.length === 1 ? " item" : " items") +
      (request.po_number ? " · " + request.po_number : "");
    const badge = request.supplier_name
      ? '<span class="pill st-status st-ok">Request created</span>'
      : '<span class="pill st-status st-no_supplier">Needs a supplier</span>';
    return (
      '<section class="card st-result-group" data-request-id="' + request.request_id + '">' +
      '<div class="st-result-head"><h2>' + C.escape(supplier) + "</h2><span>" + C.escape(meta) + "</span></div>" +
      badge +
      '<ul class="st-result-lines">' +
      request.lines
        .map(
          (line) =>
            '<li><span><strong>' + C.escape(line.name) + "</strong><small>" + C.escape(line.count_unit) + "</small></span>" +
            "<strong>Order " + C.escape(line.requested) + "</strong></li>",
        )
        .join("") +
      "</ul></section>"
    );
  }

  function waitingHtml(waiting) {
    if (!waiting || waiting.length === 0) return "";
    return (
      '<section class="card st-waiting"><h2>Waiting for the next order day</h2><ul>' +
      waiting
        .map(
          (item) =>
            '<li><span><strong>' + C.escape(item.name) + "</strong><small>" +
            C.escape(item.supplier_name || "No supplier") + " · " + C.escape(item.count_unit) + "</small></span>" +
            "<span>Order " + C.escape(item.shortage) + " on " + C.escape(formatDate(item.next_order_day)) + "</span></li>",
        )
        .join("") +
      "</ul></section>"
    );
  }

  function resultHtml(result, count, today) {
    const requests = result.requests || [];
    const waiting = result.waiting || [];
    const notice = requests.length > 0
      ? "Count submitted. " + requests.length + " requests were created for approval."
      : "Count submitted. No requests were created.";
    const noSupplier = requests.some((request) => !request.supplier_name);
    return (
      '<div class="st-count-head"><div><h1>Count result</h1>' +
      '<p class="st-count-meta">' + C.escape(formatDate(result.count_date)) +
      (today && today.is_order_day ? " · Order day" : "") + "</p></div>" +
      '<button type="button" class="primary st-result-done" data-action="done">Done</button></div>' +
      '<div class="st-banner" role="status"><span class="st-banner-icon" aria-hidden="true">i</span><span>' + C.escape(notice) + "</span></div>" +
      '<div class="st-result-grid">' + requests.map(requestHtml).join("") + "</div>" +
      waitingHtml(waiting) +
      (noSupplier ? '<p class="st-note">Waiting for the Admin to assign a supplier.</p>' : "") +
      '<div class="st-result-bar">' +
      C.actionBar('<button type="button" class="primary" data-action="done">Done</button>') +
      "</div>"
    );
  }

  window.StocktakeCountResult = { resultHtml, formatDate };
})();
