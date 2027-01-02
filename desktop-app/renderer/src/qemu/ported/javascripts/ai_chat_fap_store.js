// IndexedDB wrapper for File Access Points (FAP) -- real folders on the
// user's own computer the AI (or the /fap-* slash commands) may read/write,
// via the browser's File System Access API. Ported from the reference
// implementation's own FileAccessPointStore -- record shape
// {id, label, handle, realPathHint, addedAt}. `handle` is the actual
// FileSystemDirectoryHandle object, stored via IndexedDB's own structured
// clone support -- this is why authorization survives a page reload: a
// path STRING would be useless (there is no way to turn it back into real
// access), but the handle itself is exactly what Chromium persists and can
// hand back a permission check/request against later.
(function () {
  'use strict';

  var DB_NAME = 'RedmineAiChatFAP';
  var DB_VERSION = 1;
  var STORE_NAME = 'access_points';

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function reqToPromise(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function withStore(mode, fn) {
    return openDb().then(function (db) {
      var tx = db.transaction(STORE_NAME, mode);
      return fn(tx.objectStore(STORE_NAME));
    });
  }

  function genId() {
    return (self.crypto && self.crypto.randomUUID) ? self.crypto.randomUUID() :
      'fap-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }

  window.AiChatFapStore = {
    add: function (label, handle, realPathHint) {
      var record = { id: genId(), label: label, handle: handle, realPathHint: realPathHint || '', addedAt: Date.now() };
      return withStore('readwrite', function (store) { return reqToPromise(store.add(record)); }).then(function () { return record; });
    },
    getAll: function () {
      return withStore('readonly', function (store) { return reqToPromise(store.getAll()); }).then(function (all) { return all || []; });
    },
    get: function (id) {
      return withStore('readonly', function (store) { return reqToPromise(store.get(id)); });
    },
    rename: function (id, label) {
      return withStore('readwrite', function (store) {
        return reqToPromise(store.get(id)).then(function (rec) {
          if (!rec) { return null; }
          rec.label = label;
          return reqToPromise(store.put(rec)).then(function () { return rec; });
        });
      });
    },
    setRealPathHint: function (id, hint) {
      return withStore('readwrite', function (store) {
        return reqToPromise(store.get(id)).then(function (rec) {
          if (!rec) { return null; }
          rec.realPathHint = hint;
          return reqToPromise(store.put(rec)).then(function () { return rec; });
        });
      });
    },
    delete: function (id) {
      return withStore('readwrite', function (store) { return reqToPromise(store.delete(id)); });
    }
  };
})();
