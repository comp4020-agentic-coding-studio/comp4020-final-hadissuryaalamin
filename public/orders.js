(function () {
  const $ = (id) => document.getElementById(id);
  const statusLabels = { draft: "Draft", requested: "Requested", placed: "Placed", received: "Received", cancelled: "Cancelled" };
  const groups = ["waiting", "placed", "completed"];
  const maxQuantity = 2_147_483_647;
  const unavailable = "Orders are unavailable. Try again.";
  const cards = new Map();
  const active = new Set();
  let orders = [];
  let reports = [];
  let me;
  let ready = false;
  let lastWriteAt = 0;

  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function button(text, className, type = "button") {
    const el = node("button", text, className);
    el.type = type;
    return el;
  }

  function errorBox(box, message = "") {
    box.textContent = message;
    box.hidden = !message;
  }

  async function request(url, method = "GET", body) {
    const options = { method, cache: "no-store" };
    if (body !== undefined) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options).catch(() => { throw new Error(unavailable); });
    if (response.status === 401) location.assign("/");
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error ?? unavailable);
    return data;
  }

  function groupFor(order) {
    if (order.status === "draft" || order.status === "requested") return "waiting";
    return order.status === "placed" ? "placed" : "completed";
  }

  function numberField(label, min, max, value = "") {
    const input = node("input");
    input.type = "number";
    input.min = String(min);
    input.max = String(max);
    input.step = "1";
    input.inputMode = "numeric";
    input.value = value;
    input.setAttribute("aria-label", label);
    return input;
  }

  function orderLines(order, editInputs) {
    const list = node("ul", undefined, "order-lines");
    for (const line of order.lines) {
      const row = node("li", undefined, "order-line");
      const amounts = node("dl", undefined, "order-amounts");
      for (const [field, label] of [["requested", "Requested"], ["ordered", "Ordered"], ["received", "Received"], ["outstanding", "Outstanding"]]) {
        const cell = node("div");
        const value = node("dd");
        if (field === "ordered" && editInputs) {
          const input = numberField(`Ordered quantity for ${line.item_name}`, 0, maxQuantity, line.ordered);
          editInputs.push({ line, input });
          value.append(input);
        } else value.textContent = line[field];
        cell.append(node("dt", label), value);
        amounts.append(cell);
      }
      row.append(node("strong", line.item_name), amounts);
      list.append(row);
    }
    return list;
  }

  function trackDraft(form) {
    form.addEventListener("input", () => { form.dataset.dirty = "true"; });
  }

  async function changeOrder(order, scope, error, action, message, preserveEdits = false) {
    if (active.has(order.id)) return;
    active.add(order.id);
    const buttons = [...scope.querySelectorAll("button")];
    buttons.forEach((control) => { control.disabled = true; });
    errorBox(error);
    try {
      const { order: updated } = await action();
      const draft = scope.querySelector(".order-edit[data-dirty]");
      const draftValues = preserveEdits && draft ? [...draft.querySelectorAll("input")].map((input) => input.value) : null;
      const currentForm = scope.querySelector("form");
      if (currentForm) delete currentForm.dataset.dirty;
      orders = orders.map((current) => current.id === updated.id ? updated : current);
      renderOrders();
      if (draftValues) {
        const newForm = cards.get(updated.id)?.element.querySelector(".order-edit");
        if (newForm) {
          newForm.querySelectorAll("input").forEach((input, index) => { input.value = draftValues[index] ?? input.value; });
          newForm.dataset.dirty = "true";
        }
      }
      $("orders-feedback").textContent = typeof message === "function" ? message(updated) : message;
    } catch (failure) { errorBox(error, failure.message); }
    finally {
      lastWriteAt = Date.now();
      active.delete(order.id);
      buttons.forEach((control) => { control.disabled = false; });
    }
  }

  function waitingActions(order, body, error) {
    const actions = node("div", undefined, "order-actions");
    if (order.status === "draft") {
      const retry = button("Retry Slack request");
      retry.addEventListener("click", () => void changeOrder(order, body, error,
        () => request(`/api/orders/${order.id}/request`, "POST"), "Request sent to Slack.", true));
      actions.append(retry);
    }
    if (me.role === "admin") {
      const cancel = button("Cancel order", "danger");
      cancel.addEventListener("click", () => {
        if (window.confirm(`Cancel order ${order.reference}?`)) void changeOrder(order, body, error,
          () => request(`/api/orders/${order.id}`, "PATCH", { status: "cancelled" }), "Order cancelled.");
      });
      actions.append(cancel);
    }
    if (actions.childElementCount) body.append(actions);
  }

  function editForm(order, body, error) {
    const form = node("form", undefined, "order-edit");
    form.noValidate = true;
    const inputs = [];
    const actions = node("div", undefined, "order-actions");
    const place = button("Mark placed", "primary", "submit");
    place.value = "placed";
    actions.append(button("Save quantities", undefined, "submit"), place);
    form.append(orderLines(order, inputs), actions);
    trackDraft(form);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (inputs.some(({ input }) => !input.checkValidity() || !Number.isInteger(input.valueAsNumber))) {
        errorBox(error, "Enter a whole ordered quantity of zero or more for each line.");
        return;
      }
      const lines = inputs.map(({ line, input }) => ({ order_line_id: line.id, ordered: input.valueAsNumber }));
      const placing = event.submitter?.value === "placed";
      void changeOrder(order, body, error, () => request(`/api/orders/${order.id}`, "PATCH", { lines, status: placing ? "placed" : undefined }),
        placing ? "Order marked as placed." : "Ordered quantities saved.");
    });
    return form;
  }

  function deliveryForm(order, body, error) {
    const lines = order.lines.filter((line) => line.outstanding > 0);
    if (!lines.length) return node("p", "No quantities are outstanding.", "muted");
    const form = node("form", undefined, "receive-order");
    form.noValidate = true;
    form.append(node("h3", "Record a delivery"));
    const fields = node("div", undefined, "receive-fields");
    const inputs = lines.map((line) => {
      const label = node("label", line.item_name);
      const input = numberField(`Received quantity for ${line.item_name}`, 1, line.outstanding);
      label.append(input);
      fields.append(label);
      return { line, input };
    });
    const notesLabel = node("label", "Delivery notes (optional)");
    const notes = node("textarea");
    notes.rows = 2;
    notesLabel.append(notes);
    form.append(fields, notesLabel, button("Record delivery", "primary", "submit"));
    trackDraft(form);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const quantities = [];
      for (const { line, input } of inputs) {
        const quantity = input.valueAsNumber;
        if (quantity > line.outstanding) {
          errorBox(error, `Only ${line.outstanding} outstanding for ${line.item_name}.`);
          return;
        }
        if (input.validity.badInput || (input.value && (!Number.isInteger(quantity) || quantity < 1))) {
          errorBox(error, `Enter a positive whole quantity for ${line.item_name}.`);
          return;
        }
        if (input.value) quantities.push({ order_line_id: line.id, quantity });
      }
      if (!quantities.length) { errorBox(error, "Enter a quantity for at least one delivered item."); return; }
      void changeOrder(order, body, error, () => request(`/api/orders/${order.id}/deliveries`, "POST", { lines: quantities, notes: notes.value }),
        (updated) => updated.status === "received" ? "Delivery recorded. The order is complete." : "Partial delivery recorded.");
    });
    return form;
  }

  function orderCard(order) {
    const card = node("details", undefined, "order-card");
    const summary = node("summary");
    const caption = node("span", undefined, "order-caption");
    caption.append(node("strong", order.supplier), node("span", order.reference, "muted"), node("span", statusLabels[order.status], "chip"));
    summary.append(caption);
    const body = node("div", undefined, "order-body");
    const error = node("p", undefined, "order-error");
    error.hidden = true;
    error.setAttribute("role", "alert");
    const group = groupFor(order);
    body.append(group === "waiting" && me.role === "admin" ? editForm(order, body, error) : orderLines(order));
    if (group === "waiting") waitingActions(order, body, error);
    if (group === "placed") body.append(deliveryForm(order, body, error));
    if (order.slack_channel && order.slack_message_ts) {
      const link = node("a", "Open Slack thread");
      link.href = `https://app.slack.com/archives/${encodeURIComponent(order.slack_channel)}/p${encodeURIComponent(order.slack_message_ts.replace(".", ""))}`;
      body.append(link);
    }
    body.append(error);
    card.append(summary, body);
    return card;
  }

  function renderOrders() {
    const displays = { waiting: [], placed: [], completed: [] };
    const next = new Set();
    for (const order of orders) {
      const current = cards.get(order.id);
      const key = JSON.stringify(order);
      const element = current?.key === key ? current.element : orderCard(order);
      element.open = current?.element.open ?? false;
      cards.set(order.id, { key, element });
      next.add(order.id);
      displays[groupFor(order)].push(element);
    }
    for (const id of cards.keys()) if (!next.has(id)) cards.delete(id);
    for (const group of groups) {
      const list = $(`orders-${group}`);
      const elements = displays[group];
      if (list.children.length !== elements.length || elements.some((element, index) => list.children[index] !== element)) list.replaceChildren(...elements);
      $(`${group}-empty`).hidden = elements.length > 0;
    }
  }

  function renderReports() {
    const list = $("linen-reports");
    $("linen-history").hidden = !reports.length;
    list.replaceChildren(...reports.map((report) => {
      const values = [`${report.arrival_date} · ${report.pieces} ${report.sheet_type.replace("-", " ")} sheet${report.pieces === 1 ? "" : "s"}`, report.delivery_reference, report.notes];
      return node("li", values.filter(Boolean).join(" · "));
    }));
  }

  const linen = $("linen-form");
  linen.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = linen.querySelector("button");
    if (submit.disabled || !linen.reportValidity()) return;
    const error = linen.querySelector(".order-error");
    const feedback = $("linen-feedback");
    const data = Object.fromEntries(new FormData(linen));
    errorBox(error);
    feedback.hidden = true;
    submit.disabled = true;
    active.add("linen");
    try {
      const { report } = await request("/api/soiled-linen", "POST", { ...data, pieces: Number(data.pieces) });
      reports = [...reports, report].sort((a, b) => b.arrival_date.localeCompare(a.arrival_date) || b.id - a.id);
      renderReports();
      linen.reset();
      feedback.textContent = "Soiled linen report filed.";
      feedback.hidden = false;
    } catch (failure) { errorBox(error, failure.message); }
    finally {
      lastWriteAt = Date.now();
      active.delete("linen");
      submit.disabled = false;
    }
  });

  function update({ orders: current, reports: filed }) {
    if (!ready || JSON.stringify(orders) !== JSON.stringify(current)) { orders = current; renderOrders(); }
    if (!ready || JSON.stringify(reports) !== JSON.stringify(filed)) { reports = filed; renderReports(); }
  }

  async function load() {
    const retry = $("orders-reload");
    retry.hidden = true;
    errorBox($("orders-error"));
    try {
      me ??= await request("/api/me?profile=1");
      const [orderData, linenData] = await Promise.all([request("/api/orders"), request("/api/soiled-linen")]);
      update({ orders: orderData.orders, reports: linenData.reports });
      ready = true;
      StayCrew.setRole(me.role);
      StayCrew.setUser(me.username, me.role, me.rank);
      $("orders-workspace").hidden = false;
      $("orders-feedback").textContent = "";
    } catch (failure) {
      $("orders-feedback").textContent = "";
      errorBox($("orders-error"), failure.message);
      retry.hidden = false;
    }
  }

  window.onRealtime("stock-order", (feed) => {
    if (!ready || !feed || feed.startedAt <= lastWriteAt || active.size) return;
    const previous = new Map(orders.map((order) => [order.id, order]));
    update({ ...feed, orders: feed.orders.map((order) => {
      const card = cards.get(order.id)?.element;
      return card?.querySelector("form[data-dirty]") || card?.querySelector("form :focus") ? previous.get(order.id) ?? order : order;
    }) });
  });
  $("orders-reload").addEventListener("click", () => void load());
  $("logout").addEventListener("click", async () => {
    await fetch("/logout", { method: "POST" });
    location.assign("/");
  });
  void load();
})();
