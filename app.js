(function () {
  "use strict";

  var STORAGE_KEY = "simple-kanban:data";
  var THEME_KEY = "simple-kanban:theme";
  var BOARD_LOCK = "simple-kanban:board";
  var FILE_SETTINGS_SIGNAL = "simple-kanban:file-settings-signal";
  var DATA_VERSION = 1;
  var STATUSES = ["todo", "doing", "done"];
  var STATUS_LABELS = { todo: "ToDo", doing: "Doing", done: "Done" };

  var state = { version: DATA_VERSION, cards: [] };
  var documentToken = "";
  var fileDirty = false;
  var draggedDocumentToken = "";
  var storageAvailable = false;
  var activeCardId = null;
  var originalDraft = null;
  var draggedId = null;
  var dragDropped = false;
  var confirmResolver = null;
  var activeAddFinisher = null;
  var touchDrag = null;
  var suppressClickId = null;
  var hasStoredState = false;
  var storageDamaged = false;
  var editorSaving = false;
  var fileAccessSupported = false;
  var currentFile = null;
  var autoSaveRunning = false;
  var autoSaveTimer = null;
  var fileOperationBusy = false;
  var unsavedResolver = null;
  var openDecision = null;
  var fileStatusMessage = "確認中";
  var locksUsable = Boolean(navigator.locks && typeof navigator.locks.request === "function");

  var elements = {
    moreMenu: document.querySelector(".more-menu"),
    storageWarning: document.getElementById("storage-warning"),
    trashButton: document.getElementById("trash-button"),
    trashCount: document.getElementById("trash-count"),
    exportButton: document.getElementById("export-button"),
    importButton: document.getElementById("import-button"),
    importInput: document.getElementById("import-input"),
    fileOpenButton: document.getElementById("file-open-button"),
    fileSaveButton: document.getElementById("file-save-button"),
    fileSaveAsButton: document.getElementById("file-save-as-button"),
    fileOpenDialog: document.getElementById("file-open-dialog"),
    fileOpenAuto: document.getElementById("file-open-auto"),
    fileUnsavedDialog: document.getElementById("file-unsaved-dialog"),
    fileUnsavedSave: document.getElementById("file-unsaved-save"),
    themeButton: document.getElementById("theme-button"),
    themeIcon: document.getElementById("theme-icon"),
    cardTemplate: document.getElementById("card-template"),
    cardDialog: document.getElementById("card-dialog"),
    cardForm: document.getElementById("card-form"),
    cardCloseButton: document.getElementById("card-close-button"),
    cardTitleInput: document.getElementById("card-title-input"),
    cardDescriptionInput: document.getElementById("card-description-input"),
    cardInfo: document.getElementById("card-info"),
    cardIdInput: document.getElementById("card-id-input"),
    titleError: document.getElementById("title-error"),
    cardConflict: document.getElementById("card-conflict"),
    cardConflictLatest: document.getElementById("card-conflict-latest"),
    cardConflictReload: document.getElementById("card-conflict-reload"),
    fileStatus: document.getElementById("file-status"),
    fileSettingsDetail: document.getElementById("file-settings-detail"),
    fileSettingsDialog: document.getElementById("file-settings-dialog"),
    fileSettingsButton: document.getElementById("file-settings-button"),
    autoSaveAction: document.getElementById("auto-save-action"),
    trashDialog: document.getElementById("trash-dialog"),
    trashList: document.getElementById("trash-list"),
    emptyTrashButton: document.getElementById("empty-trash-button"),
    confirmDialog: document.getElementById("confirm-dialog"),
    confirmTitle: document.getElementById("confirm-title"),
    confirmMessage: document.getElementById("confirm-message"),
    confirmOk: document.getElementById("confirm-ok"),
    confirmCancel: document.getElementById("confirm-cancel"),
    toastRegion: document.getElementById("toast-region")
  };

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      var bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      return Array.prototype.map.call(bytes, function (byte, index) {
        var value = byte.toString(16).padStart(2, "0");
        return [4, 6, 8, 10].indexOf(index) !== -1 ? "-" + value : value;
      }).join("");
    }
    return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  }

  function now() {
    return new Date().toISOString();
  }

  function isValidDate(value) {
    return typeof value === "string" && value.length > 0 && !Number.isNaN(Date.parse(value));
  }

  function testStorage() {
    try {
      var key = STORAGE_KEY + ":test";
      window.localStorage.setItem(key, "1");
      window.localStorage.removeItem(key);
      return true;
    } catch (error) {
      return false;
    }
  }

  function showStorageWarning(message) {
    elements.storageWarning.hidden = false;
    if (message) {
      elements.storageWarning.querySelector("span").textContent = message;
    }
  }

  function normalizeOrders(cards) {
    STATUSES.forEach(function (status) {
      cards
        .filter(function (card) { return card.deletedAt === null && card.status === status; })
        .sort(function (a, b) { return a.order - b.order; })
        .forEach(function (card, index) { card.order = index; });
    });
    return cards;
  }

  function validateData(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("データ全体の形式が正しくありません。");
    }
    if (!Number.isInteger(input.version)) {
      throw new Error("データのバージョンがありません。");
    }
    if (input.version > DATA_VERSION) {
      throw new Error("このアプリより新しい形式のJSONファイルです。");
    }
    if (input.version < 1) {
      throw new Error("対応していない古い形式のJSONファイルです。");
    }
    if (!Array.isArray(input.cards)) {
      throw new Error("カードの一覧が正しくありません。");
    }

    var ids = new Set();
    var cards = input.cards.map(function (source, index) {
      var position = index + 1;
      if (!source || typeof source !== "object" || Array.isArray(source)) {
        throw new Error(position + "件目のカード形式が正しくありません。");
      }
      if (typeof source.id !== "string" || source.id.trim() === "") {
        throw new Error(position + "件目のカードIDが正しくありません。");
      }
      if (ids.has(source.id)) {
        throw new Error("同じカードIDが複数あります。");
      }
      ids.add(source.id);
      if (typeof source.title !== "string" || source.title.trim() === "") {
        throw new Error(position + "件目のタイトルが空です。");
      }
      if (source.description !== undefined && typeof source.description !== "string") {
        throw new Error(position + "件目の説明が正しくありません。");
      }
      if (STATUSES.indexOf(source.status) === -1) {
        throw new Error(position + "件目の列が正しくありません。");
      }
      if (!Number.isInteger(source.order) || source.order < 0) {
        throw new Error(position + "件目の並び順が正しくありません。");
      }
      if (!isValidDate(source.createdAt) || !isValidDate(source.updatedAt)) {
        throw new Error(position + "件目の日時が正しくありません。");
      }
      if (source.deletedAt !== undefined && source.deletedAt !== null && !isValidDate(source.deletedAt)) {
        throw new Error(position + "件目の削除日時が正しくありません。");
      }
      return {
        id: source.id,
        title: source.title.trim(),
        description: source.description || "",
        status: source.status,
        order: source.order,
        createdAt: source.createdAt,
        updatedAt: source.updatedAt,
        deletedAt: source.deletedAt || null
      };
    });

    return { version: DATA_VERSION, cards: normalizeOrders(cards) };
  }

  function loadState() {
    storageAvailable = testStorage();
    if (!storageAvailable) {
      showStorageWarning("この画面を閉じる前にエクスポートしてください。");
      return;
    }
    try {
      var saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        var input = JSON.parse(saved);
        state = validateData(input);
        documentToken = typeof input.documentToken === "string" ? input.documentToken : "";
        hasStoredState = true;
      }
    } catch (error) {
      showStorageWarning("保存データを読み込めませんでした。インポートから保管済みのJSONファイルを読み込んでください。");
      storageAvailable = false;
      storageDamaged = true;
    }
  }

  function saveState() {
    normalizeOrders(state.cards);
    if (!storageAvailable) {
      return false;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.assign({}, state, { documentToken: documentToken })));
      hasStoredState = true;
      return true;
    } catch (error) {
      storageAvailable = false;
      showStorageWarning("保存に失敗しました。この画面を閉じる前にエクスポートしてください。");
      return false;
    }
  }

  async function withBoardLock(action, requireLock) {
    if (!locksUsable) {
      if (requireLock) throw new Error("排他制御を利用できません。");
      return action();
    }
    var entered = false;
    try {
      return await navigator.locks.request(BOARD_LOCK, { mode: "exclusive" }, function () {
        entered = true;
        return action();
      });
    } catch (error) {
      if (entered) throw error;
      locksUsable = false;
      stopLocalAutoSave("排他制御を利用できません。手動エクスポートを利用してください");
      fileAccessSupported = false;
      if (requireLock) throw error;
      return action();
    }
  }

  function readLatestState(allowRecovery) {
    if (storageDamaged && !allowRecovery) throw new Error("保存データが不正です。インポートで復旧してください。");
    if (!storageAvailable) {
      if (!allowRecovery) return;
      storageAvailable = testStorage();
    }
    if (!storageAvailable) return;
    var saved = window.localStorage.getItem(STORAGE_KEY);
    if (!saved && hasStoredState && !allowRecovery) {
      throw new Error("保存データが消失しました。自動保存を停止します。インポートで復旧してください。");
    }
    if (saved) {
      try {
        var input = JSON.parse(saved);
        state = validateData(input);
        documentToken = typeof input.documentToken === "string" ? input.documentToken : "";
        hasStoredState = true;
      } catch (error) {
        storageDamaged = true;
        if (!allowRecovery) throw new Error("保存データが不正です。インポートで復旧してください。");
      }
    }
  }

  async function updateBoard(change, allowRecovery, expectedDocumentToken) {
    if (expectedDocumentToken === undefined) expectedDocumentToken = documentToken;
    var loaded = false;
    try {
      await withBoardLock(async function () {
        readLatestState(allowRecovery);
        loaded = true;
        if (expectedDocumentToken !== documentToken) {
          if (fileAccessSupported) await restoreFileRecord();
          if (activeCardId) showCardConflict();
          throw new Error("別タブでファイルが切り替わりました。最新のボードを確認してください。");
        }
        var previous = JSON.stringify(state);
        try {
          change();
          if (storageAvailable && !saveState()) throw new Error("ブラウザへの保存に失敗しました。変更は確定していません。");
          if (storageAvailable) {
            storageDamaged = false;
            elements.storageWarning.hidden = true;
          }
        } catch (error) {
          state = JSON.parse(previous);
          throw error;
        }
      });
      render();
      await refreshFileStatus();
      scheduleAutoSave();
      return true;
    } catch (error) {
      if (!loaded || !storageAvailable) await stopAutoSave("停止: " + error.message);
      toast(error.message);
      render();
      return false;
    }
  }

  async function refreshBoard() {
    try {
      await withBoardLock(async function () {
        readLatestState(false);
        if (fileAccessSupported) await restoreFileRecord();
      });
      if (!draggedId && !touchDrag) render();
      if (activeCardId && (documentToken !== originalDraft.documentToken || JSON.stringify(findCard(activeCardId)) !== originalDraft.snapshot)) showCardConflict();
      await refreshFileStatus();
      scheduleAutoSave();
    } catch (error) {
      await stopAutoSave("停止: " + error.message);
      showStorageWarning(error.message);
    }
  }

  function toast(message) {
    var node = document.createElement("div");
    node.className = "toast";
    node.textContent = message;
    elements.toastRegion.appendChild(node);
    window.setTimeout(function () {
      node.remove();
    }, 2600);
  }

  function activeCards(status) {
    return state.cards
      .filter(function (card) { return card.deletedAt === null && card.status === status; })
      .sort(function (a, b) { return a.order - b.order; });
  }

  function trashedCards() {
    return state.cards
      .filter(function (card) { return card.deletedAt !== null; })
      .sort(function (a, b) { return Date.parse(b.deletedAt) - Date.parse(a.deletedAt); });
  }

  function findCard(id) {
    return state.cards.find(function (card) { return card.id === id; });
  }

  function createCardNode(card) {
    var node = elements.cardTemplate.content.firstElementChild.cloneNode(true);
    node.dataset.id = card.id;
    node.querySelector(".card-title").textContent = card.title;

    node.addEventListener("click", function (event) {
      if (suppressClickId === card.id) {
        event.preventDefault();
        return;
      }
      if (event.target.closest("button")) return;
      openCardEditor(card.id);
    });
    node.addEventListener("keydown", function (event) {
      if ((event.key === "Enter" || event.key === " ") && !event.target.closest("button")) {
        event.preventDefault();
        openCardEditor(card.id);
      }
    });
    node.querySelector(".card-delete").addEventListener("click", function (event) {
      event.stopPropagation();
      moveToTrash(card.id);
    });
    node.addEventListener("dragstart", onDragStart);
    node.addEventListener("dragend", onDragEnd);
    installTouchDrag(node, card.id);
    return node;
  }

  function render() {
    var focusedAdd = document.activeElement && document.activeElement.closest(".inline-add");
    var focusedInput = focusedAdd ? focusedAdd.querySelector("input") : null;
    STATUSES.forEach(function (status) {
      var list = document.querySelector('[data-list="' + status + '"]');
      var addForms = Array.from(list.querySelectorAll(".inline-add"));
      var cards = activeCards(status);
      list.replaceChildren();
      cards.forEach(function (card) { list.appendChild(createCardNode(card)); });
      addForms.forEach(function (form) { list.appendChild(form); });
      var count = document.querySelector('[data-count="' + status + '"]');
      count.textContent = String(cards.length);
      count.setAttribute("aria-label", cards.length + "件");
    });
    if (focusedInput) focusedInput.focus();

    var trashLength = trashedCards().length;
    elements.trashCount.textContent = String(trashLength);
    elements.trashCount.hidden = trashLength === 0;
    elements.emptyTrashButton.disabled = trashLength === 0;
    if (elements.trashDialog.open) renderTrash();
  }

  function openAddForm(status) {
    if (activeAddFinisher) activeAddFinisher(true);
    var list = document.querySelector('[data-list="' + status + '"]');

    var form = document.createElement("form");
    form.className = "inline-add";
    form.innerHTML = '<input type="text" maxlength="200" aria-label="新しいカードのタイトル" placeholder="何をしますか？" autocomplete="off">' +
      '<div class="inline-add-actions"><button type="button" data-cancel>取消</button><button class="primary-button" type="submit">追加</button></div>';
    list.appendChild(form);
    var input = form.querySelector("input");
    var finished = false;

    async function finish(shouldCreate) {
      if (finished) return;
      if (activeAddFinisher === finish) activeAddFinisher = null;
      var title = input.value.trim();
      if (shouldCreate && title) {
        finished = true;
        input.readOnly = true;
        form.querySelectorAll("button").forEach(function (button) { button.disabled = true; });
        var timestamp = now();
        var added = await updateBoard(function () { state.cards.push({
          id: makeId(),
          title: title,
          description: "",
          status: status,
          order: activeCards(status).length,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null
        }); });
        if (added) {
          form.remove();
          toast("カードを追加しました");
        } else {
          finished = false;
          activeAddFinisher = finish;
          input.readOnly = false;
          form.querySelectorAll("button").forEach(function (button) { button.disabled = false; });
          input.focus();
        }
      } else {
        finished = true;
        form.remove();
      }
    }

    activeAddFinisher = finish;

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      finish(true);
    });
    form.querySelector("[data-cancel]").addEventListener("click", function () { finish(false); });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", function () {
      window.setTimeout(function () {
        if (!finished && !form.contains(document.activeElement)) finish(true);
      }, 0);
    });
    input.focus();
  }

  function openCardEditor(id) {
    var card = findCard(id);
    if (!card || card.deletedAt !== null) return;
    activeCardId = id;
    originalDraft = { title: card.title, description: card.description, snapshot: JSON.stringify(card), documentToken: documentToken };
    elements.cardConflict.hidden = true;
    elements.cardTitleInput.value = card.title;
    elements.cardDescriptionInput.value = card.description;
    elements.cardIdInput.value = card.id;
    elements.cardInfo.open = false;
    clearTitleError();
    document.querySelectorAll("[data-move]").forEach(function (button) {
      var isCurrent = button.dataset.move === card.status;
      button.disabled = isCurrent;
      button.setAttribute("aria-current", String(isCurrent));
    });
    elements.cardDialog.showModal();
    elements.cardTitleInput.focus();
    elements.cardTitleInput.select();
  }

  function clearTitleError() {
    elements.titleError.hidden = true;
    elements.cardTitleInput.removeAttribute("aria-invalid");
  }

  function showCardConflict() {
    var latest = findCard(activeCardId);
    elements.cardConflict.hidden = false;
    elements.cardConflictLatest.textContent = latest && latest.deletedAt === null
      ? "最新のタイトル: " + latest.title + "\n最新の説明:\n" + latest.description + "\n列: " + STATUS_LABELS[latest.status]
      : "このカードは削除済みです。入力内容は必要に応じてコピーして保管してください。";
    elements.cardConflictReload.disabled = !latest || latest.deletedAt !== null;
  }

  async function commitCardEditor(destination) {
    if (editorSaving || !activeCardId) return false;
    var title = elements.cardTitleInput.value.trim();
    if (!title) {
      elements.titleError.hidden = false;
      elements.cardTitleInput.setAttribute("aria-invalid", "true");
      elements.cardTitleInput.focus();
      return false;
    }
    var description = elements.cardDescriptionInput.value;
    editorSaving = true;
    elements.cardTitleInput.readOnly = true;
    elements.cardDescriptionInput.readOnly = true;
    var committed = await updateBoard(function () {
      var card = findCard(activeCardId);
      if (!card || card.deletedAt !== null || documentToken !== originalDraft.documentToken || JSON.stringify(card) !== originalDraft.snapshot) {
        showCardConflict();
        throw new Error("別タブの変更と競合しました。入力を保持しています。");
      }
      var changed = title !== card.title || description !== card.description;
      card.title = title;
      card.description = description;
      if (destination && destination !== card.status) {
        card.status = destination;
        card.order = activeCards(destination).length;
        changed = true;
      }
      if (changed) card.updatedAt = now();
    });
    editorSaving = false;
    elements.cardTitleInput.readOnly = false;
    elements.cardDescriptionInput.readOnly = false;
    if (!committed) return false;
    elements.cardDialog.close();
    activeCardId = null;
    originalDraft = null;
    render();
    if (destination) toast("「" + STATUS_LABELS[destination] + "」へ移動しました");
    return true;
  }

  function cancelCardEditor() {
    if (editorSaving) return;
    if (activeCardId && originalDraft) {
      elements.cardTitleInput.value = originalDraft.title;
      elements.cardDescriptionInput.value = originalDraft.description;
    }
    elements.cardDialog.close();
    activeCardId = null;
    originalDraft = null;
  }

  async function moveToTrash(id) {
    if (await updateBoard(function () {
      var card = findCard(id);
      if (!card || card.deletedAt !== null) throw new Error("カードは既に削除されています。");
      card.deletedAt = now();
      card.updatedAt = card.deletedAt;
    })) toast("カードをごみ箱へ移動しました");
  }

  async function restoreCard(id) {
    if (await updateBoard(function () {
      var card = findCard(id);
      if (!card || card.deletedAt === null) throw new Error("カードは既に復元・削除されています。");
      card.order = activeCards(card.status).length;
      card.deletedAt = null;
      card.updatedAt = now();
    })) toast("カードを元の列へ復元しました");
  }

  function formatDate(value) {
    try {
      return new Intl.DateTimeFormat("ja-JP", {
        year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
      }).format(new Date(value));
    } catch (error) {
      return value;
    }
  }

  function renderTrash() {
    var cards = trashedCards();
    elements.trashList.replaceChildren();
    elements.emptyTrashButton.disabled = cards.length === 0;
    if (cards.length === 0) {
      var empty = document.createElement("div");
      empty.className = "trash-empty";
      empty.textContent = "ごみ箱は空です";
      elements.trashList.appendChild(empty);
      return;
    }
    cards.forEach(function (card) {
      var item = document.createElement("article");
      item.className = "trash-item";

      var content = document.createElement("div");
      var title = document.createElement("p");
      title.className = "trash-item-title";
      title.textContent = card.title;
      var meta = document.createElement("p");
      meta.className = "trash-item-meta";
      meta.textContent = formatDate(card.deletedAt) + " に削除 · " + STATUS_LABELS[card.status];
      content.append(title, meta);

      var info = document.createElement("details");
      info.className = "card-info";
      var summary = document.createElement("summary");
      summary.textContent = "カード情報";
      var idInput = document.createElement("input");
      idInput.className = "card-id";
      idInput.type = "text";
      idInput.readOnly = true;
      idInput.setAttribute("aria-label", "カードID");
      idInput.value = card.id;
      info.append(summary, idInput);
      content.appendChild(info);

      var actions = document.createElement("div");
      actions.className = "trash-item-actions";
      var restore = document.createElement("button");
      restore.type = "button";
      restore.textContent = "復元";
      restore.addEventListener("click", function () { restoreCard(card.id); });
      var remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "完全削除";
      remove.addEventListener("click", async function () {
        var accepted = await askConfirm("カードを完全に削除しますか？", "この操作は取り消せません。", "完全に削除");
        if (!accepted) return;
        if (await updateBoard(function () {
          var latest = findCard(card.id);
          if (latest && latest.deletedAt === null) throw new Error("このカードは別タブで復元されています。");
          state.cards = state.cards.filter(function (itemCard) { return itemCard.id !== card.id; });
        })) toast("カードを完全に削除しました");
      });
      actions.append(restore, remove);
      item.append(content, actions);
      elements.trashList.appendChild(item);
    });
  }

  function installBackdropDismiss(dialog, onDismiss) {
    var pointerId = null;
    var pressedOutside = false;
    var releasedOutside = false;

    function isOutside(event) {
      var bounds = dialog.querySelector(".dialog-surface").getBoundingClientRect();
      return event.target === dialog && (
        event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom
      );
    }

    function reset() {
      pointerId = null;
      pressedOutside = false;
      releasedOutside = false;
    }

    dialog.addEventListener("pointerdown", function (event) {
      reset();
      if (!event.isPrimary || event.button !== 0) return;
      pointerId = event.pointerId;
      pressedOutside = isOutside(event);
    });
    dialog.addEventListener("pointerup", function (event) {
      if (event.pointerId !== pointerId) return;
      releasedOutside = isOutside(event);
    });
    dialog.addEventListener("click", function (event) {
      var shouldDismiss = pressedOutside && releasedOutside && isOutside(event);
      reset();
      if (shouldDismiss) onDismiss();
    });
    dialog.addEventListener("pointercancel", reset);
    dialog.addEventListener("close", reset);
  }

  function askConfirm(title, message, actionLabel) {
    elements.confirmTitle.textContent = title;
    elements.confirmMessage.textContent = message;
    elements.confirmOk.textContent = actionLabel;
    elements.confirmDialog.showModal();
    elements.confirmCancel.focus();
    return new Promise(function (resolve) {
      confirmResolver = resolve;
    });
  }

  function resolveConfirm(value) {
    if (!confirmResolver) return;
    var resolve = confirmResolver;
    confirmResolver = null;
    elements.confirmDialog.close();
    resolve(value);
  }

  function onDragStart(event) {
    draggedId = event.currentTarget.dataset.id;
    draggedDocumentToken = documentToken;
    dragDropped = false;
    event.currentTarget.classList.add("is-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", draggedId);
  }

  function onDragEnd(event) {
    event.currentTarget.classList.remove("is-dragging");
    document.querySelectorAll(".card-list").forEach(function (list) { list.classList.remove("is-over"); });
    if (!dragDropped) render();
    draggedId = null;
  }

  function installTouchDrag(node, id) {
    var handle = node.querySelector(".drag-handle");
    handle.addEventListener("pointerdown", function (event) {
      if (event.pointerType === "mouse" || event.button !== 0) return;
      touchDrag = {
        id: id,
        documentToken: documentToken,
        node: node,
        handle: handle,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        active: false,
        ghost: null
      };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", onTouchDragMove);
    handle.addEventListener("pointerup", function (event) { endTouchDrag(event, true); });
    handle.addEventListener("pointercancel", function (event) { endTouchDrag(event, false); });
  }

  function onTouchDragMove(event) {
    if (!touchDrag || touchDrag.pointerId !== event.pointerId) return;
    var distance = Math.hypot(event.clientX - touchDrag.startX, event.clientY - touchDrag.startY);
    if (!touchDrag.active && distance < 8) return;
    event.preventDefault();

    if (!touchDrag.active) {
      touchDrag.active = true;
      touchDrag.ghost = touchDrag.node.cloneNode(true);
      touchDrag.ghost.className = "card touch-drag-ghost";
      touchDrag.ghost.removeAttribute("tabindex");
      touchDrag.ghost.removeAttribute("draggable");
      touchDrag.ghost.style.width = touchDrag.node.getBoundingClientRect().width + "px";
      touchDrag.ghost.style.borderLeftColor = window.getComputedStyle(touchDrag.node).borderLeftColor;
      document.body.appendChild(touchDrag.ghost);
      touchDrag.node.classList.add("is-dragging");
    }

    touchDrag.ghost.style.left = event.clientX - 24 + "px";
    touchDrag.ghost.style.top = event.clientY - 28 + "px";
    var target = document.elementFromPoint(event.clientX, event.clientY);
    var list = target ? target.closest(".card-list") : null;
    document.querySelectorAll(".card-list").forEach(function (candidate) {
      candidate.classList.toggle("is-over", candidate === list);
    });
    if (!list) return;
    var before = dragBeforeElement(list, event.clientY);
    if (before) list.insertBefore(touchDrag.node, before);
    else list.appendChild(touchDrag.node);
  }

  function endTouchDrag(event, shouldCommit) {
    if (!touchDrag || touchDrag.pointerId !== event.pointerId) return;
    var wasActive = touchDrag.active;
    var id = touchDrag.id;
    var expectedDocumentToken = touchDrag.documentToken;
    if (touchDrag.ghost) touchDrag.ghost.remove();
    touchDrag.node.classList.remove("is-dragging");
    document.querySelectorAll(".card-list").forEach(function (list) { list.classList.remove("is-over"); });
    touchDrag = null;
    if (!wasActive) return;

    suppressClickId = id;
    window.setTimeout(function () {
      if (suppressClickId === id) suppressClickId = null;
    }, 450);
    if (shouldCommit) {
      syncStateFromBoard(id, expectedDocumentToken);
    } else {
      render();
    }
  }

  function dragBeforeElement(list, y) {
    var cards = Array.from(list.querySelectorAll(".card:not(.is-dragging)"));
    return cards.reduce(function (closest, child) {
      var box = child.getBoundingClientRect();
      var offset = y - box.top - box.height / 2;
      return offset < 0 && offset > closest.offset ? { offset: offset, element: child } : closest;
    }, { offset: Number.NEGATIVE_INFINITY, element: null }).element;
  }

  async function syncStateFromBoard(id, expectedDocumentToken) {
    var node = Array.from(document.querySelectorAll(".card-list .card")).find(function (item) { return item.dataset.id === id; });
    if (!node) return;
    var destination = node.parentElement.dataset.list;
    var beforeId = node.nextElementSibling && node.nextElementSibling.classList.contains("card") ? node.nextElementSibling.dataset.id : null;
    if (await updateBoard(function () {
      var card = findCard(id);
      if (!card || card.deletedAt !== null) throw new Error("移動するカードは既に削除されています。");
      var cards = activeCards(destination).filter(function (item) { return item.id !== id; });
      var beforeIndex = cards.findIndex(function (item) { return item.id === beforeId; });
      cards.splice(beforeIndex === -1 ? cards.length : beforeIndex, 0, card);
      card.status = destination;
      cards.forEach(function (item, order) {
        if (item.order !== order || item.id === id) item.updatedAt = now();
        item.order = order;
      });
    }, false, expectedDocumentToken)) toast("カードを移動しました");
  }

  async function exportBoard() {
    try { await withBoardLock(function () { readLatestState(false); }); }
    catch (error) { toast("最新データを取得できません。画面に保持したデータを書き出します。"); }
    normalizeOrders(state.cards);
    var content = JSON.stringify(state, null, 2);
    var blob = new Blob([content], { type: "application/json;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    var date = new Date();
    var localDate = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
    link.href = url;
    link.download = "kanban-" + localDate + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast("エクスポートしました");
  }

  function mergeData(current, incoming) {
    var cards = current.cards.map(function (card) { return Object.assign({}, card); });
    normalizeOrders(cards);
    var knownIds = new Set(cards.map(function (card) { return card.id; }));
    var nextOrders = {};
    STATUSES.forEach(function (status) {
      nextOrders[status] = cards.filter(function (card) {
        return card.status === status && card.deletedAt === null;
      }).length;
    });
    var added = 0;
    var skipped = 0;
    incoming.cards.slice().sort(function (a, b) { return a.order - b.order; }).forEach(function (source) {
      if (knownIds.has(source.id)) {
        skipped++;
        return;
      }
      var card = Object.assign({}, source);
      if (card.deletedAt === null) card.order = nextOrders[card.status]++;
      cards.push(card);
      knownIds.add(card.id);
      added++;
    });
    return { data: { version: DATA_VERSION, cards: cards }, added: added, skipped: skipped };
  }

  async function importFromFile(file) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast("ファイルが大きすぎます");
      return;
    }
    try {
      var incoming = validateData(JSON.parse(await file.text()));
      await withBoardLock(function () { readLatestState(true); });
      render();
      var merged = mergeData(state, incoming);
      if (!merged.added && storageAvailable && !storageDamaged && window.localStorage.getItem(STORAGE_KEY)) {
        toast("追加するカードはありません（重複 " + merged.skipped + "件）");
        return;
      }
      var accepted = await askConfirm(
        "カードをインポートしますか？",
        merged.added + "件を追加します（ごみ箱のカードを含む）。同じIDの" + merged.skipped + "件はスキップし、現在の内容を保持します。",
        "インポートする"
      );
      if (!accepted) return;
      if (await updateBoard(function () {
        merged = mergeData(state, incoming);
        state = merged.data;
      }, true)) toast(merged.added + "件をインポートしました（重複 " + merged.skipped + "件をスキップ）");
    } catch (error) {
      toast(error instanceof Error ? error.message : "JSONファイルを読み込めませんでした");
    }
  }

  async function fileSettingsStore(write, value, legacy) {
    // Old names are used only to migrate settings from earlier releases.
    var databaseName = legacy ? "simple-kanban:backup" : "simple-kanban:file-settings";
    var recordKey = legacy ? "backup" : "current-file";
    var result = await new Promise(function (resolve, reject) {
      var created = false;
      var request = window.indexedDB.open(databaseName, 1);
      request.onupgradeneeded = function () {
        if (legacy) { created = true; request.transaction.abort(); }
        else request.result.createObjectStore("settings");
      };
      request.onerror = function () { if (created) resolve(undefined); else reject(request.error); };
      request.onblocked = function () { setFileStatus("設定の読み込みを他タブがブロックしています"); };
      request.onsuccess = function () {
        var db = request.result;
        db.onversionchange = function () { db.close(); };
        try {
          var transaction = db.transaction("settings", write ? "readwrite" : "readonly");
          var operation = write ? transaction.objectStore("settings").put(value, recordKey) : transaction.objectStore("settings").get(recordKey);
          transaction.oncomplete = function () { db.close(); resolve(operation.result); };
          transaction.onabort = function () { db.close(); reject(transaction.error || new Error("ファイル設定を保存できませんでした。")); };
        } catch (error) {
          db.close();
          reject(error);
        }
      };
    });
    if (!write && !legacy && result === undefined) {
      result = await fileSettingsStore(false, undefined, true);
      // Persist even an empty result, so a later read cannot revive old settings.
      await fileSettingsStore(true, result || null);
    }
    return result;
  }

  function setFileStatus(message) {
    fileStatusMessage = message;
    var text = [currentFile ? currentFile.handle.name : "未選択", fileDirty ? "ファイルに未保存" : null, currentFile ? "自動保存" + (autoSaveRunning ? "ON" : "OFF") : null, message].filter(Boolean).join(" · ");
    elements.fileStatus.textContent = "ファイル: " + text;
    elements.fileStatus.title = elements.fileStatus.textContent;
    elements.fileSettingsDetail.textContent = text;
    elements.autoSaveAction.textContent = autoSaveRunning ? "自動保存を無効にする" : "自動保存を有効にする";
    elements.autoSaveAction.disabled = !fileAccessSupported || !currentFile || fileOperationBusy;
    elements.fileOpenButton.hidden = !fileAccessSupported;
    elements.fileSaveButton.hidden = !fileAccessSupported;
    elements.fileSaveAsButton.hidden = !fileAccessSupported;
    elements.fileSettingsButton.hidden = !fileAccessSupported;
    elements.moreMenu.hidden = !fileAccessSupported;
    if (!fileAccessSupported) elements.moreMenu.removeAttribute("open");
    elements.fileOpenButton.disabled = fileOperationBusy;
    elements.fileSaveButton.disabled = fileOperationBusy;
    elements.fileSaveAsButton.disabled = fileOperationBusy;
    elements.importButton.disabled = fileOperationBusy;
  }

  async function hashState(data) {
    var digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(data)));
    return Array.from(new Uint8Array(digest)).map(function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
  }

  async function refreshFileStatus() {
    if (!fileAccessSupported) return;
    fileDirty = currentFile ? Boolean(hasStoredState || state.cards.length) && await hashState(state) !== currentFile.savedHash : state.cards.length > 0;
    if (currentFile && !hasStoredState && state.cards.length === 0) {
      setFileStatus("作業データを確認できません。「開く」でファイルを読み直してください");
      return;
    }
    setFileStatus(currentFile && currentFile.enabled && !autoSaveRunning ? "書き込み権限の確認が必要です。「保存」または自動保存設定から許可してください" : fileDirty ? "変更はブラウザ内に保存されています" : currentFile ? (currentFile.savedAt ? "保存済み " + formatDate(currentFile.savedAt) : "読み込み済み") : "ブラウザ内に保存");
  }

  // Called under BOARD_LOCK, alongside reading the working board.
  async function restoreFileRecord() {
    currentFile = await fileSettingsStore(false);
    if (currentFile && currentFile.token !== documentToken) throw new Error("保存先とボードの関連付けを確認できません。「開く」で読み直してください。");
    autoSaveRunning = Boolean(currentFile && currentFile.enabled && await currentFile.handle.queryPermission({ mode: "readwrite" }) === "granted");
  }

  function stopLocalAutoSave(message) {
    autoSaveRunning = false;
    window.clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    if (fileAccessSupported) setFileStatus(message);
  }

  function signalFileSettingsChange() {
    window.localStorage.setItem(FILE_SETTINGS_SIGNAL, makeId());
  }

  async function stopAutoSave(message) {
    var token = currentFile && currentFile.token;
    stopLocalAutoSave(message);
    if (!fileAccessSupported || !currentFile) return;
    try {
      await withBoardLock(async function () {
        var current = await fileSettingsStore(false);
        if (!current || current.token !== token) return;
        currentFile = Object.assign({}, current, { enabled: false });
        await fileSettingsStore(true, currentFile);
        signalFileSettingsChange();
      }, true);
      setFileStatus(message);
    } catch (error) {
      setFileStatus(message + "（停止設定を保存できません: " + error.message + "）");
    }
  }

  function scheduleAutoSave() {
    window.clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    if (!autoSaveRunning || !fileDirty) return;
    setFileStatus("保存待ち");
    autoSaveTimer = window.setTimeout(autoSaveFile, 1000);
  }

  // The caller holds BOARD_LOCK through file close and saved-state bookkeeping.
  async function writeFileData(record) {
    var content = JSON.stringify(state, null, 2);
    if (new Blob([content]).size > 10 * 1024 * 1024) throw new Error("ファイルが上限10MBを超えています。エクスポートで保管してください。");
    var savedHash = await hashState(state);
    var stream = await record.handle.createWritable();
    try {
      await stream.write(content);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(function () { /* The stream may already be closed. */ });
      throw error;
    }
    var saved = Object.assign({}, record, { savedHash: savedHash, savedAt: now() });
    await fileSettingsStore(true, saved);
    return saved;
  }

  async function autoSaveFile() {
    autoSaveTimer = null;
    if (!autoSaveRunning) return;
    var token = currentFile.token;
    try {
      await withBoardLock(async function () {
        var current = await fileSettingsStore(false);
        if (!autoSaveRunning || !current || !current.enabled || current.token !== token) {
          stopLocalAutoSave("停止: 別タブで設定が変更されました");
          return;
        }
        if (!storageAvailable || storageDamaged || !window.localStorage.getItem(STORAGE_KEY)) throw new Error("ブラウザ内の保存データを確認できません。インポートで復旧してください。");
        readLatestState(false);
        if (documentToken !== current.token) throw new Error("別タブでファイルが切り替わりました。");
        if (await current.handle.queryPermission({ mode: "readwrite" }) !== "granted") throw new Error("書き込み権限がありません。「保存」または自動保存設定から許可してください。");
        if (await hashState(state) === current.savedHash) { currentFile = current; return; }
        setFileStatus("保存中");
        currentFile = await writeFileData(current);
        signalFileSettingsChange();
      }, true);
      await refreshFileStatus();
    } catch (error) {
      await stopAutoSave("失敗: " + error.message);
    }
  }

  async function saveFile(asNew, nested, expectedToken) {
    if (!fileAccessSupported || (fileOperationBusy && !nested)) return false;
    var wasBusy = fileOperationBusy;
    fileOperationBusy = true;
    setFileStatus(fileStatusMessage);
    if (expectedToken === undefined) expectedToken = documentToken;
    var remembered = currentFile;
    try {
      // Do not await storage or hashing before invoking a picker/permission prompt.
      var handle = remembered && !asNew ? remembered.handle : await window.showSaveFilePicker({
        suggestedName: remembered ? remembered.handle.name : "kanban.json",
        startIn: remembered ? remembered.handle : "documents",
        types: [{ description: "Kanban JSON", accept: { "application/json": [".json"] } }]
      });
      if (remembered && !asNew && await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("書き込み権限が許可されませんでした。");
      await withBoardLock(async function () {
        if (remembered && !window.localStorage.getItem(STORAGE_KEY)) throw new Error("作業データがありません。「開く」で読み直してください。");
        readLatestState(false);
        if (expectedToken !== documentToken) throw new Error("別タブでファイルが切り替わりました。もう一度保存してください。");
        var current = await fileSettingsStore(false);
        if ((current && current.token) !== (remembered && remembered.token)) throw new Error("保存先が変更されました。もう一度保存してください。");
        var next = Object.assign({}, current, { handle: handle, token: asNew || !current ? makeId() : current.token, enabled: Boolean(current && current.enabled) });
        currentFile = await writeFileData(next);
        documentToken = currentFile.token;
        if (!saveState()) throw new Error("ファイルへは保存しましたが、ブラウザへの保存に失敗しました。");
        autoSaveRunning = currentFile.enabled;
        signalFileSettingsChange();
      }, true);
      await refreshFileStatus();
      toast("ファイルに保存しました");
      return true;
    } catch (error) {
      if (error.name !== "AbortError") toast("保存できません: " + error.message);
      return false;
    } finally {
      fileOperationBusy = wasBusy;
      setFileStatus(fileStatusMessage);
    }
  }

  function resolveUnsaved(choice) {
    if (!unsavedResolver) return;
    var resolve = unsavedResolver;
    unsavedResolver = null;
    elements.fileUnsavedDialog.close();
    resolve(choice);
  }

  async function openFile(autoSave) {
    if (fileOperationBusy || !fileAccessSupported) return;
    fileOperationBusy = true;
    setFileStatus(fileStatusMessage);
    try {
      var handle = (await window.showOpenFilePicker({
        startIn: currentFile ? currentFile.handle : "documents",
        types: [{ description: "Kanban JSON", accept: { "application/json": [".json"] } }]
      }))[0];
      if (autoSave && await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("自動保存の書き込み権限が許可されませんでした。");
      var file = await handle.getFile();
      if (file.size > 10 * 1024 * 1024) throw new Error("ファイルが大きすぎます（上限10MB）。");
      var content = await file.text();
      var incoming = validateData(JSON.parse(content));
      var incomingHash = await hashState(incoming);
      await withBoardLock(async function () {
        readLatestState(true);
        currentFile = await fileSettingsStore(false);
        openDecision = { token: documentToken, hash: await hashState(state) };
        fileDirty = currentFile ? Boolean(hasStoredState || state.cards.length) && openDecision.hash !== currentFile.savedHash : state.cards.length > 0;
      }, true);
      var choice = "discard";
      if (fileDirty) {
        elements.fileUnsavedDialog.showModal();
        document.getElementById("file-unsaved-cancel").focus();
        choice = await new Promise(function (resolve) { unsavedResolver = resolve; });
        if (!choice) return;
      }
      await withBoardLock(async function () {
        readLatestState(true);
        var current = await fileSettingsStore(false);
        var currentHash = await hashState(state);
        if (choice === "saved" ? !current || documentToken !== openDecision.savedToken || currentHash !== current.savedHash : documentToken !== openDecision.token || currentHash !== openDecision.hash) {
          throw new Error("確認中にボードが変更されました。もう一度開いてください。");
        }
        var latestContent = await (await handle.getFile()).text();
        if (choice === "saved" && await handle.isSameEntry(current.handle)) {
          content = latestContent;
          incoming = validateData(JSON.parse(content));
          incomingHash = await hashState(incoming);
        }
        if (latestContent !== content) throw new Error("選択したファイルが更新されました。もう一度開いてください。");
        var previous = state;
        var previousToken = documentToken;
        var next = { handle: handle, token: makeId(), enabled: autoSave, savedHash: incomingHash, savedAt: null };
        await fileSettingsStore(true, next);
        state = incoming;
        documentToken = next.token;
        if (!storageAvailable || !saveState()) {
          state = previous;
          documentToken = previousToken;
          await fileSettingsStore(true, current || null);
          throw new Error("ブラウザへ保存できないため、ボードを置き換えませんでした。");
        }
        currentFile = next;
        autoSaveRunning = autoSave;
        storageDamaged = false;
        elements.storageWarning.hidden = true;
        window.clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        signalFileSettingsChange();
      }, true);
      render();
      await refreshFileStatus();
      toast("「" + handle.name + "」を開きました");
    } catch (error) {
      if (error.name !== "AbortError") toast("開けません: " + error.message);
    } finally {
      openDecision = null;
      fileOperationBusy = false;
      setFileStatus(fileStatusMessage);
    }
  }

  async function initializeFileAccess() {
    var settingsLoaded = false;
    try {
      fileAccessSupported = Boolean(new URLSearchParams(window.location.search).get("fileAccess") !== "off" && window.isSecureContext && window.showSaveFilePicker && window.showOpenFilePicker && locksUsable && window.indexedDB && window.crypto && window.crypto.subtle && testStorage());
      if (!fileAccessSupported) { setFileStatus("ブラウザ内に保存（インポート・エクスポートを利用できます）"); return; }
      await withBoardLock(async function () {
        currentFile = await fileSettingsStore(false);
        settingsLoaded = true;
        if (!currentFile) return;
        if (!storageAvailable || storageDamaged || !window.localStorage.getItem(STORAGE_KEY)) {
          if (currentFile.enabled) throw new Error("保存データが消失・破損しています。ファイルは書き換えず停止します。「開く」で復旧してください。");
          return;
        }
        readLatestState(false);
        // Migrate the existing file handle without changing the JSON file format.
        if (!currentFile.savedHash) {
          var file = await currentFile.handle.getFile();
          if (file.size > 10 * 1024 * 1024) throw new Error("既存ファイルが上限10MBを超えています。");
          currentFile = Object.assign({}, currentFile, { savedHash: await hashState(validateData(JSON.parse(await file.text()))), savedAt: null });
          if (!documentToken) documentToken = currentFile.token;
          await fileSettingsStore(true, currentFile);
          if (!saveState()) throw new Error("ファイル情報の移行をブラウザへ保存できませんでした。");
        }
        if (documentToken !== currentFile.token) throw new Error("保存先とボードの関連付けを確認できません。「開く」で読み直してください。");
        if (!currentFile.enabled) return;
        if (await currentFile.handle.queryPermission({ mode: "readwrite" }) !== "granted") {
          setFileStatus("書き込み権限の確認が必要です。「保存」または自動保存設定から許可してください");
          return;
        }
        autoSaveRunning = true;
      }, true);
      render();
      await refreshFileStatus();
      scheduleAutoSave();
    } catch (error) {
      if (settingsLoaded) await stopAutoSave("自動再開できません: " + error.message);
      else {
        fileAccessSupported = false;
        setFileStatus("設定を読み込めません: " + error.message);
      }
    }
  }

  function getSavedTheme() {
    try {
      var saved = window.localStorage.getItem(THEME_KEY);
      return saved === "light" || saved === "dark" ? saved : null;
    } catch (error) {
      return null;
    }
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    var isDark = theme === "dark";
    elements.themeIcon.textContent = isDark ? "☀" : "☾";
    elements.themeButton.setAttribute("aria-label", isDark ? "ライトモードに切り替える" : "ダークモードに切り替える");
  }

  function initializeTheme() {
    var saved = getSavedTheme();
    var media = window.matchMedia("(prefers-color-scheme: dark)");
    applyTheme(saved || (media.matches ? "dark" : "light"));
    media.addEventListener("change", function (event) {
      if (!getSavedTheme()) applyTheme(event.matches ? "dark" : "light");
    });
  }

  document.querySelectorAll("[data-add]").forEach(function (button) {
    button.addEventListener("click", function () { openAddForm(button.dataset.add); });
  });

  document.querySelectorAll(".card-list").forEach(function (list) {
    list.addEventListener("dragover", function (event) {
      if (!draggedId) return;
      event.preventDefault();
      list.classList.add("is-over");
      var dragging = document.querySelector('.card[data-id="' + CSS.escape(draggedId) + '"]');
      if (!dragging) return;
      var before = dragBeforeElement(list, event.clientY);
      if (before) list.insertBefore(dragging, before);
      else list.appendChild(dragging);
    });
    list.addEventListener("dragleave", function (event) {
      if (!list.contains(event.relatedTarget)) list.classList.remove("is-over");
    });
    list.addEventListener("drop", function (event) {
      event.preventDefault();
      dragDropped = true;
      list.classList.remove("is-over");
      syncStateFromBoard(draggedId, draggedDocumentToken);
    });
  });

  elements.cardTitleInput.addEventListener("input", clearTitleError);
  elements.cardConflictReload.addEventListener("click", async function () {
    if (editorSaving) return;
    var id = activeCardId;
    if (!await askConfirm("入力を破棄しますか？", "編集中の入力を破棄し、最新のカード内容を読み直します。", "最新を読み込む")) return;
    await refreshBoard();
    var card = findCard(id);
    if (!card || card.deletedAt !== null || editorSaving) return;
    originalDraft = { title: card.title, description: card.description, snapshot: JSON.stringify(card), documentToken: documentToken };
    elements.cardTitleInput.value = card.title;
    elements.cardDescriptionInput.value = card.description;
    elements.cardConflict.hidden = true;
    clearTitleError();
    document.querySelectorAll("[data-move]").forEach(function (button) { button.disabled = button.dataset.move === card.status; button.setAttribute("aria-current", String(button.disabled)); });
  });
  elements.cardCloseButton.addEventListener("click", function () { commitCardEditor(); });
  elements.cardForm.addEventListener("submit", function (event) { event.preventDefault(); });
  elements.cardDialog.addEventListener("cancel", function (event) {
    event.preventDefault();
    cancelCardEditor();
  });
  installBackdropDismiss(elements.cardDialog, commitCardEditor);
  elements.cardDialog.addEventListener("keydown", function (event) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      commitCardEditor();
    }
  });
  document.querySelectorAll("[data-move]").forEach(function (button) {
    button.addEventListener("click", function () { commitCardEditor(button.dataset.move); });
  });

  elements.trashButton.addEventListener("click", function () {
    renderTrash();
    elements.trashDialog.showModal();
  });
  document.querySelectorAll("[data-dialog-close]").forEach(function (button) {
    button.addEventListener("click", function () { document.getElementById(button.dataset.dialogClose).close(); });
  });
  installBackdropDismiss(elements.trashDialog, function () {
    elements.trashDialog.close();
  });

  elements.emptyTrashButton.addEventListener("click", async function () {
    var selectedIds = new Set(trashedCards().map(function (card) { return card.id; }));
    var count = selectedIds.size;
    if (!count) return;
    var accepted = await askConfirm("ごみ箱を空にしますか？", count + "件のカードを完全に削除します。この操作は取り消せません。", "空にする");
    if (!accepted) return;
    if (await updateBoard(function () {
      state.cards = state.cards.filter(function (card) { return card.deletedAt === null || !selectedIds.has(card.id); });
    })) toast("確認したカードをごみ箱から削除しました");
  });

  elements.confirmOk.addEventListener("click", function () { resolveConfirm(true); });
  elements.confirmCancel.addEventListener("click", function () { resolveConfirm(false); });
  elements.confirmDialog.addEventListener("cancel", function (event) {
    event.preventDefault();
    resolveConfirm(false);
  });

  elements.exportButton.addEventListener("click", exportBoard);
  elements.importButton.addEventListener("click", function () {
    if (fileOperationBusy) return;
    elements.importInput.click();
  });
  elements.importInput.addEventListener("change", async function () {
    await importFromFile(elements.importInput.files[0]);
    elements.importInput.value = "";
  });

  elements.themeButton.addEventListener("click", function () {
    var next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    try { window.localStorage.setItem(THEME_KEY, next); } catch (error) { /* Theme persistence is optional. */ }
  });

  elements.fileSettingsButton.addEventListener("click", function () {
    document.querySelector(".more-menu").removeAttribute("open");
    elements.fileSettingsDialog.showModal();
  });
  elements.autoSaveAction.addEventListener("click", async function () {
    if (fileOperationBusy || !fileAccessSupported || !currentFile) return;
    fileOperationBusy = true;
    setFileStatus(fileStatusMessage);
    try {
      if (autoSaveRunning) await stopAutoSave("自動保存OFF");
      else {
        var token = currentFile.token;
        if (await currentFile.handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("書き込み権限が許可されませんでした。");
        await withBoardLock(async function () {
          if (!window.localStorage.getItem(STORAGE_KEY)) throw new Error("保存データがありません。「開く」で読み直してください。");
          readLatestState(false);
          var current = await fileSettingsStore(false);
          if (!current || current.token !== token || documentToken !== token) throw new Error("別タブでファイルが切り替わりました。");
          currentFile = Object.assign({}, current, { enabled: true });
          await fileSettingsStore(true, currentFile);
          autoSaveRunning = true;
          signalFileSettingsChange();
        }, true);
        await refreshFileStatus();
        scheduleAutoSave();
      }
    } catch (error) { toast("自動保存を開始できません: " + error.message); }
    finally { fileOperationBusy = false; setFileStatus(fileStatusMessage); }
  });
  elements.fileOpenButton.addEventListener("click", function () { elements.fileOpenDialog.showModal(); });
  document.getElementById("file-open-select").addEventListener("click", function () {
    elements.fileOpenDialog.close();
    openFile(elements.fileOpenAuto.checked);
  });
  elements.fileSaveButton.addEventListener("click", function () { saveFile(false); });
  elements.fileSaveAsButton.addEventListener("click", function () {
    document.querySelector(".more-menu").removeAttribute("open");
    saveFile(true);
  });
  document.getElementById("file-unsaved-cancel").addEventListener("click", function () { resolveUnsaved(null); });
  document.getElementById("file-unsaved-discard").addEventListener("click", function () { resolveUnsaved("discard"); });
  elements.fileUnsavedSave.addEventListener("click", async function () {
    var buttons = [elements.fileUnsavedSave, document.getElementById("file-unsaved-cancel"), document.getElementById("file-unsaved-discard")];
    buttons.forEach(function (button) { button.disabled = true; });
    if (openDecision && await saveFile(false, true, openDecision.token)) {
      openDecision.savedToken = documentToken;
      resolveUnsaved("saved");
    }
    buttons.forEach(function (button) { button.disabled = false; });
  });
  elements.fileUnsavedDialog.addEventListener("cancel", function (event) { event.preventDefault(); if (!elements.fileUnsavedSave.disabled) resolveUnsaved(null); });
  installBackdropDismiss(elements.fileSettingsDialog, function () { if (!fileOperationBusy) elements.fileSettingsDialog.close(); });
  window.addEventListener("storage", async function (event) {
    if (event.key === STORAGE_KEY || event.key === null) refreshBoard();
    if ((event.key === FILE_SETTINGS_SIGNAL || event.key === null) && fileAccessSupported) {
      try {
        await withBoardLock(async function () {
          readLatestState(false);
          await restoreFileRecord();
        });
        await refreshFileStatus();
        scheduleAutoSave();
      } catch (error) { stopLocalAutoSave("設定を再取得できません: " + error.message); }
    }
  });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) refreshBoard(); });
  window.addEventListener("pageshow", function (event) { if (event.persisted) refreshBoard(); });
  window.addEventListener("beforeunload", function (event) {
    if (fileAccessSupported && (fileDirty || fileStatusMessage === "保存中")) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  initializeTheme();
  loadState();
  render();
  initializeFileAccess();
}());
