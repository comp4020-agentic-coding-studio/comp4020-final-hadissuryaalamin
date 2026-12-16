// Shared app chrome (sidebar, top bar, phone tab bar) for every signed-in
// page. Runs synchronously before the page's own script, so elements the page
// looks up by id (#whoami, #logout) already exist. <body data-page data-role>
// says which nav item is current and which nav to show; data-role="auto"
// waits for the page to call StayCrew.setRole() once it knows.

(function () {
  const ICONS = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
    chart: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14a6 6 0 0 1 3.5 6"/>',
    building: '<path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M16 9h2a2 2 0 0 1 2 2v10"/><path d="M8 7h4M8 11h4M8 15h4"/><path d="M2 21h20"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    chat: '<path d="M4 5h16v11H8l-4 4z"/><path d="M8 9h8M8 12h5"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H4"/>',
    pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    checklist: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="m8 10 1.5 1.5L12 9"/><path d="m8 15 1.5 1.5L12 14"/><path d="M14 11h3M14 16h3"/>',
    basket: '<path d="M1.5 5h1.7l2.2 11"/><path d="M4 9h16l-2 7H5.4"/><circle cx="8.5" cy="19.5" r="1.5"/><circle cx="16" cy="19.5" r="1.5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    catalog: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    plus: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    minus: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
    upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    shield: '<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4"/><circle cx="12" cy="3.5" r="1"/><path d="M9 13h.01M15 13h.01"/><path d="M9.5 16.5h5"/>',
    arrow: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4"/><path d="M12 13v4M8 21h8M9 17h6v4H9z"/>',
    bed: '<path d="M3 19V5"/><path d="M3 14h18v5"/><path d="M21 14v-2.5A2.5 2.5 0 0 0 18.5 9H11v5"/><circle cx="7" cy="11" r="1.8"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17"/><path d="M8 3v4M16 3v4"/>',
    channels: '<circle cx="12" cy="12" r="2.5"/><circle cx="5" cy="5.5" r="2"/><circle cx="19" cy="5.5" r="2"/><circle cx="12" cy="19.5" r="2"/><path d="M10.2 10.4 6.6 7M13.8 10.4 17.4 7M12 14.5V17.5"/>',
    sync: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 15.5"/><path d="M20 20v-4.5h-4.5"/>',
    alert: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.5h.01"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    "chevron-down": '<path d="m6 9 6 6 6-6"/>',
    back: '<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>',
    mail: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="m4 8 8 6 8-6"/>',
    phone: '<path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16 16 0 0 1 4.5 5.5a2 2 0 0 1 2-2z"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3M14 9l2 2"/>',
  };

  function icon(name, cls) {
    return `<svg class="icon${cls ? " " + cls : ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
  }

  const LOGO =
    '<svg class="logo-mark" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="10" fill="var(--green-900)"/>' +
    '<path d="M9 20.5 20 11l11 9.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M26.5 13.2V10h2.6v5.4" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/>' +
    '<path d="M20 17.5l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z" fill="var(--gold-400)"/></svg>';

  const NAV = {
    admin: [
      ["admin", "/admin.html", "Dashboard", "sliders"],
      ["cleaners", "/cleaners.html", "Cleaners", "users"],
      ["properties", "/properties.html", "Properties", "building"],
      ["reviews", "/reviews.html", "Reviews", "star"],
      ["home", "/home.html", "Assistant", "chat"],
      ["stocktake", "/stocktake-catalogue.html", "Stocktake", "check"],
      ["channels", "/cm-bookings.html", "Channels", "channels"],
    ],
    // Frontdesk works inside the Channel Manager bookings and calendar.
    frontdesk: [
      ["bookings", "/cm-bookings.html", "Bookings", "bed"],
      ["calendar", "/cm-calendar.html", "Calendar", "calendar"],
    ],
    // Admin inside the Channel Manager area keeps a clear route back to
    // the existing administration.
    "channel-manager": [
      ["bookings", "/cm-bookings.html", "Bookings", "bed"],
      ["calendar", "/cm-calendar.html", "Calendar", "calendar"],
      ["properties", "/cm-properties.html", "Properties & OTAs", "channels", "Properties"],
      ["accounts", "/cm-accounts.html", "Accounts", "user"],
      ["admin", "/admin.html", "Administration", "shield"],
    ],
    // Admin inside the Stocktake area keeps a clear route back to the
    // existing administration.
    stocktake: [
      ["orders", "/stocktake-orders.html", "Orders", "basket"],
      ["history", "/stocktake-history.html", "History", "clock"],
      ["catalogue", "/stocktake-catalogue.html", "Catalogue", "catalog"],
      ["accounts", "/stocktake-accounts.html", "Accounts", "user"],
      ["admin", "/admin.html", "Administration", "shield"],
    ],
    storekeeper: [
      ["count", "/stocktake-count.html", "Count", "checklist"],
      ["orders", "/stocktake-orders.html", "Orders", "basket"],
      ["history", "/stocktake-history.html", "History", "clock"],
    ],
    purchasing: [
      ["orders", "/stocktake-orders.html", "Orders", "basket"],
      ["history", "/stocktake-history.html", "History", "clock"],
    ],
    cleaner: [
      ["cleaner", "/cleaner.html", "My properties", "building"],
      ["home", "/home.html", "Assistant", "chat"],
    ],
  };

  const ROLE_LABELS = { admin: "Admin", cleaner: "Cleaner", storekeeper: "Storekeeper", purchasing: "Purchasing", frontdesk: "Frontdesk" };

  const DEFAULT_CRUMBS = {
    count: "Stock count",
    orders: "Orders",
    history: "History",
    catalogue: "Catalogue / Items",
    accounts: "Accounts",
  };

  const HOME_BY_ROLE = {
    storekeeper: "/stocktake-count.html",
    purchasing: "/stocktake-orders.html",
    stocktake: "/stocktake-orders.html",
    admin: "/home.html",
    cleaner: "/home.html",
    frontdesk: "/cm-bookings.html",
  };

  const CAPS = { legend: 5, awesome: 3, normal: 0 };

  const ENTITIES = { "&": "\u0026amp;", "<": "\u0026lt;", ">": "\u0026gt;", '"': "\u0026quot;", "'": "\u0026#39;" };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ENTITIES[char]);
  }

  function initials(name) {
    const parts = String(name ?? "?").trim().split(/[\s._-]+/).filter(Boolean);
    const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? "?").slice(0, 2);
    return letters.toUpperCase();
  }

  function avatar(name, opts = {}) {
    return `<span class="avatar${opts.me ? " me" : ""}${opts.size ? " " + opts.size : ""}" aria-hidden="true">${escapeHtml(initials(name))}</span>`;
  }

  function tierBadge(rank) {
    const r = ["legend", "awesome", "normal"].includes(rank) ? rank : "normal";
    const star = r === "legend" ? icon("star", "fill") : "";
    return `<span class="pill ${r}">${star}${escapeHtml(r)}</span>`;
  }

  function slotDots(used, cap) {
    if (!cap) return `<span class="slot-dots none">No slots</span>`;
    let dots = "";
    for (let i = 0; i < cap; i++) dots += `<i class="${i < used ? "on" : ""}"></i>`;
    return `<span class="slot-dots${used >= cap ? " full" : ""}" title="${used} of ${cap} slots used"><span class="dots">${dots}</span><span class="frac">${used}/${cap}</span></span>`;
  }

  const page = document.body.dataset.page ?? "";
  let role = document.body.dataset.role ?? "auto";

  const app = document.createElement("div");
  app.className = "app";

  const sidebar = document.createElement("aside");
  sidebar.className = "sidebar";
  sidebar.innerHTML = `
    <a class="brand" id="shell-brand" href="/home.html" aria-label="StayCrew home">${LOGO}
      <span class="brand-text"><strong>StayCrew</strong><small>Field operations</small></span>
    </a>
    <div class="meter-card" id="shell-meter" hidden>
      <div class="meter-head"><span id="shell-meter-label"></span><span class="meter-note" id="shell-meter-note"></span></div>
      <div class="meter-row"><span class="segments" id="shell-meter-bar"></span><span class="meter-frac" id="shell-meter-frac"></span></div>
    </div>
    <nav class="side-nav" id="shell-nav" aria-label="Main"></nav>
    <a class="about-card" href="/readme/"><span><small>How it works</small>About this app</span></a>
  `;

  const main = document.createElement("div");
  main.className = "main";

  const topbar = document.createElement("header");
  topbar.className = "topbar";
  topbar.innerHTML = `
    <div class="top-left">
      <a class="top-brand" id="shell-mobile-brand" href="/home.html" aria-label="StayCrew home">${LOGO}<strong>StayCrew</strong></a>
      <span class="live-chip" id="shell-live" hidden><span class="dot"></span><span id="shell-live-text">Live</span></span>
      <span class="top-crumb"><span id="shell-crumb"></span></span>
    </div>
    <div class="top-right">
      <span id="shell-status" class="top-status" hidden></span>
      <span id="shell-tier"></span>
      <span class="user-chip"><span class="user-text"><span id="whoami">loading…</span><small id="shell-role"></small></span><span id="shell-avatar">${avatar("?")}</span></span>
      <button id="logout" type="button" class="signout-btn" aria-label="Sign out">Sign out</button>
    </div>
  `;

  const content = document.createElement("main");
  content.className = "content";
  content.id = "content";

  const mobileNav = document.createElement("nav");
  mobileNav.className = "mobile-nav";
  mobileNav.setAttribute("aria-label", "Main");

  // Move the page's own markup into the content column, keeping scripts in body.
  const pageNodes = [...document.body.childNodes].filter((n) => n.nodeName !== "SCRIPT");
  for (const node of pageNodes) content.appendChild(node);

  main.append(topbar, content);
  app.append(sidebar, main);
  document.body.prepend(app, mobileNav);

  // Sign out is shared chrome, so every page gets it from here.
  document.getElementById("logout").addEventListener("click", async () => {
    await fetch("/logout", { method: "POST" });
    location.href = "/";
  });

  // Hide the protected chrome until the page confirms the session, so no
  // Admin control is ever painted for another role while /api/session is in
  // flight. StayCrew.reveal() is called by StayCrewSession.requireRole.
  app.hidden = true;
  mobileNav.hidden = true;

  let customCrumb = null;

  function defaultCrumb(items) {
    if (Object.prototype.hasOwnProperty.call(DEFAULT_CRUMBS, page)) return DEFAULT_CRUMBS[page];
    const current = items.find(([key]) => key === page);
    if (current) return current[2];
    // Only the Channel Manager role groups have pages without a matching
    // nav item; the area name is the default crumb there.
    if (role === "channel-manager" || role === "frontdesk") return "Channel Manager";
    return "";
  }

  function navHtml(items, shortLabels) {
    return items
      .map(
        ([key, href, label, ic, short]) =>
          `<a href="${href}"${key === page ? ' aria-current="page"' : ""}>${icon(ic)}<span>${escapeHtml(shortLabels && short ? short : label)}</span></a>`,
      )
      .join("");
  }

  function renderNav() {
    const items = NAV[role] ?? [];
    document.getElementById("shell-nav").innerHTML = navHtml(items);
    // On a phone the Admin tab bar shows the first four items of the
    // channel-manager group, as the mockups do.
    const mobileItems = role === "channel-manager" ? items.slice(0, 4) : items;
    mobileNav.innerHTML = navHtml(mobileItems, true);
    mobileNav.hidden = !revealed || items.length === 0;
    const homeHref = HOME_BY_ROLE[role] ?? "/home.html";
    document.getElementById("shell-brand").setAttribute("href", homeHref);
    document.getElementById("shell-mobile-brand").setAttribute("href", homeHref);
    document.getElementById("shell-crumb").textContent = customCrumb !== null ? customCrumb : defaultCrumb(items);
  }

  let revealed = false;

  renderNav();

  window.StayCrew = {
    icon,
    avatar,
    initials,
    tierBadge,
    slotDots,
    escapeHtml,
    capFor: (rank) => CAPS[rank] ?? 0,

    setRole(next) {
      role = next;
      document.body.dataset.role = next;
      renderNav();
    },

    setBreadcrumb(text) {
      customCrumb = text ? String(text) : null;
      const items = NAV[role] ?? [];
      document.getElementById("shell-crumb").textContent = customCrumb !== null ? customCrumb : defaultCrumb(items);
    },

    setHeaderStatus(text, variant) {
      const slot = document.getElementById("shell-status");
      if (!slot) return;
      if (!text) {
        slot.hidden = true;
        slot.className = "top-status";
        slot.innerHTML = "";
        return;
      }
      const cls = variant === "saved" || variant === "unsaved" || variant === "saving" ? " " + variant : "";
      const leading = variant === "saved" ? icon("check") : "";
      slot.hidden = false;
      slot.className = "top-status" + cls;
      slot.innerHTML = leading + "<span>" + escapeHtml(text) + "</span>";
    },

    /** Shows the protected chrome once the session has been verified. */
    reveal() {
      if (revealed) return;
      revealed = true;
      app.hidden = false;
      renderNav();
    },

    setUser(name, userRole, rank) {
      document.getElementById("whoami").textContent = name;
      document.getElementById("shell-role").textContent = ROLE_LABELS[userRole] ?? String(userRole ?? "");
      document.getElementById("shell-avatar").innerHTML = avatar(name, { me: true });
      document.getElementById("shell-tier").innerHTML = rank ? tierBadge(rank).replace('class="pill', 'class="pill lg') : "";
    },

    setMeter({ label, used, total, note }) {
      const meter = document.getElementById("shell-meter");
      meter.hidden = false;
      document.getElementById("shell-meter-label").textContent = label;
      document.getElementById("shell-meter-note").textContent = note ?? "";
      document.getElementById("shell-meter-frac").textContent = `${used}/${total}`;
      const count = Math.max(1, Math.min(total, 10));
      const filled = total ? Math.round((used / total) * count) : 0;
      let segs = "";
      for (let i = 0; i < count; i++) segs += `<i class="${i < filled ? "on" : ""}"></i>`;
      document.getElementById("shell-meter-bar").innerHTML = segs;
    },
  };

  // Connection state from realtime.js, on pages that load it.
  if (typeof window.onRealtimeStatus === "function") {
    const chip = document.getElementById("shell-live");
    const text = document.getElementById("shell-live-text");
    window.onRealtimeStatus((connected) => {
      chip.hidden = false;
      chip.classList.toggle("off", !connected);
      text.textContent = connected ? "Live" : "Reconnecting";
    });
  }
})();
