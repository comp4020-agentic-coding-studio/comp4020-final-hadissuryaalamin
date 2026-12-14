// S4 review (task T23). Readiness, every quantity, exactly three result labels
// and a way back to any row. The server owns the numbers; this page only shows
// the line fields it received.

(function () {
  const C = window.StocktakeComponents;

  function areas() {
    return window.StocktakeCountPhotos.AREAS;
  }

  function readiness(count) {
    const missingItems = (count.lines || [])
      .filter((line) => !line.confirmed)
      .map((line) => ({ item_id: line.item_id, name: line.name }));
    const covered = new Set(
      (count.photos || []).filter((photo) => photo.image_id !== null).map((photo) => photo.area),
    );
    const missingAreas = count.kind === "correction"
      ? []
      : areas().filter((entry) => !covered.has(entry.area)).map((entry) => entry.area);
    return {
      missingItems,
      missingAreas,
      ready: missingItems.length === 0 && missingAreas.length === 0,
      correction: count.kind === "correction",
    };
  }

  function resultLabel(line) {
    if (line.result === "no_supplier") return "No supplier";
    if (line.result === "order") {
      const quantity = line.preview_order === null || line.preview_order === undefined
        ? line.shortage
        : line.preview_order;
      return "Order " + (quantity === null || quantity === undefined ? 0 : quantity);
    }
    return "OK";
  }

  function resultBadge(line) {
    const label = resultLabel(line);
    const key = line.result === "no_supplier" ? "no_supplier" : line.result === "order" ? "order" : "ok";
    const note = line.no_par ? '<small class="st-no-par">No PAR</small>' : "";
    return '<span class="pill st-status st-' + key + '">' + C.escape(label) + "</span>" + note;
  }

  function summaryChips(count) {
    const ok = count.lines.filter((line) => line.result === "ok").length;
    const order = count.lines.filter((line) => line.result === "order").length;
    const noSupplier = count.lines.filter((line) => line.result === "no_supplier").length;
    return (
      '<div class="st-review-chips">' +
      '<span class="pill st-status st-ok">' + ok + " OK</span>" +
      '<span class="pill st-status st-order">' + order + " to order</span>" +
      '<span class="pill st-status st-no_supplier">' + noSupplier + " no supplier</span>" +
      "</div>"
    );
  }

  function notices(count) {
    const items = [];
    if (count.high_to_on) items.push('<div class="st-notice">High TO is on</div>');
    const cover = new Map();
    for (const line of count.lines) {
      if (!line.cover_pct) continue;
      const name = line.supplier_name || "No supplier";
      cover.set(name + "|" + line.cover_pct, { name, pct: line.cover_pct });
    }
    for (const entry of cover.values()) {
      items.push('<div class="st-notice">Weekend cover +' + entry.pct + "% on " + C.escape(entry.name) + "</div>");
    }
    return items.join("");
  }

  function missingHtml(missing) {
    if (!missing || missing.ready) return "";
    const shown = missing.missingItems.slice(0, 8);
    const extra = missing.missingItems.length - shown.length;
    const items = missing.missingItems.length
      ? '<div class="st-missing-group"><h3>Items not counted</h3><ul>' +
        shown
          .map(
            (item) =>
              '<li><button type="button" class="ghost" data-action="edit-item" data-item-id="' + item.item_id + '">' +
              C.escape(item.name) + "</button></li>",
          )
          .join("") +
        (extra > 0 ? '<li class="st-missing-more">+ ' + extra + " more</li>" : "") +
        "</ul></div>"
      : "";
    const photoAreas = missing.missingAreas.length
      ? '<div class="st-missing-group"><h3>Photos missing</h3><ul>' +
        missing.missingAreas
          .map(
            (area) =>
              '<li><button type="button" class="ghost" data-action="photos" data-area="' + area + '">' +
              C.escape(window.StocktakeCountPhotos.areaLabel(area)) + "</button></li>",
          )
          .join("") +
        "</ul></div>"
      : "";
    const correction = missing.correction
      ? '<p class="st-note">A correction does not need new photos.</p>'
      : "";
    return (
      '<section class="card st-missing" role="alert"><h2>Not ready to submit</h2>' +
      correction + items + photoAreas + "</section>"
    );
  }

  function rowHtml(line) {
    const supplier = line.supplier_name ? C.escape(line.supplier_name) : "No supplier";
    return (
      '<article class="st-review-row" data-item-id="' + line.item_id + '">' +
      '<div class="st-review-row-head">' +
      '<div class="st-review-identity">' +
      C.itemIdentity({ name: line.name, count_unit: line.count_unit, category: line.category, image_id: line.image_id }) +
      '<small class="st-review-supplier">' + supplier + "</small></div>" +
      '<div class="st-review-result"><span class="st-review-result-label">Result</span>' + resultBadge(line) + "</div>" +
      "</div>" +
      '<dl class="st-review-metrics">' +
      "<div><dt>Shelf</dt><dd>" + C.escape(line.shelf) + "</dd></div>" +
      "<div><dt>Storage</dt><dd>" + C.escape(line.storage) + "</dd></div>" +
      "<div><dt>On hand</dt><dd>" + C.escape(line.on_hand) + "</dd></div>" +
      "<div><dt>Incoming</dt><dd>" + C.escape(line.incoming) + "</dd></div>" +
      "<div><dt>PAR</dt><dd>" + C.escape(line.effective_par) + "</dd></div>" +
      "</dl>" +
      '<div class="st-review-row-foot"><button type="button" class="st-edit-link" data-action="edit-item" data-item-id="' + line.item_id + '">Edit</button></div>' +
      "</article>"
    );
  }

  function reviewHtml(count, today, state = {}) {
    const missing = state.missing || readiness(count);
    const order = count.lines.filter((line) => line.result === "order").length;
    const noSupplier = count.lines.filter((line) => line.result === "no_supplier").length;
    const photosAdded = (count.photos || []).filter((photo) => photo.image_id !== null).length;
    const summary =
      '<p class="st-review-summary">' + order + " items will be sent for approval, one request per supplier." +
      (noSupplier > 0
        ? " " + noSupplier + " items have no supplier and won't be ordered until the Admin assigns one."
        : "") +
      "</p>";
    const error = state.error
      ? '<p class="status error" role="alert">' + C.escape(state.error) + "</p>"
      : "";
    const canDiscard = count.kind === "correction" || count.lines.length === 0;
    const submitDisabled = !missing.ready || state.saving;
    return (
      '<div class="st-count-head"><div><h1>Review count</h1>' +
      '<p class="st-count-meta">' + count.lines.length + " items due · counted by " +
      C.escape(count.started_by ? count.started_by.username : "") + "</p></div></div>" +
      '<section class="card st-review-stats">' +
      '<div class="st-review-stat"><span>Items counted</span><strong>' + count.lines.length + "</strong></div>" +
      '<div class="st-review-stat"><span>Photos added</span><strong>' + photosAdded + "</strong></div>" +
      "</section>" +
      summaryChips(count) +
      notices(count) +
      error +
      missingHtml(missing) +
      '<div class="st-review-list">' + count.lines.map(rowHtml).join("") + "</div>" +
      summary +
      C.actionBar(
        '<button type="button" class="primary" data-action="submit"' + (submitDisabled ? ' disabled aria-disabled="true"' : "") + ">Finish and send for approval</button>" +
        '<button type="button" class="ghost" data-action="back">Back to counting</button>' +
        (canDiscard ? '<button type="button" class="ghost" data-action="discard">Discard count</button>' : ""),
      )
    );
  }

  window.StocktakeCountReview = { readiness, resultLabel, reviewHtml };
})();
