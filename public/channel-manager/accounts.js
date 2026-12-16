// CM5 Frontdesk accounts (task T09d). Admin only. Lists the frontdesk
// accounts and creates new ones. The password is never rendered back and is
// cleared after a successful create.

(function () {
  const C = window.ChannelManagerComponents;
  const api = window.ChannelManagerApi;

  const REGION_KEYS = ["header", "messages", "list", "form"];

  function initials(username) {
    const parts = String(username || "").split(/[^A-Za-z0-9]+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
  }

  function fieldErrorsFrom(error) {
    const fields = error && error.details && Array.isArray(error.details.fields) ? error.details.fields : [];
    const errors = {};
    for (const entry of fields) {
      if (!entry || !entry.field) continue;
      if (entry.field === "username" || entry.field === "password") {
        errors[entry.field] = String(entry.message || "Check this field");
      }
    }
    return errors;
  }

  function validateForm(input) {
    const errors = {};
    if (!String(input.username || "").trim()) errors.username = "Enter a username";
    if (!String(input.password || "").trim()) errors.password = "Enter a password";
    return errors;
  }

  function headerHtml() {
    return (
      '<header class="cm-page-header cm-accounts-head"><div><h1>Frontdesk accounts</h1>' +
      '<p class="cm-subtitle">Frontdesk staff see Bookings and Calendar only. Only an Admin can create or change these accounts.</p>' +
      "</div></header>"
    );
  }

  function messagesHtml(state) {
    let html = "";
    if (state.message) {
      html += '<p class="cm-saved" role="status">' + C.icon("check") + "<span>" + C.escape(state.message) + "</span></p>";
    }
    if (state.formError) html += C.errorBanner(state.formError);
    return html;
  }

  function accountRowHtml(account) {
    return (
      '<tr data-account-id="' + C.escape(account.user_id) + '">' +
      '<td class="cm-account-user" data-label="Username"><span class="cm-avatar" aria-hidden="true">' +
      C.escape(initials(account.username)) + "</span><strong>" + C.escape(account.username) + "</strong></td>" +
      '<td class="cm-account-role" data-label="Role"><span class="pill cm-role">Frontdesk</span></td>' +
      '<td class="cm-account-status" data-label="Status">' + C.statusBadge("active") + "</td></tr>"
    );
  }

  function listHtml(state) {
    if (state.loading) return C.loading("Loading accounts...");
    if (state.error) return C.errorBanner(state.error, "Retry");
    if (!state.accounts.length) return C.empty("No Frontdesk accounts yet", "Create the first Frontdesk account.");
    return (
      '<div class="cm-table-wrap"><table class="cm-table cm-accounts-table"><thead><tr>' +
      '<th scope="col">Username</th><th scope="col">Role</th><th scope="col">Status</th>' +
      "</tr></thead><tbody>" +
      state.accounts.map(accountRowHtml).join("") +
      "</tbody></table></div>"
    );
  }

  function formHtml(state) {
    const values = state.values;
    const errors = state.errors;
    const locked = state.nameTaken !== null && String(values.username) === String(state.nameTaken);
    const submitContent = state.submitting
      ? '<span role="status">Creating...</span>'
      : C.icon("plus") + "<span>Create account</span>";
    return (
      '<section class="cm-account-create" aria-labelledby="cm-account-create-title">' +
      '<h2 class="cm-card-title" id="cm-account-create-title">Create Frontdesk account</h2>' +
      '<form class="cm-account-form" data-form="account" novalidate>' +
      '<div class="cm-field"><label for="cm-account-username">Username</label>' +
      '<input id="cm-account-username" name="username" type="text" autocomplete="off" value="' +
      C.escape(values.username) + '"' +
      (errors.username ? ' class="cm-input-error" aria-invalid="true" aria-describedby="cm-account-username-error"' : "") +
      ">" +
      (errors.username
        ? '<p class="cm-field-error" id="cm-account-username-error">' + C.escape(errors.username) + "</p>"
        : "") +
      "</div>" +
      '<div class="cm-field"><label for="cm-account-password">Password</label>' +
      '<input id="cm-account-password" name="password" type="password" autocomplete="new-password" value=""' +
      (errors.password ? ' class="cm-input-error" aria-invalid="true" aria-describedby="cm-account-password-error"' : "") +
      ">" +
      (errors.password
        ? '<p class="cm-field-error" id="cm-account-password-error">' + C.escape(errors.password) + "</p>"
        : "") +
      "</div>" +
      '<button type="submit" class="cm-btn primary"' + (locked || state.submitting ? " disabled" : "") + ">" +
      submitContent + "</button></form></section>"
    );
  }

  function pageRegions(state) {
    return {
      header: headerHtml(),
      messages: messagesHtml(state),
      list: listHtml(state),
      form: formHtml(state),
    };
  }

  function pageMarkup(regions) {
    const region = (key) =>
      '<div class="cm-region" data-cm-region="' + key + '">' + (regions ? regions[key] : "") + "</div>";
    return (
      '<div class="cm-accounts">' + region("header") + region("messages") +
      '<div class="cm-accounts-layout"><div class="cm-accounts-list">' + region("list") + "</div>" +
      region("form") + "</div></div>"
    );
  }

  function pageSkeletonHtml() {
    return pageMarkup(null);
  }

  function pageHtml(state) {
    return pageMarkup(pageRegions(state));
  }

  function mount(options) {
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    let root = opts.root || doc.getElementById("cm-accounts");
    if (!root) {
      root = doc.createElement("main");
      root.id = "cm-accounts";
      doc.body.appendChild(root);
    }
    root.classList.add("cm-page");

    const state = {
      accounts: [],
      loading: true,
      error: null,
      formError: null,
      values: { username: "" },
      errors: {},
      message: "",
      submitting: false,
      nameTaken: null,
    };

    let listDirty = true;
    let formDirty = true;
    // The password is kept out of state and markup; it is only carried in a
    // local variable while the form region is re-rendered.
    let pendingPassword = null;
    let passwordCleared = false;

    function captureFocus() {
      const active = doc.activeElement;
      if (!active || !active.tagName) return null;
      let key = null;
      if (active.id) key = "#" + active.id;
      else if (typeof active.getAttribute === "function") {
        const action = active.getAttribute("data-action");
        if (action) key = '[data-action="' + action + '"]';
      }
      if (!key) return null;
      const info = { key: key, isText: false, start: null, end: null };
      if (active.matches && active.matches("input, textarea") && typeof active.selectionStart === "number") {
        info.isText = true;
        info.start = active.selectionStart;
        info.end = active.selectionEnd;
      }
      return info;
    }

    function restoreFocus(info) {
      if (!info) return;
      let el = null;
      if (info.key.charAt(0) === "#") el = doc.getElementById(info.key.slice(1));
      else if (info.key.charAt(0) === "[") el = doc.querySelector(info.key);
      if (!el) return;
      if (doc.activeElement !== el) el.focus();
      if (info.isText && typeof el.setSelectionRange === "function") el.setSelectionRange(info.start, info.end);
    }

    function render() {
      if (win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
        win.StayCrew.setBreadcrumb("Accounts");
      }
      if (!root.dataset.cmRegions) {
        root.innerHTML = pageSkeletonHtml();
        root.dataset.cmRegions = "1";
      }
      const focus = captureFocus();
      // A form re-rendered from state keeps the typed username. The password
      // is never copied into state or rendered back.
      if (formDirty) {
        const username = root.querySelector("#cm-account-username");
        if (username) state.values.username = String(username.value);
        const passwordEl = root.querySelector("#cm-account-password");
        if (passwordEl) pendingPassword = String(passwordEl.value);
      }
      const regions = pageRegions(state);
      for (const key of REGION_KEYS) {
        const el = root.querySelector('[data-cm-region="' + key + '"]');
        if (!el) continue;
        if (key === "list" && !listDirty) continue;
        if (key === "form" && !formDirty) continue;
        const html = regions[key];
        if (el.innerHTML !== html) el.innerHTML = html;
      }
      if (formDirty) {
        const passwordEl = root.querySelector("#cm-account-password");
        if (passwordEl) {
          if (passwordCleared) passwordEl.value = "";
          else if (pendingPassword !== null) passwordEl.value = pendingPassword;
        }
      }
      listDirty = false;
      formDirty = false;
      restoreFocus(focus);
    }

    async function load() {
      state.loading = true;
      state.error = null;
      listDirty = true;
      render();
      try {
        const payload = await api.get("/api/channel-manager/accounts");
        state.accounts = (payload && payload.accounts) || [];
        state.error = null;
      } catch (error) {
        state.accounts = [];
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        listDirty = true;
        render();
      }
    }

    function readForm() {
      const username = root.querySelector("#cm-account-username");
      const password = root.querySelector("#cm-account-password");
      return {
        username: username ? String(username.value).trim() : "",
        password: password ? String(password.value) : "",
      };
    }

    function focusFirstError() {
      const invalid = root.querySelector('[data-form="account"] [aria-invalid="true"]');
      if (invalid) invalid.focus();
    }

    async function submit() {
      if (state.submitting) return;
      const input = readForm();
      state.values.username = input.username;
      state.errors = validateForm(input);
      state.message = "";
      state.formError = null;
      if (Object.keys(state.errors).length > 0) {
        formDirty = true;
        render();
        focusFirstError();
        return;
      }
      state.submitting = true;
      formDirty = true;
      render();
      try {
        await api.post("/api/channel-manager/accounts", { username: input.username, password: input.password });
        state.submitting = false;
        passwordCleared = true;
        state.values = { username: "" };
        state.errors = {};
        state.nameTaken = null;
        state.message = "Account created";
        state.error = null;
        formDirty = true;
        await load();
      } catch (error) {
        state.submitting = false;
        if (error && error.code === "name_taken") {
          state.errors = { username: "Username is already taken" };
          state.nameTaken = input.username;
          state.message = "";
        } else if (error && error.code === "invalid_input") {
          const fields = fieldErrorsFrom(error);
          state.errors = Object.keys(fields).length ? fields : { username: api.messageFor(error) };
          state.message = "";
        } else {
          state.errors = {};
          state.formError = api.messageFor(error);
        }
        formDirty = true;
        render();
        focusFirstError();
      }
    }

    function onInput(event) {
      const target = event.target;
      if (!target || !target.id) return;
      if (target.id !== "cm-account-username") return;
      state.values.username = String(target.value);
      if (state.nameTaken === null || String(target.value) === String(state.nameTaken)) return;
      // The username changed, so the taken-name lock is released in place.
      // Re-rendering here would clear the password field, so update the DOM.
      state.nameTaken = null;
      delete state.errors.username;
      target.classList.remove("cm-input-error");
      target.removeAttribute("aria-invalid");
      target.removeAttribute("aria-describedby");
      const errorEl = root.querySelector("#cm-account-username-error");
      if (errorEl) errorEl.remove();
      const button = root.querySelector('[data-form="account"] button[type="submit"]');
      if (button) button.disabled = false;
    }

    function onSubmit(event) {
      const form = event.target && event.target.closest ? event.target.closest("[data-form]") : null;
      if (!form) return;
      event.preventDefault();
      if (form.getAttribute("data-form") === "account") submit();
    }

    function onClick(event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const action = target.closest("[data-action]");
      if (!action) return;
      if (action.getAttribute("data-action") === "retry") load();
    }

    root.addEventListener("input", onInput);
    root.addEventListener("submit", onSubmit);
    root.addEventListener("click", onClick);

    function destroy() {
      root.removeEventListener("input", onInput);
      root.removeEventListener("submit", onSubmit);
      root.removeEventListener("click", onClick);
    }

    return { state, load, render, destroy, submit };
  }

  window.ChannelManagerAccounts = { mount };
})();
