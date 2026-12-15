// Shared Channel Manager markup helpers (task T09). Every value that comes
// from a record goes through escape() before it reaches innerHTML.

(function () {
  const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

  function escape(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, (char) => ENTITIES[char]);
  }

  function icon(name, cls) {
    const stayCrew = window.StayCrew;
    if (!stayCrew || typeof stayCrew.icon !== "function") return "";
    return stayCrew.icon(name, cls);
  }

  // Status kinds and the icon each carries (mockups "Added for usability").
  const STATUS = {
    confirmed: { icon: "check", word: "Confirmed" },
    modified: { icon: "edit", word: "Modified" },
    cancelled: { icon: "close", word: "Cancelled" },
    conflict: { icon: "alert", word: "Conflict" },
    open: { icon: "check", word: "Open" },
    booked: { icon: "bed", word: "Booked" },
    blocked: { icon: "lock", word: "Blocked" },
    stop_sell: { icon: "ban", word: "Stop sell" },
    connected: { icon: "check", word: "Connected" },
    not_connected: { icon: "ban", word: "Not connected" },
    sync_error: { icon: "alert", word: "Sync error" },
    needs_mapping: { icon: "alert", word: "Needs mapping" },
    active: { icon: "check", word: "Active" },
    acknowledged: { icon: "check", word: "Acknowledged" },
  };

  function statusBadge(kind) {
    const key = String(kind === null || kind === undefined ? "" : kind);
    const def = STATUS[key] || { icon: "info", word: key };
    return '<span class="pill cm-status cm-' + escape(key) + '">' + icon(def.icon) + escape(def.word) + "</span>";
  }

  function otaBadge(name) {
    return '<span class="pill cm-ota">' + escape(name) + "</span>";
  }

  function empty(title, hint) {
    let html = '<div class="cm-empty"><span class="cm-empty-title">' + escape(title) + "</span>";
    if (hint) html += '<p class="cm-empty-hint">' + escape(hint) + "</p>";
    return html + "</div>";
  }

  function errorBanner(message, retryLabel) {
    let html = '<div class="cm-banner cm-banner-error" role="alert"><span class="cm-banner-icon">' + icon("alert") + "</span><span>" + escape(message) + "</span>";
    if (retryLabel) {
      html += '<button type="button" class="cm-btn cm-btn-secondary" data-action="retry">' + icon("sync") + "<span>" + escape(retryLabel) + "</span></button>";
    }
    return html + "</div>";
  }

  function loading(label) {
    return (
      '<div class="cm-loading" role="status">' +
      '<span class="cm-skeleton"></span>' +
      '<span class="cm-skeleton"></span>' +
      '<p class="cm-loading-label">' + escape(label) + "</p>" +
      "</div>"
    );
  }

  function money(amount, currency) {
    const value = Number(amount);
    const text = Number.isFinite(value) ? value.toFixed(2) : String(amount === null || amount === undefined ? "" : amount);
    return escape(currency || "AUD") + " " + text;
  }

  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function dateLabel(isoDate) {
    if (isoDate === null || isoDate === undefined || isoDate === "") return "";
    const match = /(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate));
    if (!match) return escape(isoDate);
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return DAYS[date.getUTCDay()] + " " + date.getUTCDate() + " " + MONTHS[date.getUTCMonth()];
  }

  function dateRange(start, end) {
    return dateLabel(start) + " – " + dateLabel(end);
  }

  function nights(n) {
    const count = Number(n) || 0;
    return count + " night" + (count === 1 ? "" : "s");
  }

  window.ChannelManagerComponents = {
    escape,
    icon,
    statusBadge,
    otaBadge,
    empty,
    errorBanner,
    loading,
    money,
    dateLabel,
    dateRange,
    nights,
  };
})();
