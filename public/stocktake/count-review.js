// S4 review (task T23). Readiness, every quantity, exactly three result labels
// and a way back to any row. The server owns the numbers; this page only shows
// the line fields it received.

(function () {
  const C = window.StocktakeComponents;

  const CHEV_RIGHT =
    '<svg class="st-btn-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="m9 6 6 6-6 6"/></svg>';

  function areas() {
    return window.StocktakeCountPhotos.AREAS;
  }

  function readiness(count, uploads = {}) {
    const missingItems = (count.lines || [])
      .filter((line) => !line.confirmed)
      .map((line) => ({ item_id: line.item_id, name: line.name }));
    const covered = new Set(
      (count.photos || []).filter((photo) => photo.image_id !== null).map((photo) => photo.area),
    );
    const unfinishedAreas = count.kind === "correction"
      ? []
      : areas()
          .filter((entry) => uploads[entry.area] === "uploading" || uploads[entry.area] === "failed")
          .map((entry) => entry.area);
    const unfinishedSet = new Set(unfinishedAreas);
    const missingAreas = count.kind === "correction"
      ? []
      : areas()
          .filter((entry) => !covered.has(entry.area) && !unfinishedSet.has(entry.area))
          .map((entry) => entry.area);
    return {
      missingItems,
      missingAreas,
      unfinishedAreas,
      ready: missingItems.length === 0 && missingAreas.length === 0 && unfinishedAreas.length === 0,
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
    const leading = key === "no_supplier" ? C.icon("warn") : key === "order" ? C.icon("cart") : C.icon("check");
    const note = line.no_par ? '<small class="st-no-par">No PAR</small>' : "";
    return '<span class="pill st-status st-' + key + '">' + leading + C.escape(label) + "</span>" + note;
  }

  function summaryChips(count) {
    const ok = count.lines.filter((line) => line.result === "ok").length;
    const order = count.lines.filter((line) => line.result === "order").length;
    const noSupplier = count.lines.filter((line) => line.result === "no_supplier").length;
    return (
      '<div class="st-review-chips">' +
      '<span class="pill st-status st-ok">' + C.icon("check") + ok + " OK</span>" +
      '<span class="pill st-status st-order">' + C.icon("cart") + order + " to order</span>" +
      '<span class="pill st-status st-no_supplier">' + C.icon("warn") + noSupplier + " no supplier</span>" +
      "</div>"
    );
  }

  function notices(count) {
    const items = [];
    if (count.high_to_on) items.push(C.infoBanner("High TO is on"));
    const cover = new Map();
    for (const line of count.lines) {
      if (!line.cover_pct) continue;
      const name = line.supplier_name || "No supplier";
      cover.set(name + "|" + line.cover_pct, { name, pct: line.cover_pct });
    }
    for (const entry of cover.values()) {
      items.push(C.infoBanner("Weekend cover +" + entry.pct + "% on " + entry.name));
    }
    if (items.length === 0) return "";
    return '<div class="st-review-banners">' + items.join("") + "</div>";
  }

  function missingHtml(missing) {
    if (!missing || missing.ready) return "";
    const rows = [];
    if (missing.missingItems && missing.missingItems.length > 0) {
      const shown = missing.missingItems.slice(0, 6);
      const extra = missing.missingItems.length - shown.length;
      const names = shown.map((item) => item.name).join(", ") + (extra > 0 ? " + " + extra + " more" : "");
      const firstId = missing.missingItems[0].item_id;
      rows.push(
        '<button type="button" class="st-fix-row" data-action="edit-item" data-item-id="' + firstId + '">' +
        '<span class="st-fix-text"><strong>Items not counted (' + missing.missingItems.length + ")</strong><small>" + C.escape(names) + "</small></span>" +
        '<span class="st-fix-go">Go to' + CHEV_RIGHT + "</span>" +
        "</button>",
      );
    }
    if (missing.missingAreas && missing.missingAreas.length > 0) {
      const n = missing.missingAreas.length;
      const names = missing.missingAreas.map((area) => window.StocktakeCountPhotos.areaLabel(area)).join(", ");
      rows.push(
        '<button type="button" class="st-fix-row" data-action="photos">' +
        '<span class="st-fix-text"><strong>' + n + (n === 1 ? " photo missing" : " photos missing") + "</strong><small>" + C.escape(names) + "</small></span>" +
        '<span class="st-fix-go">Go to' + CHEV_RIGHT + "</span>" +
        "</button>",
      );
    }
    if (missing.unfinishedAreas && missing.unfinishedAreas.length > 0) {
      const n = missing.unfinishedAreas.length;
      const names = missing.unfinishedAreas.map((area) => window.StocktakeCountPhotos.areaLabel(area)).join(", ");
      rows.push(
        '<button type="button" class="st-fix-row" data-action="photos">' +
        '<span class="st-fix-text"><strong>' + n + (n === 1 ? " photo not finished" : " photos not finished") + "</strong><small>" + C.escape(names) + "</small></span>" +
        '<span class="st-fix-go">Go to' + CHEV_RIGHT + "</span>" +
        "</button>",
      );
    }
    const correction = missing.correction
      ? '<p class="st-note">A correction does not need new photos.</p>'
      : "";
    return (
      '<section class="st-fix-section" role="alert">' +
      '<h2>Fix before submitting<span class="visually-hidden"> — Not ready to submit</span></h2>' +
      correction +
      '<div class="st-fix-list">' + rows.join("") + "</div>" +
      '<p class="st-note">Finish turns on when every item is confirmed and every photo is done.</p>' +
      "</section>"
    );
  }

  function fmtVal(value) {
    return value === null || value === undefined ? "—" : C.escape(value);
  }

  function rowHtml(line) {
    const supplier = line.supplier_name ? C.escape(line.supplier_name) : "No supplier";
    return (
      '<article class="st-review-row" data-item-id="' + line.item_id + '">' +
      '<div class="st-review-identity">' +
      "<strong>" + C.escape(line.name) + "</strong>" +
      '<small class="st-review-supplier">' + supplier + "</small>" +
      "</div>" +
      '<dl class="st-review-metrics">' +
      "<div><dt>Shelf</dt><dd>" + fmtVal(line.shelf) + "</dd></div>" +
      "<div><dt>Storage</dt><dd>" + fmtVal(line.storage) + "</dd></div>" +
      '<div class="st-metric-strong"><dt>On hand</dt><dd>' + fmtVal(line.on_hand) + "</dd></div>" +
      "<div><dt>Incoming</dt><dd>" + fmtVal(line.incoming) + "</dd></div>" +
      "<div><dt>PAR</dt><dd>" + fmtVal(line.effective_par) + "</dd></div>" +
      "</dl>" +
      '<div class="st-review-result">' + resultBadge(line) + "</div>" +
      '<div class="st-review-edit"><button type="button" class="st-edit-link" data-action="edit-item" data-item-id="' + line.item_id + '">Edit</button></div>' +
      "</article>"
    );
  }

  function reviewListHtml(count) {
    return (
      '<div class="st-review-list">' +
      '<div class="st-review-thead" aria-hidden="true">' +
      "<span>Item and supplier</span>" +
      '<span class="st-num">Shelf</span>' +
      '<span class="st-num">Storage</span>' +
      '<span class="st-num">On hand</span>' +
      '<span class="st-num">Incoming</span>' +
      '<span class="st-num">PAR</span>' +
      "<span>Result</span>" +
      '<span class="st-num">Edit</span>' +
      "</div>" +
      count.lines.map(rowHtml).join("") +
      "</div>"
    );
  }

  function reviewHtml(count, today, state = {}) {
    const missing = state.missing || readiness(count, state.uploads || {});
    const total = count.lines.length;
    const confirmed = count.lines.filter((line) => line.confirmed).length;
    const order = count.lines.filter((line) => line.result === "order").length;
    const noSupplier = count.lines.filter((line) => line.result === "no_supplier").length;
    const photosAdded = window.StocktakeCountPhotos.doneCount(count);
    const summary =
      '<p class="st-review-summary">' +
      order + (order === 1 ? " item" : " items") + " will be sent for approval, one request per supplier." +
      (noSupplier > 0
        ? " " + noSupplier + (noSupplier === 1 ? " item has" : " items have") + " no supplier and won't be ordered until the Admin assigns one."
        : "") +
      "</p>";
    const error = state.error
      ? '<p class="status error" role="alert">' + C.escape(state.error) + "</p>"
      : "";
    const canDiscard = count.kind === "correction" || total === 0;
    const submitDisabled = !missing.ready || state.saving;
    const submitAttrs = submitDisabled ? ' disabled aria-disabled="true"' : "";

    if (!missing.ready) {
      return (
        '<div class="st-count-head"><div><h1>Review count</h1>' +
        '<p class="st-count-meta">' + total + " items due · counted by " +
        C.escape(count.started_by ? count.started_by.username : "") + "</p></div>" +
        '<button type="button" class="primary st-s4-top-submit" data-action="submit"' + submitAttrs + ">Finish and send for approval</button></div>" +
        '<div class="st-s4-not-ready">' +
        '<section class="card st-review-stats">' +
        '<div class="st-review-stat"><strong>' + confirmed + " of " + total + "</strong><span>Items counted</span></div>" +
        (count.kind === "correction"
          ? ""
          : '<div class="st-review-stat"><strong>' + photosAdded + " of 9</strong><span>Photos added</span></div>") +
        "</section>" +
        error +
        missingHtml(missing) +
        '<details class="st-review-details"><summary>View all ' + total + " items</summary>" +
        reviewListHtml(count) +
        "</details>" +
        "</div>" +
        '<div class="st-action-bar st-s4-not-ready-bar">' +
        '<button type="button" class="primary" data-action="submit"' + submitAttrs + ">Finish and send for approval</button>" +
        (canDiscard ? '<button type="button" class="st-btn-outline" data-action="discard">Discard count</button>' : "") +
        "</div>"
      );
    }

    return (
      '<div class="st-count-head"><div><h1>Review count</h1>' +
      '<p class="st-count-meta">' + total + " items due · counted by " +
      C.escape(count.started_by ? count.started_by.username : "") + "</p></div></div>" +
      summaryChips(count) +
      notices(count) +
      error +
      reviewListHtml(count) +
      summary +
      '<div class="st-action-bar st-s4-ready-bar">' +
      (canDiscard ? '<button type="button" class="st-btn-outline" data-action="discard">Discard count</button>' : "") +
      '<button type="button" class="st-btn-outline st-s4-back" data-action="back">Back to counting</button>' +
      '<button type="button" class="primary st-s4-submit" data-action="submit"' + submitAttrs + ">Finish and send for approval</button>" +
      "</div>"
    );
  }

  window.StocktakeCountReview = { readiness, resultLabel, reviewHtml };
})();
