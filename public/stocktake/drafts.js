// Unsaved count entries survive a reload (task T22b). Each draft keeps the
// revision the entry was typed against, so a retry can never silently overwrite
// a newer server value.

(function () {
  const PREFIX = "staycrew.stocktake.draft.";

  function key(countId) {
    return PREFIX + countId;
  }

  function readAll(storage, countId) {
    try {
      const raw = storage.getItem(key(countId));
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeAll(storage, countId, drafts) {
    try {
      if (Object.keys(drafts).length === 0) storage.removeItem(key(countId));
      else storage.setItem(key(countId), JSON.stringify(drafts));
    } catch {
      // A full or blocked storage must not stop counting.
    }
  }

  function read(storage, countId) {
    return readAll(storage, countId);
  }

  function write(storage, countId, itemId, draft) {
    const drafts = readAll(storage, countId);
    drafts[itemId] = { shelf: draft.shelf, storage: draft.storage, revision: draft.revision };
    writeAll(storage, countId, drafts);
  }

  function remove(storage, countId, itemId) {
    const drafts = readAll(storage, countId);
    delete drafts[itemId];
    writeAll(storage, countId, drafts);
  }

  function clear(storage, countId) {
    writeAll(storage, countId, {});
  }

  function count(storage, countId) {
    return Object.keys(readAll(storage, countId)).length;
  }

  window.StocktakeDrafts = { key, read, write, remove, clear, count };
})();
