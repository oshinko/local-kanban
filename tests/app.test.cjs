"use strict";

// Run with: node --test tests/app.test.cjs (no packages or browser required).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const key = "simple-kanban:data";
const tick = () => new Promise(resolve => setImmediate(resolve));

function sharedStorage() {
  const values = new Map();
  let queue = Promise.resolve();
  return {
    record: null, failSave: false,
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

function tab(shared, supportsFiles = true) {
  const nodes = new Map(), timers = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      value: "", hidden: false, disabled: false, open: false, textContent: "",
      handlers: {}, addEventListener(type, action) { this.handlers[type] = action; },
      setAttribute() {}, removeAttribute() {}, focus() {}, select() {}, click() { return this.handlers.click?.(); },
      showModal() { this.open = true; }, close() { this.open = false; },
      querySelector() { return node(id + ":child"); }
    });
    return nodes.get(id);
  };
  const context = vm.createContext({
    Date, Math, JSON, Set, Error, Promise, Uint8Array, Number, Intl, Blob, TextEncoder, URLSearchParams,
    window: {
      location: { search: "" },
      localStorage: shared, isSecureContext: true, indexedDB: {}, crypto: webcrypto,
      showSaveFilePicker: supportsFiles ? async options => { context.savePickerCalls.push(options); if (context.cancelSave) throw Object.assign(new Error("cancel"), { name: "AbortError" }); return context.saveHandle; } : undefined,
      showOpenFilePicker: supportsFiles ? async options => { context.openPickerCalls.push(options); if (context.cancelOpen) throw Object.assign(new Error("cancel"), { name: "AbortError" }); return [context.openHandle]; } : undefined,
      handlers: {}, addEventListener(type, action) { this.handlers[type] = action; },
      setTimeout(action, delay) { const id = Math.random(); timers.set(id, { action, delay }); return id; }, clearTimeout(id) { timers.delete(id); }
    },
    navigator: { locks: shared.locks },
    document: { getElementById: node, querySelectorAll: () => [], querySelector: node, addEventListener() {}, documentElement: { dataset: {} } },
    storeRecord: async (write, value) => { if (context.failSettings) throw new Error("IndexedDB failed"); if (write) shared.record = value; return shared.record; },
    notices: [], savePickerCalls: [], openPickerCalls: [], saveHandle: null, openHandle: null
  });
  const end = source.lastIndexOf("  initializeTheme();");
  vm.runInContext(source.slice(0, end) + `
    render = function () {};
    toast = function (message) { notices.push(message); };
    askConfirm = async function () { return true; };
    var nativeFileSettingsStore = fileSettingsStore;
    fileSettingsStore = storeRecord;
    globalThis.api = {
      load: loadState, refresh: refreshBoard, importFile: importFromFile,
      moveToTrash, restoreCard, openCardEditor, commitCardEditor,
      saveFile, openFile, autoSaveFile, initializeFileAccess, hashState,
      nativeFileSettingsStore: function (write, value) { fileSettingsStore = nativeFileSettingsStore; return fileSettingsStore(write, value); },
      reorder: syncStateFromBoard, choose: resolveUnsaved,
      add: function (card) { return updateBoard(function () { state.cards.push(card); }); },
      state: function () { return JSON.parse(JSON.stringify(state)); },
      file: function () { return { running: autoSaveRunning, supported: fileAccessSupported, message: fileStatusMessage, dirty: fileDirty, token: documentToken }; },
      change: function (id, title) { return updateBoard(function () { findCard(id).title = title; findCard(id).updatedAt = now(); }); }
    };
  }());`, context);
  context.api.load();
  return { api: context.api, nodes, context, timers };
}

function card(id) {
  return { id, title: id, description: "", status: "todo", order: 0, createdAt: "2026-10-27T00:00:00Z", updatedAt: "2026-10-27T00:00:00Z", deletedAt: null };
}

function fileHandle(cards = [], name = "test.json") {
  return {
    name, content: JSON.stringify({ version: 1, cards }), writes: 0, requests: 0, fail: false, permission: "granted",
    async queryPermission() { return this.permission; },
    async requestPermission() { this.requests++; return this.permission; },
    async isSameEntry(other) { return this === other; },
    async getFile() { return { size: Buffer.byteLength(this.content), text: async () => this.content }; },
    async createWritable() {
      let pending;
      return {
        write: async value => { if (this.fail) throw new Error("write failed"); pending = value; },
        close: async () => { this.content = pending; this.writes++; }, abort: async () => {}
      };
    }
  };
}

async function openClean(a, handle, auto = false) {
  a.context.openHandle = handle;
  await a.api.openFile(auto);
  assert.equal(a.nodes.get("file-unsaved-dialog").open, false);
}

async function waitForDialog(a) {
  for (let attempt = 0; attempt < 100 && !a.nodes.get("file-unsaved-dialog").open; attempt++) await tick();
  assert.equal(a.nodes.get("file-unsaved-dialog").open, true);
}

test("syntax, HTML references, UTF-8 without BOM, no new remote dependencies", () => {
  new vm.Script(source);
  assert.ok(!html.includes('id="trash-all-button"'));
  assert.ok(!source.includes("trashAllButton"));
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  [...source.matchAll(/getElementById\("([^"]+)"\)/g)].forEach(m => assert.ok(ids.includes(m[1]), m[1]));
  assert.ok(!/\bfetch\s*\(|https?:\/\//.test(source));
  ["app.js", "index.html", "styles.css", "SPEC.md", "README.md", "DESIGN-file-saving.md", "tests/app.test.cjs"].forEach(file => {
    const bytes = fs.readFileSync(path.join(root, file));
    assert.notEqual(bytes.subarray(0, 3).toString("hex"), "efbbbf");
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  });
});

test("settings namespace migration preserves handles and never revives superseded settings", async () => {
  // These literal names belong only to compatibility fixtures.
  const previousName = "simple-kanban:backup", previousKey = "backup";
  const nextName = "simple-kanban:file-settings", nextKey = "current-file";
  const record = { handle: fileHandle(), token: "existing", enabled: true };
  for (const scenario of ["existing", "empty", "superseded", "failed"]) {
    const databases = new Map([[previousName, new Map([[previousKey, record]])]]);
    if (scenario === "empty") databases.clear();
    if (scenario === "superseded") databases.set(nextName, new Map([[nextKey, null]]));
    const a = tab(sharedStorage());
    a.context.window.indexedDB = { open(name) {
      const request = {};
      queueMicrotask(() => {
        let aborted = false;
        const settings = databases.get(name) || new Map();
        request.result = {
          createObjectStore() { databases.set(name, settings); }, close() {},
          transaction() {
            const transaction = { objectStore: () => ({
              get: key => ({ result: settings.get(key) }),
              put(value, key) {
                if (scenario === "failed") throw new Error("settings write failed");
                settings.set(key, value); return { result: key };
              }
            }) };
            queueMicrotask(() => transaction.oncomplete?.());
            return transaction;
          }
        };
        request.transaction = { abort() { aborted = true; } };
        if (!databases.has(name)) request.onupgradeneeded?.();
        if (aborted) request.onerror(); else request.onsuccess();
      });
      return request;
    } };
    if (scenario === "failed") {
      await assert.rejects(a.api.nativeFileSettingsStore(false), /settings write failed/);
      assert.equal(databases.get(previousName).get(previousKey), record);
      assert.equal(databases.get(nextName).has(nextKey), false);
    } else {
      const restored = await a.api.nativeFileSettingsStore(false);
      assert.equal(restored || null, scenario === "existing" ? record : null);
      assert.equal(databases.get(nextName).get(nextKey), scenario === "existing" ? record : null);
      if (scenario === "existing") assert.equal(restored.handle, record.handle);
      await a.api.nativeFileSettingsStore(true, null);
      assert.equal(await a.api.nativeFileSettingsStore(false), null);
    }
  }
});

test("stale tabs preserve independent additions and edits", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  assert.deepEqual(await Promise.all([a.api.add(card("a")), b.api.add(card("b"))]), [true, true]);
  await Promise.all([a.api.change("a", "edited a"), b.api.change("b", "edited b")]);
  assert.deepEqual(JSON.parse(shared.getItem(key)).cards.map(c => c.title), ["edited a", "edited b"]);
});

test("editor conflicts preserve input; trash and restore preserve data", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  await a.api.add(card("a")); await b.api.refresh();
  a.api.openCardEditor("a"); a.nodes.get("card-title-input").value = "draft";
  await b.api.change("a", "other");
  assert.equal(await a.api.commitCardEditor(), false);
  assert.equal(a.nodes.get("card-title-input").value, "draft");
  assert.equal(a.nodes.get("card-conflict").hidden, false);
  await b.api.moveToTrash("a"); await b.api.restoreCard("a");
  assert.equal(JSON.parse(shared.getItem(key)).cards[0].title, "other");
});

test("failed local save rolls back mutation; corrupt/missing data does not get overwritten", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.add(card("a")); shared.failSave = true;
  assert.equal(await a.api.add(card("b")), false);
  assert.equal(a.api.state().cards.length, 1);
  shared.failSave = false; shared.setItem(key, "broken");
  const reopened = tab(shared);
  assert.equal(await reopened.api.add(card("b")), false);
  assert.equal(shared.getItem(key), "broken");
});

test("import merges without retaining a handle or rewriting its file", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("file")]);
  await a.api.initializeFileAccess(); await a.api.add(card("local"));
  const original = handle.content;
  await a.api.importFile(await handle.getFile());
  assert.deepEqual(a.api.state().cards.map(c => c.id), ["local", "file"]);
  assert.equal(shared.record, null); assert.equal(handle.content, original);
  let pickerClicked = false; a.nodes.get("import-input").handlers.click = () => { pickerClicked = true; };
  a.nodes.get("import-button").handlers.click(); assert.equal(pickerClicked, true);
});

test("open replaces all data including trash; auto-save off still remembers the handle", async () => {
  const shared = sharedStorage(), a = tab(shared), first = fileHandle([card("old")]);
  await a.api.initializeFileAccess(); await openClean(a, first);
  const deleted = { ...card("trash"), deletedAt: "2026-10-28T00:00:00Z" };
  const second = fileHandle([card("new"), deleted], "second.json");
  await openClean(a, second, false);
  assert.deepEqual(a.api.state().cards.map(c => c.id), ["new", "trash"]);
  assert.equal(shared.record.handle, second); assert.equal(shared.record.enabled, false);
  assert.equal(second.writes, 0); assert.equal(second.requests, 0);
  assert.equal(a.api.file().dirty, false);
});

test("save without a handle picks once; subsequent save reuses it", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle();
  await a.api.initializeFileAccess(); await a.api.add(card("a")); a.context.saveHandle = handle;
  assert.equal(await a.api.saveFile(false), true);
  await a.api.change("a", "changed"); assert.equal(a.api.file().dirty, true);
  assert.equal(await a.api.saveFile(false), true);
  assert.equal(a.context.savePickerCalls.length, 1); assert.equal(handle.writes, 2);
  assert.equal(JSON.parse(handle.content).cards[0].title, "changed");
  assert.equal(a.api.file().dirty, false); assert.equal(shared.record.enabled, false);
  assert.ok(!handle.content.includes("documentToken"));
});

test("save as always picks and redirects subsequent saves", async () => {
  const shared = sharedStorage(), a = tab(shared), first = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, first, true);
  const second = fileHandle([], "second.json"); a.context.saveHandle = second;
  assert.equal(await a.api.saveFile(true), true);
  assert.equal(a.context.savePickerCalls.length, 1); assert.equal(shared.record.handle, second);
  assert.equal(shared.record.enabled, true);
  await a.api.change("a", "new"); await a.api.saveFile(false);
  assert.equal(second.writes, 2); assert.equal(first.writes, 0);
});

test("auto-save is debounced and writes latest committed data under lock", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, handle, true);
  assert.equal(handle.writes, 0);
  await a.api.change("a", "first"); await a.api.change("a", "last");
  assert.equal(a.timers.size, 1); assert.equal([...a.timers.values()][0].delay, 1000);
  const b = tab(shared); await b.api.initializeFileAccess(); await b.api.add(card("b"));
  await a.api.autoSaveFile();
  assert.equal(JSON.parse(handle.content).cards[0].title, "last");
  assert.equal(JSON.parse(handle.content).cards.length, 2);
  await a.api.autoSaveFile(); assert.equal(handle.writes, 1);
});

test("dirty open can cancel or discard without rewriting the old file", async () => {
  for (const choice of [null, "discard"]) {
    const shared = sharedStorage(), a = tab(shared), original = fileHandle([card("a")]);
    await a.api.initializeFileAccess(); await openClean(a, original);
    await a.api.change("a", "draft");
    const next = fileHandle([card("b")]); a.context.openHandle = next;
    const opening = a.api.openFile(false); await waitForDialog(a);
    a.api.choose(choice); await opening;
    assert.equal(a.api.state().cards[0].id, choice ? "b" : "a");
    assert.equal(shared.record.handle, choice ? next : original);
    assert.equal(original.writes, 0); assert.equal(next.writes, 0);
  }
});

test("save then open protects old contents; failed save keeps confirmation and current board", async () => {
  for (const fail of [false, true]) {
    const shared = sharedStorage(), a = tab(shared), original = fileHandle([card("a")]);
    await a.api.initializeFileAccess(); await openClean(a, original);
    await a.api.change("a", "draft"); original.fail = fail;
    a.context.openHandle = fileHandle([card("b")]);
    const opening = a.api.openFile(false); await waitForDialog(a);
    await a.nodes.get("file-unsaved-save").handlers.click();
    if (fail) {
      assert.equal(a.nodes.get("file-unsaved-dialog").open, true);
      assert.equal(a.api.state().cards[0].title, "draft"); a.api.choose(null);
    }
    await opening;
    assert.equal(a.api.state().cards[0].id, fail ? "a" : "b");
    if (!fail) assert.equal(JSON.parse(original.content).cards[0].title, "draft");
  }
});

test("save then reopen the same file reads the newly saved contents", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, handle); await a.api.change("a", "saved draft");
  a.context.openHandle = handle;
  const opening = a.api.openFile(false); await waitForDialog(a);
  await a.nodes.get("file-unsaved-save").handlers.click(); await opening;
  assert.equal(a.api.state().cards[0].title, "saved draft"); assert.equal(a.api.file().dirty, false);
});

test("new unsaved board can be saved before opening another file", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.initializeFileAccess(); await a.api.add(card("local"));
  a.context.saveHandle = fileHandle(); a.context.openHandle = fileHandle([card("file")]);
  const opening = a.api.openFile(false); await waitForDialog(a);
  await a.nodes.get("file-unsaved-save").handlers.click(); await opening;
  assert.equal(JSON.parse(a.context.saveHandle.content).cards[0].id, "local");
  assert.equal(a.api.state().cards[0].id, "file");
});

test("invalid, oversized, canceled and write-denied opens leave the working board intact", async () => {
  for (const failure of ["invalid", "large", "cancel", "permission"]) {
    const shared = sharedStorage(), a = tab(shared), original = fileHandle([card("a")]);
    await a.api.initializeFileAccess(); await openClean(a, original);
    const next = fileHandle([card("b")]); a.context.openHandle = next;
    if (failure === "invalid") next.content = "not JSON";
    if (failure === "large") next.getFile = async () => ({ size: 11 * 1024 * 1024 });
    if (failure === "cancel") a.context.cancelOpen = true;
    if (failure === "permission") next.permission = "denied";
    await a.api.openFile(failure === "permission");
    assert.equal(a.api.state().cards[0].id, "a"); assert.equal(shared.record.handle, original);
    assert.equal(next.writes, 0);
  }
});

test("failed/canceled save as retains the existing handle and unsaved contents", async () => {
  for (const cancel of [false, true]) {
    const shared = sharedStorage(), a = tab(shared), original = fileHandle([card("a")]);
    await a.api.initializeFileAccess(); await openClean(a, original); await a.api.change("a", "draft");
    const next = fileHandle([], "other.json"); next.fail = true; a.context.saveHandle = next; a.context.cancelSave = cancel;
    assert.equal(await a.api.saveFile(true), false);
    assert.equal(shared.record.handle, original); assert.equal(a.api.file().dirty, true);
    assert.equal(original.writes, 0);
  }
});

test("open rejects concurrent changes rather than silently discarding them", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  await a.api.initializeFileAccess(); await a.api.add(card("local"));
  a.context.openHandle = fileHandle([card("file")]);
  const opening = a.api.openFile(false); await waitForDialog(a);
  await b.api.add(card("new")); a.api.choose("discard"); await opening;
  assert.deepEqual(a.api.state().cards.map(c => c.id), ["local", "new"]);
  assert.equal(shared.record, null);
});

test("stale tab actions cannot change a newly opened document with the same card ID", async () => {
  const shared = sharedStorage(), a = tab(shared), b = tab(shared);
  await a.api.initializeFileAccess(); await openClean(a, fileHandle([card("a")])); await b.api.initializeFileAccess();
  b.api.openCardEditor("a"); b.nodes.get("card-title-input").value = "old document draft";
  const next = fileHandle([card("a")]); await openClean(a, next);
  assert.equal(await b.api.commitCardEditor(), false);
  assert.equal(JSON.parse(shared.getItem(key)).cards[0].title, "a");
  assert.equal(b.nodes.get("card-title-input").value, "old document draft");
});

test("reload restores handle, dirty status and auto-save preference", async () => {
  for (const auto of [false, true]) {
    const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("a")]);
    await a.api.initializeFileAccess(); await openClean(a, handle, auto); await a.api.change("a", "unsaved");
    const reopened = tab(shared); await reopened.api.initializeFileAccess();
    assert.equal(reopened.api.file().running, auto); assert.equal(reopened.api.file().dirty, true);
    assert.equal(shared.record.handle, handle);
    if (auto) { await reopened.api.autoSaveFile(); assert.equal(JSON.parse(handle.content).cards[0].title, "unsaved"); }
  }
});

test("permission loss, missing/corrupt cache and failed writes preserve the file and pause persistently", async () => {
  for (const failure of ["permission", "missing", "corrupt", "write"]) {
    const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("a")]);
    await a.api.initializeFileAccess(); await openClean(a, handle, true); await a.api.change("a", "pending");
    const original = handle.content;
    if (failure === "permission") handle.permission = "prompt";
    if (failure === "missing") shared.removeItem(key);
    if (failure === "corrupt") shared.setItem(key, "broken");
    if (failure === "write") handle.fail = true;
    await a.api.autoSaveFile();
    assert.equal(handle.content, original); assert.equal(shared.record.enabled, false);
    const reopened = tab(shared); await reopened.api.initializeFileAccess();
    assert.equal(reopened.api.file().running, false);
  }
});

test("ordinary import updates the board without switching its current save target", async () => {
  const shared = sharedStorage(), a = tab(shared), current = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, current, true);
  const imported = fileHandle([card("b")]); const original = imported.content;
  await a.api.importFile(await imported.getFile()); await a.api.autoSaveFile();
  assert.equal(shared.record.handle, current); assert.equal(imported.content, original);
  assert.equal(JSON.parse(current.content).cards.length, 2);
});

test("failed IndexedDB or local storage during open does not replace the current board", async () => {
  for (const failure of ["settings", "local"]) {
    const shared = sharedStorage(), a = tab(shared), original = fileHandle([card("a")]);
    await a.api.initializeFileAccess(); await openClean(a, original);
    a.context.openHandle = fileHandle([card("b")]);
    if (failure === "settings") a.context.failSettings = true;
    else shared.failSave = true;
    await a.api.openFile(false);
    assert.equal(a.api.state().cards[0].id, "a");
    assert.equal(JSON.parse(shared.getItem(key)).cards[0].id, "a");
    assert.equal(shared.record.handle, original);
  }
});

test("unsupported browsers hide file operations but retain import/export and editing", async () => {
  const shared = sharedStorage(), a = tab(shared, false);
  await a.api.initializeFileAccess();
  ["file-open-button", "file-save-button", "file-save-as-button"].forEach(id => assert.equal(a.nodes.get(id).hidden, true));
  assert.equal(a.nodes.get("import-button").disabled, false);
  assert.equal(await a.api.add(card("local")), true);
});

test("file settings remains in the header menu and status in the existing footer", () => {
  assert.ok(html.split('<details class="more-menu" hidden>')[1].split("</details>")[0].includes('id="file-settings-button"'));
  assert.ok(html.split('<footer class="app-footer">')[1].split("</footer>")[0].includes('id="file-status"'));
  assert.ok(!html.includes('class="file-status-bar"'));
});

test("auto-save toggle persists without losing the manual save handle", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, handle, false);
  const action = a.nodes.get("auto-save-action");
  assert.equal(action.textContent, "自動保存を有効にする");
  await action.handlers.click(); assert.equal(shared.record.enabled, true);
  assert.equal(action.textContent, "自動保存を無効にする");
  await action.handlers.click(); assert.equal(shared.record.enabled, false);
  const reopened = tab(shared); await reopened.api.initializeFileAccess();
  assert.equal(reopened.api.file().running, false); assert.equal(shared.record.handle, handle);
  await reopened.api.change("a", "manual"); await reopened.api.saveFile(false);
  assert.equal(JSON.parse(handle.content).cards[0].title, "manual");
});

test("previous file settings migrate their handle and establish a saved baseline", async () => {
  const shared = sharedStorage(), handle = fileHandle([card("a")]);
  shared.setItem(key, JSON.stringify({ version: 1, cards: [card("a")] }));
  shared.record = { handle, token: "legacy", enabled: true };
  const a = tab(shared); await a.api.initializeFileAccess();
  assert.equal(a.api.file().token, "legacy"); assert.equal(a.api.file().running, true);
  assert.equal(a.api.file().dirty, false); assert.equal(handle.writes, 0);
  assert.ok(shared.record.savedHash);
  assert.equal(JSON.parse(shared.getItem(key)).documentToken, "legacy");
});

test("reload permission checks never prompt and explain why auto-save is off", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, handle, true);
  const requests = handle.requests; handle.permission = "prompt";
  const reopened = tab(shared); await reopened.api.initializeFileAccess();
  assert.equal(handle.requests, requests); assert.equal(reopened.api.file().running, false);
  assert.ok(reopened.api.file().message.includes("権限"));
});

test("queued auto-save for an old file never writes the newly opened file", async () => {
  const shared = sharedStorage(), a = tab(shared), original = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, original, true);
  const b = tab(shared); await b.api.initializeFileAccess(); await b.api.change("a", "pending");
  a.context.openHandle = fileHandle([card("b")]);
  const opening = a.api.openFile(false); await waitForDialog(a); a.api.choose("discard"); await opening;
  await b.api.autoSaveFile();
  assert.equal(original.writes, 0); assert.equal(a.context.openHandle.writes, 0);
  assert.equal(a.api.state().cards[0].id, "b");
});

test("missing working cache does not overwrite a remembered file on manual save", async () => {
  const shared = sharedStorage(), a = tab(shared), handle = fileHandle([card("a")]);
  await a.api.initializeFileAccess(); await openClean(a, handle, false); shared.removeItem(key);
  const reopened = tab(shared); await reopened.api.initializeFileAccess();
  assert.equal(await reopened.api.saveFile(false), false); assert.equal(handle.writes, 0);
  await openClean(reopened, handle); assert.equal(reopened.api.state().cards[0].id, "a");
});

test("open rejects a selected file that changes during the unsaved confirmation", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.initializeFileAccess(); await a.api.add(card("local"));
  const handle = fileHandle([card("file")]); a.context.openHandle = handle;
  const opening = a.api.openFile(false); await waitForDialog(a);
  handle.content = JSON.stringify({ version: 1, cards: [card("new contents")] });
  a.api.choose("discard"); await opening;
  assert.equal(a.api.state().cards[0].id, "local"); assert.equal(shared.record, null);
});

test("save denial and save-picker cancellation do not dismiss the unsaved dialog", async () => {
  const shared = sharedStorage(), a = tab(shared);
  await a.api.initializeFileAccess(); await a.api.add(card("local"));
  a.context.openHandle = fileHandle([card("file")]); a.context.cancelSave = true;
  const opening = a.api.openFile(false); await waitForDialog(a);
  await a.nodes.get("file-unsaved-save").handlers.click();
  assert.equal(a.nodes.get("file-unsaved-dialog").open, true);
  assert.equal(a.api.state().cards[0].id, "local"); a.api.choose(null); await opening;
});

test("fileAccess=off disables file operations without changing stored settings or browser APIs", async () => {
  const shared = sharedStorage(), initial = tab(shared), handle = fileHandle([card("a")]);
  await initial.api.initializeFileAccess(); await openClean(initial, handle, true);
  const record = shared.record, a = tab(shared);
  a.context.window.location.search = "?other=value&fileAccess=off";
  await a.api.initializeFileAccess();
  assert.equal(a.api.file().supported, false);
  assert.equal(a.api.file().running, false);
  assert.equal(a.nodes.get(".more-menu").hidden, true);
  ["file-open-button", "file-save-button", "file-save-as-button", "file-settings-button"].forEach(id => assert.equal(a.nodes.get(id).hidden, true));
  assert.equal(typeof a.context.window.showOpenFilePicker, "function");
  assert.equal(typeof a.context.window.showSaveFilePicker, "function");
  assert.equal(await a.api.saveFile(false), false);
  await a.api.openFile(true);
  await a.api.autoSaveFile();
  await a.api.add(card("local"));
  await a.api.importFile(await fileHandle([card("imported")]).getFile());
  assert.deepEqual(JSON.parse(shared.getItem(key)).cards.map(c => c.id), ["a", "local", "imported"]);
  assert.equal(shared.record, record);
  assert.equal(handle.writes, 0);
  assert.equal(a.context.openPickerCalls.length + a.context.savePickerCalls.length, 0);
  assert.equal(a.timers.size, 0);
  const restored = tab(shared);
  await restored.api.initializeFileAccess();
  assert.equal(restored.api.file().supported, true);
  assert.equal(restored.api.file().running, true);
  assert.equal(restored.nodes.get(".more-menu").hidden, false);
  assert.equal(shared.record.handle, handle);
});

test("fileAccess values other than off keep normal feature detection", async () => {
  for (const search of ["", "?fileAccess=on", "?fileAccess=", "?other=off"]) {
    const a = tab(sharedStorage()); a.context.window.location.search = search;
    await a.api.initializeFileAccess();
    assert.equal(a.api.file().supported, true);
  }
});

test("open/save support is checked independently", async () => {
  const a = tab(sharedStorage()); a.context.window.showSaveFilePicker = undefined;
  await a.api.initializeFileAccess();
  assert.equal(a.nodes.get("file-open-button").hidden, true);
  assert.equal(a.nodes.get("file-save-button").hidden, true);
});
