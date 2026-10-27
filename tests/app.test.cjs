"use strict";

// Run with: node --test tests/app.test.cjs (no packages or browser required).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const key = "simple-kanban:data";

function sharedStorage() {
  const values = new Map();
  let queue = Promise.resolve();
  return {
    values,
    record: null,
    failSave: false,
    locks: { request(name, options, action) {
      const next = queue.then(action);
      queue = next.catch(() => {});
      return next;
    } },
    getItem(name) { return values.get(name) ?? null; },
    setItem(name, value) { if (this.failSave && name === key) throw new Error("disk full"); values.set(name, value); },
    removeItem(name) { values.delete(name); }
  };
}

function tab(shared, supportsLocks = true) {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      value: "", hidden: false, disabled: false, open: false, textContent: "",
      handlers: {}, addEventListener(type, action) { this.handlers[type] = action; },
      setAttribute() {}, removeAttribute() {}, focus() {}, select() {},
      showModal() { this.open = true; }, close() { this.open = false; },
      querySelector() { return node(id + ":child"); }
    });
    return nodes.get(id);
  };
  let storedRecord = shared;
  const context = vm.createContext({
    console, Date, Math, JSON, Set, Map, Error, Promise, Uint8Array, Number, Intl, Blob,
    window: {
      localStorage: shared, isSecureContext: true, indexedDB: {},
      showSaveFilePicker: async () => context.selectedHandle,
      showOpenFilePicker: async () => [context.selectedHandle],
      handlers: {}, addEventListener(type, action) { this.handlers[type] = action; }, setTimeout() { return 1; }, clearTimeout() {}
    },
    navigator: { locks: supportsLocks ? shared.locks : undefined },
    document: { getElementById: node, querySelectorAll: () => [], addEventListener() {}, documentElement: { dataset: {} } },
    storeRecord: async (write, value) => {
      if (context.failSettings) throw new Error("IndexedDB failed");
      if (write) storedRecord.record = value;
      return storedRecord.record;
    },
    notices: [], selectedHandle: null
  });
  const end = source.lastIndexOf("  initializeTheme();");
  vm.runInContext(source.slice(0, end) + `
    render = function () {};
    toast = function (message) { notices.push(message); };
    askConfirm = async function () { return true; };
    backupStore = storeRecord;
    globalThis.api = {
      load: loadState, refresh: refreshBoard, importFile: importFromFile,
      moveToTrash, restoreCard, openCardEditor, commitCardEditor,
      connectBackup, writeBackup, initializeBackup,
      reorder: syncStateFromBoard,
      choose: resolveBackupConnect,
      add: function (card) { return updateBoard(function () { state.cards.push(card); }); },
      state: function () { return JSON.parse(JSON.stringify(state)); },
      backup: function () { return { running: backupRunning, supported: backupSupported, message: backupMessage }; },
      activate: function (record) { backupSupported = true; backupRecord = record; backupRunning = true; },
      change: function (id, title) { return updateBoard(function () { findCard(id).title = title; findCard(id).updatedAt = now(); }); }
    };
  }());`, context);
  context.api.load();
  return { api: context.api, nodes, context };
}

function card(id) {
  return { id, title: id, description: "", status: "todo", order: 0, createdAt: "2026-10-27T00:00:00Z", updatedAt: "2026-10-27T00:00:00Z", deletedAt: null };
}

function fileHandle(content = "") {
  return {
    name: "test.json", content, writes: 0, fail: false, permission: "granted",
    async queryPermission() { return this.permission; },
    async requestPermission() { return this.permission; },
    async getFile() { return { size: this.content.length, text: async () => this.content }; },
    async createWritable() {
      let pending;
      return {
        write: async (value) => { if (this.fail) throw new Error("write failed"); pending = value; },
        close: async () => { this.content = pending; this.writes++; },
        abort: async () => {}
      };
    }
  };
}

test("static references, encoding, JavaScript syntax, no new remote dependencies", () => {
  new vm.Script(source);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  [...source.matchAll(/getElementById\("([^"]+)"\)/g)].forEach(m => assert.ok(ids.includes(m[1]), m[1]));
  assert.ok(!/\bfetch\s*\(|https?:\/\//.test(source));
  ["app.js", "index.html", "styles.css", "SPEC.md", "README.md", "DESIGN-auto-backup.md", "tests/app.test.cjs"].forEach(file => {
    const bytes = fs.readFileSync(path.join(root, file));
    assert.notEqual(bytes.subarray(0, 3).toString("hex"), "efbbbf");
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  });
});

test("two stale tabs preserve independent additions and edits", async () => {
  const shared = sharedStorage();
  const a = tab(shared), b = tab(shared);
  assert.deepEqual(await Promise.all([a.api.add(card("a")), b.api.add(card("b"))]), [true, true]);
  assert.equal(JSON.parse(shared.getItem(key)).cards.length, 2);
  await Promise.all([a.api.change("a", "edited a"), b.api.change("b", "edited b")]);
  assert.deepEqual(JSON.parse(shared.getItem(key)).cards.map(c => c.title), ["edited a", "edited b"]);
});

test("editor keeps draft and refuses concurrent edits or deletion", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  await a.api.add(card("a")); await b.api.refresh();
  a.api.openCardEditor("a");
  a.nodes.get("card-title-input").value = "local draft";
  await b.api.change("a", "other tab");
  assert.equal(await a.api.commitCardEditor(), false);
  assert.equal(a.nodes.get("card-title-input").value, "local draft");
  assert.equal(a.nodes.get("card-conflict").hidden, false);
  assert.equal(JSON.parse(shared.getItem(key)).cards[0].title, "other tab");
  await b.api.moveToTrash("a");
  assert.equal(await a.api.commitCardEditor(), false);
});

test("normal edit and trash restore persist under lock", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("a"));
  a.api.openCardEditor("a"); a.nodes.get("card-title-input").value = "edited";
  assert.equal(await a.api.commitCardEditor("doing"), true);
  await a.api.moveToTrash("a"); await a.api.restoreCard("a");
  const saved = JSON.parse(shared.getItem(key)).cards[0];
  assert.equal(saved.title, "edited"); assert.equal(saved.status, "doing"); assert.equal(saved.deletedAt, null);
});

test("missing/corrupt storage prevents writes; import explicitly recovers it", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("a"));
  shared.removeItem(key);
  assert.equal(await a.api.add(card("b")), false);
  assert.equal(shared.getItem(key), null);
  shared.setItem(key, "broken");
  assert.equal(await a.api.add(card("b")), false);
  assert.equal(shared.getItem(key), "broken");
  await a.api.importFile({ size: 50, text: async () => JSON.stringify({ version: 1, cards: [card("recovered")] }) });
  assert.ok(JSON.parse(shared.getItem(key)).cards.some(c => c.id === "recovered"));
});

test("failed local save rolls back the operation", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("a")); shared.failSave = true;
  assert.equal(await a.api.add(card("b")), false);
  assert.equal(a.api.state().cards.length, 1);
  assert.equal(JSON.parse(shared.getItem(key)).cards.length, 1);
});

test("backup reads latest committed data, not its stale tab snapshot", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  await a.api.add(card("a"));
  const handle = fileHandle(); shared.record = { handle, token: "owner", enabled: true };
  a.api.activate(shared.record);
  await b.api.add(card("b")); await a.api.writeBackup();
  assert.equal(JSON.parse(handle.content).cards.length, 2);
  assert.ok(a.api.backup().message.includes("保存済み"));
});

test("stale backup owner does not overwrite the new destination", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle("keep me");
  await a.api.add(card("a"));
  a.api.activate({ handle, token: "old", enabled: true });
  shared.record = { handle, token: "new", enabled: true };
  await a.api.writeBackup();
  assert.equal(handle.content, "keep me"); assert.equal(a.api.backup().running, false);
});

test("backup failure, lost permission and cleared storage keep the previous file", async () => {
  for (const failure of ["write", "permission", "storage"]) {
    const shared = sharedStorage(), a = tab(shared), handle = fileHandle("previous backup");
    await a.api.add(card("a"));
    shared.record = { handle, token: "owner", enabled: true }; a.api.activate(shared.record);
    if (failure === "write") handle.fail = true;
    if (failure === "permission") handle.permission = "prompt";
    if (failure === "storage") shared.removeItem(key);
    await a.api.writeBackup();
    assert.equal(handle.content, "previous backup"); assert.equal(a.api.backup().running, false);
    assert.ok(a.api.backup().message.includes("失敗"));
  }
});

test("restart with missing board pauses persistently without overwriting the backup", async () => {
  const shared = sharedStorage(), handle = fileHandle("existing");
  shared.record = { handle, token: "owner", enabled: true };
  const a = tab(shared); await a.api.initializeBackup();
  assert.equal(a.api.backup().running, false);
  assert.ok(a.nodes.get("backup-status").textContent.includes("test.json"));
  assert.equal(handle.writes, 0);
  assert.equal(shared.record.enabled, false);
  await a.api.add(card("new board"));
  const reopened = tab(shared); await reopened.api.initializeBackup();
  assert.equal(reopened.api.backup().running, false);
  assert.equal(handle.content, "existing");
});

test("unsupported Web Locks disables backup but retains ordinary editing", async () => {
  const shared = sharedStorage(), a = tab(shared, false);
  await a.api.initializeBackup(); assert.equal(a.api.backup().supported, false);
  assert.equal(await a.api.add(card("a")), true);
});

test("new backup stores destination then writes compatible JSON", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.add(card("a")); await a.api.initializeBackup();
  a.context.selectedHandle = handle;
  await a.api.connectBackup("new");
  assert.equal(shared.record.handle, handle);
  assert.equal(a.api.backup().running, true);
  assert.equal(JSON.parse(handle.content).version, 1);
});

test("existing destination can cancel, merge, or explicitly overwrite", async () => {
  for (const choice of [null, "import", "overwrite"]) {
    const shared = sharedStorage(), a = tab(shared);
    await a.api.add(card("local"));
    const original = JSON.stringify({ version: 1, cards: [card("file")] });
    const handle = fileHandle(original);
    shared.record = { handle, token: "remembered", enabled: false };
    await a.api.initializeBackup();
    const connecting = a.api.connectBackup("resume");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(a.nodes.get("backup-connect-dialog").open, true);
    a.api.choose(choice); await connecting;
    if (choice === null) { assert.equal(handle.content, original); assert.equal(shared.record.token, "remembered"); }
    else assert.deepEqual(JSON.parse(handle.content).cards.map(c => c.id), choice === "import" ? ["local", "file"] : ["local"]);
  }
});

test("a file changed during confirmation is not overwritten", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("local")); await a.api.initializeBackup();
  const handle = fileHandle(JSON.stringify({ version: 1, cards: [] }));
  shared.record = { handle, token: "remembered", enabled: false };
  await a.api.initializeBackup();
  const connecting = a.api.connectBackup("resume");
  await new Promise(resolve => setImmediate(resolve));
  handle.content = "changed while confirming";
  await a.api.choose("overwrite"); await connecting;
  assert.equal(handle.content, "changed while confirming");
  assert.equal(handle.writes, 0);
  assert.equal(a.api.backup().running, false);
});

test("denied connection permission keeps the dialog open without writing", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.initializeBackup();
  const handle = fileHandle(JSON.stringify({ version: 1, cards: [] }));
  handle.permission = "denied"; a.context.selectedHandle = handle;
  const connecting = a.api.connectBackup("import");
  await new Promise(resolve => setImmediate(resolve));
  await a.api.choose("import");
  assert.equal(a.nodes.get("backup-connect-dialog").open, true);
  assert.equal(handle.writes, 0);
  await a.api.choose(null); await connecting;
});

test("failed IndexedDB settings persistence never overwrites the chosen file", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.add(card("local")); await a.api.initializeBackup();
  a.context.selectedHandle = handle;
  a.context.failSettings = true;
  await a.api.connectBackup("new");
  assert.equal(handle.writes, 0); assert.equal(a.api.backup().running, false);
  assert.ok(a.api.backup().message.includes("開始できません"));
});

test("unusable Web Locks falls back to manual operation, never file backup", async () => {
  const shared = sharedStorage();
  shared.locks.request = async () => { throw new Error("SecurityError"); };
  const a = tab(shared); await a.api.initializeBackup();
  assert.equal(a.api.backup().supported, false);
  assert.equal(await a.api.add(card("local")), true);
});

test("stop changes the shared token and invalidates another tab's pending backup", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared), handle = fileHandle("keep");
  await a.api.add(card("a"));
  shared.record = { handle, token: "owner", enabled: true };
  a.api.activate(shared.record); b.api.activate(shared.record);
  await a.nodes.get("backup-action").handlers.click();
  assert.equal(shared.record.enabled, false);
  await b.api.writeBackup();
  assert.equal(handle.content, "keep"); assert.equal(b.api.backup().running, false);
});

test("storage notification refreshes another tab without changing the editor draft", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  await a.api.add(card("a")); await b.api.refresh();
  b.api.openCardEditor("a"); b.nodes.get("card-title-input").value = "draft";
  await a.api.change("a", "latest");
  await b.context.window.handlers.storage({ key });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(b.api.state().cards[0].title, "latest");
  assert.equal(b.nodes.get("card-title-input").value, "draft");
  assert.equal(b.nodes.get("card-conflict").hidden, false);
});

test("dragging applies only the moved card to latest data", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  await a.api.add(card("a")); await b.api.add(card("b"));
  a.context.document.querySelectorAll = selector => selector === ".card-list .card"
    ? [{ dataset: { id: "a" }, parentElement: { dataset: { list: "done" } }, nextElementSibling: null }]
    : [];
  await a.api.reorder("a");
  const saved = JSON.parse(shared.getItem(key)).cards;
  assert.equal(saved.find(c => c.id === "a").status, "done");
  assert.equal(saved.find(c => c.id === "b").status, "todo");
});

test("import merge preserves existing IDs and supports older optional fields", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("local"));
  const oldCard = card("old"); delete oldCard.description; delete oldCard.deletedAt;
  const incoming = { version: 1, cards: [{ ...card("local"), title: "must not replace" }, oldCard] };
  await a.api.importFile({ size: 100, text: async () => JSON.stringify(incoming) });
  const saved = JSON.parse(shared.getItem(key)).cards;
  assert.equal(saved.find(c => c.id === "local").title, "local");
  assert.equal(saved.find(c => c.id === "old").description, "");
  assert.equal(saved.find(c => c.id === "old").deletedAt, null);
});

test("import-only merges without file writes, write permission, or destination changes", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("local")); await a.api.initializeBackup();
  const original = JSON.stringify({ version: 1, cards: [card("file")] });
  const handle = fileHandle(original);
  handle.requestPermission = async () => { throw new Error("must not request write permission"); };
  a.context.selectedHandle = handle;
  const importing = a.api.connectBackup("import");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.nodes.get("backup-connect-import-only").hidden, false);
  assert.equal(a.nodes.get("backup-connect-overwrite").hidden, true);
  assert.ok(a.nodes.get("backup-connect-explanation").textContent.includes("ボード全体"));
  await a.api.choose("import-only"); await importing;
  assert.deepEqual(JSON.parse(shared.getItem(key)).cards.map(c => c.id), ["local", "file"]);
  assert.equal(handle.content, original); assert.equal(handle.writes, 0);
  assert.equal(shared.record, null); assert.equal(a.api.backup().running, false);
  assert.ok(a.nodes.get("backup-status").textContent.includes("未接続"));
});

test("import can connect the selected handle and back up the entire merged board", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("local")); await a.api.initializeBackup();
  const handle = fileHandle(JSON.stringify({ version: 1, cards: [card("file")] }));
  a.context.selectedHandle = handle;
  const importing = a.api.connectBackup("import");
  await new Promise(resolve => setImmediate(resolve));
  await a.api.choose("import"); await importing;
  assert.equal(shared.record.handle, handle); assert.equal(a.api.backup().running, true);
  assert.deepEqual(JSON.parse(handle.content).cards.map(c => c.id), ["local", "file"]);
  assert.ok(a.nodes.get("backup-status").textContent.includes("接続中"));
});

test("import with only duplicate IDs still offers connection and retains local values", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("local")); await a.api.initializeBackup();
  const handle = fileHandle(JSON.stringify({ version: 1, cards: [{ ...card("local"), title: "older file" }] }));
  a.context.selectedHandle = handle;
  const importing = a.api.connectBackup("import");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.nodes.get("backup-connect-dialog").open, true);
  await a.api.choose("import"); await importing;
  assert.equal(JSON.parse(handle.content).cards[0].title, "local");
  assert.equal(a.api.backup().running, true);
});

test("import-only and cancel preserve an already active backup destination", async () => {
  for (const choice of [null, "import-only"]) {
    const shared = sharedStorage(), a = tab(shared);
    await a.api.add(card("local")); await a.api.initializeBackup();
    const existing = fileHandle(); existing.name = "existing.json";
    shared.record = { handle: existing, token: "existing", enabled: true }; a.api.activate(shared.record);
    const handle = fileHandle(JSON.stringify({ version: 1, cards: [card("file")] }));
    const original = handle.content; a.context.selectedHandle = handle;
    const importing = a.api.connectBackup("import");
    await new Promise(resolve => setImmediate(resolve));
    await a.api.choose(choice); await importing;
    assert.equal(shared.record.handle, existing); assert.equal(a.api.backup().running, true);
    assert.equal(handle.content, original);
    assert.equal(JSON.parse(shared.getItem(key)).cards.length, choice ? 2 : 1);
    await a.api.writeBackup();
    assert.equal(JSON.parse(existing.content).cards.length, choice ? 2 : 1);
  }
});

test("invalid import and picker cancellation do not stop an existing backup", async () => {
  for (const cancel of [false, true]) {
    const shared = sharedStorage(), a = tab(shared);
    await a.api.add(card("local")); await a.api.initializeBackup();
    shared.record = { handle: fileHandle(), token: "existing", enabled: true }; a.api.activate(shared.record);
    a.context.selectedHandle = fileHandle("invalid JSON");
    if (cancel) a.context.window.showOpenFilePicker = async () => { const error = new Error("cancel"); error.name = "AbortError"; throw error; };
    await a.api.connectBackup("import");
    assert.equal(a.api.backup().running, true); assert.equal(shared.record.token, "existing");
    assert.equal(JSON.parse(shared.getItem(key)).cards.length, 1);
  }
});

test("import toolbar uses the native picker when backup integration is available", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.initializeBackup();
  a.context.selectedHandle = fileHandle(JSON.stringify({ version: 1, cards: [] }));
  a.nodes.get("import-button").handlers.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.nodes.get("backup-connect-dialog").open, true);
  await a.api.choose(null);
  await new Promise(resolve => setImmediate(resolve));
});

test("import-only does not depend on backup settings storage", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.initializeBackup();
  a.context.failSettings = true;
  a.context.selectedHandle = fileHandle(JSON.stringify({ version: 1, cards: [card("file")] }));
  const importing = a.api.connectBackup("import");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.nodes.get("backup-connect-dialog").open, true);
  await a.api.choose("import-only"); await importing;
  assert.equal(JSON.parse(shared.getItem(key)).cards[0].id, "file");
});

test("settings has one action that creates, stops, and starts the remembered file", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.add(card("local")); await a.api.initializeBackup();
  const action = a.nodes.get("backup-action");
  assert.equal(action.textContent, "バックアップファイルを作成");
  assert.equal(action.disabled, false);
  a.context.selectedHandle = handle;
  await action.handlers.click();
  assert.equal(action.textContent, "自動バックアップを停止");
  assert.equal(handle.writes, 1);
  await action.handlers.click();
  assert.equal(action.textContent, "自動バックアップを開始");
  assert.equal(shared.record.enabled, false);
  a.context.window.showSaveFilePicker = async () => { throw new Error("must reuse remembered file"); };
  const starting = action.handlers.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(action.disabled, true);
  assert.equal(a.nodes.get("backup-connect-dialog").open, true);
  await a.api.choose("overwrite"); await starting;
  assert.equal(action.textContent, "自動バックアップを停止");
  assert.equal(action.disabled, false);
  assert.equal(handle.writes, 2);
  assert.equal(shared.record.handle, handle);
  const settingsMarkup = html.split('id="backup-dialog"')[1].split("</dialog>")[0];
  assert.equal([...settingsMarkup.matchAll(/<button\b/g)].length, 2); // Close and the single backup action.
});

test("settings offers start after a failed write and disables action when unsupported", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.add(card("local")); await a.api.initializeBackup();
  a.context.selectedHandle = handle;
  await a.nodes.get("backup-action").handlers.click();
  handle.fail = true; await a.api.writeBackup();
  assert.equal(a.nodes.get("backup-action").textContent, "自動バックアップを開始");
  assert.equal(a.nodes.get("backup-action").disabled, false);
  const unsupported = tab(sharedStorage(), false);
  await unsupported.api.initializeBackup();
  assert.equal(unsupported.nodes.get("backup-action").disabled, true);
});

test("backup settings opens from the header menu and closes the menu", () => {
  const a = tab(sharedStorage());
  let menuClosed = false;
  a.context.document.querySelector = selector => {
    assert.equal(selector, ".more-menu");
    return { removeAttribute(name) { assert.equal(name, "open"); menuClosed = true; } };
  };
  a.nodes.get("backup-settings-button").handlers.click();
  assert.equal(menuClosed, true);
  assert.equal(a.nodes.get("backup-dialog").open, true);
  const menuMarkup = html.split('<details class="more-menu">')[1].split("</details>")[0];
  assert.ok(menuMarkup.includes('id="backup-settings-button"'));
  const statusMarkup = html.split('<footer class="app-footer">')[1].split("</footer>")[0];
  assert.ok(statusMarkup.includes('id="backup-status"'));
  assert.ok(!statusMarkup.includes("<button"));
  assert.ok(!html.includes('class="backup-bar"'));
});

test("reload resumes an enabled backup without a picker or permission prompt", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.add(card("local")); await a.api.initializeBackup();
  a.context.selectedHandle = handle;
  await a.nodes.get("backup-action").handlers.click();
  const writes = handle.writes;
  handle.requestPermission = async () => { throw new Error("must not prompt at startup"); };
  const reopened = tab(shared);
  reopened.context.window.showSaveFilePicker = reopened.context.window.showOpenFilePicker = async () => { throw new Error("must not pick at startup"); };
  await reopened.api.initializeBackup();
  assert.equal(reopened.api.backup().running, true);
  assert.equal(reopened.nodes.get("backup-action").textContent, "自動バックアップを停止");
  assert.equal(handle.writes, writes); // Actual backup is scheduled after the normal delay.
  await reopened.api.writeBackup();
  assert.equal(handle.writes, writes + 1);
  assert.equal(JSON.parse(handle.content).cards[0].id, "local");
});

test("explicit stop remains stopped after reload", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.add(card("local")); await a.api.initializeBackup();
  a.context.selectedHandle = handle;
  await a.nodes.get("backup-action").handlers.click();
  await a.nodes.get("backup-action").handlers.click();
  const reopened = tab(shared); await reopened.api.initializeBackup();
  assert.equal(reopened.api.backup().running, false);
  assert.equal(reopened.nodes.get("backup-action").textContent, "自動バックアップを開始");
  assert.equal(shared.record.enabled, false);
  assert.equal(handle.writes, 1);
});

test("startup with insufficient permission offers start without prompting or writing", async () => {
  for (const permission of ["prompt", "denied"]) {
    const shared = sharedStorage(), a = tab(shared), handle = fileHandle("previous backup");
    await a.api.add(card("local"));
    handle.permission = permission;
    handle.requestPermission = async () => { throw new Error("must not request permission at startup"); };
    shared.record = { handle, token: "existing", enabled: true };
    const reopened = tab(shared); await reopened.api.initializeBackup();
    assert.equal(reopened.api.backup().running, false);
    assert.equal(reopened.nodes.get("backup-action").textContent, "自動バックアップを開始");
    assert.ok(reopened.api.backup().message.includes("権限"));
    assert.equal(handle.content, "previous backup");
    assert.equal(handle.writes, 0);
  }
});

test("corrupt board at startup persistently pauses the backup", async () => {
  const shared = sharedStorage(), handle = fileHandle("previous backup");
  shared.setItem(key, "corrupt JSON");
  shared.record = { handle, token: "existing", enabled: true };
  const reopened = tab(shared); await reopened.api.initializeBackup();
  assert.equal(reopened.api.backup().running, false);
  assert.equal(shared.record.enabled, false);
  assert.equal(shared.getItem(key), "corrupt JSON");
  assert.equal(handle.content, "previous backup");
});

test("multiple reloaded tabs serialize backups of the latest board", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.add(card("local"));
  shared.record = { handle, token: "existing", enabled: true };
  const b = tab(shared), c = tab(shared);
  await Promise.all([b.api.initializeBackup(), c.api.initializeBackup()]);
  assert.equal(b.api.backup().running, true);
  assert.equal(c.api.backup().running, true);
  await b.api.add(card("new"));
  await Promise.all([b.api.writeBackup(), c.api.writeBackup()]);
  assert.equal(handle.writes, 2);
  assert.deepEqual(JSON.parse(handle.content).cards.map(item => item.id), ["local", "new"]);
});

test("failed backup stays stopped across reload", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle("previous backup");
  await a.api.add(card("local"));
  shared.record = { handle, token: "existing", enabled: true }; a.api.activate(shared.record);
  handle.fail = true; await a.api.writeBackup(); handle.fail = false;
  const reopened = tab(shared); await reopened.api.initializeBackup();
  assert.equal(shared.record.enabled, false);
  assert.equal(reopened.api.backup().running, false);
  assert.equal(handle.content, "previous backup");
});
