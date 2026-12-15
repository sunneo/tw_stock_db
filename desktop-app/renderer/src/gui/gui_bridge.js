// GUI bridge core (pure, no DOM): the wire protocol between a skill program (shell, JavaScript, Python, later SDL / GTK# / XAML / QML hosts)
// and the window the AI Chat page draws for it. The program never touches the DOM: it writes one JSON message per line, prefixed "@gui ",
// and the page validates each message and keeps a small widget tree per window. The DOM renderer (ai_chat_gui_render.js, a later batch) only
// reads this tree, so every rule that matters for safety (kinds, props, sizes, ids, text-only values) is enforced here and is testable in node.
//
//   program -> page   @gui {"v":1,"op":"open","id":"w1","title":"Hello","width":420}
//                     @gui {"v":1,"op":"add","id":"w1","parent":"root","node":{"id":"b1","kind":"button","text":"OK"}}
//                     @gui {"v":1,"op":"set","id":"w1","node":"b1","props":{"text":"Done"}}
//                     @gui {"v":1,"op":"remove","id":"w1","node":"b1"}   /  {"v":1,"op":"close","id":"w1"}
//   page -> program   {"v":1,"event":"click","id":"w1","node":"b1"}, {"v":1,"event":"input","id":"w1","node":"e1","value":"..."}
//                     (event "close" when the user closes the window; "select" for list, "change" for checkbox)
//
//                     @gui {"v":1,"op":"draw","id":"w1","node":"c1","ops":[["clear","#000"],["rect",10,10,20,4,"#0f0"]]}
//                     (a draw replaces the whole frame of a canvas; a canvas answers "key" and "frame" events)
//                     @gui {"v":1,"op":"image","id":"w1","node":"c1","name":"ship","data":"data:image/png;base64,..."}
//                     (a picture is registered once per canvas; a frame draws it by name: ["image","ship",x,y,w,h]. data null removes it.
//                      Only the Python / JavaScript route sends pictures: the program-output route refuses them, since its lines are short.)
//
// Kinds: column, row, expander (containers, children added with parent), label, button, entry, textarea, editor, checkbox, progress, list, multilist, table, tree, canvas.
// Values are always plain text: no HTML and no script ever reaches the page through this protocol.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.AiChatGuiBridge = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = 1, PREFIX = '@gui ';
  var MAX_LINE = 64 * 1024 * 1024, MAX_BULK_LINE = 64 * 1024 * 1024, BULK_OP_RE = /"op"\s*:\s*"(image|glbuf|set|add|draw)"/, MAX_EDITOR_TEXT = 50000000, MAX_WINDOWS = 64, MAX_NODES = 100000, MAX_TEXT = 50000000, MAX_ITEMS = 100000, MAX_DEPTH = 64;
  var ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
  var OPS = ['open', 'add', 'set', 'remove', 'close', 'draw', 'image', 'theme', 'shortcut', 'tone', 'glbuf', 'glprog', 'glframe'];
  // window-level look: palette (five named colors), font family, size, corner radius; shortcuts: "Ctrl+Shift+Alt+<key>" -> a name the
  // program gets back as a "shortcut" event; tone: a short beep played by the page (nothing is stored)
  var PALETTE_KEYS = ['bg', 'fg', 'accent', 'danger', 'muted'];
  var FONTS = ['sans-serif', 'serif', 'monospace'];
  var WAVES = ['sine', 'square', 'triangle', 'sawtooth'];
  var SHORTCUT_RE = /^(Ctrl\+)?(Shift\+)?(Alt\+)?([A-Z0-9]|F([1-9]|1[0-2])|Enter|Esc|Space|Up|Down|Left|Right|Delete|Backspace|Tab)$/;
  var MAX_SHORTCUTS = 1000;
  var CONTAINERS = ['column', 'row', 'expander', 'grid', 'stack', 'scroll', 'tabs', 'tab', 'split', 'menubar', 'menu'];
  // where a kind may be added: tab pages only inside tabs (and tabs hold only tab pages); menus only in a menubar, menu items only in a menu
  var PARENT_OF = { tab: 'tabs', menu: 'menubar', menuitem: 'menu' };
  var ONLY_CHILDREN = { tabs: ['tab'], menubar: ['menu'], menu: ['menuitem'] };
  var MAX_COLUMNS = 1000, MAX_DRAW = 100000, // a frame of any ordinary size; the page paints big frames adaptively (see gui_host.js), so there is no small fixed cap
     MAX_CANVAS = 16384, MAX_FPS = 240;
  var MAX_IMAGES = 4096; // pictures have no size limit: a big one is sent in parts (see the image op)
  var COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
  var IMAGE_RE = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
  // a draw command and its length (name included): every command ends with its color, except clear, which is only the color
  var DRAW_LENGTH = { clear: 2, rect: 6, circle: 5, line: 6, text: 5 };
  var KINDS = {
    column: { props: [] },
    row: { props: [] },
    expander: { props: ['text', 'expanded'], events: ['toggle'] },
    // grid: children fill a table of `columns` equal columns, row by row; scroll: a column at most `height` pixels high that scrolls
    grid: { props: ['columns'] },
    // stack: its children are drawn on top of each other in the same area (the later child on top), each filling it: a HUD canvas over a gl canvas
    stack: { props: [] },
    scroll: { props: ['height'] },
    // tabs: its children are tab pages (kind tab, text = the title); selected is the page's node id (the first page when empty); the user's click comes
    // back as select with the page id. split: two or more children side by side (direction row) or stacked (column), the first one ratio percent wide.
    // menubar > menu (text) > menuitem (text, keys = the shortcut hint shown beside it, e.g. Ctrl+S; click event)
    tabs: { props: ['selected'], events: ['select'] },
    tab: { props: ['text'] },
    // weights: one share per child (2 to 12 children, each 1-100): the children take the space in those proportions (ratio is then unused)
    split: { props: ['direction', 'ratio', 'weights'] },
    menubar: { props: [] },
    menu: { props: ['text'] },
    menuitem: { props: ['text', 'keys', 'enabled'], events: ['click'] },
    label: { props: ['text'] },
    // button icon: a short symbol or emoji shown before the text (the toolbar look: icon plus text)
    button: { props: ['text', 'enabled', 'icon'], events: ['click'] },
    entry: { props: ['value', 'placeholder', 'enabled', 'secret'], events: ['input'] },
    textarea: { props: ['value', 'placeholder', 'rows', 'enabled'], events: ['input'] },
    // editor: a code or text editing surface with line numbers (numbers), syntax colors for lang (python, javascript, json, markdown, html, css; anything else is plain), scrollbars
    // prose: a proportional reading font and roomier lines (documents); caret / caret_to (set only, not stored): move the caret (and select to caret_to)
    // and focus the editor; the user's caret and selection come back as the "caret" event {start, end} (character offsets)
    // wrap: long lines wrap at the editor's width (no line numbers then); markdown: a read-only view of Markdown text drawn with real headings, bold, lists, quotes and code
    editor: { props: ['value', 'lang', 'rows', 'enabled', 'numbers', 'prose', 'wrap'], events: ['input', 'caret'] },
    markdown: { props: ['value'] },
    checkbox: { props: ['text', 'checked', 'enabled'], events: ['change'] },
    progress: { props: ['value', 'max'] },
    list: { props: ['items', 'selected', 'enabled', 'rows'], events: ['select'] },
    multilist: { props: ['items', 'selected', 'enabled', 'rows'], events: ['select'] },
    table: { props: ['columns', 'rows', 'enabled'], events: ['cell'] },
    // tree: a grid whose first column is indented by depth; rows are {id, depth, cells, tones, bold, expanded} in drawing order (a row with
    // expanded true or false has children; its descendants are hidden while it is false). A click sends select (value = the row id),
    // the arrow sends toggle (value = the row id; the bridge flips the row's expanded flag itself). selected is the selected row id.
    tree: { props: ['columns', 'rows', 'selected', 'enabled'], events: ['select', 'toggle'] },
    // doc: a read-only page of blocks (title, p, h, pre, list, table, kv, ref); a click on a ref block sends ref (value = its ref)
    doc: { props: ['blocks'], events: ['ref'] },
    // filepick: a button that asks the program to pick files (a click sends pick; gui.py's pick_files() then opens the chooser)
    filepick: { props: ['text', 'enabled'], events: ['pick'] },
    // a canvas is drawn by whole frames (op "draw" replaces the frame); fps > 0 makes the page send "frame" events, key presses come as "key",
    // the pointer as "mouse" ({kind: down | up | move, x, y, button} with x and y inside the canvas), the wheel as "wheel" ({x, y, dy}),
    // and "resize" ({width, height}: the canvas's new size in pixels when its window is resized or maximized)
    // fit: the canvas keeps its width x height as the drawing space and is scaled (centered, whole picture visible) to fill the area it is given (grow)
    // grab: a click locks the pointer to the canvas (Right Ctrl releases it); while locked the movement comes as "look" ({dx, dy, buttons})
    canvas: { props: ['width', 'height', 'fps', 'fit', 'gl', 'transparent', 'grab', 'ime'], events: ['key', 'frame', 'mouse', 'look', 'wheel', 'resize', 'glerror'] }
  };
  // layout and look hints every node may carry: grow = share of the free space in its parent (0 none, 1-10 weight; a row grows sideways,
  // a column downwards), gap = space between its children and pad = inner space (pixels), role = a named look from the design system
  var ROLES = ['toolbar', 'sidebar', 'statusbar', 'card', 'panel', 'heading', 'title', 'muted', 'primary', 'danger', 'surface', 'group', 'divider', 'outline', 'page'];
  var COMMON = ['visible', 'grow', 'gap', 'pad', 'role'];

  function fail(error) { return { ok: false, error: error }; }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function text(v, field, max) {
    if (typeof v !== 'string') { throw new Error(field + ' must be a string'); }
    if (v.length > (max || MAX_TEXT)) { throw new Error(field + ' is longer than ' + (max || MAX_TEXT) + ' characters'); }
    return v;
  }
  function id(v, field) {
    if (typeof v !== 'string' || !ID_RE.test(v)) { throw new Error(field + ' must be 1-40 letters, digits, _ or -'); }
    return v;
  }
  function num(v, field, lo, hi) {
    if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) { throw new Error(field + ' must be a number from ' + lo + ' to ' + hi); }
    return v;
  }
  function bool(v, field) { if (typeof v !== 'boolean') { throw new Error(field + ' must be true or false'); } return v; }

  // one prop, checked by its name; the same rules serve add (node props) and set
  function prop(kind, name, v) {
    switch (name) {
      case 'text': case 'value': case 'placeholder': case 'lang': case 'keys': return text(v, name);
      case 'icon': if (typeof v !== 'string' || v.length > 8) { throw new Error('icon must be a short text (a symbol or emoji, at most 8 characters)'); } return v;
      case 'enabled': case 'checked': case 'visible': case 'secret': case 'expanded': case 'numbers': case 'fit': case 'gl': case 'transparent': case 'grab': case 'ime': case 'prose': case 'wrap': return bool(v, name);
      case 'rows': return num(v, name, 1, 1000);
      case 'grow': return num(v, name, 0, 10);
      case 'gap': case 'pad': return num(v, name, 0, 32);
      case 'role': if (ROLES.indexOf(v) < 0) { throw new Error('role must be one of ' + ROLES.join(', ')); } return v;
      case 'max': return num(v, name, 0, 1e12);
      case 'selected': return text(v, name);
      case 'items':
        if (!Array.isArray(v) || v.length > MAX_ITEMS) { throw new Error('items must be an array of at most ' + MAX_ITEMS + ' strings'); }
        return v.map(function (s, i) { return text(s, 'items[' + i + ']'); });
    }
    throw new Error('prop "' + name + '" is not allowed on ' + kind);
  }

  // progress takes a number for value; everything else with a value is text
  function propValue(kind, name, v) {
    if (kind === 'editor' && name === 'value') { return text(v, name, MAX_EDITOR_TEXT); } // a file being edited is far longer than a label
    if (kind === 'progress' && name === 'value') { return num(v, 'value', 0, 1e12); }
    if (kind === 'grid' && name === 'columns') { return num(v, name, 1, 12); }
    if (kind === 'split' && name === 'ratio') { return num(v, name, 10, 90); }
    if (kind === 'split' && name === 'weights') {
      if (!Array.isArray(v) || v.length < 2 || v.length > 12) { throw new Error('weights must be an array of 2 to 12 numbers'); }
      return v.map(function (x, i) { return num(x, 'weights[' + i + ']', 1, 100); });
    }
    if (kind === 'split' && name === 'direction') { if (v !== 'row' && v !== 'column') { throw new Error('direction must be row or column'); } return v; }
    if (kind === 'menuitem' && name === 'keys') { return text(v, name); }
    if (kind === 'scroll' && name === 'height') { return num(v, name, 40, 100000); }
    if (kind === 'canvas' && (name === 'width' || name === 'height')) { return num(v, name, 1, MAX_CANVAS); }
    if (kind === 'canvas' && name === 'fps') { return num(v, name, 0, MAX_FPS); }
    if (kind === 'table' && name === 'columns') { return cellList(v, 'columns', 1, MAX_COLUMNS); }
    if (kind === 'table' && name === 'rows') { return tableRows(v); }
    if (kind === 'tree' && name === 'columns') { return treeColumns(v); }
    if (kind === 'tree' && name === 'rows') { return treeRows(v); }
    if (kind === 'doc' && name === 'blocks') { return docBlocks(v); }
    if (kind === 'multilist' && name === 'selected') { return cellList(v, 'selected', 0, MAX_ITEMS); }
    return prop(kind, name, v);
  }

  // an array of text values (table columns, multilist selection)
  function cellList(v, field, min, max) {
    if (!Array.isArray(v) || v.length < min || v.length > max) { throw new Error(field + ' must be an array of ' + min + ' to ' + max + ' strings'); }
    return v.map(function (s, i) { return text(s, field + '[' + i + ']'); });
  }

  // tree columns: [{title, width (20-2000 px), align (left, right, center)}]
  var TREE_TONES = ['pass', 'fail', 'warn', 'muted'];
  var MAX_TREE_ROWS = 1000000, MAX_TREE_DEPTH = 100;
  function treeColumns(v) {
    if (!Array.isArray(v) || v.length < 1 || v.length > MAX_COLUMNS) { throw new Error('columns must be an array of 1 to ' + MAX_COLUMNS + ' columns'); }
    return v.map(function (c, i) {
      var what = 'columns[' + i + ']';
      if (!isObj(c)) { throw new Error(what + ' must be an object'); }
      var col = { title: text(c.title, what + '.title') };
      if (c.width !== undefined) { col.width = num(c.width, what + '.width', 20, 2000); }
      if (c.align !== undefined) {
        if (['left', 'right', 'center'].indexOf(c.align) < 0) { throw new Error(what + '.align must be left, right or center'); }
        col.align = c.align;
      }
      return col;
    });
  }
  // tree rows: at most 3000; depth 0-20; cells one text per column; tones (per cell, pass/fail/warn/muted or null); bold; expanded (present = has children)
  function treeRows(v) {
    if (!Array.isArray(v) || v.length > MAX_TREE_ROWS) { throw new Error('rows must be an array of at most ' + MAX_TREE_ROWS + ' tree rows'); }
    return v.map(function (r, i) {
      var what = 'rows[' + i + ']';
      if (!isObj(r)) { throw new Error(what + ' must be an object'); }
      var row = {
        id: text(r.id, what + '.id'),
        depth: num(r.depth === undefined ? 0 : r.depth, what + '.depth', 0, MAX_TREE_DEPTH),
        cells: cellList(r.cells, what + '.cells', 0, MAX_COLUMNS)
      };
      if (r.tones !== undefined) {
        if (!Array.isArray(r.tones) || r.tones.length > MAX_COLUMNS) { throw new Error(what + '.tones must be an array of at most ' + MAX_COLUMNS + ' items'); }
        row.tones = r.tones.map(function (t, j) {
          if (t === '') { return null; } // Redmine 版的程式用空字串表示「沒有色調」
          if (t !== null && TREE_TONES.indexOf(t) < 0) { throw new Error(what + '.tones[' + j + '] must be pass, fail, warn, muted or null'); }
          return t;
        });
      }
      if (r.bold !== undefined) { row.bold = bool(r.bold, what + '.bold'); }
      if (r.expanded !== undefined) { row.expanded = bool(r.expanded, what + '.expanded'); }
      return row;
    });
  }
  // every row of a tree has one cell per column (checked when both are known: on add and after each set)
  function checkTreeCells(n) {
    if (!n.rows || !n.columns) { return; }
    n.rows.forEach(function (r, i) { if (r.cells.length !== n.columns.length) { throw new Error('rows[' + i + '] has ' + r.cells.length + ' cells, the tree has ' + n.columns.length + ' columns'); } });
  }
  function treeRowOf(node, id) {
    for (var i = 0; i < (node.rows || []).length; i++) { if (node.rows[i].id === id) { return node.rows[i]; } }
    return null;
  }

  // doc: a read-only page of blocks (see gui.py's doc). One block text up to 300000 characters, the whole doc 400000 (the skill's
  // detail pages are that big); a block keeps only the props its kind takes.
  var DOC_KINDS = {
    title: ['text', 'badge', 'tone'], p: ['text', 'tone'], h: ['text'], pre: ['text', 'wrap'],
    list: ['items', 'tone'], table: ['columns', 'rows'], kv: ['rows'], ref: ['text', 'ref']
  };
  var MAX_DOC_BLOCKS = 200000, MAX_DOC_TEXT = 50000000, MAX_DOC_TOTAL = 50000000, MAX_DOC_ROWS = 1000000;
  function docBlocks(v) {
    if (!Array.isArray(v) || v.length > MAX_DOC_BLOCKS) { throw new Error('blocks must be an array of at most ' + MAX_DOC_BLOCKS + ' blocks'); }
    var total = 0;
    function str(s, field) {
      if (typeof s !== 'string') { throw new Error(field + ' must be a string'); }
      if (s.length > MAX_DOC_TEXT) { throw new Error(field + ' is longer than ' + MAX_DOC_TEXT + ' characters'); }
      total += s.length;
      if (total > MAX_DOC_TOTAL) { throw new Error('the doc is longer than ' + MAX_DOC_TOTAL + ' characters'); }
      return s;
    }
    function tone(t, field) { if (t === '') { return undefined; } if (t !== undefined && TREE_TONES.indexOf(t) < 0) { throw new Error(field + ' must be pass, fail, warn or muted'); } return t; }
    return v.map(function (b, i) {
      var what = 'blocks[' + i + ']', out = {};
      if (!isObj(b)) { throw new Error(what + ' must be an object'); }
      if (!Object.prototype.hasOwnProperty.call(DOC_KINDS, b.t)) { throw new Error(what + '.t must be one of ' + Object.keys(DOC_KINDS).join(', ')); }
      Object.keys(b).forEach(function (k) {
        if (k === 't') { return; }
        if (DOC_KINDS[b.t].indexOf(k) < 0) { throw new Error(what + ' prop "' + k + '" is not allowed on ' + b.t + ' blocks'); }
        var f = what + '.' + k;
        if (k === 'text' || k === 'badge' || k === 'ref') { out[k] = str(b[k], f); }
        else if (k === 'tone') { out[k] = tone(b[k], f); }
        else if (k === 'wrap') { out[k] = bool(b[k], f); }
        else if (k === 'items') {
          if (!Array.isArray(b[k]) || b[k].length > MAX_ITEMS) { throw new Error(f + ' must be an array of at most ' + MAX_ITEMS + ' strings'); }
          out[k] = b[k].map(function (s, j) { return str(s, f + '[' + j + ']'); });
        }
        else if (k === 'columns') { out[k] = cellList(b[k], f, 1, MAX_COLUMNS).map(function (s, j) { return str(s, f + '[' + j + ']'); }); }
        else if (k === 'rows' && b.t === 'table') {
          if (!Array.isArray(b[k]) || b[k].length > MAX_DOC_ROWS) { throw new Error(f + ' must be an array of at most ' + MAX_DOC_ROWS + ' rows'); }
          out[k] = b[k].map(function (r, j) {
            if (!Array.isArray(r) || r.length !== (b.columns || []).length) { throw new Error(f + '[' + j + '] must have one cell per column'); }
            return r.map(function (c, ci) { return str(c, f + '[' + j + '][' + ci + ']'); });
          });
        }
        else if (k === 'rows') { // kv: [key, value, highlight, mono]
          if (!Array.isArray(b[k]) || b[k].length > MAX_DOC_ROWS) { throw new Error(f + ' must be an array of at most ' + MAX_DOC_ROWS + ' rows'); }
          out[k] = b[k].map(function (r, j) {
            if (!Array.isArray(r) || r.length < 2 || r.length > 4) { throw new Error(f + '[' + j + '] must be [key, value, highlight, mono]'); }
            return [str(r[0], f + '[' + j + '][0]'), str(r[1], f + '[' + j + '][1]'), r[2] === undefined ? false : bool(r[2], f + '[' + j + '][2]'), r[3] === undefined ? false : bool(r[3], f + '[' + j + '][3]')];
          });
        }
      });
      out.t = b.t;
      return out;
    });
  }
  function docHasRef(node, ref) {
    return (node.blocks || []).some(function (b) { return b.t === 'ref' && b.ref === ref; });
  }

  // table rows: an array of rows, each with one text value per column
  function tableRows(v) {
    if (!Array.isArray(v) || v.length > MAX_ITEMS) { throw new Error('rows must be an array of at most ' + MAX_ITEMS + ' rows'); }
    return v.map(function (r, i) { return cellList(r, 'rows[' + i + ']', 0, MAX_COLUMNS); });
  }

  // a picture registered on the canvas: data is a PNG, JPEG, GIF or WebP data URL (any size that fits one message; a bigger one is sent in parts)
  function imageData(v) {
    var bad = 'data must be a data:image/png, jpeg, gif or webp;base64 URL';
    if (typeof v !== 'string') { throw new Error(bad); }
    var m = IMAGE_RE.exec(v);
    if (!m) { throw new Error(bad); }
    var b64 = m[2], pad = (b64.match(/=+$/) || [''])[0].length;
    if (b64.length % 4 !== 0) { throw new Error('data is not valid base64'); }
    return v;
  }

  // draw ["image", name, x, y] or ["image", name, x, y, w, h]: the name must be a picture of this canvas
  function imageCommand(op, what, images) {
    if (op.length !== 4 && op.length !== 6 && op.length !== 8) { throw new Error(what + ' image needs a name, x, y and optionally w, h and flip_x, flip_y'); }
    var name = id(op[1], what + '[1]');
    if (!Object.prototype.hasOwnProperty.call(images, name)) { throw new Error(what + ' image "' + name + '" is not loaded on this canvas'); }
    var out = ['image', name, num(op[2], what + '[2]', -1e5, 1e5), num(op[3], what + '[3]', -1e5, 1e5)];
    if (op.length >= 6) { out.push(num(op[4], what + '[4]', 0, 1e5), num(op[5], what + '[5]', 0, 1e5)); }
    // flip_x, flip_y (0 or 1): mirror the picture across its vertical / horizontal axis inside its w x h box
    if (op.length === 8) { out.push(num(op[6], what + '[6]', 0, 1) ? 1 : 0, num(op[7], what + '[7]', 0, 1) ? 1 : 0); }
    return out;
  }

  // one draw command: ["rect", x, y, w, h, "#rrggbb"] and the rest of DRAW_LENGTH. Coordinates are checked, never clipped here.
  function drawCommand(op, what, images) {
    if (Array.isArray(op) && op[0] === 'image') { return imageCommand(op, what, images); }
    if (!Array.isArray(op) || !Object.prototype.hasOwnProperty.call(DRAW_LENGTH, op[0])) { throw new Error(what + ' must be [name, ...] with name clear, rect, circle, line, text or image'); }
    var name = op[0];
    if (op.length !== DRAW_LENGTH[name]) { throw new Error(what + ' ' + name + ' needs ' + (DRAW_LENGTH[name] - 1) + ' values after the name'); }
    var color = op[op.length - 1];
    if (typeof color !== 'string' || !COLOR_RE.test(color)) { throw new Error(what + ' color must be #rgb or #rrggbb'); }
    var c = function (i) { return num(op[i], what + '[' + i + ']', -1e5, 1e5); };
    if (name === 'clear') { return [name, color]; }
    if (name === 'rect') { return [name, c(1), c(2), num(op[3], what + '[3]', 0, 1e5), num(op[4], what + '[4]', 0, 1e5), color]; }
    if (name === 'circle') { return [name, c(1), c(2), num(op[3], what + '[3]', 0, 1e4), color]; }
    if (name === 'line') { return [name, c(1), c(2), c(3), c(4), color]; }
    return [name, c(1), c(2), text(op[3], what + '[3]'), color];
  }

  // ---- WebGL2 canvas (a canvas created with gl: true) ----
  // The program sends three kinds of messages: glbuf (a named vertex or index buffer as base64 bytes), glprog (a named GLSL ES 3.00 vertex +
  // fragment shader pair) and glframe (one whole frame of commands, like draw does for 2D). The bridge checks shapes and limits and keeps the
  // data; the page compiles and draws it with its own WebGL2 context. Nothing here is ever evaluated as script.
  var MAX_GL_BUFS = 1000, MAX_GL_BUF_BYTES = 48 * 1024 * 1024, MAX_GL_PROGS = 500, MAX_GL_SRC = 1000000, MAX_GL_CMDS = 100000, MAX_GL_COUNT = 1000000000;
  var GL_MODES = ['points', 'lines', 'line_strip', 'triangles', 'triangle_strip'];
  var GL_STATES = ['depth', 'blend', 'additive', 'cull'];
  var GL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
  var GL_B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
  // extern：把宿主給的外部來源（例如 WebGPU 畫好的畫布）整張鋪在目前的畫面上；一幀最多這麼多次（DESIGN.webgpu-cuda.md §13 階段 9）
  var MAX_GL_EXTERNS_PER_FRAME = 4;
  function glBuffer(msg, target) {
    var name = id(msg.name, 'name');
    target.glbufs = target.glbufs || {};
    if (msg.data === null) { delete target.glbufs[name]; return; }
    var type = msg.type;
    if (type !== 'f32' && type !== 'u16' && type !== 'u32') { throw new Error('type must be f32, u16 or u32'); }
    var b64 = msg.data;
    if (typeof b64 !== 'string' || !GL_B64_RE.test(b64) || b64.length % 4 !== 0) { throw new Error('data must be base64'); }
    var pad = (b64.match(/=+$/) || [''])[0].length, bytes = b64.length / 4 * 3 - pad, unit = type === 'u16' ? 2 : 4;
    if (bytes > MAX_GL_BUF_BYTES) { throw new Error('buffer is larger than ' + (MAX_GL_BUF_BYTES / 1048576) + ' MB'); }
    if (bytes === 0 || bytes % unit !== 0) { throw new Error('buffer size must be a non-zero multiple of ' + unit + ' bytes'); }
    if (!Object.prototype.hasOwnProperty.call(target.glbufs, name) && Object.keys(target.glbufs).length >= MAX_GL_BUFS) { throw new Error('at most ' + MAX_GL_BUFS + ' buffers per canvas'); }
    var prev = target.glbufs[name];
    target.glbufs[name] = { type: type, data: b64, bytes: bytes, v: prev ? prev.v + 1 : 1 };
  }
  function glProgram(msg, target) {
    var name = id(msg.name, 'name');
    target.glprogs = target.glprogs || {};
    if (msg.vs === null) { delete target.glprogs[name]; return; }
    ['vs', 'fs'].forEach(function (k) {
      if (typeof msg[k] !== 'string' || msg[k].length < 20 || msg[k].length > MAX_GL_SRC) { throw new Error(k + ' must be shader source of 20 to ' + MAX_GL_SRC + ' characters'); }
      if (msg[k].indexOf('#version 300 es') !== 0 && msg[k].replace(/^\s+/, '').indexOf('#version 300 es') !== 0) { throw new Error(k + ' must start with #version 300 es'); }
    });
    if (!Object.prototype.hasOwnProperty.call(target.glprogs, name) && Object.keys(target.glprogs).length >= MAX_GL_PROGS) { throw new Error('at most ' + MAX_GL_PROGS + ' programs per canvas'); }
    var prev = target.glprogs[name];
    target.glprogs[name] = { vs: msg.vs, fs: msg.fs, v: prev ? prev.v + 1 : 1 };
  }
  // ["clear", r, g, b, a] | ["state", "depth"|"blend"|"cull", 0|1] | ["use", prog] | ["uf", name, v...] (1, 2, 3, 4, 9 or 16 floats) | ["ui", name, int]
  // | ["attr", name, buffer, size 1-4, strideBytes, offsetBytes, divisor 0|1] | ["index", buffer] (for the next draw only) | ["draw", mode, first, count, instances]
  function glCommand(c, what, target) {
    if (!Array.isArray(c) || typeof c[0] !== 'string') { throw new Error(what + ' must be [name, ...]'); }
    var progs = target.glprogs || {}, bufs = target.glbufs || {}, f = function (i, lo, hi) { return num(c[i], what + '[' + i + ']', lo, hi); };
    switch (c[0]) {
      case 'clear': if (c.length !== 5) { throw new Error(what + ' clear needs r, g, b, a'); } return ['clear', f(1, 0, 1), f(2, 0, 1), f(3, 0, 1), f(4, 0, 1)];
      case 'state':
        if (c.length !== 3 || GL_STATES.indexOf(c[1]) < 0) { throw new Error(what + ' state needs ' + GL_STATES.join(', ') + ' and 0 or 1'); }
        return ['state', c[1], f(2, 0, 1) ? 1 : 0];
      case 'use':
        if (c.length !== 2 || !Object.prototype.hasOwnProperty.call(progs, c[1])) { throw new Error(what + ' use needs a program that was sent with glprog'); }
        return ['use', c[1]];
      case 'uf': {
        var n = c.length - 2;
        if ([1, 2, 3, 4, 9, 16].indexOf(n) < 0 || !GL_NAME_RE.test(c[1])) { throw new Error(what + ' uf needs a uniform name and 1, 2, 3, 4, 9 or 16 numbers'); }
        var out = ['uf', c[1]]; for (var i = 2; i < c.length; i++) { out.push(f(i, -1e9, 1e9)); } return out;
      }
      case 'ui':
        if (c.length !== 3 || !GL_NAME_RE.test(c[1])) { throw new Error(what + ' ui needs a uniform name and an integer'); }
        return ['ui', c[1], Math.floor(f(2, -2147483648, 2147483647))];
      case 'attr':
        if (c.length < 6 || c.length > 7 || !GL_NAME_RE.test(c[1]) || !Object.prototype.hasOwnProperty.call(bufs, c[2]) || bufs[c[2]].type !== 'f32') { throw new Error(what + ' attr needs an attribute name, an f32 buffer, size, stride and offset'); }
        return ['attr', c[1], c[2], Math.floor(f(3, 1, 4)), Math.floor(f(4, 0, 255)), Math.floor(f(5, 0, 1e7)), c.length === 7 && f(6, 0, 1) ? 1 : 0];
      case 'index':
        if (c.length !== 2 || !Object.prototype.hasOwnProperty.call(bufs, c[1]) || bufs[c[1]].type === 'f32') { throw new Error(what + ' index needs a u16 or u32 buffer'); }
        return ['index', c[1]];
      case 'extern':
        // draw a texture the host supplies (setExtern in gui_host.js) as a full-canvas picture at this place in the frame: the result of another
        // GPU API (for example WebGPU points drawn from a compute buffer) shown inside this canvas without going through the program
        if (c.length !== 2 || !GL_NAME_RE.test(c[1])) { throw new Error(what + ' extern needs a name'); }
        return ['extern', c[1]];
      case 'draw':
        if (c.length < 4 || c.length > 5 || GL_MODES.indexOf(c[1]) < 0) { throw new Error(what + ' draw needs a mode (' + GL_MODES.join(', ') + '), first and count'); }
        return ['draw', c[1], Math.floor(f(2, 0, MAX_GL_COUNT)), Math.floor(f(3, 0, MAX_GL_COUNT)), c.length === 5 ? Math.floor(f(4, 1, 1e6)) : 1];
      default: throw new Error(what + ' command "' + c[0] + '" is not supported');
    }
  }
  function glFrame(v, target) {
    if (!Array.isArray(v) || v.length > MAX_GL_CMDS) { throw new Error('cmds must be an array of at most ' + MAX_GL_CMDS + ' commands'); }
    var externs = 0;
    var out = v.map(function (c, i) { var r = glCommand(c, 'cmds[' + i + ']', target); if (r[0] === 'extern') { externs++; } return r; });
    if (externs > MAX_GL_EXTERNS_PER_FRAME) { throw new Error('at most ' + MAX_GL_EXTERNS_PER_FRAME + ' extern commands per frame'); }
    return out;
  }

  function drawOps(v, images) {
    if (!Array.isArray(v) || v.length > MAX_DRAW) { throw new Error('ops must be an array of at most ' + MAX_DRAW + ' drawing commands'); }
    return v.map(function (op, i) { return drawCommand(op, 'ops[' + i + ']', images); });
  }

  function checkNode(n, what) {
    if (!isObj(n)) { throw new Error(what + ' must be an object'); }
    var kind = n.kind;
    if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) { throw new Error(what + ' kind "' + kind + '" is not supported'); }
    var out = { id: id(n.id, what + '.id'), kind: kind, children: [] };
    if (n.id === 'root') { throw new Error('"root" is reserved for the window'); }
    var allowed = KINDS[kind].props.concat(COMMON);
    Object.keys(n).forEach(function (k) {
      if (k === 'id' || k === 'kind') { return; }
      if (allowed.indexOf(k) < 0) { throw new Error('prop "' + k + '" is not allowed on ' + kind); }
      out[k] = propValue(kind, k, n[k]);
    });
    if (kind === 'tree') { checkTreeCells(out); }
    if (kind === 'table' && out.rows) {
      if (!out.columns) { throw new Error('a table needs columns before its rows'); }
      out.rows.forEach(function (r, i) { if (r.length !== out.columns.length) { throw new Error('rows[' + i + '] has ' + r.length + ' cells, the table has ' + out.columns.length + ' columns'); } });
    }
    return out;
  }

  function createSession() { return { windows: {} }; }
  // kept as a counter: counting the keys on every add would make adding many nodes slow (n x n)
  function nodeCount(win) { if (typeof win.nodeTotal !== 'number') { win.nodeTotal = Object.keys(win.nodes).length; } return win.nodeTotal; }
  function depthOf(win, nid) { var d = 0, cur = win.nodes[nid]; while (cur && cur.parent !== null) { d++; cur = win.nodes[cur.parent]; } return d; }

  // Parse one output line from the program. Returns null for ordinary output (not a GUI message),
  // {error} for a broken GUI line, {msg} for a GUI message.
  function parseLine(line) {
    if (typeof line !== 'string' || line.indexOf(PREFIX) !== 0) { return null; }
    // ordinary messages are at most MAX_LINE; the ones that carry data (a picture, a gl buffer) may be as long as the data limits allow
    // (a 4 MB buffer is about 5.6 MB of base64). The op is read from the start of the line so a long line is not parsed just to be refused.
    if (line.length > MAX_LINE && (line.length > MAX_BULK_LINE || !BULK_OP_RE.test(line.slice(0, 120)))) { return { error: 'GUI message longer than ' + MAX_LINE + ' bytes' }; }
    var msg;
    try { msg = JSON.parse(line.slice(PREFIX.length)); } catch (e) { return { error: 'GUI message is not valid JSON' }; }
    if (!isObj(msg) || msg.v !== VERSION) { return { error: 'GUI message needs "v":' + VERSION }; }
    if (OPS.indexOf(msg.op) < 0) { return { error: 'GUI op "' + msg.op + '" is not supported' }; }
    return { msg: msg };
  }

  // Apply one validated message to the session. Returns {ok:true} or {ok:false, error}. Never throws.
  function apply(session, msg) {
    try {
      var wid = id(msg.id, 'id');
      if (msg.op === 'open') {
        if (session.windows[wid]) { return fail('window "' + wid + '" is already open'); }
        if (Object.keys(session.windows).length >= MAX_WINDOWS) { return fail('at most ' + MAX_WINDOWS + ' windows'); }
        var title = msg.title === undefined ? 'Skill window' : text(msg.title, 'title');
        var width = msg.width === undefined ? 420 : num(msg.width, 'width', 160, 1200);
        // resizable: the user can drag the window's corner; maximizable: a button fills the terminal's area (both off by default)
        var resizable = msg.resizable === undefined ? false : bool(msg.resizable, 'resizable');
        var maximizable = msg.maximizable === undefined ? false : bool(msg.maximizable, 'maximizable');
        // height: the window's first height in pixels (a resizable window fills it; without it the window is as high as its content)
        var height = msg.height === undefined || msg.height === null ? 0 : num(msg.height, 'height', 120, 1600);
        session.windows[wid] = { id: wid, title: title, width: width, height: height, resizable: resizable, maximizable: maximizable, theme: {}, shortcuts: {}, nodes: { root: { id: 'root', kind: 'column', parent: null, children: [] } } };
        return { ok: true };
      }
      var win = session.windows[wid];
      if (!win) { return fail('window "' + wid + '" is not open'); }
      if (msg.op === 'close') { delete session.windows[wid]; return { ok: true }; }
      if (msg.op === 'theme') {
        // only the fields given change; a palette color not given keeps its value
        var th = {};
        if (msg.palette !== undefined) {
          if (!isObj(msg.palette)) { return fail('palette must be an object'); }
          th.palette = {};
          Object.keys(msg.palette).forEach(function (k) {
            if (PALETTE_KEYS.indexOf(k) < 0) { throw new Error('palette color "' + k + '" is not supported (use ' + PALETTE_KEYS.join(', ') + ')'); }
            if (typeof msg.palette[k] !== 'string' || !COLOR_RE.test(msg.palette[k])) { throw new Error('palette.' + k + ' must be #rgb or #rrggbb'); }
            th.palette[k] = msg.palette[k];
          });
        }
        if (msg.font !== undefined) { if (FONTS.indexOf(msg.font) < 0) { return fail('font must be one of ' + FONTS.join(', ')); } th.font = msg.font; }
        if (msg.size !== undefined) { th.size = num(msg.size, 'size', 10, 24); }
        if (msg.radius !== undefined) { th.radius = num(msg.radius, 'radius', 0, 16); }
        if (msg.density !== undefined) { if (['compact', 'normal', 'comfy'].indexOf(msg.density) < 0) { return fail('density must be compact, normal or comfy'); } th.density = msg.density; }
        win.theme = Object.assign({}, win.theme, th, th.palette ? { palette: Object.assign({}, win.theme.palette || {}, th.palette) } : {});
        return { ok: true };
      }
      if (msg.op === 'shortcut') {
        if (typeof msg.keys !== 'string' || !SHORTCUT_RE.test(msg.keys)) { return fail('keys must look like Ctrl+S, Ctrl+Shift+Z, F5, Esc'); }
        if (msg.name === null) { delete win.shortcuts[msg.keys]; return { ok: true }; }
        var sname = id(msg.name, 'name');
        if (!Object.prototype.hasOwnProperty.call(win.shortcuts, msg.keys) && Object.keys(win.shortcuts).length >= MAX_SHORTCUTS) { return fail('at most ' + MAX_SHORTCUTS + ' shortcuts'); }
        win.shortcuts[msg.keys] = sname;
        return { ok: true };
      }
      if (msg.op === 'tone') {
        // validated and then played by the page; the bridge keeps nothing (the host reads the message)
        num(msg.freq, 'freq', 40, 8000);
        num(msg.ms, 'ms', 10, 600000);
        if (msg.wave !== undefined && WAVES.indexOf(msg.wave) < 0) { return fail('wave must be one of ' + WAVES.join(', ')); }
        return { ok: true };
      }
      if (msg.op === 'add') {
        var parent = msg.parent === undefined ? 'root' : id(msg.parent, 'parent');
        var p = win.nodes[parent];
        if (!p) { return fail('parent "' + parent + '" does not exist'); }
        if (CONTAINERS.indexOf(p.kind) < 0) { return fail('parent "' + parent + '" is a ' + p.kind + ', not a container'); }
        if (depthOf(win, parent) + 1 > MAX_DEPTH) { return fail('nesting deeper than ' + MAX_DEPTH); }
        var n = checkNode(msg.node, 'node');
        if (PARENT_OF[n.kind] && p.kind !== PARENT_OF[n.kind]) { return fail('a ' + n.kind + ' can only be added to a ' + PARENT_OF[n.kind] + ', not to "' + parent + '" (a ' + p.kind + ')'); }
        if (ONLY_CHILDREN[p.kind] && ONLY_CHILDREN[p.kind].indexOf(n.kind) < 0) { return fail('a ' + p.kind + ' only holds ' + ONLY_CHILDREN[p.kind].join(', ') + ', not ' + n.kind); }
        if (win.nodes[n.id]) { return fail('node "' + n.id + '" already exists in window "' + wid + '"'); }
        if (nodeCount(win) >= MAX_NODES) { return fail('at most ' + MAX_NODES + ' nodes per window'); }
        n.parent = parent;
        win.nodes[n.id] = n;
        win.nodeTotal = nodeCount(win) + 1;
        p.children.push(n.id);
        return { ok: true };
      }
      var nid = id(msg.node, 'node');
      var target = win.nodes[nid];
      if (!target || nid === 'root') { return fail('node "' + nid + '" does not exist in window "' + wid + '"'); }
      if (msg.op === 'set') {
        if (!isObj(msg.props)) { return fail('props must be an object'); }
        // every prop is checked first and only then written, so a refused set leaves the node as it was
        var checked = {};
        Object.keys(msg.props).forEach(function (k) {
          if (k === 'caret' || k === 'caret_to') { // a one-time move of an editor's caret: checked, not stored
            if (target.kind !== 'editor') { throw new Error('prop "' + k + '" is not allowed on ' + target.kind); }
            num(msg.props[k], k, 0, 1e8);
            return;
          }
          var allowed = KINDS[target.kind].props.concat(COMMON);
          if (allowed.indexOf(k) < 0) { throw new Error('prop "' + k + '" is not allowed on ' + target.kind); }
          checked[k] = propValue(target.kind, k, msg.props[k]);
        });
        if (target.kind === 'tree') {
          checkTreeCells({ rows: checked.rows || target.rows, columns: checked.columns || target.columns });
        }
        Object.keys(checked).forEach(function (k) { target[k] = checked[k]; });
        return { ok: true };
      }
      if (msg.op === 'glbuf' || msg.op === 'glprog' || msg.op === 'glframe') {
        if (target.kind !== 'canvas' || !target.gl) { return fail('node "' + nid + '" is not a gl canvas (create it with gl: true)'); }
        if (msg.op === 'glbuf') { glBuffer(msg, target); }
        else if (msg.op === 'glprog') { glProgram(msg, target); }
        else { target.glframe = glFrame(msg.cmds, target); target.glframeSeq = (target.glframeSeq || 0) + 1; }
        return { ok: true };
      }
      if (msg.op === 'draw') {
        if (target.kind !== 'canvas') { return fail('node "' + nid + '" is a ' + target.kind + ', not a canvas'); }
        if (target.gl) { return fail('node "' + nid + '" is a gl canvas: send glframe, not draw'); }
        target.frame = drawOps(msg.ops, target.images || {});
        return { ok: true };
      }
      if (msg.op === 'image') {
        if (target.kind !== 'canvas' || target.gl) { return fail('node "' + nid + '" is a ' + target.kind + ', not a canvas'); }
        var name = id(msg.name, 'name');
        target.images = target.images || {};
        if (msg.data === null) { delete target.images[name]; if (target.pending) { delete target.pending[name]; } return { ok: true }; }
        // a picture of any size: sent as parts (part 0..parts-1, in order, each a base64 piece of whole 3-byte groups except the last),
        // put together here; only the last part registers it
        if (msg.parts !== undefined) {
          var parts = num(msg.parts, 'parts', 2, 1e6), part = num(msg.part, 'part', 0, 1e6);
          if (Math.floor(parts) !== parts || Math.floor(part) !== part || part >= parts) { return fail('part must be a whole number below parts'); }
          if (['png', 'jpeg', 'gif', 'webp'].indexOf(msg.mime) < 0) { return fail('mime must be png, jpeg, gif or webp'); }
          if (typeof msg.chunk !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(msg.chunk) || msg.chunk.length % 4 !== 0) { return fail('chunk must be base64 text'); }
          target.pending = target.pending || {};
          if (part === 0) { target.pending[name] = { mime: msg.mime, parts: parts, next: 0, bits: [] }; }
          var pend = target.pending[name];
          if (!pend || pend.next !== part || pend.parts !== parts || pend.mime !== msg.mime) { delete target.pending[name]; return fail('picture parts must come in order, starting at part 0'); }
          if (part < parts - 1 && /=/.test(msg.chunk)) { delete target.pending[name]; return fail('only the last part may end with ='); }
          pend.bits.push(msg.chunk); pend.next++;
          if (pend.next < parts) { return { ok: true, pending: true }; }
          delete target.pending[name];
          if (!Object.prototype.hasOwnProperty.call(target.images, name) && Object.keys(target.images).length >= MAX_IMAGES) { return fail('at most ' + MAX_IMAGES + ' pictures per canvas'); }
          target.images[name] = 'data:image/' + pend.mime + ';base64,' + pend.bits.join('');
          return { ok: true };
        }
        var known = Object.prototype.hasOwnProperty.call(target.images, name);
        if (!known && Object.keys(target.images).length >= MAX_IMAGES) { return fail('at most ' + MAX_IMAGES + ' pictures per canvas'); }
        target.images[name] = imageData(msg.data);
        return { ok: true };
      }
      if (msg.op === 'remove') {
        (function drop(nodeId) {
          var node = win.nodes[nodeId];
          node.children.forEach(drop);
          nodeCount(win); delete win.nodes[nodeId]; win.nodeTotal -= 1;
        }(nid));
        var par = win.nodes[target.parent];
        par.children = par.children.filter(function (c) { return c !== nid; });
        return { ok: true };
      }
      return fail('op "' + msg.op + '" is not supported');
    } catch (e) {
      return fail(e.message || String(e));
    }
  }

  // What the user typed or picked is kept in the node, so a rebuilt window (an add, or a set the page cannot patch in place) shows it again
  function remember(node, eventName, v) {
    if (eventName === 'input' && typeof v === 'string') { node.value = v; }
    else if (eventName === 'change') { node.checked = !!v; }
    else if (eventName === 'toggle' && node.kind === 'tree' && typeof v === 'string') { var tr = treeRowOf(node, v); if (tr) { tr.expanded = !tr.expanded; } }
    else if (eventName === 'select' && node.kind === 'tree' && typeof v === 'string') { node.selected = v; }
    else if (eventName === 'toggle') { node.expanded = !!v; }
    else if (eventName === 'select' && node.kind === 'list' && typeof v === 'string') { node.selected = v; }
    else if (eventName === 'select' && node.kind === 'multilist' && Array.isArray(v)) { node.selected = v; }
    else if (eventName === 'cell' && node.rows && v && node.rows[v.row]) { node.rows[v.row][v.col] = v.text; }
  }

  // Page -> program event line. Only the event each kind declares is allowed; the value is text (or a number for checkbox/progress).
  function eventLine(session, winId, nodeId, eventName, value) {
    var win = session.windows[winId];
    var node = win && win.nodes[nodeId];
    if (!node) { return null; }
    // a shortcut belongs to the window (node "root") and must be one the program registered
    if (eventName === 'shortcut') {
      if (nodeId !== 'root' || typeof value !== 'string' || Object.keys(win.shortcuts || {}).every(function (k) { return win.shortcuts[k] !== value; })) { return null; }
      return JSON.stringify({ v: VERSION, event: 'shortcut', id: winId, node: 'root', value: value });
    }
    var declared = KINDS[node.kind].events || [];
    if (declared.indexOf(eventName) < 0) { return null; }
    // tabs: the click names a page of this tabs node; the bridge keeps it so a rebuild of the window shows the same page
    if (node.kind === 'tabs' && eventName === 'select') {
      if (typeof value !== 'string' || node.children.indexOf(value) < 0) { return null; }
      node.selected = value;
    }
    if ((eventName === 'key' || eventName === 'frame' || eventName === 'mouse' || eventName === 'look' || eventName === 'wheel' || eventName === 'resize' || eventName === 'glerror' || eventName === 'caret' || eventName === 'ref') && value === undefined) { return null; } // these always carry a value
    var ev = { v: VERSION, event: eventName, id: winId, node: nodeId };
    if (value !== undefined) {
      if (node.kind === 'tree' && (eventName === 'select' || eventName === 'toggle')) {
        // the row id: select on any row; toggle only on a row that has children
        var trow = typeof value === 'string' ? treeRowOf(node, value) : null;
        if (!trow || (eventName === 'toggle' && trow.expanded === undefined)) { return null; }
        ev.value = trow.id;
      }
      else if (node.kind === 'doc' && eventName === 'ref') {
        // the ref of a ref block in this doc
        if (typeof value !== 'string' || !docHasRef(node, value)) { return null; }
        ev.value = value;
      }
      else if (eventName === 'change' || eventName === 'toggle') { ev.value = !!value; }
      else if (eventName === 'key') {
        // {key, down}: a key name such as "ArrowLeft" or " " (space); anything longer than 20 characters is cut
        var key = value && value.key;
        if (typeof key !== 'string' || !key.length) { return null; }
        ev.value = { key: key.slice(0, 20), down: !!value.down };
        if (typeof value.text === 'string' && value.text) { ev.value.text = value.text.slice(0, 20000); }   // ime 畫布：貼上或輸入法組好的文字
      } else if (eventName === 'frame') {
        // {t}: milliseconds from the page clock, a whole number
        var t = value && value.t;
        if (typeof t !== 'number' || !isFinite(t)) { return null; }
        ev.value = { t: Math.floor(t) };
      } else if (eventName === 'mouse') {
        // {kind, x, y, button}: the pointer position inside the canvas (rounded and kept inside it); button 0 left, 1 middle, 2 right
        var kind = value && value.kind;
        if (['down', 'up', 'move'].indexOf(kind) < 0) { return null; }
        var mx = Math.round(Number(value.x)), my = Math.round(Number(value.y));
        if (!isFinite(mx) || !isFinite(my)) { return null; }
        var button = Number.isInteger(value.button) && value.button >= 0 && value.button <= 4 ? value.button : 0;
        ev.value = { kind: kind, x: Math.min(node.width, Math.max(0, mx)), y: Math.min(node.height, Math.max(0, my)), button: button };
      } else if (eventName === 'look') {
        // {dx, dy, buttons}: pointer movement while locked and the buttons held (1 left, 2 right, 4 middle)
        var ldx = Math.round(Number(value && value.dx)), ldy = Math.round(Number(value && value.dy)), held = Number(value && value.buttons);
        if (!isFinite(ldx) || !isFinite(ldy)) { return null; }
        ev.value = { dx: Math.max(-10000, Math.min(10000, ldx)), dy: Math.max(-10000, Math.min(10000, ldy)), buttons: Number.isInteger(held) ? held & 7 : 0 };
      } else if (eventName === 'wheel') {
        // {x, y, dy}: the pointer inside the canvas and the wheel's scroll (browser units, clamped to -1000..1000; 0 is refused)
        var wx = Math.round(Number(value.x)), wy = Math.round(Number(value.y)), dy = Number(value.dy);
        if (!isFinite(wx) || !isFinite(wy) || !isFinite(dy) || dy === 0) { return null; }
        ev.value = { x: Math.min(node.width, Math.max(0, wx)), y: Math.min(node.height, Math.max(0, wy)), dy: Math.max(-1000, Math.min(1000, Math.round(dy))) };
      } else if (eventName === 'glerror') {
        // a shader compile or link error, or a WebGL problem, as short text (the program shows it to the author)
        if (typeof value !== 'string') { return null; }
        ev.value = value.slice(0, 400);
      } else if (eventName === 'caret') {
        // {start, end}: the editor's caret or selection as character offsets (start <= end)
        var cs = Math.round(Number(value && value.start)), ce = Math.round(Number(value && value.end));
        if (!isFinite(cs) || !isFinite(ce) || cs < 0 || ce < 0 || cs > 1e8 || ce > 1e8) { return null; }
        ev.value = { start: Math.min(cs, ce), end: Math.max(cs, ce) };
      } else if (eventName === 'resize') {
        // {width, height}: the canvas's new size in pixels (16 to 2000 each). The bridge keeps the new size, so the clamps above follow it.
        var rw = Math.round(Number(value.width)), rh = Math.round(Number(value.height));
        if (!isFinite(rw) || !isFinite(rh) || rw < 16 || rh < 16 || rw > 2000 || rh > 2000) { return null; }
        node.width = rw; node.height = rh;
        ev.value = { width: rw, height: rh };
      } else if (eventName === 'cell') {
        // {row, col, text}: a table cell the user changed; the position must be a real cell of the table
        var row = value && value.row, col = value && value.col;
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || !node.rows || row >= node.rows.length || col >= (node.columns || []).length) { return null; }
        ev.value = { row: row, col: col, text: String(value.text).slice(0, MAX_TEXT) };
      } else if (Array.isArray(value)) { ev.value = value.slice(0, MAX_ITEMS).map(function (s) { return String(s).slice(0, MAX_TEXT); }); }
      else { ev.value = String(value).slice(0, node.kind === 'editor' && eventName === 'input' ? MAX_EDITOR_TEXT : MAX_TEXT); }
      remember(node, eventName, ev.value);
    }
    return JSON.stringify(ev);
  }

  // Plain-data snapshot of one window (what the renderer and the tests read). No functions, no DOM.
  function snapshot(session, winId) {
    var win = session.windows[winId];
    if (!win) { return null; }
    function build(nid) {
      var n = win.nodes[nid], out = {};
      Object.keys(n).forEach(function (k) { if (k !== 'parent' && k !== 'children') { out[k] = n[k]; } });
      out.children = n.children.map(build);
      return out;
    }
    return { id: win.id, title: win.title, width: win.width, height: win.height || 0, resizable: win.resizable, maximizable: win.maximizable, theme: win.theme || {}, shortcuts: win.shortcuts || {}, root: build('root') };
  }

  // shell side: `gui wait <window-id> [VAR]` (the words after `gui`). Returns {ok, win, varName} or {ok:false, error}.
  // VAR is checked here; the caller also refuses the read-only builtins (SECONDS, RANDOM, ...), which live in the terminal engine.
  var VAR_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
  function parseWait(text) {
    var words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (words[0] !== 'wait') { return { ok: false, error: 'usage: gui wait <window-id> [VAR]' }; }
    if (words.length < 2 || words.length > 3) { return { ok: false, error: 'usage: gui wait <window-id> [VAR]' }; }
    if (!ID_RE.test(words[1])) { return { ok: false, error: 'window id must be 1-40 letters, digits, _ or -' }; }
    if (words.length === 3 && !VAR_RE.test(words[2])) { return { ok: false, error: 'VAR must be a shell variable name' }; }
    return { ok: true, win: words[1], varName: words[2] || null };
  }

  return {
    VERSION: VERSION, PREFIX: PREFIX, KINDS: KINDS, OPS: OPS, PALETTE_KEYS: PALETTE_KEYS, LIMITS: { MAX_LINE: MAX_LINE, MAX_WINDOWS: MAX_WINDOWS, MAX_NODES: MAX_NODES, MAX_TEXT: MAX_TEXT, MAX_ITEMS: MAX_ITEMS, MAX_DEPTH: MAX_DEPTH },
    createSession: createSession, parseLine: parseLine, parseWait: parseWait, apply: apply, eventLine: eventLine, snapshot: snapshot
  };
}));
