// S11 catalogue items and S12 suppliers (task T27). The server returns the
// whole catalogue, so search, category and missing-data filters run in the
// browser and always match the returned totals.

(function () {
  const C = window.StocktakeComponents;
  const api = window.StocktakeApi;
  const S = window.StocktakeSuppliers;

  const FREQUENCY_LABELS = {
    daily: "Daily",
    twice_weekly: "Twice weekly",
    weekly: "Weekly",
    monthly: "Monthly",
  };

  function frequencyLabel(value) {
    return FREQUENCY_LABELS[value] || String(value === null || value === undefined ? "" : value);
  }

  function formatPrice(value) {
    return value === null || value === undefined ? "No price" : "$" + Number(value).toFixed(2);
  }

  function statusBadge(active) {
    return (
      '<span class="pill st-status ' + (active ? "st-active" : "st-inactive") + '">' +
      (active ? "Active" : "Inactive") +
      "</span>"
    );
  }

  function photoHtml(item) {
    if (item.image_id) {
      return (
        '<img class="st-photo" src="/api/stocktake/images/' + encodeURIComponent(item.image_id) +
        '" alt="" loading="lazy" decoding="async">'
      );
    }
    return (
      '<span class="st-photo st-photo-empty" role="img" aria-label="No photo">' +
      C.icon("camera") +
      '<span class="st-photo-empty-label">No photo</span></span>'
    );
  }

  function itemRowHtml(item, catalogue) {
    const categories = (catalogue && catalogue.categories) || [];
    const suppliers = (catalogue && catalogue.suppliers) || [];
    const category = categories.find((entry) => Number(entry.id) === Number(item.category_id));
    const supplier = suppliers.find((entry) => Number(entry.id) === Number(item.supplier_id));
    const categoryName = category ? category.name : "";
    const freqText = frequencyLabel(item.count_frequency);
    const mobileMeta = [categoryName, item.count_unit, freqText].filter(Boolean).join(" · ");
    const par =
      item.par === null || item.par === undefined
        ? '<span class="st-missing">No PAR</span>'
        : C.escape(item.par);
    const supplierCell = supplier
      ? C.escape(supplier.name)
      : '<span class="st-missing">No supplier</span>';
    const price =
      item.purchase_price === null || item.purchase_price === undefined
        ? '<span class="st-missing">No price</span>'
        : C.escape(formatPrice(item.purchase_price));
    return (
      '<tr class="st-catalogue-row' + (item.active ? "" : " st-inactive") +
      '" data-item-id="' + C.escape(item.id) + '">' +
      '<td class="st-col-photo" data-label="Photo">' + photoHtml(item) + "</td>" +
      '<td class="st-col-name" data-label="Name"><button type="button" class="st-link" data-action="edit-item" data-item-id="' +
      C.escape(item.id) + '"><strong>' + C.escape(item.name) + "</strong>" +
      (mobileMeta ? '<span class="st-mobile-meta">' + C.escape(mobileMeta) + "</span>" : "") +
      "</button></td>" +
      '<td class="st-col-category" data-label="Category">' + C.escape(categoryName) + "</td>" +
      '<td class="st-col-unit" data-label="Unit">' + C.escape(item.count_unit) + "</td>" +
      '<td class="st-col-par" data-label="PAR">' + par + "</td>" +
      '<td class="st-col-supplier" data-label="Supplier">' + supplierCell + "</td>" +
      '<td class="st-col-price" data-label="Price">' + price + "</td>" +
      '<td class="st-col-frequency" data-label="Frequency">' + C.escape(freqText) + "</td>" +
      '<td class="st-col-status" data-label="Status">' + statusBadge(item.active) + "</td>" +
      "</tr>"
    );
  }

  function filterItems(items, options) {
    const opts = options || {};
    const query = String(opts.query || "").trim().toLowerCase();
    const categoryId =
      opts.categoryId === "" || opts.categoryId === null || opts.categoryId === undefined
        ? null
        : Number(opts.categoryId);
    const missing = opts.missing || null;
    return (items || []).filter((item) => {
      if (query && String(item.name).toLowerCase().indexOf(query) === -1) return false;
      if (categoryId !== null && Number(item.category_id) !== categoryId) return false;
      // The server counts missing data for active items only, so the filter
      // must ignore inactive rows to match those totals.
      if (missing && !item.active) return false;
      if (missing === "par" && item.par !== null && item.par !== undefined) return false;
      if (missing === "supplier" && item.supplier_id !== null && item.supplier_id !== undefined) return false;
      if (missing === "price" && item.purchase_price !== null && item.purchase_price !== undefined) return false;
      return true;
    });
  }

  function missingFiltersHtml(catalogue, current) {
    const missing = (catalogue && catalogue.missing) || { par: 0, supplier: 0, price: 0 };
    const button = (key, label) =>
      '<button type="button" class="st-missing-filter" data-action="filter-missing" data-missing="' +
      key + '" aria-pressed="' + (current === key ? "true" : "false") + '">' + label +
      ' <span class="st-count">' + C.escape(missing[key]) + "</span></button>";
    return (
      '<div class="st-missing-filters" role="group" aria-label="Missing data filters">' +
      button("par", "No PAR") + button("supplier", "No supplier") + button("price", "No price") +
      "</div>"
    );
  }

  function resultsHtml(catalogue, options) {
    if (!catalogue && options.loading) {
      return '<p class="status" role="status">Loading catalogue…</p>';
    }
    const filtered = filterItems(catalogue ? catalogue.items : [], options);
    if (filtered.length === 0) {
      return C.empty("No items", "Nothing matches these filters.");
    }
    return (
      '<div class="st-catalogue-table-wrap">' +
      '<table class="st-table st-catalogue-table"><thead><tr>' +
      "<th>Photo</th><th>Name</th><th>Category</th><th>Unit</th><th>PAR</th>" +
      "<th>Supplier</th><th>Price</th><th>Frequency</th><th>Status</th>" +
      "</tr></thead><tbody>" +
      filtered.map((item) => itemRowHtml(item, catalogue)).join("") +
      "</tbody></table></div>"
    );
  }

  function categoryPanelHtml(catalogue, options) {
    const categories = (catalogue && catalogue.categories) || [];
    const error = options.categoryError
      ? '<p class="status error" role="alert">' + C.escape(options.categoryError) + "</p>"
      : "";
    const rows = categories
      .map(
        (category) =>
          '<li class="st-category-row">' +
          '<label class="visually-hidden" for="st-category-' + C.escape(category.id) + '">Category name</label>' +
          '<input id="st-category-' + C.escape(category.id) + '" data-category-input="' + C.escape(category.id) +
          '" value="' + C.escape(category.name) + '">' +
          '<button type="button" class="ghost" data-action="rename-category" data-category-id="' +
          C.escape(category.id) + '">Rename</button></li>',
      )
      .join("");
    return (
      '<section class="st-categories"><h2>Categories</h2>' + error +
      '<div class="st-category-add"><label for="st-new-category">New category</label>' +
      '<input id="st-new-category" placeholder="Category name">' +
      '<button type="button" class="primary" data-action="add-category">Add category</button></div>' +
      '<ul class="st-category-list">' + rows + "</ul></section>"
    );
  }

  function itemsPanelHtml(catalogue, options) {
    const categories = (catalogue && catalogue.categories) || [];
    const categoryOptions =
      '<option value="">All categories</option>' +
      categories
        .map(
          (category) =>
            '<option value="' + C.escape(category.id) + '"' +
            (Number(options.categoryId) === Number(category.id) ? " selected" : "") + ">" +
            C.escape(category.name) + "</option>",
        )
        .join("");
    return (
      '<div class="st-toolbar">' +
      '<label class="st-search">' +
      '<input id="st-catalogue-search" type="search" aria-label="Search items" placeholder="Search items" value="' +
      C.escape(options.query || "") + '"></label>' +
      '<label class="st-select">' +
      '<select id="st-category-filter" aria-label="Category">' + categoryOptions + "</select></label>" +
      missingFiltersHtml(catalogue, options.missing) +
      "</div>" +
      '<div id="st-catalogue-results">' + resultsHtml(catalogue, options) + "</div>" +
      categoryPanelHtml(catalogue, options)
    );
  }

  function listHtml(catalogue, options) {
    const opts = options || {};
    const tab = opts.tab || "items";
    const items = (catalogue && catalogue.items) || [];
    const suppliers = (catalogue && catalogue.suppliers) || [];
    const error = opts.error
      ? '<p class="status error" role="status">' + C.escape(opts.error) + "</p>"
      : "";
    const tabs = C.tabs(
      [
        { value: "items", label: "Items" },
        { value: "suppliers", label: "Suppliers" },
        { value: "high-to", label: "High TO" },
      ],
      tab,
    );
    const add =
      tab === "suppliers"
        ? '<button type="button" class="primary" data-action="add-supplier">Add supplier</button>'
        : tab === "items"
          ? '<button type="button" class="primary" data-action="add-item">Add item</button>'
          : "";
    const panel =
      tab === "suppliers"
        ? '<div class="st-suppliers">' + S.listHtml(suppliers) +
          '<p class="st-note">Weekend cover raises PAR on the chosen day for the next count. The saved PAR does not change.</p></div>'
        : tab === "high-to"
          ? window.StocktakeHighTo.listHtml(catalogue, {
              query: opts.highToQuery !== undefined ? opts.highToQuery : opts.query,
              categoryId: opts.highToCategoryId !== undefined ? opts.highToCategoryId : opts.categoryId,
              zeroOnly: opts.zeroOnly,
              highToOn: opts.highToOn,
            })
          : itemsPanelHtml(catalogue, opts);
    const rolePrefix = opts.role === "admin" ? '<span class="st-desktop-only">Admin · </span>' : "";
    return (
      '<div class="st-catalogue">' +
      '<div class="st-catalogue-head"><div><h1>Catalogue</h1>' +
      '<p class="st-count-meta">' + rolePrefix + C.escape(items.length) + " items, " +
      C.escape(suppliers.length) + " suppliers</p></div>" + add + "</div>" +
      tabs + error + panel + "</div>"
    );
  }

  function mount(options) {
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    const root = opts.root || doc.getElementById("stocktake-catalogue");
    const state = {
      role: opts.role || null,
      tab: "items",
      catalogue: null,
      query: "",
      categoryId: "",
      missing: null,
      highToQuery: "",
      highToCategoryId: "",
      zeroOnly: false,
      error: null,
      categoryError: null,
      loading: false,
    };
    let searchTimer = null;
    let highToTimer = null;
    let activeEditor = null;

    const TAB_CRUMBS = {
      items: "Catalogue / Items",
      suppliers: "Catalogue / Suppliers",
      "high-to": "Catalogue / High TO",
    };

    function syncBreadcrumb(custom) {
      if (win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
        win.StayCrew.setBreadcrumb(custom || TAB_CRUMBS[state.tab] || "Catalogue / Items");
      }
    }

    function highToOn() {
      return Boolean(state.catalogue && state.catalogue.high_to && state.catalogue.high_to.on);
    }

    function render() {
      syncBreadcrumb();
      root.innerHTML = listHtml(state.catalogue, {
        role: state.role,
        tab: state.tab,
        query: state.query,
        categoryId: state.categoryId,
        missing: state.missing,
        highToQuery: state.highToQuery,
        highToCategoryId: state.highToCategoryId,
        zeroOnly: state.zeroOnly,
        highToOn: highToOn(),
        error: state.error,
        categoryError: state.categoryError,
        loading: state.loading,
      });
    }

    function renderResults() {
      const results = root.querySelector("#st-catalogue-results");
      if (!results) {
        render();
        return;
      }
      results.innerHTML = resultsHtml(state.catalogue, state);
    }

    function renderHighToResults() {
      const results = root.querySelector("#st-high-to-results");
      if (!results) {
        render();
        return;
      }
      results.innerHTML = window.StocktakeHighTo.resultsHtml(state.catalogue, {
        query: state.highToQuery,
        categoryId: state.highToCategoryId,
        zeroOnly: state.zeroOnly,
        highToOn: highToOn(),
      });
    }

    async function load() {
      state.loading = true;
      try {
        state.catalogue = await api.request("/api/stocktake/catalogue");
        state.error = null;
      } catch (error) {
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        if (!activeEditor) render();
      }
    }

    function setTab(tab) {
      state.tab = tab;
      state.error = null;
      render();
    }

    function setQuery(query) {
      state.query = String(query === null || query === undefined ? "" : query);
      renderResults();
    }

    function setCategory(value) {
      state.categoryId = value === null || value === undefined ? "" : String(value);
      renderResults();
    }

    function setMissing(key) {
      state.missing = state.missing === key ? null : key;
      render();
    }

    async function addCategory(name) {
      const trimmed = String(name === null || name === undefined ? "" : name).trim();
      if (!trimmed) {
        state.categoryError = "Enter a category name.";
        render();
        return;
      }
      try {
        await api.request("/api/stocktake/categories", { method: "POST", body: { name: trimmed } });
        state.categoryError = null;
        await load();
      } catch (error) {
        state.categoryError = api.messageFor(error);
        render();
      }
    }

    async function renameCategory(id, name) {
      const trimmed = String(name === null || name === undefined ? "" : name).trim();
      if (!trimmed) {
        state.categoryError = "Enter a category name.";
        render();
        return;
      }
      try {
        await api.request("/api/stocktake/categories/" + encodeURIComponent(id), {
          method: "PUT",
          body: { name: trimmed },
        });
        state.categoryError = null;
        await load();
      } catch (error) {
        state.categoryError = api.messageFor(error);
        render();
      }
    }

    async function postSupplier(input, supplier) {
      await api.request(
        supplier
          ? "/api/stocktake/suppliers/" + encodeURIComponent(supplier.id)
          : "/api/stocktake/suppliers",
        { method: supplier ? "PUT" : "POST", body: input },
      );
      await load();
    }

    async function saveSupplier(input, supplier) {
      try {
        await postSupplier(input, supplier);
        state.error = null;
      } catch (error) {
        state.error = api.messageFor(error);
        render();
      }
    }

    function openSupplierForm(supplier) {
      return S.openForm({
        supplier,
        document: doc,
        messageFor: api.messageFor,
        onSave: (input) => postSupplier(input, supplier),
      });
    }

    function openItemForm(item) {
      const editor = window.StocktakeItemEditor.openForm({
        item,
        catalogue: state.catalogue,
        highToOn: highToOn(),
        host: root,
        document: doc,
        window: win,
        api,
        images: window.StocktakeImages,
        messageFor: api.messageFor,
        onSave: async (input) => {
          await window.StocktakeItemEditor.save(api, item, input);
          await load();
        },
        onPhotoChanged: () => load(),
        onClose: () => {
          activeEditor = null;
          render();
        },
      });
      activeEditor = editor;
      syncBreadcrumb(item ? "Catalogue / Items / " + item.name : "Catalogue / Items / Add item");
      return editor;
    }

    async function setHighTo(on) {
      try {
        const result = await window.StocktakeHighTo.saveSwitch(api, on);
        if (state.catalogue) state.catalogue.high_to = result;
        state.error = null;
        render();
      } catch (error) {
        state.error = api.messageFor(error);
        render();
      }
    }

    async function setHighToPct(itemId, pct) {
      const item = ((state.catalogue && state.catalogue.items) || []).find(
        (entry) => Number(entry.id) === Number(itemId),
      );
      if (!item) return;
      try {
        await window.StocktakeHighTo.savePct(api, item, pct);
        state.error = null;
        await load();
      } catch (error) {
        state.error = error && error.code ? api.messageFor(error) : (error && error.message) || api.messageFor(error);
        render();
      }
    }

    root.addEventListener("click", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const tab = target.closest(".st-tabs button[data-value]");
      if (tab) {
        setTab(tab.getAttribute("data-value"));
        return;
      }
      const missing = target.closest('[data-action="filter-missing"]');
      if (missing) {
        setMissing(missing.getAttribute("data-missing"));
        return;
      }
      const addSupplier = target.closest('[data-action="add-supplier"]');
      if (addSupplier) {
        openSupplierForm(null);
        return;
      }
      const addItem = target.closest('[data-action="add-item"]');
      if (addItem) {
        openItemForm(null);
        return;
      }
      const editItem = target.closest('[data-action="edit-item"]');
      if (editItem) {
        const id = Number(editItem.getAttribute("data-item-id"));
        const item = ((state.catalogue && state.catalogue.items) || []).find(
          (entry) => Number(entry.id) === id,
        );
        if (item) openItemForm(item);
        return;
      }
      const zeroFilter = target.closest('[data-action="filter-zero"]');
      if (zeroFilter) {
        state.zeroOnly = !state.zeroOnly;
        render();
        return;
      }
      const editSupplier = target.closest('[data-action="edit-supplier"]');
      if (editSupplier) {
        const id = Number(editSupplier.getAttribute("data-supplier-id"));
        const supplier = ((state.catalogue && state.catalogue.suppliers) || []).find(
          (entry) => Number(entry.id) === id,
        );
        if (supplier) openSupplierForm(supplier);
        return;
      }
      const addCategoryButton = target.closest('[data-action="add-category"]');
      if (addCategoryButton) {
        const input = root.querySelector("#st-new-category");
        addCategory(input ? input.value : "");
        return;
      }
      const rename = target.closest('[data-action="rename-category"]');
      if (rename) {
        const id = Number(rename.getAttribute("data-category-id"));
        const input = root.querySelector('[data-category-input="' + id + '"]');
        renameCategory(id, input ? input.value : "");
      }
    });

    root.addEventListener("input", (event) => {
      if (!event.target) return;
      if (event.target.id === "st-catalogue-search") {
        state.query = event.target.value;
        if (searchTimer !== null) win.clearTimeout(searchTimer);
        searchTimer = win.setTimeout(() => {
          searchTimer = null;
          renderResults();
        }, 250);
        return;
      }
      if (event.target.id === "st-high-to-search") {
        state.highToQuery = event.target.value;
        if (highToTimer !== null) win.clearTimeout(highToTimer);
        highToTimer = win.setTimeout(() => {
          highToTimer = null;
          renderHighToResults();
        }, 250);
      }
    });

    root.addEventListener("change", (event) => {
      if (!event.target) return;
      if (event.target.id === "st-category-filter") {
        setCategory(event.target.value);
        return;
      }
      if (event.target.id === "st-high-to-category") {
        state.highToCategoryId = String(event.target.value || "");
        renderHighToResults();
        return;
      }
      if (event.target.id === "st-high-to-switch") {
        setHighTo(event.target.checked);
        return;
      }
      if (event.target.getAttribute && event.target.getAttribute("data-high-to-input")) {
        setHighToPct(event.target.getAttribute("data-high-to-input"), event.target.value);
      }
    });

    return {
      state,
      load,
      setTab,
      setQuery,
      setCategory,
      setMissing,
      addCategory,
      renameCategory,
      saveSupplier,
      openSupplierForm,
      openItemForm,
      setHighTo,
      setHighToPct,
      render,
      destroy() {
        if (searchTimer !== null) win.clearTimeout(searchTimer);
        if (highToTimer !== null) win.clearTimeout(highToTimer);
      },
    };
  }

  window.StocktakeCatalogue = {
    mount,
    listHtml,
    itemRowHtml,
    filterItems,
    missingFiltersHtml,
    categoryPanelHtml,
    itemsPanelHtml,
    resultsHtml,
    formatPrice,
    frequencyLabel,
  };
})();
