// Same-origin Channel Manager transport (task T09). Every page uses this so
// error codes, cancellation and the JSON contract behave the same everywhere.

(function () {
  class ChannelManagerApiError extends Error {
    constructor(status, body) {
      super((body && body.error) || "Request failed");
      this.name = "ChannelManagerApiError";
      this.status = status;
      this.code = (body && body.code) || "request_failed";
      // The server spreads typed details at the top level (contracts section 7.3);
      // a nested `details` object is also accepted.
      const rest = body ? { ...body } : {};
      delete rest.error;
      delete rest.code;
      delete rest.details;
      this.details = { ...rest, ...((body && body.details) || {}) };
    }
  }

  const MESSAGES = {
    invalid_input: "Check the highlighted fields.",
    property_not_found: "That property no longer exists.",
    booking_not_found: "That booking no longer exists.",
    block_not_found: "That block no longer exists.",
    booking_conflict: "That booking overlaps another stay.",
    block_conflict: "That block overlaps another stay.",
    name_taken: "That name is already used.",
    already_connected: "That Channex property is already connected.",
    property_not_connected: "Connect the property to Channex first.",
    channex_upstream_error: "Channex could not be reached.",
    channel_manager_unavailable: "Channel Manager needs PostgreSQL, which is not available.",
    channex_unconfigured: "Channex is not configured on the server.",
  };

  function messageFor(error) {
    return MESSAGES[error && error.code] || "Something went wrong. Try again.";
  }

  async function request(path, options = {}) {
    const headers = { accept: "application/json", ...(options.headers || {}) };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(path, {
      method: options.method || "GET",
      credentials: "same-origin",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) throw new ChannelManagerApiError(response.status, body);
    return body;
  }

  function queryString(query) {
    if (query === undefined || query === null || query === "") return "";
    if (typeof query === "string") return query;
    if (Array.isArray(query)) {
      return query
        .map(([key, value]) => encodeURIComponent(key) + "=" + encodeURIComponent(value))
        .join("&");
    }
    return new URLSearchParams(query).toString();
  }

  function get(path, query) {
    const qs = queryString(query);
    return request(path + (qs ? "?" + qs : ""), { method: "GET" });
  }

  function post(path, body) {
    return request(path, { method: "POST", body });
  }

  function put(path, body) {
    return request(path, { method: "PUT", body });
  }

  function del(path) {
    return request(path, { method: "DELETE" });
  }

  window.ChannelManagerApi = { request, get, post, put, del, messageFor, ChannelManagerApiError };
})();
