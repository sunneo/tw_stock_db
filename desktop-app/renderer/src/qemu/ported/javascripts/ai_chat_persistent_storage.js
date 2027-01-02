// Client-side, per-browser persistent file storage (IndexedDB) -- this
// plugin's first use of IndexedDB. Exists so a source file destined for
// parse_pdf/transcribe_media (or any file too large for this Redmine
// instance's own configured attachment size limit), and every client-only
// media command's OUTPUT (TTS, extract-audio, GIF/animation export, clip
// range, subtitle burning, ...) never has to become a server-side
// Attachment at all: the browser keeps the raw bytes itself, under a
// client-generated id, and only ever hands a small JSON/markdown reference
// (that id) around -- see ai_chat_file_sink.js's own 'client' adapter and
// ai_chat.js's own uploadFile/buildAttachmentReferenceText.
//
// LRU quota eviction: these files accumulate with no natural expiry (each
// one is read once by whatever produced/requested it, then effectively
// orphaned -- there was deliberately no cleanup in this file's first pass,
// per this plugin's own "don't build for a hypothetical" convention, until
// a real user actually hit real accumulated storage this session). Every
// record now carries a "lastAccess" timestamp (set on put, refreshed on
// get), and put() enforces a byte quota (default 500MB, configurable via
// Configure > Media, see ai_chat.js's own persistentStorageQuotaMb) by
// deleting the LEAST-recently-accessed records first until usage fits --
// the file just written is always kept even if it alone exceeds the quota,
// since the point of this budget is bounding accumulated OLD files, not
// rejecting the very write that triggered the check.
(function () {
  var DB_NAME = 'AiChatPersistentFiles';
  var DB_VERSION = 1;
  var STORE_NAME = 'files';
  var DEFAULT_QUOTA_BYTES = 500 * 1024 * 1024;
  var quotaBytes = DEFAULT_QUOTA_BYTES;
  // Record version 2 adds kind ('file' | 'json'), v and the pinned flag. A record written before it has no kind/v: it is a file, read as v1.
  // A json record with an unknown v is treated as missing (the caller re-measures), never as an error.
  var RECORD_VERSION = 2;

  function byteLength(text) {
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).byteLength : text.length;
  }

  // Deletes one key of an old IndexedDB key/value store (the pre-persistentStorage GPU records). Never rejects: a store that is already gone is done.
  function dropKv(dbName, storeName, key) {
    return new Promise(function (resolve) {
      var rq = indexedDB.open(dbName);
      rq.onerror = function () { resolve(); };
      rq.onsuccess = function () {
        var db = rq.result;
        if (!db.objectStoreNames.contains(storeName)) { db.close(); resolve(); return; }
        var tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = tx.onerror = function () { db.close(); resolve(); };
      };
    });
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('could not open IndexedDB')); };
    });
  }

  function generateId() {
    if (window.crypto && window.crypto.randomUUID) { return window.crypto.randomUUID(); }
    return 'f-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }

  // Deletes the least-recently-accessed records (oldest "lastAccess" --
  // missing on any record written before this feature existed, which
  // treats those as infinitely old, i.e. evicted first) until total stored
  // bytes fits within quotaBytes. `keepIds` are never evicted regardless of
  // total size. Best-effort: a scan/delete failure here must never fail the
  // caller's own put() (see its .catch below), since a full quota-eviction
  // pass is not the actual thing the caller asked for.
  function evictToFit(db, keepIds) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_NAME, 'readwrite');
      var store = tx.objectStore(STORE_NAME);
      var records = [];
      var evictedCount = 0;
      var cursorReq = store.openCursor();
      cursorReq.onsuccess = function (event) {
        var cursor = event.target.result;
        if (cursor) {
          records.push({ id: cursor.value.id, size: cursor.value.size || 0, lastAccess: cursor.value.lastAccess || 0, pinned: !!cursor.value.pinned });
          cursor.continue();
          return;
        }
        var total = records.reduce(function (sum, r) { return sum + r.size; }, 0);
        if (total <= quotaBytes) { return; }
        var candidates = records
          .filter(function (r) { return keepIds.indexOf(r.id) === -1 && !r.pinned; })      // a pinned file (a database being edited) is never evicted
          .sort(function (a, b) { return a.lastAccess - b.lastAccess; }); // oldest-touched first
        for (var i = 0; i < candidates.length && total > quotaBytes; i++) {
          store.delete(candidates[i].id);
          total -= candidates[i].size;
          evictedCount++;
        }
      };
      cursorReq.onerror = function () { reject(cursorReq.error || new Error('could not scan persistentStorage for eviction')); };
      tx.oncomplete = function () { resolve({ evicted: evictedCount }); };
      tx.onerror = function () { reject(tx.error || new Error('eviction transaction failed')); };
    });
  }

  // Fire-and-forget -- a read's caller shouldn't wait on (or fail from) a
  // bookkeeping write. Re-reads+rewrites the record's own row rather than
  // using IndexedDB's cursor.update to keep this a plain, independent
  // transaction the caller never has to coordinate with.
  function touchLastAccess(db, id) {
    try {
      var tx = db.transaction(STORE_NAME, 'readwrite');
      var store = tx.objectStore(STORE_NAME);
      var req = store.get(id);
      req.onsuccess = function () {
        if (!req.result) { return; }
        req.result.lastAccess = Date.now();
        store.put(req.result);
      };
    } catch (e) { /* non-fatal -- LRU just stays approximate for this record */ }
  }

  var api = {
    // File -> Promise<id>
    put: function (file) {
      return file.arrayBuffer().then(function (arrayBuffer) {
        return openDb().then(function (db) {
          return new Promise(function (resolve, reject) {
            var id = generateId();
            var tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put({
              id: id, kind: 'file', v: RECORD_VERSION, filename: file.name, mimeType: file.type, size: file.size,
              lastAccess: Date.now(), pinned: false, arrayBuffer: arrayBuffer
            });
            tx.oncomplete = function () { resolve(id); };
            tx.onerror = function () { reject(tx.error || new Error('could not save file')); };
          }).then(function (id) {
            return evictToFit(db, [id]).catch(function () { /* non-fatal, see evictToFit's own comment */ }).then(function () { return id; });
          });
        });
      });
    },

    // id -> Promise<{id, filename, mimeType, size, arrayBuffer}>
    get: function (id) {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readonly');
          var request = tx.objectStore(STORE_NAME).get(id);
          request.onsuccess = function () {
            if (!request.result) { reject(new Error('no such file in persistentStorage: ' + id)); return; }
            resolve(request.result);
          };
          request.onerror = function () { reject(request.error || new Error('could not read file')); };
        }).then(function (record) {
          touchLastAccess(db, id);
          return record;
        });
      });
    },

    // Replaces the content of an existing file (same id, same name): a database written back after an edit. bytes: Uint8Array | ArrayBuffer | Blob/File
    update: function (id, bytes) {
      var toBuffer = bytes instanceof Blob ? bytes.arrayBuffer() : Promise.resolve(bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      return toBuffer.then(function (arrayBuffer) {
        return openDb().then(function (db) {
          return new Promise(function (resolve, reject) {
            var tx = db.transaction(STORE_NAME, 'readwrite'), store = tx.objectStore(STORE_NAME), req = store.get(id);
            req.onsuccess = function () {
              if (!req.result) { reject(new Error('no such file in persistentStorage: ' + id)); return; }
              req.result.arrayBuffer = arrayBuffer; req.result.size = arrayBuffer.byteLength; req.result.lastAccess = Date.now();
              store.put(req.result);
            };
            tx.oncomplete = function () { resolve({ id: id, size: arrayBuffer.byteLength }); };
            tx.onerror = function () { reject(tx.error || new Error('could not update file')); };
          });
        });
      });
    },

    // id, true|false -> Promise<void>: a pinned file is skipped by the LRU eviction
    pin: function (id, pinned) {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readwrite'), store = tx.objectStore(STORE_NAME), req = store.get(id);
          req.onsuccess = function () {
            if (!req.result) { reject(new Error('no such file in persistentStorage: ' + id)); return; }
            req.result.pinned = pinned !== false; store.put(req.result);
          };
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error || new Error('could not pin file')); };
        });
      });
    },

    // (id, value, {pinned}) -> Promise<id>: a JSON record (the GPU probe and benchmark results). Same store and quota as files, so
    // it counts toward the budget; pinned:true keeps it out of the LRU pass (a measured result must survive a full cache).
    putJson: function (id, value, opts) {
      var text = JSON.stringify(value), pinned = !!(opts && opts.pinned);
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put({
            id: id, kind: 'json', v: RECORD_VERSION, filename: id, mimeType: 'application/json',
            size: byteLength(text), lastAccess: Date.now(), pinned: pinned, value: text
          });
          tx.oncomplete = function () { resolve(id); };
          tx.onerror = function () { reject(tx.error || new Error('could not save record')); };
        }).then(function (id) {
          return evictToFit(db, [id]).catch(function () { /* non-fatal, see evictToFit's own comment */ }).then(function () { return id; });
        });
      });
    },

    // id -> Promise<value | null>: null when missing, not a json record, or a version this code does not know (the caller measures again)
    getJson: function (id) {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id);
          request.onsuccess = function () {
            var r = request.result;
            if (!r || r.kind !== 'json' || r.v !== RECORD_VERSION) { resolve(null); return; }
            touchLastAccess(db, id);
            try { resolve(JSON.parse(r.value)); } catch (e) { resolve(null); }
          };
          request.onerror = function () { reject(request.error || new Error('could not read record')); };
        });
      });
    },

    // (id, dbName, storeName, key) -> Promise<boolean>: one-time move of an old IndexedDB key/value entry into the pinned json record `id`.
    // Idempotent: when `id` already exists the old entry is only dropped. Resolves true when a value was moved. Never rejects:
    // an absent or unusable old database has nothing to migrate, and a failed write keeps the old entry for the next try.
    migrateKv: function (id, dbName, storeName, key) {
      return new Promise(function (resolve) {
        var rq;
        try { rq = indexedDB.open(dbName); } catch (e) { resolve(false); return; }
        rq.onerror = function () { resolve(false); };
        rq.onupgradeneeded = function () { rq.transaction.abort(); };   // a brand-new empty database: nothing to migrate, do not create it
        rq.onsuccess = function () {
          var db = rq.result;
          if (!db.objectStoreNames.contains(storeName)) { db.close(); resolve(false); return; }
          var get = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
          get.onerror = function () { db.close(); resolve(false); };
          get.onsuccess = function () {
            var old = get.result;
            db.close();
            if (old === undefined) { resolve(false); return; }
            if (old === null) { dropKv(dbName, storeName, key).then(function () { resolve(false); }); return; }   // a cleared entry (the benchmark's clear() writes null): nothing to move, but the old key still goes
            api.getJson(id).then(function (existing) {
              var write = existing === null ? api.putJson(id, old, { pinned: true }) : Promise.resolve(id);
              return write.then(function () { return dropKv(dbName, storeName, key); }).then(function () { resolve(existing === null); });
            }).catch(function () { resolve(false); });
          };
        };
      });
    },

    // id -> Promise<void>
    delete: function (id) {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(id);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error || new Error('could not delete file')); };
        });
      });
    },

    // -> Promise<{bytes, count, quotaBytes}> -- for Configure > Media's own
    // usage display (ai_chat.js#refreshPersistentStorageUsageDisplay).
    getUsage: function () {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readonly');
          var store = tx.objectStore(STORE_NAME);
          var bytes = 0, count = 0;
          var cursorReq = store.openCursor();
          cursorReq.onsuccess = function (event) {
            var cursor = event.target.result;
            if (!cursor) { return; }
            bytes += cursor.value.size || 0;
            count++;
            cursor.continue();
          };
          cursorReq.onerror = function () { reject(cursorReq.error || new Error('could not scan persistentStorage')); };
          tx.oncomplete = function () { resolve({ bytes: bytes, count: count, quotaBytes: quotaBytes }); };
          tx.onerror = function () { reject(tx.error || new Error('usage scan failed')); };
        });
      });
    },

    // -> Promise<[{id, filename, mimeType, size, lastAccess, pinned}]> (no bytes) -- for pickers that show what this browser keeps (the /edit-video "this browser" tab)
    list: function () {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var out = [], req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).openCursor();
          req.onsuccess = function (event) { var c = event.target.result; if (!c) { resolve(out); return; } var v = c.value; if (v.kind !== 'json') { out.push({ id: v.id, filename: v.filename, mimeType: v.mimeType, size: v.size || 0, lastAccess: v.lastAccess || 0, pinned: !!v.pinned }); } c.continue(); };
          req.onerror = function () { reject(req.error || new Error('could not list persistentStorage')); };
        });
      });
    },

    // Manual "Clear" button in Configure > Media -- deletes everything
    // regardless of quota (a user-requested full reset, not an LRU pass).
    clearAll: function () {
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error || new Error('could not clear persistentStorage')); };
        });
      });
    },

    // Configure > Media's quota field calls this on load/change (see
    // ai_chat.js's loadMediaSettings/its own change handler) -- an in-
    // memory override only, re-applied from localStorage on every page
    // load via the same path, so there is nothing to persist here.
    setQuotaBytes: function (bytes) {
      if (Number.isFinite(bytes) && bytes > 0) { quotaBytes = bytes; }
    },

    getQuotaBytes: function () { return quotaBytes; }
  };
  window.AiChatPersistentStorage = api;
})();
