// S14 item editor (task T28). The form keeps the saved PAR separate from the
// raised preview, and validates whole numbers and ranges before the server sees
// them. Photo upload and removal use the item photo endpoints directly.

(function () {
  const C = window.StocktakeComponents;

  // Matches the shared camera placeholder in components.js so the editor photo
  // box reads the same as the catalogue thumbnails.
  const CAMERA_ICON =
    '<svg class="st-photo-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.6A1.5 1.5 0 0 1 9.97 3.7h4.06a1.5 1.5 0 0 1 1.27.7l1 1.6h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/>' +
    '<circle cx="12" cy="12.5" r="3.2"/>' +
    "</svg>";

  const FREQUENCIES = [
    { value: "daily", label: "Daily" },
    { value: "twice_weekly", label: "Twice weekly" },
    { value: "weekly", label: "Weekly" },
    { value: "monthly", label: "Monthly" },
  ];

  const PAR_MAX = 99999;
  const PURCHASE_PRICE_MAX = 9999999999.99;

  function frequencyOptions(current) {
    return FREQUENCIES.map(
      (entry) =>
        '<option value="' + entry.value + '"' + (entry.value === current ? " selected" : "") + ">" +
        entry.label + "</option>",
    ).join("");
  }

  function raisedPar(par, pct) {
    if (par === null || par === undefined) return null;
    return Math.floor((Number(par) * (100 + Number(pct)) + 99) / 100);
  }

  function photoHtml(imageId) {
    if (imageId) {
      return (
        '<img class="st-item-photo" src="/api/stocktake/images/' + encodeURIComponent(imageId) +
        '" alt="Item photo">'
      );
    }
    return (
      '<span class="st-item-photo st-photo-empty" role="img" aria-label="No photo">' +
      CAMERA_ICON +
      '<span class="st-photo-empty-label">No photo</span></span>'
    );
  }

  function parPreview(values, highToOn) {
    if (values.par === null || values.par === undefined || values.par === "") {
      return "No PAR. This item is counted but not ordered.";
    }
    const pct = Number(values.high_to_pct);
    if (!highToOn) return "High TO is off. The saved PAR is used.";
    if (!Number.isInteger(pct) || pct <= 0) return "High TO is on, but 0% leaves this item unchanged.";
    return (
      "Raised to " + raisedPar(Number(values.par), pct) + " while High TO is on. The saved PAR stays " +
      Number(values.par) + "."
    );
  }

  function formatPriceInput(value) {
    if (value === null || value === undefined || value === "") return "";
    const num = Number(value);
    return Number.isFinite(num) ? num.toFixed(2) : String(value);
  }

  function invalidAttrs(error, errorId) {
    if (!error) return "";
    return ' class="st-input-error" aria-invalid="true" aria-describedby="' + C.escape(errorId) + '"';
  }

  function formHtml(values, errors, message, options) {
    const v = values || {};
    const e = errors || {};
    const opts = options || {};
    const categories = opts.categories || [];
    const suppliers = opts.suppliers || [];
    const imageId = v.image_id === undefined ? null : v.image_id;
    const categoryOptions = categories
      .map(
        (category) =>
          '<option value="' + C.escape(category.id) + '"' +
          (Number(v.category_id) === Number(category.id) ? " selected" : "") + ">" +
          C.escape(category.name) + "</option>",
      )
      .join("");
    const supplierOptions =
      '<option value="">No supplier</option>' +
      suppliers
        .map(
          (supplier) =>
            '<option value="' + C.escape(supplier.id) + '"' +
            (Number(v.supplier_id) === Number(supplier.id) ? " selected" : "") + ">" +
            C.escape(supplier.name) + "</option>",
        )
        .join("");
    const parValue = v.par === null || v.par === undefined ? "" : v.par;
    const priceValue = formatPriceInput(v.purchase_price);
    const pctValue = v.high_to_pct === null || v.high_to_pct === undefined ? 15 : v.high_to_pct;
    const photoControls = opts.canPhoto || imageId
      ? '<div class="st-photo-actions">' +
        '<label class="st-photo-pick">' + (imageId ? "Replace photo" : "Upload photo") +
        '<input type="file" accept="image/jpeg" data-photo-input></label>' +
        (imageId ? '<button type="button" class="ghost st-photo-remove" data-action="remove-photo">Remove photo</button>' : "") +
        "</div>"
      : '<p class="st-note">Save the item before adding a photo.</p>';
    const photoNote = imageId
      ? "Visible to the Storekeeper on count screens"
      : "Visible to the Storekeeper on count screens. No photo shows a placeholder.";
    return (
      '<div class="st-form st-item-form">' +
      (message ? '<p class="status error" role="alert">' + C.escape(message) + "</p>" : "") +
      '<div class="st-photo-field"><span class="st-field-label">Photo</span>' +
      '<div class="st-photo-row">' + photoHtml(imageId) + photoControls + "</div>" +
      '<p class="st-note">' + C.escape(photoNote) + "</p></div>" +
      '<div class="st-form-grid">' +
      '<div class="st-field"><label>Name<input name="name" value="' + C.escape(v.name || "") + '" required' +
      invalidAttrs(e.name, "st-item-name-error") + "></label>" +
      C.fieldError("st-item-name-error", e.name) + "</div>" +
      '<div class="st-field"><label>Category<select name="category_id"' +
      invalidAttrs(e.category_id, "st-item-category-error") + ">" + categoryOptions + "</select></label>" +
      C.fieldError("st-item-category-error", e.category_id) + "</div>" +
      '<div class="st-field-pair">' +
      '<div class="st-field"><label>Count unit<input name="count_unit" value="' + C.escape(v.count_unit || "") + '" required' +
      invalidAttrs(e.count_unit, "st-item-unit-error") + "></label>" +
      C.fieldError("st-item-unit-error", e.count_unit) + "</div>" +
      '<div class="st-field"><label>PAR<input name="par" type="number" inputmode="numeric" min="0" max="' + PAR_MAX +
      '" step="1" value="' + C.escape(parValue) + '"' + invalidAttrs(e.par, "st-item-par-error") + "></label>" +
      C.fieldError("st-item-par-error", e.par) +
      '<p class="st-note st-par-preview" id="st-item-par-preview">' + C.escape(parPreview(v, Boolean(opts.highToOn))) + "</p></div>" +
      "</div>" +
      '<div class="st-field"><label>Supplier<select name="supplier_id"' +
      invalidAttrs(e.supplier_id, "st-item-supplier-error") + ">" + supplierOptions + "</select></label>" +
      C.fieldError("st-item-supplier-error", e.supplier_id) + "</div>" +
      '<div class="st-field"><label>Purchase price' +
      '<span class="st-currency-field' + (e.purchase_price ? " st-input-error" : "") + '">' +
      '<span class="st-currency-prefix" aria-hidden="true">$</span>' +
      '<input name="purchase_price" type="number" inputmode="decimal" min="0" step="0.01" value="' +
      C.escape(priceValue) + '"' + (e.purchase_price ? ' aria-invalid="true" aria-describedby="st-item-price-error"' : "") + ">" +
      "</span></label>" +
      C.fieldError("st-item-price-error", e.purchase_price) + "</div>" +
      '<div class="st-field"><label>Supplier reference<input name="supplier_reference" value="' + C.escape(v.supplier_reference || "") + '"' +
      invalidAttrs(e.supplier_reference, "st-item-reference-error") + "></label>" +
      C.fieldError("st-item-reference-error", e.supplier_reference) + "</div>" +
      '<div class="st-field"><label>Count frequency<select name="count_frequency"' +
      invalidAttrs(e.count_frequency, "st-item-frequency-error") + ">" + frequencyOptions(v.count_frequency) + "</select></label>" +
      C.fieldError("st-item-frequency-error", e.count_frequency) +
      '<p class="st-note">Options: Daily, Twice weekly, Weekly, Monthly</p></div>' +
      '<div class="st-field"><label>High TO increase' +
      '<span class="st-pct-field st-editor-pct' + (e.high_to_pct ? " st-input-error" : "") + '">' +
      '<input name="high_to_pct" type="number" inputmode="numeric" min="0" max="100" step="1" value="' +
      C.escape(pctValue) + '"' + (e.high_to_pct ? ' aria-invalid="true" aria-describedby="st-item-high-to-error"' : "") + ">" +
      '<span class="st-pct-suffix" aria-hidden="true">%</span></span></label>' +
      C.fieldError("st-item-high-to-error", e.high_to_pct) +
      '<p class="st-note">Used only while High TO is on. 0% leaves this item unchanged.</p></div>' +
      '<div class="st-field st-form-wide"><label>Notes<textarea name="notes" rows="3" placeholder="Add a note"' +
      invalidAttrs(e.notes, "st-item-notes-error") + ">" + C.escape(v.notes || "") + "</textarea></label>" +
      C.fieldError("st-item-notes-error", e.notes) + "</div>" +
      "</div>" +
      C.switchControl({
        id: "st-item-active",
        name: "active",
        label: "Active. Inactive items are left out of new counts.",
        checked: v.active !== false,
      }) +
      "</div>"
    );
  }

  function readForm(root) {
    const value = (name) => {
      const element = root.querySelector('[name="' + name + '"]');
      return element ? String(element.value).trim() : "";
    };
    const nullableText = (name) => {
      const text = value(name);
      return text ? text : null;
    };
    const nullableNumber = (name) => {
      const text = value(name);
      return text === "" ? null : Number(text);
    };
    const active = root.querySelector('input[name="active"]');
    return {
      name: value("name"),
      category_id: value("category_id") === "" ? null : Number(value("category_id")),
      count_unit: value("count_unit"),
      par: nullableNumber("par"),
      supplier_id: nullableNumber("supplier_id"),
      purchase_price: nullableNumber("purchase_price"),
      supplier_reference: nullableText("supplier_reference"),
      notes: nullableText("notes"),
      count_frequency: value("count_frequency"),
      high_to_pct: value("high_to_pct") === "" ? null : Number(value("high_to_pct")),
      active: active ? active.checked : true,
    };
  }

  function validateForm(input) {
    const errors = {};
    if (!input.name || !String(input.name).trim()) errors.name = "Enter an item name.";
    if (!Number.isInteger(input.category_id) || input.category_id < 1) errors.category_id = "Choose a category.";
    if (!input.count_unit || !String(input.count_unit).trim()) errors.count_unit = "Enter a count unit.";
    if (input.par !== null && input.par !== undefined) {
      if (!Number.isInteger(input.par)) errors.par = "PAR must be a whole number.";
      else if (input.par < 0 || input.par > PAR_MAX) errors.par = "PAR must be between 0 and 99,999.";
    }
    if (input.supplier_id !== null && input.supplier_id !== undefined) {
      if (!Number.isInteger(input.supplier_id) || input.supplier_id < 1) errors.supplier_id = "Choose a supplier.";
    }
    if (input.purchase_price !== null && input.purchase_price !== undefined) {
      if (!Number.isFinite(input.purchase_price) || input.purchase_price < 0) {
        errors.purchase_price = "Purchase price must be 0 or more.";
      } else if (input.purchase_price > PURCHASE_PRICE_MAX) {
        errors.purchase_price = "Purchase price is too large.";
      }
    }
    if (!FREQUENCIES.some((entry) => entry.value === input.count_frequency)) {
      errors.count_frequency = "Choose a count frequency.";
    }
    if (!Number.isInteger(input.high_to_pct)) {
      errors.high_to_pct = "High TO increase must be a whole number.";
    } else if (input.high_to_pct < 0 || input.high_to_pct > 100) {
      errors.high_to_pct = "High TO increase must be a whole number from 0 to 100.";
    }
    return errors;
  }

  function toInput(item, overrides) {
    const source = item || {};
    return {
      name: source.name,
      category_id: source.category_id,
      count_unit: source.count_unit,
      par: source.par === undefined ? null : source.par,
      supplier_id: source.supplier_id === undefined ? null : source.supplier_id,
      purchase_price: source.purchase_price === undefined ? null : source.purchase_price,
      supplier_reference: source.supplier_reference === undefined ? null : source.supplier_reference,
      notes: source.notes === undefined ? null : source.notes,
      count_frequency: source.count_frequency,
      high_to_pct: source.high_to_pct === undefined ? 15 : source.high_to_pct,
      active: source.active === undefined ? true : source.active,
      ...(overrides || {}),
    };
  }

  function save(api, item, input) {
    return api.request(
      item ? "/api/stocktake/items/" + encodeURIComponent(item.id) : "/api/stocktake/items",
      { method: item ? "PUT" : "POST", body: input },
    );
  }

  async function uploadPhoto(api, images, itemId, file) {
    const blob = await images.toJpeg(file, "item");
    const response = await fetch("/api/stocktake/items/" + encodeURIComponent(itemId) + "/photo", {
      method: "POST",
      credentials: "same-origin",
      headers: { accept: "application/json", "content-type": "image/jpeg" },
      body: blob,
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) throw new api.StocktakeApiError(response.status, body);
    return body;
  }

  function removePhoto(api, itemId) {
    return api.request("/api/stocktake/items/" + encodeURIComponent(itemId) + "/photo", { method: "DELETE" });
  }

  function openForm(options) {
    const item = options.item || null;
    const catalogue = options.catalogue || {};
    const highToOn = Boolean(options.highToOn);
    const doc = options.document || document;
    const host = options.host || null;
    const messageFor = options.messageFor || ((error) => (error && error.message) || "Could not save the item.");
    let values = item
      ? { ...item }
      : {
          name: "",
          category_id: catalogue.categories && catalogue.categories[0] ? catalogue.categories[0].id : null,
          count_unit: "",
          par: null,
          supplier_id: null,
          purchase_price: null,
          supplier_reference: null,
          notes: null,
          count_frequency: "weekly",
          high_to_pct: 15,
          active: true,
        };
    let imageId = item ? item.image_id : null;
    let errors = {};
    let message = "";

    const categories = catalogue.categories || [];
    const category = categories.find((entry) => Number(entry.id) === Number(values.category_id));
    const subtitle = item
      ? [item.name, category ? category.name : ""].filter(Boolean).join(" · ")
      : "New catalogue item";

    const body = () =>
      formHtml(
        { ...values, image_id: imageId },
        errors,
        message,
        {
          categories: catalogue.categories,
          suppliers: catalogue.suppliers,
          highToOn,
          canPhoto: Boolean(item && item.id),
        },
      );

    let dialog;
    const renderBody = () => {
      const slot = dialog.element.querySelector(".st-dialog-body");
      if (slot) slot.innerHTML = body();
    };

    const handleAction = async (value) => {
      if (value === "cancel") {
        dialog.close();
        return;
      }
      if (value !== "save") return;
      values = readForm(dialog.element);
      errors = validateForm(values);
      if (Object.keys(errors).length > 0) {
        message = "";
        renderBody();
        return;
      }
      try {
        await options.onSave(values);
        dialog.close();
      } catch (error) {
        message = messageFor(error);
        renderBody();
      }
    };

    if (host) {
      const titleId = "st-item-editor-title-" + Math.random().toString(36).slice(2, 8);
      const element = doc.createElement("section");
      element.className = "st-item-editor-view";
      element.setAttribute("role", "dialog");
      element.setAttribute("aria-labelledby", titleId);
      element.hidden = true;
      element.innerHTML =
        '<div class="st-item-editor-head">' +
        '<h1 id="' + titleId + '">' + C.escape(item ? "Edit item" : "Add item") + "</h1>" +
        '<p class="st-count-meta">' + C.escape(subtitle) + "</p>" +
        "</div>" +
        '<div class="st-item-editor-card">' +
        '<div class="st-dialog-body">' + body() + "</div>" +
        '<div class="st-item-editor-actions">' +
        '<button type="button" class="ghost" data-value="cancel">Cancel</button>' +
        '<button type="button" class="primary" data-value="save">Save item</button>' +
        "</div></div>";

      let closed = false;
      let returnFocus = null;
      const onKeyDown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      };

      function close() {
        if (closed) return;
        closed = true;
        doc.removeEventListener("keydown", onKeyDown);
        element.hidden = true;
        if (element.parentNode) element.parentNode.removeChild(element);
        const listEl = host.querySelector(".st-catalogue");
        if (listEl) listEl.hidden = false;
        if (options.onClose) options.onClose();
        if (returnFocus && returnFocus.focus && returnFocus.isConnected) returnFocus.focus();
        returnFocus = null;
      }

      function open() {
        returnFocus = doc.activeElement;
        const listEl = host.querySelector(".st-catalogue");
        if (listEl) listEl.hidden = true;
        if (!element.isConnected) host.appendChild(element);
        element.hidden = false;
        doc.addEventListener("keydown", onKeyDown);
        const first = element.querySelector("input, select, textarea, button");
        if (first && first.focus) first.focus();
      }

      element.addEventListener("click", (event) => {
        const button = event.target && event.target.closest ? event.target.closest("button[data-value]") : null;
        if (button) handleAction(button.getAttribute("data-value"));
      });

      dialog = { element, open, close };
    } else {
      dialog = C.dialog({
        title: item ? "Edit item" : "Add item",
        body: body(),
        actions: [
          { label: "Cancel", value: "cancel" },
          { label: "Save item", value: "save", primary: true },
        ],
        onAction: handleAction,
      });
      dialog.element.classList.add("st-item-dialog");
    }

    dialog.element.addEventListener("change", async (event) => {
      const input = event.target && event.target.closest ? event.target.closest("[data-photo-input]") : null;
      if (!input || !input.files || !input.files[0] || !item) return;
      values = { ...values, ...readForm(dialog.element) };
      try {
        const result = await uploadPhoto(options.api, options.images, item.id, input.files[0]);
        imageId = result.image_id;
        message = "";
        renderBody();
        if (options.onPhotoChanged) options.onPhotoChanged();
      } catch (error) {
        message = messageFor(error);
        renderBody();
      }
    });

    dialog.element.addEventListener("click", async (event) => {
      const remove = event.target && event.target.closest ? event.target.closest('[data-action="remove-photo"]') : null;
      if (!remove || !item) return;
      values = { ...values, ...readForm(dialog.element) };
      try {
        await removePhoto(options.api, item.id);
        imageId = null;
        message = "";
        renderBody();
        if (options.onPhotoChanged) options.onPhotoChanged();
      } catch (error) {
        message = messageFor(error);
        renderBody();
      }
    });

    dialog.open();
    return dialog;
  }

  window.StocktakeItemEditor = {
    FREQUENCIES,
    raisedPar,
    formHtml,
    readForm,
    validateForm,
    toInput,
    save,
    uploadPhoto,
    removePhoto,
    openForm,
  };
})();
