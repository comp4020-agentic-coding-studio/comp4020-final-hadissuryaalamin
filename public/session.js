// Verified browser session shared by every signed-in page.
//
// The database, not the page, decides the role: pages call
// StayCrewSession.requireRole(...) and the shell stays hidden until
// /api/session answers and the role is allowed. A wrong-role direct
// navigation is redirected before any protected markup is revealed, so an
// Admin control never flashes for another role.
//
// Kept as a plain browser script (no bundler) so the existing pages can load
// it with a single <script> tag. It is exercised by
// src/auth/browser-session.test.ts through jsdom.

(function () {
  const DESTINATIONS = {
    admin: "/home.html",
    cleaner: "/home.html",
    storekeeper: "/stocktake-count.html",
    purchasing: "/stocktake-orders.html",
    frontdesk: "/cm-bookings.html",
  };

  const LABELS = {
    admin: "Admin",
    cleaner: "Cleaner",
    storekeeper: "Storekeeper",
    purchasing: "Purchasing",
    frontdesk: "Frontdesk",
  };

  const ROLES = Object.keys(LABELS);

  function isRole(value) {
    return typeof value === "string" && ROLES.indexOf(value) !== -1;
  }

  /** The first page each role lands on after sign-in or a denied navigation. */
  function destinationFor(role) {
    return isRole(role) ? DESTINATIONS[role] : DESTINATIONS.admin;
  }

  /** The plain-English label shown next to the signed-in name. */
  function roleLabel(role) {
    return isRole(role) ? LABELS[role] : "";
  }

  /**
   * Reads GET /api/session. Returns null for a signed-out visitor (401) and
   * for a response that is not a usable identity, so callers never trust a
   * partly formed body.
   */
  async function fetchSession(fetchImpl) {
    const doFetch = fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (!doFetch) throw new Error("Could not verify the session");
    const response = await doFetch("/api/session", { headers: { "cache-control": "no-store" } });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error("Could not verify the session");
    let body;
    try {
      body = await response.json();
    } catch {
      return null;
    }
    if (!body || !isRole(body.role) || typeof body.username !== "string" || !Number.isSafeInteger(body.user_id)) {
      return null;
    }
    return { user_id: body.user_id, username: body.username, role: body.role };
  }

  /**
   * Applies a verified identity to the shell. On a Stocktake or Channel
   * Manager page the Admin sees that area's navigation group; every other
   * role keeps its own group.
   */
  function apply(identity, navRole) {
    if (!identity) return;
    const shell = window.StayCrew;
    if (!shell) return;
    let group;
    if (identity.role === "frontdesk") group = "frontdesk";
    else if (navRole) group = navRole;
    else if (identity.role === "admin" && (document.body.dataset.role === "stocktake" || document.body.dataset.role === "channel-manager")) group = document.body.dataset.role;
    else group = identity.role;
    if (typeof shell.setRole === "function") shell.setRole(group);
    if (typeof shell.setUser === "function") shell.setUser(identity.username, identity.role, identity.rank);
    if (typeof shell.reveal === "function") shell.reveal();
  }

  function defaultRedirect(href) {
    window.location.href = href;
  }

  /**
   * Verifies the session and, when one of `required` is allowed, reveals the
   * page. Otherwise redirects and throws so the caller stops initialising.
   */
  async function requireRole(required, options) {
    const opts = options || {};
    const roles = Array.isArray(required) ? required : [required];
    const redirect = opts.redirect || defaultRedirect;
    const identity = await fetchSession(opts.fetch);
    if (!identity) {
      redirect("/");
      throw new Error("not signed in");
    }
    if (roles.indexOf(identity.role) === -1) {
      redirect(destinationFor(identity.role));
      throw new Error("not permitted");
    }
    apply(identity, opts.navRole);
    return identity;
  }

  window.StayCrewSession = {
    destinationFor,
    roleLabel,
    isRole,
    fetchSession,
    apply,
    requireRole,
  };
})();
