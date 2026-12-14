// S15 count history and detail (task T29). Read-only for every Stocktake role.
// The list pages 30 counts at a time; the detail shows every line and all nine
// photo areas, including a placeholder for a photo deleted after 90 days.

(function () {
  const C = window.StocktakeComponents;
  const api = window.StocktakeApi;

  const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];

  function formatDate(value) {
    const date = new Date(String(value) + "T00:00:00.000Z");
    if (Number.isNaN(date.getTime())) return String(value);
    return WEEKDAYS[date.getUTCDay()] + " " + date.getUTCDate() + " " + MONTHS[date.getUTCMonth()];
  }

  function areas() {
    return window.StocktakeCountPhotos.AREAS;
  }

  function photoFor(count, area) {
    return window.StocktakeCountPhotos.photoFor(count, area);
  }

  function usablePhotos(count) {
    return areas().filter((entry) => {
      const photo = photoFor(count, entry.area);
      return photo !== null && photo.image_id !== null;
    }).length;
  }

  function listHtml(counts, selectedId) {
    const list = counts || [];
    if (list.length === 0) {
      return '<section class="st-history-list"><h2>Past counts</h2>' + C.empty("No counts yet", "Submitted counts appear here.") + "</section>";
    }
    const rows = list
      .map(
        (entry) =>
          '<button type="button" class="st-history-item" data-count-id="' + C.escape(entry.id) + '"' +
          (Number(entry.id) === Number(selectedId) ? ' aria-current="true"' : "") + ">" +
          "<strong>" + C.escape(formatDate(entry.count_date)) + "</strong>" +
          "<span>" + C.escape(entry.submitted_by ? entry.submitted_by.username : "") + " · " +
          C.escape(entry.line_count) + " items · " + C.escape(entry.photo_count) + " photos</span></button>",
      )
      .join("");
    return '<section class="st-history-list"><h2>Past counts</h2><div class="st-history-items">' + rows + "</div></section>";
  }

  function quantity(value) {
    return value === null || value === undefined ? "—" : C.escape(value);
  }

  function total(line) {
    if ((line.shelf === null || line.shelf === undefined) && (line.storage === null || line.storage === undefined)) {
      return "—";
    }
    return C.escape(Number(line.shelf || 0) + Number(line.storage || 0));
  }

  function linesHtml(count) {
    const lines = count.lines || [];
    if (lines.length === 0) return C.empty("No items", "This count has no lines.");
    return (
      '<div class="st-history-table-wrap">' +
      '<table class="st-table st-history-table"><thead><tr>' +
      '<th scope="col">Item</th><th scope="col">Shelf</th><th scope="col">Storage</th><th scope="col">Total</th>' +
      "</tr></thead><tbody>" +
      lines
        .map(
          (line) =>
            '<tr><td class="st-col-item" data-label="Item"><strong>' + C.escape(line.name) + "</strong>" +
            (line.count_unit ? "<small>" + C.escape(line.count_unit) + "</small>" : "") +
            '<span class="st-mobile-breakdown">Shelf ' + quantity(line.shelf) + " + storage " + quantity(line.storage) + "</span></td>" +
            '<td class="st-col-shelf" data-label="Shelf">' + quantity(line.shelf) + "</td>" +
            '<td class="st-col-storage" data-label="Storage">' + quantity(line.storage) + "</td>" +
            '<td class="st-col-total" data-label="Total">' + total(line) + "</td></tr>",
        )
        .join("") +
      "</tbody></table></div>"
    );
  }

  function photosHtml(count) {
    const cards = areas()
      .map((entry) => {
        const photo = photoFor(count, entry.area);
        let body;
        if (photo && photo.image_id !== null) {
          const src = "/api/stocktake/images/" + encodeURIComponent(photo.image_id);
          const title = entry.label + " photo";
          body = '<button type="button" class="st-area-photo-button" data-photo-src="' + C.escape(src) +
            '" data-photo-title="' + C.escape(title) + '">' +
            '<img class="st-area-photo" src="' + C.escape(src) + '" alt="' + C.escape(entry.label) +
            '" loading="lazy" decoding="async"></button>';
        } else if (photo && photo.expired) {
          body = '<span class="st-area-photo st-photo-expired">Photo deleted after 90 days</span>';
        } else {
          body = '<span class="st-area-photo" role="img" aria-label="No photo">No photo</span>';
        }
        return '<figure class="st-area-card">' + body + "<figcaption>" + C.escape(entry.label) + "</figcaption></figure>";
      })
      .join("");
    return '<section class="st-history-photos"><h3>Photos by area</h3><div class="st-area-grid">' + cards + "</div></section>";
  }

  function detailHtml(count) {
    if (!count) return C.empty("Choose a count", "Pick a past count to see its quantities and photos.");
    const submitter = count.submitted_by ? count.submitted_by.username : "";
    return (
      '<article class="st-history-detail">' +
      '<button type="button" class="ghost st-history-back" data-action="back-to-list">← Count history</button>' +
      "<h2>" + C.escape(formatDate(count.count_date)) + "</h2>" +
      '<p class="st-count-meta">Submitted by ' + C.escape(submitter) + " · " +
      C.escape((count.lines || []).length) + " items counted · " + usablePhotos(count) + " of 9 photos left</p>" +
      "<h3>Quantities</h3>" + linesHtml(count) + photosHtml(count) +
      "</article>"
    );
  }

  function pageHtml(state) {
    const error = state.error ? '<p class="status error" role="alert">' + C.escape(state.error) + "</p>" : "";
    const more = state.nextBefore
      ? '<button type="button" class="ghost" data-action="load-more">Load more counts</button>'
      : "";
    const subtitle = state.subtitle || "Read only";
    const detailClass = state.mobileDetailOpen ? " st-history-detail-open" : "";
    return (
      '<div class="st-history' + detailClass + '"><div class="st-history-head"><div><h1>Count history</h1>' +
      '<p class="st-count-meta">' + C.escape(subtitle) + "</p></div></div>" + error +
      '<div class="st-history-layout"><div class="st-history-list-col">' +
      listHtml(state.counts, state.selectedId) + more + "</div>" +
      '<div class="st-history-panel">' + detailHtml(state.detail) + "</div></div>" +
      '<p class="st-history-note">Photos are kept for 90 days. The count and its quantities stay.</p></div>'
    );
  }

  function mount(options) {
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    const root = opts.root || doc.getElementById("stocktake-history");
    const state = {
      counts: [],
      selectedId: null,
      detail: null,
      nextBefore: null,
      loading: false,
      error: null,
      mobileDetailOpen: false,
      subtitle: opts.subtitle || "Read only",
    };

    function render() {
      if (win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
        win.StayCrew.setBreadcrumb("History");
      }
      root.innerHTML = pageHtml(state);
    }

    async function select(id, options) {
      const openMobile = Boolean(options && options.openMobile);
      state.selectedId = Number(id);
      if (openMobile) state.mobileDetailOpen = true;
      try {
        state.detail = await api.request("/api/stocktake/counts/" + encodeURIComponent(id));
        state.error = null;
      } catch (error) {
        state.error = api.messageFor(error);
      }
      render();
    }

    async function load() {
      state.loading = true;
      try {
        const result = await api.request("/api/stocktake/counts");
        state.counts = result.counts || [];
        state.nextBefore = result.next_before === undefined ? null : result.next_before;
        state.error = null;
        if (state.counts.length > 0) {
          await select(state.counts[0].id);
          return;
        }
        state.detail = null;
      } catch (error) {
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        render();
      }
    }

    async function loadMore() {
      if (state.nextBefore === null || state.nextBefore === undefined) return;
      try {
        const result = await api.request("/api/stocktake/counts?before=" + encodeURIComponent(state.nextBefore));
        state.counts = state.counts.concat(result.counts || []);
        state.nextBefore = result.next_before === undefined ? null : result.next_before;
        state.error = null;
      } catch (error) {
        state.error = api.messageFor(error);
      }
      render();
    }

    root.addEventListener("click", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest('[data-action="back-to-list"]')) {
        state.mobileDetailOpen = false;
        render();
        return;
      }
      const item = target.closest("[data-count-id]");
      if (item) {
        select(item.getAttribute("data-count-id"), { openMobile: true });
        return;
      }
      const photo = target.closest("[data-photo-src]");
      if (photo) {
        const title = photo.getAttribute("data-photo-title");
        C.photoViewer({
          title: title,
          src: photo.getAttribute("data-photo-src"),
          alt: title,
        }).open();
        return;
      }
      if (target.closest('[data-action="load-more"]')) loadMore();
    });

    return { state, load, select, loadMore, render };
  }

  window.StocktakeHistory = { formatDate, listHtml, detailHtml, linesHtml, photosHtml, pageHtml, mount };
})();
