// S3 count photos (task T23). Nine named areas, one photo each, with upload,
// retry, replacement and removal. The server decides which photos are usable;
// this page only shows the list it returns.

(function () {
  const C = window.StocktakeComponents;

  // Decorative landscape placeholder icon matching the S3 mockup. The wrapping
  // element carries the accessible "No photo" name.
  const PLACEHOLDER_ICON =
    '<svg class="st-photo-icon" viewBox="0 0 28 24" width="28" height="24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M2.5 20.5 10.5 5l5 9.5 3.2-5.2 6.8 11.2z"/>' +
    "</svg>";

  const AREAS = [
    { area: "right_shelf", label: "Right shelf" },
    { area: "middle_shelf", label: "Middle shelf" },
    { area: "left_shelf", label: "Left shelf" },
    { area: "back_shelf_1", label: "Back shelf 1" },
    { area: "back_shelf_2", label: "Back shelf 2" },
    { area: "storage_right", label: "Storage right" },
    { area: "storage_left", label: "Storage left" },
    { area: "storage_back", label: "Storage back" },
    { area: "unpacked", label: "Unpacked" },
  ];

  function areaLabel(area) {
    const entry = AREAS.find((item) => item.area === area);
    return entry ? entry.label : String(area);
  }

  // The latest usable photo wins. An expired photo is kept only so the page can
  // say it was deleted after 90 days.
  function photoFor(count, area) {
    const list = (count.photos || []).filter((photo) => photo.area === area);
    const usable = list.filter((photo) => photo.image_id !== null);
    if (usable.length > 0) return usable[usable.length - 1];
    return list.length > 0 ? list[list.length - 1] : null;
  }

  function doneCount(count) {
    return AREAS.filter((entry) => {
      const photo = photoFor(count, entry.area);
      return photo !== null && photo.image_id !== null;
    }).length;
  }

  function previewHtml(photo, status) {
    if (status !== "failed" && status !== "uploading" && photo && photo.image_id !== null) {
      return '<img class="st-area-photo" src="/api/stocktake/images/' + encodeURIComponent(photo.image_id) + '" alt="" loading="lazy" decoding="async">';
    }
    const stateClass = status === "failed"
      ? " st-photo-failed"
      : status === "uploading"
        ? " st-photo-uploading"
        : "";
    return '<span class="st-area-photo st-photo-empty' + stateClass + '" role="img" aria-label="No photo">' + PLACEHOLDER_ICON + "</span>";
  }

  function cardHtml(count, entry, uploads) {
    const photo = photoFor(count, entry.area);
    const status = uploads[entry.area];
    let body;
    let cardClass = "card st-area-card";
    if (status === "uploading") {
      cardClass += " st-area-uploading";
      body =
        '<div class="st-photo-progress">' +
        '<p class="st-photo-status" role="status">Uploading…</p>' +
        '<div class="stat-bar st-indeterminate" role="progressbar" aria-label="Uploading ' + C.escape(entry.label) + '"><i></i></div>' +
        "</div>";
    } else if (status === "failed") {
      cardClass += " st-area-failed";
      body =
        '<p class="st-photo-status st-error" role="alert">Upload failed</p>' +
        '<div class="st-photo-actions">' +
        '<button type="button" class="danger st-photo-btn" data-action="retry-photo" data-area="' + entry.area + '">Retry</button>' +
        "</div>";
    } else if (photo && photo.image_id !== null) {
      cardClass += " st-area-done";
      body =
        '<div class="st-photo-done-row">' +
        '<p class="st-photo-status st-ok">' + C.icon("check") + "<span>Done</span></p>" +
        '<div class="st-photo-links">' +
        '<button type="button" class="st-photo-link" data-action="take-photo" data-area="' + entry.area + '">Replace</button>' +
        '<button type="button" class="st-photo-link st-photo-link-muted" data-action="remove-photo" data-area="' + entry.area + '" data-image-id="' + photo.image_id + '">Remove</button>' +
        "</div></div>";
    } else if (photo && photo.expired) {
      body =
        '<p class="st-photo-status">Photo deleted after 90 days</p>' +
        '<div class="st-photo-actions">' +
        '<button type="button" class="ghost st-photo-btn" data-action="take-photo" data-area="' + entry.area + '">' + C.icon("camera") + "<span>Take photo</span></button>" +
        "</div>";
    } else {
      body =
        '<div class="st-photo-actions">' +
        '<button type="button" class="ghost st-photo-btn" data-action="take-photo" data-area="' + entry.area + '">' + C.icon("camera") + "<span>Take photo</span></button>" +
        "</div>";
    }
    return (
      '<section class="' + cardClass + '" data-area="' + entry.area + '">' +
      previewHtml(photo, status) +
      "<h2>" + C.escape(entry.label) + "</h2>" +
      body +
      "</section>"
    );
  }

  function photosHtml(count, state = {}) {
    const uploads = state.uploads || {};
    const correction = count.kind === "correction"
      ? '<p class="st-note">A correction does not need new photos. You can still add them.</p>'
      : "";
    return (
      '<div class="st-count-head"><div><h1>Count photos</h1>' +
      '<p class="st-count-meta">' + doneCount(count) + " of 9 photos. Photos are kept for 90 days.</p></div>" +
      '<button type="button" class="primary st-s3-review" data-action="review">Review count</button></div>' +
      correction +
      '<div class="st-area-grid">' + AREAS.map((entry) => cardHtml(count, entry, uploads)).join("") + "</div>" +
      '<input id="st-photo-input" type="file" accept="image/jpeg" capture="environment" hidden>' +
      '<div class="st-action-bar st-s3-bar"><button type="button" class="primary" data-action="review">Review count</button></div>'
    );
  }

  async function upload(api, images, countId, area, file) {
    const blob = await images.toJpeg(file, "count");
    const response = await fetch(
      "/api/stocktake/counts/" + countId + "/photos?area=" + encodeURIComponent(area),
      {
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json", "content-type": "image/jpeg" },
        body: blob,
      },
    );
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) throw new api.StocktakeApiError(response.status, body);
    return body;
  }

  function remove(api, countId, imageId) {
    return api.request("/api/stocktake/counts/" + countId + "/photos/" + imageId, { method: "DELETE" });
  }

  window.StocktakeCountPhotos = { AREAS, areaLabel, photoFor, doneCount, photosHtml, upload, remove };
})();
