// S12 supplier list and add/edit form (task T27). Order days use ISO weekdays
// with 1 = Monday (contracts section 3.1). The form refuses an empty order-day
// set before the server sees it.

(function () {
  const C = window.StocktakeComponents;

  const DAYS = [
    { value: 1, label: "Mon" },
    { value: 2, label: "Tue" },
    { value: 3, label: "Wed" },
    { value: 4, label: "Thu" },
    { value: 5, label: "Fri" },
    { value: 6, label: "Sat" },
    { value: 7, label: "Sun" },
  ];

  function orderDaysLabel(days) {
    const list = (days || []).map(Number).sort((a, b) => a - b);
    if (list.length === 0) return "None";
    if (list.length === 7) return "Mon to Sun";
    return list.map((day) => (DAYS[day - 1] ? DAYS[day - 1].label : "")).filter(Boolean).join(" ");
  }

  function coverLabel(supplier) {
    if (!supplier || supplier.cover_day === null || supplier.cover_day === undefined || !supplier.cover_pct) {
      return "None";
    }
    const day = DAYS[Number(supplier.cover_day) - 1];
    return (day ? day.label : "") + " +" + supplier.cover_pct + "%";
  }

  function statusBadge(active) {
    return (
      '<span class="pill st-status ' + (active ? "st-active" : "st-inactive") + '">' +
      (active ? "Active" : "Inactive") +
      "</span>"
    );
  }

  function supplierRowHtml(supplier) {
    const cover = coverLabel(supplier);
    return (
      '<button type="button" class="st-supplier-row' + (supplier.active ? "" : " st-inactive") +
      '" data-action="edit-supplier" data-supplier-id="' + C.escape(supplier.id) + '">' +
      '<span class="st-supplier-name"><strong>' + C.escape(supplier.name) + "</strong></span>" +
      '<span class="st-supplier-cell" data-label="Order days"><small>Order days</small>' +
      "<strong>" + C.escape(orderDaysLabel(supplier.order_days)) + "</strong></span>" +
      '<span class="st-supplier-cell" data-label="Weekend cover"><small>Weekend cover</small>' +
      '<strong class="' + (cover === "None" ? "" : "st-cover") + '">' + C.escape(cover) + "</strong></span>" +
      '<span class="st-supplier-status">' + statusBadge(supplier.active) + "</span>" +
      "</button>"
    );
  }

  function listHtml(suppliers) {
    if (!suppliers || suppliers.length === 0) {
      return C.empty("No suppliers", "Add the first supplier.");
    }
    return (
      '<div class="st-supplier-table-card">' +
      '<div class="st-supplier-columns" aria-hidden="true"><span>Name</span><span>Order days</span>' +
      "<span>Weekend cover</span><span>Status</span></div>" +
      '<div class="st-supplier-list">' + suppliers.map(supplierRowHtml).join("") + "</div>" +
      "</div>"
    );
  }

  function formHtml(values, errors, message) {
    const v = values || {};
    const e = errors || {};
    const days = (v.order_days || []).map(Number);
    const dayBoxes = DAYS.map(
      (day) =>
        '<label class="st-day"><input type="checkbox" name="order_days" value="' + day.value + '"' +
        (days.indexOf(day.value) !== -1 ? " checked" : "") + "> " + day.label + "</label>",
    ).join("");
    const coverOptions =
      '<option value="">None</option>' +
      DAYS.map(
        (day) =>
          '<option value="' + day.value + '"' +
          (Number(v.cover_day) === day.value ? " selected" : "") + ">" + day.label + "</option>",
      ).join("");
    const coverPct = v.cover_pct === null || v.cover_pct === undefined ? 0 : v.cover_pct;
    return (
      '<div class="st-form">' +
      (message ? '<p class="status error" role="alert">' + C.escape(message) + "</p>" : "") +
      '<label>Name<input name="name" value="' + C.escape(v.name || "") + '" required></label>' +
      C.fieldError("st-supplier-name-error", e.name) +
      '<label>Email<input name="email" type="email" value="' + C.escape(v.email || "") + '"></label>' +
      C.fieldError("st-supplier-email-error", e.email) +
      '<label>Phone<input name="phone" type="tel" value="' + C.escape(v.phone || "") + '"></label>' +
      C.fieldError("st-supplier-phone-error", e.phone) +
      '<label>Website<input name="website_url" type="url" value="' + C.escape(v.website_url || "") + '"></label>' +
      C.fieldError("st-supplier-website-error", e.website_url) +
      '<fieldset class="st-days"><legend>Order days</legend>' + dayBoxes + "</fieldset>" +
      C.fieldError("st-supplier-days-error", e.order_days) +
      '<label>Weekend cover day<select name="cover_day">' + coverOptions + "</select></label>" +
      C.fieldError("st-supplier-cover-day-error", e.cover_day) +
      '<label>Weekend cover percentage<input name="cover_pct" type="number" min="0" max="100" step="1" value="' +
      C.escape(coverPct) + '"></label>' +
      C.fieldError("st-supplier-cover-pct-error", e.cover_pct) +
      '<label class="st-check"><input type="checkbox" name="active"' +
      (v.active === false ? "" : " checked") + "> Active</label>" +
      "</div>"
    );
  }

  function readForm(root) {
    const value = (name) => {
      const element = root.querySelector('[name="' + name + '"]');
      return element ? String(element.value).trim() : "";
    };
    const nullable = (name) => {
      const text = value(name);
      return text ? text : null;
    };
    const orderDays = Array.from(root.querySelectorAll('input[name="order_days"]:checked'))
      .map((element) => Number(element.value))
      .sort((a, b) => a - b);
    const coverDay = value("cover_day");
    const coverPct = value("cover_pct");
    const active = root.querySelector('input[name="active"]');
    return {
      name: value("name"),
      email: nullable("email"),
      phone: nullable("phone"),
      website_url: nullable("website_url"),
      order_days: orderDays,
      cover_day: coverDay ? Number(coverDay) : null,
      cover_pct: coverPct === "" ? 0 : Number(coverPct),
      active: active ? active.checked : true,
    };
  }

  function validateForm(input) {
    const errors = {};
    if (!input.name || !String(input.name).trim()) {
      errors.name = "Enter a supplier name.";
    }
    if (!Array.isArray(input.order_days) || input.order_days.length === 0) {
      errors.order_days = "Choose at least one order day.";
    }
    const pct = Number(input.cover_pct);
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      errors.cover_pct = "Enter a whole number from 0 to 100.";
    }
    if (input.cover_day !== null && input.cover_day !== undefined) {
      const day = Number(input.cover_day);
      if (!Number.isInteger(day) || day < 1 || day > 7) {
        errors.cover_day = "Choose a day from Monday to Sunday.";
      }
    }
    return errors;
  }

  function openForm(options) {
    const supplier = options.supplier || null;
    let values = supplier
      ? { ...supplier }
      : { name: "", email: null, phone: null, website_url: null, order_days: [], cover_day: null, cover_pct: 0, active: true };
    let errors = {};
    let message = "";
    const dialog = C.dialog({
      title: supplier ? "Edit supplier" : "Add supplier",
      body: formHtml(values, errors, message),
      actions: [
        { label: "Cancel", value: "cancel" },
        { label: "Save supplier", value: "save", primary: true },
      ],
      onAction: async (value) => {
        if (value === "cancel") {
          dialog.close();
          return;
        }
        if (value !== "save") return;
        values = readForm(dialog.element);
        errors = validateForm(values);
        if (Object.keys(errors).length > 0) {
          dialog.element.querySelector(".st-dialog-body").innerHTML = formHtml(values, errors, "");
          return;
        }
        try {
          await options.onSave(values);
          dialog.close();
        } catch (error) {
          message = options.messageFor
            ? options.messageFor(error)
            : (error && error.message) || "Could not save the supplier.";
          dialog.element.querySelector(".st-dialog-body").innerHTML = formHtml(values, {}, message);
        }
      },
    });
    dialog.open();
    return dialog;
  }

  window.StocktakeSuppliers = {
    orderDaysLabel,
    coverLabel,
    supplierRowHtml,
    listHtml,
    formHtml,
    readForm,
    validateForm,
    openForm,
  };
})();
