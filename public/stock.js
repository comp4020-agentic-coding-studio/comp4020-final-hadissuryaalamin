(function () {
  const $ = (id) => document.getElementById(id);
  const typePicker = $("stock-type");
  const categoryPicker = $("stock-category");
  const search = $("stock-search");
  const itemsList = $("stock-items");
  const startButton = $("start-stock");
  const finishButton = $("finish-stock");
  const resultBox = $("stock-result");
  const retryButton = $("stock-reload");
  const unavailable = "The stocktake could not be updated. Try again.";
  const labels = { stock: "Stock", capital_linen: "Capital Linen" };
  const sydneyClock = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", hour: "2-digit", hourCycle: "h23" });
  let me;
  let items = [];
  let session = null;
  let shortfall = [];
  let shortfallSession = null;
  let fingerprint;
  let displayedSchedule;
  let resultVersion = 0;
  let ready = false;
  let actionRunning = false;
  let saving = 0;
  let lastWriteAt = 0;
  let refreshNumber = 0;

  function showError(message = "") {
    $("stock-error").textContent = message;
    $("stock-error").hidden = !message;
  }

  async function request(url, method = "GET", body) {
    const options = { method, cache: "no-store" };
    if (body !== undefined) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options).catch(() => { throw new Error(unavailable); });
    if (response.status === 401) location.assign("/");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? unavailable);
    return data;
  }

  function schedule() {
    const parts = sydneyClock.formatToParts(new Date());
    const day = parts.find((part) => part.type === "weekday")?.value;
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    if (day === "Tue") return hour < 11 ? "capital_linen" : null;
    return ["Mon", "Wed", "Thu"].includes(day) ? "stock" : null;
  }

  function controls() {
    const disabled = !ready || actionRunning || saving > 0;
    startButton.hidden = !ready || Boolean(session);
    finishButton.hidden = !session;
    startButton.disabled = disabled;
    finishButton.disabled = disabled;
    typePicker.disabled = actionRunning || saving > 0;
  }

  function renderSchedule() {
    const scheduled = schedule();
    if (displayedSchedule !== scheduled) {
      displayedSchedule = scheduled;
      for (const option of typePicker.options) {
        option.textContent = labels[option.value] + (scheduled === option.value ? " — scheduled today" : "");
      }
      $("stock-schedule").textContent = scheduled ? `Scheduled today: ${labels[scheduled]}${scheduled === "capital_linen" ? " before 11 am" : ""}.` : "No stocktake scheduled now.";
    }
    $("stock-off-schedule").hidden = !ready || scheduled === typePicker.value;
  }

  function render() {
    renderSchedule();
    $("stock-workspace").hidden = !ready;
    $("stock-review").hidden = !ready || (!session && shortfallSession === null);
    $("stock-review-heading").textContent = session ? "Below par" : "Below par at the last stocktake";
    $("stock-progress").hidden = !session;
    $("stock-finish-help").hidden = !session;
    if (ready) {
      const counter = session?.counted_by === me.user_id ? me.username : session?.counter_name;
      $("stock-session-status").textContent = session
        ? counter ? `Counting started by ${counter}.` : "Counting in an open session."
        : `No session open. ${me.username} will be recorded as the counter.`;
    }
    const selected = categoryPicker.value;
    const categories = [...new Set(items.map((item) => item.category))].sort((a, b) => a.localeCompare(b));
    categoryPicker.replaceChildren(new Option("All categories", ""), ...categories.map((category) => new Option(category, category)));
    if (categories.includes(selected)) categoryPicker.value = selected;
    renderItems();
    renderShortfall();
    controls();
  }

  function countMap() {
    return new Map((session?.counts ?? []).map((count) => [count.item_id, count.quantity]));
  }

  function renderItems() {
    const needle = search.value.trim().toLowerCase();
    const counts = countMap();
    const visible = items.filter((item) => (!categoryPicker.value || categoryPicker.value === item.category) && item.name.toLowerCase().includes(needle));
    $("stock-empty").hidden = visible.length > 0;
    $("stock-empty").textContent = items.length ? "No items match these filters." : "No items are in this catalogue yet.";
    itemsList.replaceChildren(...visible.map((item) => {
      const row = document.createElement("li");
      row.className = "stock-item";
      const name = document.createElement("strong");
      name.textContent = item.name;
      const detail = document.createElement("small");
      const par = item.par == null ? "No par set" : `Par ${item.par}${item.par_unit ? ` ${item.par_unit}` : ""}`;
      detail.textContent = `${item.category} · ${par}${item.unit && item.unit !== item.par_unit ? ` · ${item.unit}` : ""}`;
      const text = document.createElement("div");
      text.append(name, detail);
      row.append(text);
      if (session) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        label.textContent = "Count";
        input.type = "number";
        input.inputMode = "numeric";
        input.min = "0";
        input.max = "2147483647";
        input.step = "1";
        input.placeholder = "—";
        input.value = counts.get(item.id) ?? "";
        input.setAttribute("aria-label", `Count for ${item.name}`);
        input.addEventListener("change", () => void save(item, input));
        label.append(input);
        row.append(label);
      }
      return row;
    }));
  }

  function renderShortfall() {
    const counts = countMap();
    $("stock-progress").textContent = `${items.filter((item) => counts.has(item.id)).length} of ${items.length} items counted`;
    const rows = shortfall.map(({ item, counted, short }) => {
      const li = document.createElement("li");
      li.textContent = `${item.name} · ${short} short (par ${item.par}, counted ${counted})`;
      return li;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.textContent = "Nothing is below par.";
      rows.push(empty);
    }
    $("stock-shortfall").replaceChildren(...rows);
  }

  function apply(feed) {
    const next = JSON.stringify([feed.items, feed.session, feed.shortfall, feed.shortfallSession]);
    if (next === fingerprint && ready) return;
    fingerprint = next;
    ({ items, session, shortfall, shortfallSession } = feed);
    ready = true;
    render();
  }

  function applyPoll(feed) {
    if (!me || !feed || feed.type !== typePicker.value) return;
    renderSchedule();
    if (feed.startedAt <= lastWriteAt || actionRunning || saving || itemsList.contains(document.activeElement)) return;
    apply(feed);
  }

  async function reload() {
    const sequence = ++refreshNumber;
    const type = typePicker.value;
    const [catalogue, current] = await Promise.all([
      request(`/api/stock/items?type=${type}`), request(`/api/stock/sessions/current?type=${type}`),
    ]);
    const latest = current.session ? current : await request(`/api/stock/shortfall?type=${type}`);
    if (sequence === refreshNumber && type === typePicker.value) apply({
      items: catalogue.items, session: current.session, shortfall: latest.shortfall, shortfallSession: latest.session_id ?? null,
    });
  }

  async function save(item, input) {
    const current = session;
    const previous = countMap().get(item.id);
    const quantity = input.valueAsNumber;
    if (!current || actionRunning || !input.validity.valid || !Number.isInteger(quantity) || quantity < 0) {
      input.value = previous ?? "";
      showError("Enter a whole count of zero or more. To record none, enter zero.");
      return;
    }
    saving += 1;
    input.disabled = true;
    controls();
    try {
      showError();
      const { count, shortage } = await request(`/api/stock/sessions/${current.id}/counts`, "PUT", { item_id: item.id, quantity });
      current.counts = [...current.counts.filter((saved) => saved.item_id !== item.id), count];
      shortfall = shortfall.filter((line) => line.item.id !== item.id);
      if (shortage) shortfall.push(shortage);
      fingerprint = undefined;
      renderShortfall();
    } catch (error) {
      input.value = previous ?? "";
      showError(error.message);
    } finally {
      lastWriteAt = Date.now();
      saving -= 1;
      input.disabled = false;
      controls();
    }
  }

  function renderResult(data) {
    const version = resultVersion;
    resultBox.hidden = false;
    const heading = document.createElement("h2");
    heading.textContent = "Stocktake finished";
    const message = document.createElement("p");
    message.textContent = data.message;
    const list = document.createElement("ul");
    const requests = new Map(data.requests.map((entry) => [entry.orderId, entry]));
    for (const order of data.orders) {
      const entry = requests.get(order.id);
      const row = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = `${order.supplier} · ${order.status}`;
      row.append(label);
      if (entry?.ok && entry.url?.startsWith("https://app.slack.com/archives/")) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "View request";
        const text = document.createElement("pre");
        text.textContent = entry.text;
        const link = document.createElement("a");
        link.href = entry.url;
        link.textContent = "Open Slack thread";
        details.append(summary, text, link);
        row.append(details);
      } else if (order.status === "draft") {
        const status = document.createElement("p");
        status.textContent = entry?.error ?? "Request is saved as a draft.";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry Slack request";
        retry.addEventListener("click", async () => {
          retry.disabled = true;
          try {
            const sent = await request(`/api/orders/${order.id}/request`, "POST");
            data.orders = data.orders.map((existing) => existing.id === order.id ? sent.order : existing);
            data.requests = [...data.requests.filter((existing) => existing.orderId !== order.id), { ...sent, orderId: order.id }];
            if (!data.orders.some((existing) => existing.status === "draft")) data.message = "Requests sent to Slack.";
            if (version === resultVersion) renderResult(data);
          } catch (error) {
            status.textContent = error.message;
            retry.disabled = false;
          }
        });
        row.append(status, retry);
      }
      list.append(row);
    }
    resultBox.replaceChildren(heading, message, list);
  }

  async function sessionAction(finish) {
    if (!ready || actionRunning || saving || finish !== Boolean(session)) return;
    actionRunning = true;
    controls();
    showError();
    try {
      if (finish) {
        const result = await request(`/api/stock/sessions/${session.id}/finish`, "POST");
        apply({ items, session: null, shortfall, shortfallSession: result.session.id });
        resultVersion += 1;
        renderResult(result);
        await reload();
      } else {
        await request("/api/stock/sessions", "POST", { type: typePicker.value });
        resultVersion += 1;
        resultBox.hidden = true;
        await reload();
      }
    } catch (error) { showError(error.message); }
    finally {
      lastWriteAt = Date.now();
      actionRunning = false;
      controls();
    }
  }

  typePicker.addEventListener("change", async () => {
    document.body.dataset.stocktakeType = typePicker.value;
    ready = false;
    items = [];
    session = null;
    categoryPicker.value = "";
    resultVersion += 1;
    resultBox.hidden = true;
    $("stock-session-status").textContent = "Loading the stock catalogue…";
    render();
    await load();
  });
  search.addEventListener("input", renderItems);
  categoryPicker.addEventListener("change", renderItems);
  startButton.addEventListener("click", () => void sessionAction(false));
  finishButton.addEventListener("click", () => void sessionAction(true));
  window.onRealtime("stock-count", applyPoll);
  window.onRealtime("stock-order", applyPoll);

  $("logout").addEventListener("click", async () => {
    await fetch("/logout", { method: "POST" });
    location.assign("/");
  });

  async function load() {
    retryButton.hidden = true;
    showError();
    try {
      me ??= await request("/api/me?profile=1");
      StayCrew.setUser(me.username, me.role, me.rank);
      await reload();
      StayCrew.setRole(me.role);
    } catch (error) {
      $("stock-session-status").textContent = "The stock catalogue is unavailable.";
      showError(error.message);
      retryButton.hidden = false;
    }
  }
  retryButton.addEventListener("click", () => void load());
  void load();
})();
