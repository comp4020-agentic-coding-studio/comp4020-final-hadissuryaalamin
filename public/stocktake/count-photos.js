// S3 count photos (task T23). Nine named areas, one photo each, with upload,
// retry, replacement and removal. The server decides which photos are usable;
// this page only shows the list it returns.

(function () {
  const C = window.StocktakeComponents;

  // Decorative camera icon for the compact tinted placeholder. The wrapping
  // element carries the accessible "No photo" name.
  const CAMERA_ICON =
    '<svg class="st-photo-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.6A1.5 1.5 0 0 1 9.97 3.7h4.06a1.5 1.5 0 0 1 1.27.7l1 1.6h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/>' +
    '<circle cx="12" cy="12.5" r="3.2"/>' +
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

  function previewHtml(photo) {
    if (photo && photo.image_id !== null) {
      return '<img class="st-area-photo" src="/api/stocktake/images/' + encodeURIComponent(photo.image_id) + '" alt="" loading="lazy" decoding="async">';
    }
    return '<span class="st-area-photo st-photo-empty" role="img" aria-label="No photo">' + CAMERA_ICON + "</span>";
  }

  function cardHtml(count, entry, uploads) {
    const photo = photoFor(count, entry.area);
    const status = uploads[entry.area];
    let body;
    if (status === "uploading") {
      body =
        '<p class="st-photo-status" role="status">Uploading…</p>' +
        '<div class="stat-bar st-indeterminate" role="progressbar" aria-label="Uploading ' + C.escape(entry.label) + '"><i></i></div>';
    } else if (status === "failed") {
      body =
        '<p class="st-photo-status st-error" role="alert">Upload failed</p>' +
        '<button type="button" class="danger" data-action="retry-photo" data-area="' + entry.area + '">Retry</button>';
    } else if (photo && photo.image_id !== null) {
      body =
        '<p class="st-photo-status st-ok">✓ Done</p>' +
        '<div class="st-photo-actions">' +
        '<button type="button" class="ghost" data-action="take-photo" data-area="' + entry.area + '">Replace</button>' +
        '<button type="button" class="ghost" data-action="remove-photo" data-area="' + entry.area + '" data-image-id="' + photo.image_id + '">Remove</button>' +
        "</div>";
    } else if (photo && photo.expired) {
      body =
        '<p class="st-photo-status">Photo deleted after 90 days</p>' +
        '<div class="st-photo-actions"><button type="button" class="ghost" data-action="take-photo" data-area="' + entry.area + '">Take photo</button></div>';
    } else {
      body = '<div class="st-photo-actions"><button type="button" class="ghost" data-action="take-photo" data-area="' + entry.area + '">Take photo</button></div>';
    }
    return (
      '<section class="card st-area-card" data-area="' + entry.area + '">' +
      previewHtml(photo) +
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
      '<p class="st-count-meta">' + doneCount(count) + " of 9 photos</p></div>" +
      '<button type="button" class="primary st-s3-review" data-action="review">Review count</button></div>' +
      "<p>Photos are kept for 90 days.</p>" +
      correction +
      '<div class="st-area-grid">' + AREAS.map((entry) => cardHtml(count, entry, uploads)).join("") + "</div>" +
      '<input id="st-photo-input" type="file" accept="image/jpeg" capture="environment" hidden>' +
      '<div class="st-s3-bar">' +
      C.actionBar('<button type="button" class="primary" data-action="review">Review count</button>') +
      "</div>"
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
