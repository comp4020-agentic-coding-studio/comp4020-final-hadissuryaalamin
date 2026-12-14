// S13 High TO (task T28). One switch raises PAR for every item at the next
// count; each item keeps its own percentage and 0% leaves it unchanged. The
// saved PAR is never rewritten, so the list shows the saved and raised values.

(function () {
  const C = window.StocktakeComponents;

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  // Subtle magnifying glass that sits inside the search field.
  const SEARCH_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false">' +
    '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>';

  function raisedPar(par, pct) {
    if (par === null || par === undefined) return null;
    return Math.floor((Number(par) * (100 + Number(pct)) + 99) / 100);
  }

  function sinceLabel(since) {
    if (!since) return "";
    const date = new Date(since);
    if (Number.isNaN(date.getTime())) return "";
    return date.getUTCDate() + " " + MONTHS[date.getUTCMonth()];
  }

  function switchHtml(highTo) {
    const on = Boolean(highTo && highTo.on);
    const since = on ? sinceLabel(highTo.since) : "";
    return (
      '<section class="st-high-to-card">' +
      '<div class="st-high-to-copy"><h2>High TO</h2>' +
      '<p class="st-high-to-since">' + (on ? "On since " + C.escape(since) : "Off") + "</p>" +
      "<p>Switching on raises PAR for the next count. Remember to switch it off afterwards.</p></div>" +
      C.switchControl({ id: "st-high-to-switch", label: on ? "High TO on" : "High TO off", checked: on }) +
      "</section>"
    );
  }

  function filterItems(items, options) {
    const opts = options || {};
    const query = String(opts.query || "").trim().toLowerCase();
    return (items || []).filter((item) => {
      if (query && String(item.name).toLowerCase().indexOf(query) === -1) return false;
      if (opts.zeroOnly && Number(item.high_to_pct) !== 0) return false;
      return true;
    });
  }

  function raisedLabel(item, highToOn) {
    if (item.par === null || item.par === undefined) return "No PAR";
    const pct = highToOn ? Number(item.high_to_pct) : 0;
    return Number(item.par) + " to " + raisedPar(item.par, pct);
  }

  function rowHtml(item, catalogue, highToOn) {
    const categories = (catalogue && catalogue.categories) || [];
    const category = categories.find((entry) => Number(entry.id) === Number(item.category_id));
    const par = item.par === null || item.par === undefined ? "No PAR" : C.escape(item.par);
    const categoryPill = category
      ? '<span class="pill st-category-pill">' + C.escape(category.name) + "</span>"
      : "";
    return (
      '<tr class="st-high-to-row" data-item-id="' + C.escape(item.id) + '">' +
      '<td class="st-high-to-item" data-label="Item and category">' +
      '<strong class="st-high-to-name">' + C.escape(item.name) + "</strong>" + categoryPill + "</td>" +
      '<td class="st-high-to-par" data-label="PAR">' + par + "</td>" +
      '<td class="st-high-to-pct" data-label="High TO increase">' +
      '<span class="st-pct-field">' +
      '<input type="number" inputmode="numeric" min="0" max="100" step="1" value="' +
      C.escape(item.high_to_pct) + '" data-high-to-input="' + C.escape(item.id) +
      '" aria-label="High TO increase for ' + C.escape(item.name) + '">' +
      '<span class="st-pct-suffix" aria-hidden="true">%</span></span></td>' +
      '<td class="st-high-to-raised" data-label="Raised PAR">' +
      '<span class="st-raised">' + C.escape(raisedLabel(item, highToOn)) + "</span></td>" +
      "</tr>"
    );
  }

  function resultsHtml(catalogue, options) {
    const opts = options || {};
    const highToOn =
      opts.highToOn === undefined
        ? Boolean(catalogue && catalogue.high_to && catalogue.high_to.on)
        : Boolean(opts.highToOn);
    const filtered = filterItems(catalogue ? catalogue.items : [], opts);
    if (filtered.length === 0) return C.empty("No items", "Nothing matches these filters.");
    return (
      '<table class="st-table st-high-to-table"><thead><tr>' +
      "<th>Item and category</th><th>PAR</th><th>High TO increase</th><th>Raised PAR</th>" +
      "</tr></thead><tbody>" +
      filtered.map((item) => rowHtml(item, catalogue, highToOn)).join("") +
      "</tbody></table>"
    );
  }

  function listHtml(catalogue, options) {
    const opts = options || {};
    const highTo = (catalogue && catalogue.high_to) || { on: false, since: null };
    return (
      '<div class="st-high-to">' +
      switchHtml(highTo) +
      '<div class="st-toolbar st-high-to-toolbar">' +
      '<label class="st-search st-search-iconed">' +
      '<span class="st-search-icon" aria-hidden="true">' + SEARCH_ICON + "</span>" +
      '<input id="st-high-to-search" type="search" aria-label="Search items" placeholder="Search items" value="' +
      C.escape(opts.query || "") + '"></label>' +
      '<button type="button" class="st-missing-filter" data-action="filter-zero" aria-pressed="' +
      (opts.zeroOnly ? "true" : "false") + '">0% items</button>' +
      "</div>" +
      '<div id="st-high-to-results">' + resultsHtml(catalogue, opts) + "</div>" +
      '<p class="st-note">0% leaves the item unchanged.</p>' +
      "</div>"
    );
  }

  function saveSwitch(api, on) {
    return api.request("/api/stocktake/settings/high-to", { method: "PUT", body: { on: Boolean(on) } });
  }

  function savePct(api, item, pct) {
    const text = String(pct === null || pct === undefined ? "" : pct).trim();
    const value = Number(text);
    if (text === "" || !Number.isInteger(value) || value < 0 || value > 100) {
      return Promise.reject(new Error("Enter a whole number from 0 to 100."));
    }
    const input = window.StocktakeItemEditor.toInput(item, { high_to_pct: value });
    return api.request("/api/stocktake/items/" + encodeURIComponent(item.id), { method: "PUT", body: input });
  }

  window.StocktakeHighTo = {
    raisedPar,
    sinceLabel,
    switchHtml,
    filterItems,
    raisedLabel,
    rowHtml,
    resultsHtml,
    listHtml,
    saveSwitch,
    savePct,
  };
})();
