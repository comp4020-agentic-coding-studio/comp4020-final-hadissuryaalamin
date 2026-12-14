// S1 to S5 counting screens (tasks T22a, T22b and T23). The server owns every
// calculation: a save returns the line with its preview fields, and this page
// only renders them. Unsaved entries live in drafts.js until the server takes
// them, so a reload or a lost connection never loses typing. Photos, review and
// the saved result live in count-photos.js, count-review.js and count-result.js.

(function () {
  const C = window.StocktakeComponents;
  const D = window.StocktakeDrafts;

  function formatDate(iso) {
    const date = new Date(String(iso) + "T00:00:00Z");
    return new Intl.DateTimeFormat("en-AU", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(date);
  }

  function counted(count) {
    return count.lines.filter((line) => line.confirmed).length;
  }

  function progressText(count) {
    return counted(count) + " of " + count.lines.length + " counted";
  }

  const MENU_ICON =
    '<svg class="st-btn-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
    '<path d="M4 7h16M4 12h16M4 17h16"/></svg>';

  const SEARCH_ICON =
    '<svg class="st-btn-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

  const FILTER_ICON =
    '<svg class="st-btn-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M4 5h16l-6.5 7.5v5.5l-3 1.5v-7z"/></svg>';

  const CHEV_LEFT =
    '<svg class="st-btn-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="m15 6-6 6 6 6"/></svg>';

  const CHEV_RIGHT =
    '<svg class="st-btn-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="m9 6 6 6-6 6"/></svg>';

  const CHECK_CIRCLE_ICON =
    '<svg class="st-btn-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>';

  function progressHtml(count) {
    const total = count.lines.length;
    const done = counted(count);
    const pct = total ? Math.round((done / total) * 100) : 0;
    return (
      '<div class="st-progress">' +
      '<span class="st-progress-count"><strong>' + done + " of " + total + " counted</strong></span>" +
      '<div class="stat-bar" role="progressbar" aria-label="Counted items" aria-valuemin="0" aria-valuemax="' + total + '" aria-valuenow="' + done + '"><i style="width:' + pct + '%"></i></div>' +
      '<span class="st-progress-due">' + total + " items due</span>" +
      "</div>"
    );
  }

  function categories(count) {
    const groups = new Map();
    for (const line of count.lines) {
      const group = groups.get(line.category) || { name: line.category, counted: 0, total: 0 };
      group.total += 1;
      if (line.confirmed) group.counted += 1;
      groups.set(line.category, group);
    }
    return Array.from(groups.values());
  }

  function visibleLines(count, filter) {
    const query = String(filter.query || "").trim().toLowerCase();
    return count.lines.filter((line) => {
      if (filter.category && line.category !== filter.category) return false;
      if (filter.notCounted && line.confirmed) return false;
      if (query && !(line.name.toLowerCase().includes(query) || line.category.toLowerCase().includes(query))) return false;
      return true;
    });
  }

  function increaseLabels(line) {
    const labels = [];
    if (line.high_to_pct > 0) labels.push("High TO +" + line.high_to_pct + "%");
    if (line.cover_pct > 0) labels.push("Weekend cover +" + line.cover_pct + "%");
    return labels;
  }

  function parFormula(line) {
    if (line.par === null || line.par === undefined) return "No PAR set";
    const pct = (line.high_to_pct || 0) + (line.cover_pct || 0);
    return "PAR " + line.par + (pct > 0 ? " +" + pct + "%, rounded up" : "");
  }

  // Stock vs PAR card: status badge, green progress bar, On hand / Incoming /
  // Effective PAR rows with clear subtext, and a warm amber callout box when
  // the server says something must be ordered.
  function stockVsParHtml(line) {
    const hasOnHand = line.on_hand !== null && line.on_hand !== undefined;
    const onHand = hasOnHand ? line.on_hand : 0;
    const incoming = line.incoming === null || line.incoming === undefined ? 0 : line.incoming;
    const par = line.effective_par === null || line.effective_par === undefined ? 0 : line.effective_par;
    const order = line.preview_order === null || line.preview_order === undefined ? 0 : line.preview_order;
    const pct = !line.no_par && par > 0 ? Math.min(100, Math.round((onHand / par) * 100)) : 0;
    const statusBadge = line.no_par
      ? '<span class="st-badge st-closed">No PAR</span>'
      : order > 0 || (hasOnHand && par > 0 && onHand < par)
        ? '<span class="st-badge st-order">Below PAR</span>'
        : hasOnHand
          ? '<span class="st-badge st-ok">At PAR</span>'
          : "";
    const shelfVal = line.shelf === null || line.shelf === undefined ? null : line.shelf;
    const storageVal = line.storage === null || line.storage === undefined ? null : line.storage;
    const onHandSub = shelfVal !== null && storageVal !== null
      ? "Shelf " + shelfVal + " + Storage " + storageVal
      : "Enter Shelf and Storage";
    const incomingSub = incoming > 0 ? "On order" : "Nothing on order";
    const orderSub = incoming > 0
      ? "PAR " + par + " minus on hand " + onHand + " and incoming " + incoming
      : "PAR " + par + " minus on hand " + onHand;
    const orderCallout = line.no_par
      ? '<p class="st-note">No PAR. This item is counted but not ordered automatically.</p>'
      : order > 0
        ? '<div class="st-to-order" role="status"><div><span>To order</span><small>' + C.escape(orderSub) + "</small></div><strong>" + C.escape(order) + "</strong></div>"
        : '<p class="st-order st-order-none">To order <strong>0</strong></p>';
    const barSection = line.no_par
      ? ""
      : '<div class="stat-bar st-par-bar" role="progressbar" aria-label="Stock against PAR" aria-valuemin="0" aria-valuemax="' + C.escape(par) + '" aria-valuenow="' + C.escape(onHand) + '"><i style="width:' + pct + '%"></i></div>' +
        '<div class="st-par-caption"><strong>' + C.escape(onHand) + " of " + C.escape(par) + "</strong><span>Effective PAR " + C.escape(par) + "</span></div>";
    return (
      '<div class="st-preview-head"><h2>Stock vs PAR</h2>' + statusBadge + "</div>" +
      '<div class="st-preview">' +
      barSection +
      '<dl class="kv st-par-rows">' +
      "<div><dt><span>On hand</span><small>" + C.escape(onHandSub) + "</small></dt><dd>" + C.escape(onHand) + "</dd></div>" +
      "<div><dt><span>Incoming</span><small>" + C.escape(incomingSub) + "</small></dt><dd>" + C.escape(incoming) + "</dd></div>" +
      "<div><dt><span>Effective PAR</span><small>" + C.escape(parFormula(line)) + "</small></dt><dd>" + (line.no_par ? "—" : C.escape(par)) + "</dd></div>" +
      "</dl>" +
      orderCallout +
      "</div>"
    );
  }

  // The shared stepper has no field marker, so add one for the page's own
  // change and step handlers.
  function stepper(field, label, value, prefilled) {
    let html = C.stepper({ id: field, label, value })
      .replace('<input id="' + field + '"', '<input data-field="' + field + '" id="' + field + '"')
      .replace('data-step="-1"', 'data-step="-1" data-field="' + field + '"')
      .replace('data-step="1"', 'data-step="1" data-field="' + field + '"');
    if (prefilled) {
      html = html.replace('class="st-stepper"', 'class="st-stepper st-stepper-prefilled"');
    }
    return html;
  }

  function itemHeroHtml(line) {
    const increases = increaseLabels(line);
    const photo = line.image_id
      ? '<img class="st-hero-photo" src="/api/stocktake/images/' + encodeURIComponent(line.image_id) + '" alt="" loading="lazy" decoding="async">'
      : '<span class="st-photo-box st-hero-photo-empty" role="img" aria-label="No photo">' +
        C.icon("camera") +
        "<span>No photo</span></span>";
    const unitPart = line.count_unit ? " (" + C.escape(line.count_unit) + ")" : "";
    const supplier = line.supplier_name ? line.supplier_name : "No supplier";
    const parMeta = line.no_par || line.par === null || line.par === undefined ? "No PAR" : "PAR " + line.par;
    const pills = [
      line.category ? '<span class="st-badge st-ok">' + C.escape(line.category) + "</span>" : "",
      ...increases.map((label) => '<span class="st-badge st-order">' + C.escape(label) + "</span>"),
    ].filter(Boolean).join("");
    return (
      '<div class="st-item-hero">' +
      photo +
      '<div class="st-item-hero-info">' +
      '<h2 class="st-item-title">' + C.escape(line.name) + unitPart + "</h2>" +
      '<p class="st-item-sub">' + C.escape(supplier + " · " + parMeta) + "</p>" +
      (pills ? '<div class="st-item-pills">' + pills + "</div>" : "") +
      "</div></div>"
    );
  }

  function itemCardHtml(line, options = {}) {
    const draft = options.draft || null;
    const shelf = draft ? draft.shelf : line.shelf;
    const storage = draft ? draft.storage : line.storage;
    const prefilled = Boolean(line.from_last_count && !line.confirmed);
    const statusRow = prefilled
      ? '<div class="st-from-last">' +
        '<div class="st-from-last-text"><span class="st-badge st-closed">From last count</span><span>Confirm or edit to count it</span></div>' +
        '<button type="button" class="ghost st-confirm-inline" data-action="confirm" data-item-id="' + line.item_id + '">Confirm count</button>' +
        "</div>"
      : line.confirmed
        ? '<div class="st-from-last"><div class="st-from-last-text"><span class="st-badge st-ok">Counted</span><span>Confirmed for today</span></div></div>'
        : "";
    const unsaved = draft
      ? '<div class="st-unsaved" role="status"><p>Not saved. Your entry is kept on this device.</p>' +
        '<button type="button" class="danger" data-action="retry" data-item-id="' + line.item_id + '">Retry save</button></div>'
      : "";
    return (
      unsaved +
      '<section class="card st-item-card" data-item-id="' + line.item_id + '">' +
      itemHeroHtml(line) +
      statusRow +
      '<div class="st-fields">' + stepper("shelf", "Shelf", shelf, prefilled) + stepper("storage", "Storage", storage, prefilled) + "</div>" +
      "</section>" +
      '<section class="card st-preview-card">' + stockVsParHtml(line) + "</section>"
    );
  }

  function nextCardHtml(nextLine) {
    if (!nextLine) return "";
    return (
      '<button type="button" class="st-next" data-action="next">' +
      '<span class="st-next-text">Next <strong>' + C.escape(nextLine.name) + "</strong>" +
      (nextLine.count_unit ? ' <small class="st-next-unit">' + C.escape(nextLine.count_unit) + "</small>" : "") +
      "</span>" +
      '<span class="st-next-status">' + (nextLine.confirmed ? "Counted" : "Not counted") + CHEV_RIGHT + "</span>" +
      "</button>"
    );
  }

  function allItemRow(line, current) {
    const photo = line.image_id
      ? '<img class="st-photo" src="/api/stocktake/images/' + encodeURIComponent(line.image_id) + '" alt="" loading="lazy" decoding="async">'
      : '<span class="st-photo st-photo-empty st-all-thumb-empty" role="img" aria-label="No photo">' +
        C.icon("camera") +
        '<span class="st-all-thumb-label">No photo</span></span>';
    const check = line.confirmed ? '<span class="st-check" aria-label="Counted">✓</span>' : "";
    const status = line.confirmed ? "Counted" : line.from_last_count ? "From last count" : "Not counted";
    const chip = line.on_hand !== null && line.on_hand !== undefined && line.effective_par !== null && line.effective_par !== undefined
      ? '<span class="st-chip ' + (line.on_hand < line.effective_par ? "st-chip-low" : "st-chip-ok") + '">' +
        (line.on_hand < line.effective_par ? "↓ " : "") + C.escape(line.on_hand) + " / " + C.escape(line.effective_par) + "</span>"
      : '<span class="st-chip st-chip-none">Not counted</span>';
    return (
      '<button type="button" class="st-all-row" data-action="select-item" data-item-id="' + line.item_id + '" aria-current="' + (current ? "true" : "false") + '">' +
      '<span class="st-all-photo">' + photo + check + "</span>" +
      '<span class="st-all-text"><strong>' + C.escape(line.name) + '</strong><span class="st-all-meta"><span class="st-badge st-ok st-all-cat">' + C.escape(line.category) + "</span><span>" + status + "</span></span></span>" +
      chip +
      "</button>"
    );
  }

  function allItemsListHtml(count, filter, currentItemId) {
    const lines = visibleLines(count, filter);
    if (lines.length === 0) return C.empty("No items match", "Try another search or filter.");
    const groups = [];
    for (const line of lines) {
      let group = groups.find((item) => item.name === line.category);
      if (!group) {
        group = { name: line.category, lines: [] };
        groups.push(group);
      }
      group.lines.push(line);
    }
    return groups
      .map((group) => {
        const all = count.lines.filter((line) => line.category === group.name);
        const done = all.filter((line) => line.confirmed).length;
        return (
          '<section class="st-all-group"><h3>' + C.escape(group.name) + " <span>" + done + " of " + all.length + " counted</span></h3>" +
          group.lines.map((line) => allItemRow(line, line.item_id === currentItemId)).join("") +
          "</section>"
        );
      })
      .join("");
  }

  function allItemsHtml(count, filter, currentItemId) {
    return (
      '<div class="st-all-head">' +
      '<h2 class="st-all-title-text">All items</h2>' +
      '<button type="button" class="st-all-title-btn" data-action="all-items">All items</button>' +
      '<button type="button" class="ghost st-all-close" data-action="close-all">Close</button>' +
      "</div>" +
      '<div class="st-toolbar st-all-toolbar"><input id="st-search" type="search" aria-label="Search items" placeholder="Search items" value="' + C.escape(filter.query || "") + '">' +
      '<button type="button" class="st-missing-filter st-not-counted" data-action="not-counted" aria-pressed="' + (filter.notCounted ? "true" : "false") + '">Not counted</button></div>' +
      '<div id="st-all-list">' + allItemsListHtml(count, filter, currentItemId) + "</div>"
    );
  }

  function addableHtml(items) {
    if (!items || items.length === 0) return "";
    return (
      '<section class="st-addable"><h3>Add an item that is not due</h3>' +
      items
        .map(
          (item) =>
            '<div class="st-addable-row"><span><strong>' + C.escape(item.name) + "</strong><small>" + C.escape(item.category) + " · " + C.escape(item.count_unit) + "</small></span>" +
            '<button type="button" class="ghost" data-action="add-item" data-item-id="' + item.item_id + '">Add</button></div>',
        )
        .join("") +
      "</section>"
    );
  }

  function summaryHtml(today) {
    const open = today.open_count;
    let card;
    if (open) {
      card =
        '<section class="card st-summary-card"><h2>Count in progress</h2><p class="st-big">' + progressText(open) + "</p>" +
        progressHtml(open) + "<p>Started " + C.escape(formatDate(open.count_date)) + ".</p></section>";
    } else if (today.due_count > 0) {
      card =
        '<section class="card st-summary-card"><h2>Due today</h2><p class="st-big">' + today.due_count + " items</p>" +
        (today.is_order_day
          ? '<span class="st-badge st-ok">Order day</span>'
          : '<span class="st-badge st-closed">Not an order day</span>') +
        "<p>" +
        (today.is_order_day
          ? "Submitting the count creates a request for each supplier ordered today."
          : "No request is created today. Shortages wait for " + C.escape(formatDate(today.next_order_day)) + ".") +
        "</p></section>";
    } else if (today.next_kind === "correction") {
      card =
        '<section class="card st-summary-card"><h2>Today\'s count is submitted</h2>' +
        "<p>A correction starts empty and needs at least one item. Photos are not needed again.</p></section>";
    } else {
      card = '<section class="card">' + C.empty("Nothing is due today", "The next count appears on its due day.") + "</section>";
    }
    const incomingCount = today.undelivered ? today.undelivered.length : 0;
    const reminder = incomingCount > 0
      ? C.infoBanner(
          (incomingCount === 1 ? "1 order is" : incomingCount + " orders are") +
          " still incoming. Record anything that has arrived.",
        )
      : "";
    const canStart = Boolean(open) || today.due_count > 0 || today.next_kind === "correction";
    const label = open ? "Resume count" : today.next_kind === "correction" ? "Start correction" : "Start count";
    return (
      '<div class="st-s1-wrap">' +
      '<div class="st-count-head"><div><h1>Stock count</h1><p class="st-count-meta">' + C.escape(formatDate(today.date)) + "</p></div></div>" +
      card +
      reminder +
      '<div id="st-save-status"></div>' +
      (canStart
        ? '<div class="st-action-bar st-s1-bar"><button type="button" class="primary st-s1-start" data-action="start">' + label + "</button></div>"
        : "") +
      "</div>"
    );
  }

  function conflictHtml(conflict) {
    if (!conflict) return "";
    const local = conflict.local;
    const server = conflict.server;
    return (
      '<section class="card st-conflict" role="alert">' +
      "<h2>This item changed</h2>" +
      "<p>Your entry was not saved. Someone else changed this item, or a delivery arrived.</p>" +
      '<dl><div><dt>Your entry</dt><dd>Shelf ' + C.escape(local.shelf) + " · Storage " + C.escape(local.storage) + "</dd></div>" +
      "<div><dt>Saved on the server</dt><dd>Shelf " + C.escape(server.shelf) + " · Storage " + C.escape(server.storage) + "</dd></div></dl>" +
      '<div class="st-conflict-actions"><button type="button" class="primary" data-action="keep-mine" data-item-id="' + conflict.itemId + '">Keep my entry</button>' +
      '<button type="button" class="ghost" data-action="use-server" data-item-id="' + conflict.itemId + '">Use server value</button></div>' +
      "</section>"
    );
  }

  function saveStatusInner(saveState, message) {
    if (saveState === "saved" && message === undefined) {
      return '<p class="status ok st-save-inline" role="status" aria-live="polite">' + CHECK_CIRCLE_ICON + "<span>Saved</span></p>";
    }
    return C.saveStatus(saveState, message);
  }

  function countHtml(count, today, state) {
    const current = currentLineOf(count, state.currentItemId);
    const unsaved = Object.keys(state.drafts || {}).length > 0;
    const categoryHtml = categories(count)
      .map((group) => {
        const pressed = state.filter.category === group.name;
        const remaining = group.total - group.counted;
        return (
          '<button type="button" class="st-category" data-category="' + C.escape(group.name) + '" aria-pressed="' + pressed + '">' +
          '<span class="st-cat-info"><strong>' + C.escape(group.name) + "</strong><small>" + (remaining === 0 ? "All counted" : remaining + " not counted") + "</small></span>" +
          '<span class="st-cat-frac">' + group.counted + " of " + group.total + "</span></button>"
        );
      })
      .join("");
    const nextLine = current ? nextLineOf(count, current) : null;
    const main = current
      ? itemCardHtml(current, {
          highToOn: count.high_to_on,
          nextLine,
          draft: state.drafts && state.drafts[current.item_id],
        })
      : C.empty("No items yet", "Add an item from All items.");
    const actionsHtml =
      '<div class="st-action-bar st-count-actions">' +
      '<div class="st-count-nav-row">' +
      '<button type="button" class="st-btn-outline st-prev-btn" data-action="previous">' + CHEV_LEFT + "<span>Previous</span></button>" +
      '<button type="button" class="primary st-next-btn" data-action="confirm-next"><span>Confirm and next</span>' + CHEV_RIGHT + "</button>" +
      "</div>" +
      '<button type="button" class="st-btn-outline st-review-bar" data-action="review"' + (unsaved ? ' disabled aria-disabled="true"' : "") + ">Review count</button>" +
      "</div>";
    return (
      '<div class="st-toolbar st-count-toolbar">' +
      '<button type="button" class="st-tool-btn st-tool-search" style="order:2" data-action="search-items" aria-label="Search items">' + SEARCH_ICON + "</button>" +
      '<button type="button" class="st-tool-btn" style="order:1" data-action="all-items">' + MENU_ICON + "<span>All items</span></button>" +
      '<button type="button" class="st-tool-btn st-missing-filter" style="order:3" data-action="not-counted" aria-pressed="' + state.filter.notCounted + '">' + FILTER_ICON + "<span>Not counted</span></button>" +
      "</div>" +
      '<div class="st-count-head st-s2-head">' +
      '<div class="st-s2-title"><h1>Stock count</h1><p class="st-count-meta">' + C.escape(formatDate(count.count_date)) + (today.is_order_day ? " · Order day" : "") + "</p></div>" +
      '<div class="st-progress-wrap">' + progressHtml(count) + '<div id="st-save-status">' + saveStatusInner(state.saveState) + "</div>" +
      (unsaved ? '<p class="st-note st-unsaved-note" role="status">Save or retry your entries before reviewing.</p>' : "") +
      '<button type="button" class="st-btn-outline st-review-head" data-action="review"' + (unsaved ? ' disabled aria-disabled="true"' : "") + ">Review count</button></div>" +
      "</div>" +
      conflictHtml(state.conflict) +
      '<div class="st-count-layout">' +
      '<aside class="st-categories" aria-label="Categories"><h2 class="st-categories-head">Categories</h2>' + categoryHtml + "</aside>" +
      '<div class="st-count-main">' + main + actionsHtml + nextCardHtml(nextLine) + "</div>" +
      '<aside class="st-all-panel" data-open="' + state.allOpen + '" aria-label="All items">' + allItemsHtml(count, state.filter, state.currentItemId) + addableHtml(today.addable_items) + "</aside>" +
      "</div>"
    );
  }

  function currentLineOf(count, itemId) {
    return count.lines.find((line) => line.item_id === itemId) || count.lines[0] || null;
  }

  function nextLineOf(count, current) {
    const index = count.lines.findIndex((line) => line.item_id === current.item_id);
    return index >= 0 && index < count.lines.length - 1 ? count.lines[index + 1] : null;
  }

  function firstUncountedId(count) {
    const line = count.lines.find((item) => !item.confirmed) || count.lines[0];
    return line ? line.item_id : null;
  }

  function readQuantity(input) {
    if (!input) return null;
    const raw = String(input.value).trim();
    if (raw === "") return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  const PENDING_SUBMIT_KEY = "staycrew.stocktake.pending-submit";

  function mount(options = {}) {
    const doc = options.document || document;
    const root = options.root || doc.getElementById("stocktake-count");
    const api = options.api || window.StocktakeApi;
    const images = options.images || window.StocktakeImages;
    const drafts = options.drafts || D || null;
    const draftStorage = options.storage || (typeof window.localStorage === "undefined" ? null : window.localStorage);
    const session = options.sessionStorage || (typeof window.sessionStorage === "undefined" ? null : window.sessionStorage);
    const draftStore = drafts && draftStorage
      ? {
          read: () => drafts.read(draftStorage, state.count.id),
          write: (itemId, draft) => drafts.write(draftStorage, state.count.id, itemId, draft),
          remove: (itemId) => drafts.remove(draftStorage, state.count.id, itemId),
        }
      : null;
    const state = {
      today: null,
      count: null,
      currentItemId: null,
      filter: { category: null, query: "", notCounted: false },
      saveState: "saved",
      allOpen: false,
      drafts: {},
      conflict: null,
      view: "count",
      result: null,
      uploads: {},
      photoFiles: {},
      photoArea: null,
      missing: null,
      submitting: false,
      error: null,
    };
    let last = Promise.resolve();
    const track = (promise) => {
      last = promise.catch(() => {});
      return promise;
    };
    const settled = () => last;

    function findLine(itemId) {
      return state.count ? state.count.lines.find((line) => line.item_id === itemId) || null : null;
    }

    function currentLine() {
      return state.count ? currentLineOf(state.count, state.currentItemId) : null;
    }

    function replaceLine(line) {
      if (!state.count || !line) return;
      const index = state.count.lines.findIndex((item) => item.item_id === line.item_id);
      if (index === -1) state.count.lines.push(line);
      else state.count.lines[index] = line;
    }

    function hasUnsaved() {
      return Object.keys(state.drafts).length > 0;
    }

    function keepDraft(itemId, shelf, storage, revision) {
      state.drafts[itemId] = { shelf, storage, revision };
      if (draftStore) draftStore.write(itemId, state.drafts[itemId]);
    }

    function dropDraft(itemId) {
      delete state.drafts[itemId];
      if (draftStore) draftStore.remove(itemId);
    }

    function restoreDrafts() {
      state.drafts = {};
      state.conflict = null;
      if (!draftStore || !state.count) return;
      const stored = draftStore.read();
      for (const key of Object.keys(stored)) {
        const itemId = Number(key);
        if (findLine(itemId)) state.drafts[itemId] = stored[key];
        else draftStore.remove(itemId);
      }
      if (hasUnsaved()) state.saveState = "unsaved";
    }

    function syncShellChrome(saveState, message) {
      const shell = window.StayCrew;
      if (!shell) return;
      if (shell.setBreadcrumb) {
        const crumb = state.view === "result"
          ? "Count result"
          : state.view === "photos"
            ? "Count photos"
            : state.view === "review"
              ? "Review count"
              : "Stock count";
        shell.setBreadcrumb(crumb);
      }
      if (shell.setHeaderStatus) {
        if (state.view === "count" && state.count) {
          const st = saveState || state.saveState;
          if (st === "saving") shell.setHeaderStatus("Saving…", "saving");
          else if (st === "unsaved") shell.setHeaderStatus(message || "Not saved", "unsaved");
          else shell.setHeaderStatus("Saved", "saved");
        } else {
          shell.setHeaderStatus("");
        }
      }
    }

    function setSaveStatus(saveState, message) {
      const element = root.querySelector("#st-save-status");
      if (element) element.innerHTML = saveStatusInner(saveState, message);
      syncShellChrome(saveState, message);
    }

    let lastView = null;
    function render(renderOptions = {}) {
      if (!state.today) return;
      if (state.view !== lastView) {
        lastView = state.view;
        window.scrollTo(0, 0);
      }
      syncShellChrome();
      if (state.view === "result" && state.result) {
        root.innerHTML = window.StocktakeCountResult.resultHtml(state.result, state.count, state.today);
      } else if (state.view === "photos" && state.count) {
        root.innerHTML = window.StocktakeCountPhotos.photosHtml(state.count, { uploads: state.uploads });
      } else if (state.view === "review" && state.count) {
        root.innerHTML = window.StocktakeCountReview.reviewHtml(state.count, state.today, {
          missing: state.missing,
          saving: state.submitting,
          error: state.error,
          uploads: state.uploads,
        });
      } else {
        root.innerHTML = state.count ? countHtml(state.count, state.today, state) : summaryHtml(state.today);
      }
      if (renderOptions.focusField) {
        const input = root.querySelector('input[data-field="' + renderOptions.focusField + '"]');
        if (input) input.focus();
      }
    }

    function readPendingSubmit() {
      try {
        return session ? session.getItem(PENDING_SUBMIT_KEY) : null;
      } catch {
        return null;
      }
    }

    function writePendingSubmit(countId) {
      try {
        if (session) session.setItem(PENDING_SUBMIT_KEY, String(countId));
      } catch {
        // A blocked storage must not stop submission.
      }
    }

    function clearPendingSubmit() {
      try {
        if (session) session.removeItem(PENDING_SUBMIT_KEY);
      } catch {
        // Nothing to clear.
      }
    }

    async function load() {
      try {
        state.today = await api.request("/api/stocktake/today");
        const pending = readPendingSubmit();
        if (pending) {
          try {
            state.result = await api.request("/api/stocktake/counts/" + pending + "/submit", { method: "POST" });
            state.view = "result";
            clearPendingSubmit();
            render();
            return;
          } catch {
            clearPendingSubmit();
          }
        }
        state.count = state.today.open_count;
        state.currentItemId = state.count ? firstUncountedId(state.count) : null;
        state.view = "count";
        restoreDrafts();
        render();
      } catch (error) {
        root.innerHTML = '<section class="card">' + C.empty("Stocktake is unavailable", api.messageFor(error)) + "</section>";
      }
    }

    async function start() {
      try {
        const result = await api.request("/api/stocktake/counts", { method: "POST" });
        state.count = result;
        state.today.open_count = result;
        state.currentItemId = firstUncountedId(result);
        state.view = "count";
        state.result = null;
        restoreDrafts();
        render();
      } catch (error) {
        setSaveStatus("unsaved", api.messageFor(error));
      }
    }

    function openReview() {
      if (!state.count) return;
      state.missing = null;
      state.error = null;
      const toReview = state.view === "photos" || state.count.kind === "correction" || state.returnToReview;
      state.returnToReview = false;
      state.view = toReview ? "review" : "photos";
      render();
    }

    function editItem(itemId) {
      state.currentItemId = itemId;
      state.view = "count";
      state.returnToReview = true;
      render();
    }

    async function uploadPhoto(area, file) {
      if (!state.count || !file) return;
      const previous = window.StocktakeCountPhotos.photoFor(state.count, area);
      state.uploads[area] = "uploading";
      state.photoFiles[area] = file;
      render();
      try {
        const response = await window.StocktakeCountPhotos.upload(api, images, state.count.id, area, file);
        state.count.photos = response.photos;
        delete state.uploads[area];
        delete state.photoFiles[area];
        if (previous && previous.image_id !== null) {
          try {
            const removed = await window.StocktakeCountPhotos.remove(api, state.count.id, previous.image_id);
            state.count.photos = removed.photos;
          } catch {
            // The new photo is already attached; the old one is cleaned up later.
          }
        }
        render();
      } catch (error) {
        state.uploads[area] = "failed";
        render();
      }
    }

    function retryPhoto(area) {
      const file = state.photoFiles[area];
      if (file) return uploadPhoto(area, file);
      return Promise.resolve();
    }

    async function removePhoto(area) {
      if (!state.count) return;
      const photo = window.StocktakeCountPhotos.photoFor(state.count, area);
      if (!photo || photo.image_id === null) return;
      try {
        const response = await window.StocktakeCountPhotos.remove(api, state.count.id, photo.image_id);
        state.count.photos = response.photos;
        render();
      } catch (error) {
        state.error = api.messageFor(error);
        render();
      }
    }

    async function submit() {
      if (!state.count || state.submitting || state.result) return;
      state.submitting = true;
      state.error = null;
      writePendingSubmit(state.count.id);
      render();
      try {
        state.result = await api.request("/api/stocktake/counts/" + state.count.id + "/submit", { method: "POST" });
        state.submitting = false;
        state.view = "result";
        clearPendingSubmit();
        render();
      } catch (error) {
        state.submitting = false;
        state.view = "review";
        if (error.code === "count_incomplete") {
          state.missing = {
            missingItems: (error.details && error.details.missing_items) || [],
            missingAreas: (error.details && error.details.missing_areas) || [],
            ready: false,
            correction: state.count.kind === "correction",
          };
        }
        state.error = api.messageFor(error);
        render();
      }
    }

    async function doDiscard() {
      if (!state.count) return;
      try {
        await api.request("/api/stocktake/counts/" + state.count.id + "/discard", { method: "POST" });
        state.result = null;
        state.view = "count";
        await load();
      } catch (error) {
        state.error = api.messageFor(error);
        render();
      }
    }

    function discard() {
      if (!state.count) return;
      const dialog = C.dialog({
        title: "Discard this count?",
        body: "<p>The count and its photos are removed. Nothing else changes.</p>",
        actions: [{ label: "Keep count", value: "cancel" }, { label: "Discard count", value: "discard", primary: true }],
        onAction: (value) => {
          dialog.close();
          if (value === "discard") track(doDiscard());
        },
      });
      dialog.open();
    }

    async function done() {
      state.result = null;
      state.view = "count";
      await load();
    }

    async function saveLine(itemId, shelf, storage, focusField) {
      const line = findLine(itemId);
      if (!line || !state.count) return;
      setSaveStatus("saving");
      const revision = line.revision;
      try {
        const response = await api.request("/api/stocktake/counts/" + state.count.id + "/lines/" + itemId, {
          method: "PUT",
          body: { shelf, storage, revision },
        });
        replaceLine(response.line);
        dropDraft(itemId);
        state.conflict = null;
        state.saveState = "saved";
        render({ focusField });
      } catch (error) {
        keepDraft(itemId, shelf, storage, revision);
        state.saveState = "unsaved";
        if (error.code === "line_changed" && error.details && error.details.line) {
          state.conflict = { itemId, local: { shelf, storage, revision }, server: error.details.line };
          render({ focusField });
          return;
        }
        render({ focusField });
        setSaveStatus("unsaved", api.messageFor(error));
      }
    }

    async function retry(itemId) {
      const draft = state.drafts[itemId];
      if (!draft || !state.count) return;
      setSaveStatus("saving");
      try {
        const response = await api.request("/api/stocktake/counts/" + state.count.id + "/lines/" + itemId, {
          method: "PUT",
          body: { shelf: draft.shelf, storage: draft.storage, revision: draft.revision },
        });
        replaceLine(response.line);
        dropDraft(itemId);
        state.conflict = null;
        state.saveState = "saved";
        render();
      } catch (error) {
        if (error.code === "line_changed" && error.details && error.details.line) {
          state.conflict = { itemId, local: draft, server: error.details.line };
          state.saveState = "unsaved";
          render();
          return;
        }
        state.saveState = "unsaved";
        render();
        setSaveStatus("unsaved", api.messageFor(error));
      }
    }

    async function retryAll() {
      for (const itemId of Object.keys(state.drafts)) await retry(Number(itemId));
    }

    async function keepMine(itemId) {
      const conflict = state.conflict;
      if (!conflict || conflict.itemId !== itemId || !state.count) return;
      setSaveStatus("saving");
      try {
        const response = await api.request("/api/stocktake/counts/" + state.count.id + "/lines/" + itemId, {
          method: "PUT",
          body: { shelf: conflict.local.shelf, storage: conflict.local.storage, revision: conflict.server.revision },
        });
        replaceLine(response.line);
        dropDraft(itemId);
        state.conflict = null;
        state.saveState = "saved";
        render();
      } catch (error) {
        state.saveState = "unsaved";
        render();
        setSaveStatus("unsaved", api.messageFor(error));
      }
    }

    function useServer(itemId) {
      const conflict = state.conflict;
      if (!conflict || conflict.itemId !== itemId) return;
      replaceLine(conflict.server);
      dropDraft(itemId);
      state.conflict = null;
      state.saveState = "saved";
      render();
    }

    async function confirmLine(itemId) {
      if (!findLine(itemId) || !state.count) return;
      if (state.drafts[itemId]) {
        await retry(itemId);
        if (state.drafts[itemId]) return;
      }
      const line = findLine(itemId);
      if (!line) return;
      setSaveStatus("saving");
      try {
        const response = await api.request("/api/stocktake/counts/" + state.count.id + "/lines/" + itemId + "/confirm", {
          method: "POST",
          body: { revision: line.revision },
        });
        replaceLine(response.line);
        state.saveState = "saved";
        render();
      } catch (error) {
        state.saveState = "unsaved";
        if (error.code === "line_changed" && error.details && error.details.line) {
          state.conflict = {
            itemId,
            local: { shelf: line.shelf, storage: line.storage, revision: line.revision },
            server: error.details.line,
          };
          render();
          return;
        }
        setSaveStatus("unsaved", api.messageFor(error));
      }
    }

    async function addItem(itemId) {
      if (!state.count) return;
      try {
        const response = await api.request("/api/stocktake/counts/" + state.count.id + "/lines", {
          method: "POST",
          body: { item_id: itemId },
        });
        replaceLine(response.line);
        state.currentItemId = itemId;
        state.filter = { category: null, query: "", notCounted: false };
        state.allOpen = false;
        render();
      } catch (error) {
        setSaveStatus("unsaved", api.messageFor(error));
      }
    }

    function next() {
      if (!state.count) return;
      const index = state.count.lines.findIndex((line) => line.item_id === state.currentItemId);
      if (index >= 0 && index < state.count.lines.length - 1) {
        state.currentItemId = state.count.lines[index + 1].item_id;
        render();
      }
    }

    function previous() {
      if (!state.count) return;
      const index = state.count.lines.findIndex((line) => line.item_id === state.currentItemId);
      if (index > 0) {
        state.currentItemId = state.count.lines[index - 1].item_id;
        render();
      }
    }

    function selectItem(itemId) {
      state.currentItemId = itemId;
      state.allOpen = false;
      render();
    }

    function setFilter(patch) {
      Object.assign(state.filter, patch);
      render();
    }

    async function confirmAndNext() {
      const line = currentLine();
      if (!line) return;
      if (!line.confirmed) {
        await confirmLine(line.item_id);
        const updated = findLine(line.item_id);
        if (!updated || !updated.confirmed) return;
      }
      next();
    }

    function step(button) {
      const field = button.dataset.field;
      const input = root.querySelector('input[data-field="' + field + '"]');
      if (!input || !state.count) return;
      const current = readQuantity(input);
      const value = Math.max(0, (current === null ? 0 : current) + Number(button.dataset.step));
      input.value = String(value);
      const line = currentLine();
      if (!line) return;
      const shelf = readQuantity(root.querySelector('input[data-field="shelf"]'));
      const storage = readQuantity(root.querySelector('input[data-field="storage"]'));
      track(saveLine(line.item_id, shelf, storage, field));
    }

    function onClick(event) {
      const target = event.target && event.target.closest
        ? event.target.closest("[data-action], [data-step], [data-category]")
        : null;
      if (!target) return;
      if (target.dataset.step) {
        step(target);
        return;
      }
      if (target.dataset.category !== undefined) {
        state.filter.category = state.filter.category === target.dataset.category ? null : target.dataset.category;
        render();
        return;
      }
      const action = target.dataset.action;
      if (action === "start") track(start());
      else if (action === "all-items") {
        state.allOpen = !state.allOpen;
        render();
      } else if (action === "search-items") {
        state.allOpen = true;
        render();
        const search = root.querySelector("#st-search");
        if (search) search.focus();
      } else if (action === "close-all") {
        state.allOpen = false;
        render();
      } else if (action === "not-counted") {
        state.filter.notCounted = !state.filter.notCounted;
        render();
      } else if (action === "select-item") selectItem(Number(target.dataset.itemId));
      else if (action === "add-item") track(addItem(Number(target.dataset.itemId)));
      else if (action === "previous") previous();
      else if (action === "next") next();
      else if (action === "confirm") track(confirmLine(Number(target.dataset.itemId)));
      else if (action === "retry") track(retry(Number(target.dataset.itemId)));
      else if (action === "keep-mine") track(keepMine(Number(target.dataset.itemId)));
      else if (action === "use-server") useServer(Number(target.dataset.itemId));
      else if (action === "confirm-next") {
        const pending = last;
        track(pending.then(() => confirmAndNext()));
      }
      else if (action === "review") openReview();
      else if (action === "photos") {
        state.view = "photos";
        render();
      } else if (action === "back") {
        state.view = "count";
        render();
      } else if (action === "edit-item") editItem(Number(target.dataset.itemId));
      else if (action === "submit") track(submit());
      else if (action === "discard") discard();
      else if (action === "done") track(done());
      else if (action === "take-photo") {
        state.photoArea = target.dataset.area;
        const input = root.querySelector("#st-photo-input");
        if (input) input.click();
      } else if (action === "retry-photo") track(retryPhoto(target.dataset.area));
      else if (action === "remove-photo") track(removePhoto(target.dataset.area));
    }

    function onChange(event) {
      const target = event.target;
      if (target && target.id === "st-photo-input") {
        const file = target.files && target.files[0];
        const area = state.photoArea;
        target.value = "";
        if (file && area) track(uploadPhoto(area, file));
        return;
      }
      const input = target && target.closest ? target.closest("[data-field]") : null;
      if (!input || !state.count) return;
      const line = currentLine();
      if (!line) return;
      const shelf = readQuantity(root.querySelector('[data-field="shelf"]'));
      const storage = readQuantity(root.querySelector('[data-field="storage"]'));
      track(saveLine(line.item_id, shelf, storage, input.dataset.field));
    }

    function onInput(event) {
      if (!event.target || event.target.id !== "st-search" || !state.count) return;
      state.filter.query = event.target.value;
      const list = root.querySelector("#st-all-list");
      if (list) list.innerHTML = allItemsListHtml(state.count, state.filter, state.currentItemId);
    }

    const onOnline = () => {
      if (hasUnsaved()) track(retryAll());
    };
    window.addEventListener("online", onOnline);

    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
    root.addEventListener("input", onInput);

    return {
      state,
      load,
      start,
      saveLine,
      confirmLine,
      addItem,
      next,
      previous,
      selectItem,
      setFilter,
      render,
      retry,
      retryAll,
      keepMine,
      useServer,
      openReview,
      editItem,
      uploadPhoto,
      retryPhoto,
      removePhoto,
      submit,
      discard,
      done,
      hasUnsaved,
      settled,
    };
  }

  window.StocktakeCount = {
    mount,
    summaryHtml,
    itemCardHtml,
    allItemsHtml,
    allItemsListHtml,
    addableHtml,
    visibleLines,
    categories,
    counted,
    progressText,
    progressHtml,
    formatDate,
    readQuantity,
  };
})();