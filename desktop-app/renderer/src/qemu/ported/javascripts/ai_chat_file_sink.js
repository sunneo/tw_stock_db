// Small, pluggable "where does a client-produced file actually live"
// interface -- the user's own explicit ask for multiple adapter
// interfaces (one for server Attachments, one for client-only
// persistentStorage, room for a future File System Access API adapter)
// instead of each feature hardcoding one storage mechanism.
//
// A caller that just produced a Blob/File (e.g. the TTS worker's finished
// mp3) calls save(file, 'client') and gets back {kind, id, embed} -- embed
// is the exact string to put inside a markdown link's (...), so every
// caller writes identical code regardless of which adapter is active.
// AiChatAudioPlayer's mountAll is the one place that calls resolve(embed)
// to get something playable back, so IT never needs to know which adapter
// produced a given link either.
//
// Only two adapters exist right now:
//   'client'     -- wraps AiChatPersistentStorage (IndexedDB) -- never
//                   uploaded anywhere, matches this session's own
//                   "client-only" requirement for TTS/media output.
//   'attachment' -- a thin wrapper around an existing per-tool server
//                   save endpoint (the caller supplies uploadUrl) -- used
//                   by features that DO still want a real, shareable
//                   Redmine attachment (e.g. long extracted PDF/media
//                   text via save_extracted_text/save_transcript --
//                   those endpoints are unchanged by this file, this
//                   adapter just standardizes the result shape for any
//                   NEW caller that wants the same pattern).
// A third ('fileSystemAccess', the browser File System Access API, letting
// a tab read/write the user's own real local files with permission) is a
// documented extension point only -- not built here, nothing depends on it.
(function () {
  'use strict';

  // A colon-based "client-file:ID" pseudo-scheme does NOT survive
  // DOMPurify's sanitize() -- confirmed live: DOMPurify strips the whole
  // href attribute off any anchor whose value looks like "scheme:..." for
  // an unrecognized scheme (its own XSS-hardening default), so the model's
  // rendered reply loses the link entirely. A colon-less, relative-path-
  // shaped value ("client-file/ID") isn't treated as a scheme at all and
  // survives sanitization untouched -- same reasoning DOMPurify itself
  // exempts plain relative urls for.
  var CLIENT_FILE_PREFIX = 'client-file/';
  var FSA_PREFIX = 'fsa-file/';

  // File System Access handles (a FileSystemFileHandle can be stored in IndexedDB). The editors' local-file binding uses the same store.
  var handleDb = null;
  function openHandleDb() {
    if (!handleDb) {
      handleDb = new Promise(function (res, rej) {
        var r = indexedDB.open('tw-file-handles', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('h'); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
    }
    return handleDb;
  }
  function handleTx(mode, fn) {
    return openHandleDb().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction('h', mode), q = fn(t.objectStore('h'));
        t.oncomplete = function () { res(q && q.result); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }
  var handles = {
    get: function (k) { return handleTx('readonly', function (s) { return s.get(k); }); },
    set: function (k, v) { return handleTx('readwrite', function (s) { return s.put(v, k); }); },
    del: function (k) { return handleTx('readwrite', function (s) { return s.delete(k); }); }
  };

  var adapters = {
    client: {
      save: function (file) {
        return window.AiChatPersistentStorage.put(file).then(function (id) {
          return { kind: 'client', id: id, embed: CLIENT_FILE_PREFIX + id };
        });
      },
      // Only reached when resolve() is given a bare id directly (not
      // normally -- resolve() below dispatches on the embed STRING, this
      // is here for completeness/symmetry with the attachment adapter).
      resolve: function (id) {
        return window.AiChatPersistentStorage.get(id).then(function (record) {
          return {
            blob: new Blob([record.arrayBuffer], { type: record.mimeType || 'application/octet-stream' }),
            filename: record.filename,
            mimeType: record.mimeType
          };
        });
      }
    },
    // The browser's own file, chosen by the user with the File System Access API (Chrome / Edge). The handle is kept in IndexedDB; the embed is fsa-file/<key>.
    fileSystemAccess: {
      save: function (file, opts) {
        if (typeof window.showSaveFilePicker !== 'function') { return Promise.reject(new Error('File System Access is not available in this browser')); }
        return window.showSaveFilePicker({ suggestedName: file.name, types: (opts && opts.types) || undefined }).then(function (h) {
          return h.createWritable().then(function (w) { return w.write(file).then(function () { return w.close(); }); }).then(function () {
            var key = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
            return handles.set(key, h).then(function () { return { kind: 'fileSystemAccess', id: key, embed: FSA_PREFIX + key }; });
          });
        });
      },
      resolve: function (key) {
        return handles.get(key).then(function (h) {
          if (!h) { throw new Error('file handle not found (it may have been cleared)'); }
          return h.getFile().then(function (f) { return { blob: f, filename: f.name, mimeType: f.type }; });
        });
      }
    },
    attachment: {
      save: function (file, opts) {
        var formData = new FormData();
        formData.append('file', file, file.name);
        return $.ajax({
          url: opts.uploadUrl, method: 'POST', data: formData, processData: false, contentType: false, dataType: 'json'
        }).then(function (result) {
          return { kind: 'attachment', id: result.attachment_id, embed: result.url };
        });
      },
      // A real http(s) attachment url needs no blob fetch -- <audio src>
      // (or a plain download link) can use it directly.
      resolve: function (url) {
        return Promise.resolve({ url: url });
      }
    }
  };

  window.AiChatFileSink = {
    save: function (file, adapterName, opts) {
      var adapter = adapters[adapterName];
      if (!adapter) { return Promise.reject(new Error('unknown file-sink adapter "' + adapterName + '"')); }
      return adapter.save(file, opts || {});
    },

    // embed: whatever a previous save() call returned as .embed. Dispatches
    // purely on the STRING shape -- "client-file:ID" vs. a real url -- so
    // resolve() never needs a caller to also remember which adapter was used.
    resolve: function (embed) {
      if (typeof embed === 'string' && embed.indexOf(CLIENT_FILE_PREFIX) === 0) {
        return adapters.client.resolve(embed.slice(CLIENT_FILE_PREFIX.length));
      }
      if (typeof embed === 'string' && embed.indexOf(FSA_PREFIX) === 0) {
        return adapters.fileSystemAccess.resolve(embed.slice(FSA_PREFIX.length));
      }
      return adapters.attachment.resolve(embed);
    },

    // the editors' local-file binding keeps its handles here (see ai_chat_edit_localfile.js)
    handles: handles,
    CLIENT_FILE_PREFIX: CLIENT_FILE_PREFIX,
    FSA_PREFIX: FSA_PREFIX
  };
})();
