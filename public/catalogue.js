(function () {
  const $ = (id) => document.getElementById(id);
  const itemsUrl = "/api/stock/items";
  const workspace = $("catalogue-workspace");
  const list = $("catalogue-items");
  const type = $("catalogue-type");
  const category = $("catalogue-category");
  const search = $("catalogue-search");
  const missingSupplier = $("catalogue-unassigned");
  const add = $("catalogue-add");
  const feedback = $("catalogue-feedback");
  const retry = $("catalogue-retry");
  let items = [];

  function node(tag, text = "") {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }

  function showError(element, message = "") {
    element.textContent = message;
    element.hidden = !message;
  }

  async function request(url, fallback, method = "GET", body) {
    const options = { method, cache: "no-store" };
    if (body !== undefined) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options).catch(() => { throw new Error(fallback); });
    if (response.status === 401) location.assign("/");
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || fallback);
    return data;
  }

  function renderCategories() {
    const selected = category.value;
    const categories = [...new Set(items.filter((item) => item.stocktake_type === type.value).map((item) => item.category))]
      .sort((a, b) => a.localeCompare(b, "en-AU"));
    category.replaceChildren(new Option("All categories", ""), ...categories.map((value) => new Option(value, value)));
    if (categories.includes(selected)) category.value = selected;
  }

  function renderItems() {
    const query = search.value.trim().toLowerCase();
    const visible = items.filter((item) =>
      item.stocktake_type === type.value && (!category.value || item.category === category.value)
      && (!missingSupplier.checked || !item.supplier) && item.name.toLowerCase().includes(query),
    );
    const empty = $("catalogue-empty");
    empty.hidden = visible.length > 0;
    empty.textContent = items.some((item) => item.stocktake_type === type.value)
      ? "No items match these filters." : "No items in this catalogue yet.";
    list.replaceChildren(...visible.map((item) => {
      const row = node("tr");
      const name = node("th", item.name);
      name.scope = "row";
      const par = item.par ?? "—";
      const parText = item.stocktake_type === "capital_linen" && item.par_unit ? `${par} ${item.par_unit}` : par;
      const edit = node("button", "Edit");
      edit.type = "button";
      edit.dataset.catalogueOpen = item.id;
      edit.setAttribute("aria-label", `Edit ${item.name}`);
      edit.addEventListener("click", () => openEditor(edit, item, row));
      const action = node("td");
      action.append(edit);
      row.append(name, node("td", item.category), node("td", parText), node("td", item.supplier || "Supplier not set"),
        node("td", item.unit || "—"), node("td", item.active ? "Active" : "Retired"), action);
      return row;
    }));
  }

  function enableOpeners(enabled) {
    $("catalogue-filters").disabled = !enabled;
    for (const trigger of workspace.querySelectorAll("[data-catalogue-open]")) trigger.disabled = !enabled;
  }

  function openEditor(trigger, item, row) {
    const form = $("catalogue-editor").content.firstElementChild.cloneNode(true);
    const fields = form.elements;
    const fieldset = form.querySelector("fieldset");
    const error = form.querySelector("[role=alert]");
    const submit = form.querySelector("[type=submit]");
    const addHost = $("catalogue-add-form");
    const editorRow = row ? node("tr") : null;
    form.querySelector("legend").textContent = item ? `Edit ${item.name}` : "Add item";
    submit.textContent = item ? "Save changes" : "Add item";
    fields.namedItem("category").value = item?.category ?? (category.value || (type.value === "capital_linen" ? "Capital Linen" : ""));
    for (const name of ["name", "par", "par_unit", "supplier", "unit"]) fields.namedItem(name).value = item?.[name] ?? "";
    fields.namedItem("active").checked = item?.active ?? true;

    const parUnit = fields.namedItem("par_unit");
    function updateParUnit() {
      parUnit.disabled = fields.namedItem("category").value.trim().toLowerCase() !== "capital linen";
      parUnit.parentElement.hidden = parUnit.disabled;
    }
    fields.namedItem("category").addEventListener("input", updateParUnit);
    updateParUnit();
    if (editorRow) {
      const cell = node("td");
      cell.colSpan = row.cells.length;
      cell.append(form);
      editorRow.append(cell);
      row.after(editorRow);
    } else {
      addHost.append(form);
      addHost.hidden = false;
    }
    feedback.textContent = "";
    enableOpeners(false);
    fields.namedItem("name").focus();

    function closeEditor(saved) {
      if (editorRow) editorRow.remove();
      else {
        form.remove();
        addHost.hidden = true;
      }
      enableOpeners(true);
      if (saved) {
        renderCategories();
        renderItems();
        const next = item ? list.querySelector(`[data-catalogue-open="${item.id}"]`) : add;
        (next ?? search).focus();
      } else trigger.focus();
    }

    form.querySelector("[type=button]").addEventListener("click", () => closeEditor());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (fieldset.disabled) return;
      updateParUnit();
      const data = new FormData(form);
      const par = data.get("par");
      const values = {
        name: data.get("name").trim(),
        category: data.get("category").trim(),
        par: par === "" ? null : Number(par),
        par_unit: data.get("par_unit")?.trim() || null,
        supplier: data.get("supplier").trim() || null,
        unit: data.get("unit").trim() || null,
        active: data.has("active"),
      };
      const body = item ? Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== item[key])) : values;
      if (Object.keys(body).length === 0) {
        closeEditor();
        return;
      }
      showError(error);
      fieldset.disabled = true;
      try {
        const saved = await request(item ? `${itemsUrl}/${item.id}` : itemsUrl, "Could not save the item. Try again.", item ? "PATCH" : "POST", body);
        items = [...items.filter(({ id }) => id !== saved.id), saved].sort((a, b) =>
          a.category.localeCompare(b.category, "en-AU", { sensitivity: "base" })
          || a.name.localeCompare(b.name, "en-AU", { sensitivity: "base" }) || a.id - b.id);
        closeEditor(saved);
        feedback.textContent = item ? "Item saved." : "Item added.";
      } catch (failure) {
        showError(error, failure.message);
      } finally {
        fieldset.disabled = false;
      }
    });
  }

  async function load() {
    retry.hidden = true;
    showError($("catalogue-error"));
    $("catalogue-loading").hidden = false;
    try {
      const profile = await request("/api/me?profile=1", "Could not load the catalogue. Try again.");
      StayCrew.setUser(profile.username, profile.role, profile.rank);
      StayCrew.setRole(profile.role);
      if (profile.role !== "admin") {
        showError($("catalogue-error"), "Only admins can manage the catalogue.");
        return;
      }
      ({ items } = await request(`${itemsUrl}?include_inactive=true`, "Could not load the catalogue. Try again."));
      renderCategories();
      renderItems();
      workspace.hidden = false;
    } catch (failure) {
      showError($("catalogue-error"), failure.message);
      retry.hidden = false;
    } finally {
      $("catalogue-loading").hidden = true;
    }
  }

  add.addEventListener("click", () => openEditor(add));
  type.addEventListener("change", () => { renderCategories(); renderItems(); });
  category.addEventListener("change", renderItems);
  search.addEventListener("input", renderItems);
  missingSupplier.addEventListener("change", renderItems);
  retry.addEventListener("click", () => void load());
  $("logout").addEventListener("click", async () => {
    await fetch("/logout", { method: "POST" });
    location.assign("/");
  });
  void load();
})();
