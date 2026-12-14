// S16 Stocktake accounts (task T29). Admin only. The form creates Storekeeper
// and Purchasing accounts; the password is never rendered back and is cleared
// after a successful create.

(function () {
  const C = window.StocktakeComponents;
  const api = window.StocktakeApi;

  const ROLES = [
    { value: "storekeeper", label: "Storekeeper" },
    { value: "purchasing", label: "Purchasing" },
  ];

  function roleLabel(role) {
    const entry = ROLES.find((item) => item.value === role);
    return entry ? entry.label : String(role);
  }

  function roleClass(role) {
    return ROLES.some((entry) => entry.value === role) ? "st-role-" + role : "";
  }

  function listHtml(accounts) {
    const list = accounts || [];
    if (list.length === 0) return C.empty("No accounts yet", "Create the first Storekeeper or Purchasing account.");
    return (
      '<table class="st-table st-accounts-table"><thead><tr>' +
      '<th scope="col">Username</th><th scope="col">Role</th><th scope="col">Status</th>' +
      "</tr></thead><tbody>" +
      list
        .map(
          (account) =>
            '<tr><td data-label="Username"><strong>' + C.escape(account.username) + "</strong></td>" +
            '<td data-label="Role"><span class="pill st-status ' + roleClass(account.role) + '">' + C.escape(roleLabel(account.role)) + "</span></td>" +
            '<td data-label="Status"><span class="pill st-status st-active">Active</span></td></tr>',
        )
        .join("") +
      "</tbody></table>"
    );
  }

  function invalidAttrs(error, errorId) {
    if (!error) return "";
    return ' class="st-input-error" aria-invalid="true" aria-describedby="' + C.escape(errorId) + '"';
  }

  function formHtml(values, errors, message) {
    const v = values || {};
    const e = errors || {};
    const role = v.role || "storekeeper";
    const choices = ROLES.map(
      (entry) =>
        '<label class="st-role-choice"><input type="radio" name="role" value="' + entry.value + '"' +
        (role === entry.value ? " checked" : "") + ">" + entry.label + "</label>",
    ).join("");
    return (
      '<form class="st-form st-account-form" novalidate>' +
      (message ? '<p class="status ok" role="status">' + C.escape(message) + "</p>" : "") +
      '<label>Username<input name="username" autocomplete="off" value="' + C.escape(v.username || "") + '"' +
      invalidAttrs(e.username, "st-account-username-error") + "></label>" +
      C.fieldError("st-account-username-error", e.username) +
      '<label>Password<input name="password" type="password" autocomplete="new-password" value=""' +
      invalidAttrs(e.password, "st-account-password-error") + "></label>" +
      C.fieldError("st-account-password-error", e.password) +
      '<fieldset class="st-role-choice-group"><legend>Role</legend>' + choices + "</fieldset>" +
      C.fieldError("st-account-role-error", e.role) +
      '<button type="button" class="primary" data-action="create-account">Create account</button>' +
      "</form>"
    );
  }

  function readForm(root) {
    const value = (name) => {
      const element = root.querySelector('[name="' + name + '"]');
      return element ? String(element.value) : "";
    };
    const checked = root.querySelector('input[name="role"]:checked');
    return {
      username: value("username").trim(),
      password: value("password"),
      role: checked ? checked.value : "",
    };
  }

  function validateForm(input) {
    const errors = {};
    if (!input.username || !String(input.username).trim()) errors.username = "Enter a username.";
    if (!input.password || !String(input.password).trim()) errors.password = "Enter a password.";
    if (!ROLES.some((entry) => entry.value === input.role)) errors.role = "Choose a role: Storekeeper or Purchasing.";
    return errors;
  }

  function create(apiClient, input) {
    return apiClient.request("/api/stocktake/accounts", { method: "POST", body: input });
  }

  function pageHtml(state) {
    const error = state.error ? '<p class="status error" role="alert">' + C.escape(state.error) + "</p>" : "";
    return (
      '<div class="st-accounts"><div class="st-accounts-head"><div><h1>Stocktake accounts</h1>' +
      '<p class="st-count-meta"><span class="st-desktop-only">Admin · </span>Storekeeper and Purchasing roles</p></div></div>' + error +
      '<div class="st-accounts-layout"><div class="st-accounts-list">' + listHtml(state.accounts) + "</div>" +
      '<section class="st-account-create"><h2>Create account</h2>' +
      formHtml(state.values, state.errors, state.message) + "</section></div></div>"
    );
  }

  function mount(options) {
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    const root = opts.root || doc.getElementById("stocktake-accounts");
    const state = {
      accounts: [],
      values: { username: "", password: "", role: "storekeeper" },
      errors: {},
      message: "",
      error: null,
      loading: false,
    };

    function render() {
      if (win.StayCrew && typeof win.StayCrew.setBreadcrumb === "function") {
        win.StayCrew.setBreadcrumb("Accounts");
      }
      root.innerHTML = pageHtml(state);
    }

    async function load() {
      state.loading = true;
      try {
        const result = await api.request("/api/stocktake/accounts");
        state.accounts = result.accounts || [];
        state.error = null;
      } catch (error) {
        state.error = api.messageFor(error);
      } finally {
        state.loading = false;
        render();
      }
    }

    async function submit(input) {
      state.values = { ...input };
      state.errors = validateForm(input);
      state.message = "";
      if (Object.keys(state.errors).length > 0) {
        render();
        return;
      }
      try {
        await create(api, input);
        state.values = { username: "", password: "", role: "storekeeper" };
        state.errors = {};
        state.message = "Account created.";
        state.error = null;
        await load();
      } catch (error) {
        if (error && error.code === "name_taken") {
          state.errors = { username: "That username is already taken." };
          state.message = "";
        } else {
          state.errors = {};
          state.error = api.messageFor(error);
        }
        render();
      }
    }

    root.addEventListener("click", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest('[data-action="create-account"]')) submit(readForm(root));
    });

    return { state, load, create: submit, render };
  }

  window.StocktakeAccounts = { ROLES, roleLabel, listHtml, formHtml, readForm, validateForm, create, pageHtml, mount };
})();
