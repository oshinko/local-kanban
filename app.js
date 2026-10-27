(function () {
  "use strict";

  var STORAGE_KEY = "simple-kanban:data";
  var THEME_KEY = "simple-kanban:theme";
  var BOARD_LOCK = "simple-kanban:board";
  var BACKUP_SIGNAL = "simple-kanban:backup-signal";
  var DATA_VERSION = 1;
  var STATUSES = ["todo", "doing", "done"];
  var STATUS_LABELS = { todo: "ToDo", doing: "Doing", done: "Done" };

  var state = { version: DATA_VERSION, cards: [] };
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
  var backupSupported = false;
  var backupRecord = null;
  var backupRunning = false;
  var backupTimer = null;
  var backupBusy = false;
  var backupConnectResolver = null;
  var backupCandidate = null;
  var backupMessage = "確認中";
  var locksUsable = Boolean(navigator.locks && typeof navigator.locks.request === "function");

  var elements = {
    storageWarning: document.getElementById("storage-warning"),
    trashButton: document.getElementById("trash-button"),
    trashCount: document.getElementById("trash-count"),
    trashAllButton: document.getElementById("trash-all-button"),
    exportButton: document.getElementById("export-button"),
    importButton: document.getElementById("import-button"),
    importInput: document.getElementById("import-input"),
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
    backupStatus: document.getElementById("backup-status"),
    backupDetail: document.getElementById("backup-detail"),
    backupDialog: document.getElementById("backup-dialog"),
    backupSettingsButton: document.getElementById("backup-settings-button"),
    backupAction: document.getElementById("backup-action"),
    backupConnectDialog: document.getElementById("backup-connect-dialog"),
    backupConnectMessage: document.getElementById("backup-connect-message"),
    backupConnectImport: document.getElementById("backup-connect-import"),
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
        state = validateData(JSON.parse(saved));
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
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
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
      stopLocalBackup("排他制御を利用できません。手動エクスポートを利用してください");
      backupSupported = false;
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
      throw new Error("保存データが消失しました。バックアップを停止します。インポートで復旧してください。");
    }
    if (saved) {
      try {
        state = validateData(JSON.parse(saved));
        hasStoredState = true;
      } catch (error) {
        storageDamaged = true;
        if (!allowRecovery) throw new Error("保存データが不正です。インポートで復旧してください。");
      }
    }
  }

  async function updateBoard(change, allowRecovery) {
    var loaded = false;
    try {
      await withBoardLock(function () {
        readLatestState(allowRecovery);
        loaded = true;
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
      scheduleBackup();
      return true;
    } catch (error) {
      if (!loaded || !storageAvailable) await stopBackup("停止: " + error.message);
      toast(error.message);
      render();
      return false;
    }
  }

  async function refreshBoard() {
    try {
      await withBoardLock(function () { readLatestState(false); });
      if (!draggedId && !touchDrag) render();
      if (activeCardId && JSON.stringify(findCard(activeCardId)) !== originalDraft.snapshot) showCardConflict();
      scheduleBackup();
    } catch (error) {
      await stopBackup("停止: " + error.message);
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
    elements.trashAllButton.disabled = state.cards.every(function (card) { return card.deletedAt !== null; });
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
    originalDraft = { title: card.title, description: card.description, snapshot: JSON.stringify(card) };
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
      if (!card || card.deletedAt !== null || JSON.stringify(card) !== originalDraft.snapshot) {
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
      syncStateFromBoard(id);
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

  async function syncStateFromBoard(id) {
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
    })) toast("カードを移動しました");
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
    link.download = "kanban-backup-" + localDate + ".json";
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
        merged.added + "件を追加します（ごみ箱のカードを含む）。同じIDの" + merged.skipped + "件はスキップし、現在の内容を保持します。このファイルへの自動バックアップは開始しません。",
        "取り込むだけ"
      );
      if (!accepted) return;
      if (await updateBoard(function () {
        merged = mergeData(state, incoming);
        state = merged.data;
      }, true)) toast(merged.added + "件を取り込みました。このファイルへの自動バックアップは開始していません。");
    } catch (error) {
      toast(error instanceof Error ? error.message : "JSONファイルを読み込めませんでした");
    }
  }

  function backupStore(write, value) {
    return new Promise(function (resolve, reject) {
      var request = window.indexedDB.open("simple-kanban:backup", 1);
      request.onupgradeneeded = function () { request.result.createObjectStore("settings"); };
      request.onerror = function () { reject(request.error); };
      request.onblocked = function () { setBackupStatus("設定の読み込みを他タブがブロックしています"); };
      request.onsuccess = function () {
        var db = request.result;
        db.onversionchange = function () { db.close(); };
        try {
          var transaction = db.transaction("settings", write ? "readwrite" : "readonly");
          var operation = write ? transaction.objectStore("settings").put(value, "backup") : transaction.objectStore("settings").get("backup");
          transaction.oncomplete = function () { db.close(); resolve(operation.result); };
          transaction.onabort = function () { db.close(); reject(transaction.error || new Error("バックアップ設定を保存できませんでした。")); };
        } catch (error) {
          db.close();
          reject(error);
        }
      };
    });
  }

  function setBackupStatus(message) {
    backupMessage = message;
    var text = (backupRunning ? "接続中" : backupRecord ? "停止中" : "未接続") + " · " + (backupRecord ? backupRecord.handle.name + " · " : "") + message;
    elements.backupStatus.textContent = "自動バックアップ: " + text;
    elements.backupStatus.title = elements.backupStatus.textContent;
    elements.backupDetail.textContent = text;
    elements.backupAction.textContent = backupRunning ? "自動バックアップを停止" : backupRecord ? "自動バックアップを開始" : "バックアップファイルを作成";
    elements.backupAction.disabled = !backupSupported || backupBusy;
    elements.importButton.disabled = backupBusy;
  }

  function stopLocalBackup(message) {
    backupRunning = false;
    window.clearTimeout(backupTimer);
    backupTimer = null;
    if (backupSupported) setBackupStatus(message);
  }

  function signalBackupChange() {
    window.localStorage.setItem(BACKUP_SIGNAL, makeId());
  }

  async function stopBackup(message) {
    var token = backupRecord && backupRecord.token;
    stopLocalBackup(message);
    if (!backupSupported || !backupRecord) return;
    try {
      await withBoardLock(async function () {
        var current = await backupStore(false);
        if (!current || current.token !== token) return;
        backupRecord = { handle: current.handle, token: makeId(), enabled: false };
        await backupStore(true, backupRecord);
        signalBackupChange();
      }, true);
      setBackupStatus(message);
    } catch (error) {
      setBackupStatus(message + "（停止設定を保存できません: " + error.message + "）");
    }
  }

  function scheduleBackup() {
    if (!backupRunning) return;
    window.clearTimeout(backupTimer);
    setBackupStatus("保存待ち");
    backupTimer = window.setTimeout(writeBackup, 1000);
  }

  async function writeBackup() {
    backupTimer = null;
    if (!backupRunning) return;
    var token = backupRecord.token;
    try {
      await withBoardLock(async function () {
        var current = await backupStore(false);
        if (!backupRunning || !current || !current.enabled || current.token !== token) {
          stopLocalBackup("停止: 別タブで設定が変更されました");
          return;
        }
        if (!storageAvailable || storageDamaged || !window.localStorage.getItem(STORAGE_KEY)) throw new Error("ブラウザ内の保存データを確認できません。インポートで復旧してください。");
        readLatestState(false);
        if (await current.handle.queryPermission({ mode: "readwrite" }) !== "granted") throw new Error("書き込み権限がありません。設定の「自動バックアップを開始」から許可してください。");
        setBackupStatus("保存中");
        var content = JSON.stringify(state, null, 2);
        if (new Blob([content]).size > 10 * 1024 * 1024) throw new Error("バックアップが上限10MBを超えています。手動エクスポートで保管してください。");
        var stream = await current.handle.createWritable();
        try {
          await stream.write(content);
          await stream.close();
        } catch (error) {
          await stream.abort().catch(function () { /* The stream may already be closed. */ });
          throw error;
        }
        setBackupStatus("保存済み " + new Date().toLocaleTimeString("ja-JP"));
      }, true);
    } catch (error) {
      await stopBackup("失敗: " + error.message);
    }
  }

  async function resolveBackupConnect(choice) {
    if (!backupConnectResolver) return;
    if (choice && choice !== "import-only") {
      try {
        if (await backupCandidate.requestPermission({ mode: "readwrite" }) !== "granted") {
          toast("書き込み権限が許可されませんでした。開始していません。");
          return;
        }
      } catch (error) { toast("権限を取得できません: " + error.message); return; }
    }
    if (!backupConnectResolver) return;
    var resolve = backupConnectResolver;
    backupConnectResolver = null;
    backupCandidate = null;
    elements.backupConnectDialog.close();
    resolve(choice);
  }

  async function connectBackup(mode) {
    if (backupBusy || !backupSupported) return;
    backupBusy = true;
    var connectingDestination = false;
    if (mode !== "import") stopLocalBackup("保存先の確認中");
    else setBackupStatus(backupMessage);
    try {
      // Pickers and permission prompts must start from the user's click.
      var options = { types: [{ description: "Kanban JSON", accept: { "application/json": [".json"] } }] };
      var handle;
      var resumeToken = backupRecord && backupRecord.token;
      if (mode === "new") handle = await window.showSaveFilePicker(Object.assign({ suggestedName: "kanban-backup.json" }, options));
      else if (mode === "import") handle = (await window.showOpenFilePicker(options))[0];
      else {
        handle = backupRecord.handle;
        if (await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("書き込み権限が許可されませんでした。");
      }
      var expected = mode === "import" ? null : await backupStore(false);
      if (mode === "resume" && (!expected || expected.token !== resumeToken)) throw new Error("別タブで保存先が変更されました。設定を確認してください。");
      var file = await handle.getFile();
      if (file.size > 10 * 1024 * 1024) throw new Error("ファイルが大きすぎます（上限10MB）。");
      var content = await file.text();
      var incoming = null;
      var choice = "overwrite";
      if (file.size > 0 || mode !== "new") {
        var validationError = "";
        try { incoming = validateData(JSON.parse(content)); } catch (error) { validationError = error.message; }
        if (mode === "import" && validationError) throw new Error(validationError);
        await withBoardLock(function () { readLatestState(true); });
        var merged = incoming ? mergeData(state, incoming) : null;
        document.getElementById("backup-connect-title").textContent = mode === "import" ? "インポートとファイル連携" : "既存ファイルの扱い";
        elements.backupConnectMessage.textContent = handle.name + (validationError ? " はインポートできません: " + validationError : " から " + merged.added + "件を追加します（同じIDの" + merged.skipped + "件は現在のカードを優先）。");
        document.getElementById("backup-connect-explanation").textContent = mode === "import"
          ? "「取り込むだけ」は、このファイルを書き換えず、自動バックアップ先も変更しません。設定済みのバックアップがある場合は継続します。「取り込んで自動バックアップ」は、既存カードとごみ箱も含めた統合後のボード全体でこのファイルを書き換え、以後の変更も自動保存します。"
          : "インポートでは新しいIDだけを統合します。同じIDは現在のカードを優先します。どちらの操作も、確認後に現在のボードでファイルを書き換え、自動バックアップを開始します。";
        document.getElementById("backup-connect-import-only").hidden = mode !== "import";
        document.getElementById("backup-connect-overwrite").hidden = mode === "import";
        elements.backupConnectImport.textContent = mode === "import" ? "取り込んで、このファイルへ自動バックアップ" : "インポートして開始";
        elements.backupConnectImport.disabled = !incoming;
        backupCandidate = handle;
        elements.backupConnectDialog.showModal();
        document.getElementById("backup-connect-cancel").focus();
        choice = await new Promise(function (resolve) { backupConnectResolver = resolve; });
        if (!choice) { if (mode !== "import") setBackupStatus("このタブでは停止中"); return; }
        if (choice === "import-only") {
          if (await updateBoard(function () {
            merged = mergeData(state, incoming);
            state = merged.data;
          }, true)) toast(merged.added + "件を取り込みました。バックアップ先は変更していません。");
          return;
        }
      }
      connectingDestination = true;
      stopLocalBackup("接続の開始中");
      if (mode === "import") expected = await backupStore(false);
      var next = { handle: handle, token: makeId(), enabled: true };
      await withBoardLock(async function () {
        var current = await backupStore(false);
        if ((current && current.token) !== (expected && expected.token)) throw new Error("別タブで保存先が変更されました。もう一度確認してください。");
        if (await (await handle.getFile()).text() !== content) throw new Error("確認中にファイルが更新されました。もう一度確認してください。");
        readLatestState(true);
        if (!storageAvailable) throw new Error("ブラウザへの保存が利用できないため開始できません。");
        var previous = state;
        if (choice === "import") state = mergeData(state, incoming).data;
        if (!saveState()) { state = previous; throw new Error("ブラウザへの保存に失敗しました。"); }
        storageDamaged = false;
        elements.storageWarning.hidden = true;
        // Persist the destination before writing; a failed write stays visibly paused.
        await backupStore(true, next);
        backupRecord = next;
        signalBackupChange();
        backupRunning = true;
      }, true);
      render();
      await writeBackup();
    } catch (error) {
      if (mode === "import" && !connectingDestination) {
        if (error.name !== "AbortError") toast("インポートできません: " + error.message);
      } else stopLocalBackup(error.name === "AbortError" ? "このタブでは停止中（選択をキャンセル）" : "開始できません: " + error.message);
    } finally {
      backupBusy = false;
      setBackupStatus(backupMessage);
      render();
    }
  }

  async function initializeBackup() {
    var settingsLoaded = false;
    try {
      backupSupported = Boolean(window.isSecureContext && window.showSaveFilePicker && window.showOpenFilePicker && locksUsable && window.indexedDB && testStorage());
      if (!backupSupported) { setBackupStatus("この環境では利用できません（手動エクスポートは利用可能）"); return; }
      await withBoardLock(async function () {
        backupRecord = await backupStore(false);
        settingsLoaded = true;
        if (!backupRecord) { setBackupStatus("ファイルを作成するか、インポートから既存ファイルと連携できます"); return; }
        if (!backupRecord.enabled) { setBackupStatus("停止しています。開始するとファイルの内容と権限を確認します"); return; }
        if (!storageAvailable || storageDamaged || !window.localStorage.getItem(STORAGE_KEY)) {
          throw new Error("保存データが消失・破損しています。既存のバックアップは書き換えず停止します。インポートで復旧してください。");
        }
        readLatestState(false);
        if (await backupRecord.handle.queryPermission({ mode: "readwrite" }) !== "granted") {
          setBackupStatus("書き込み権限の確認が必要です。設定の「自動バックアップを開始」から許可してください");
          return;
        }
        backupRunning = true;
      }, true);
      if (backupRunning) {
        render();
        scheduleBackup();
      }
    } catch (error) {
      if (settingsLoaded) await stopBackup("自動再開できません: " + error.message);
      else {
        backupSupported = false;
        setBackupStatus("設定を読み込めません: " + error.message);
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
      syncStateFromBoard(draggedId);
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
    originalDraft = { title: card.title, description: card.description, snapshot: JSON.stringify(card) };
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

  elements.trashAllButton.addEventListener("click", async function () {
    var cards = state.cards.filter(function (card) { return card.deletedAt === null; });
    document.querySelector(".more-menu").removeAttribute("open");
    if (!cards.length) return;
    var accepted = await askConfirm("すべてごみ箱へ移動しますか？", cards.length + "件のカードをボードからごみ箱へ移動します。", "移動する");
    if (!accepted) return;
    var selectedIds = new Set(cards.map(function (card) { return card.id; }));
    if (await updateBoard(function () {
      var timestamp = now();
      state.cards.filter(function (card) { return selectedIds.has(card.id) && card.deletedAt === null; })
        .forEach(function (card) { card.deletedAt = timestamp; card.updatedAt = timestamp; });
    })) toast("確認したカードをごみ箱へ移動しました");
  });

  elements.confirmOk.addEventListener("click", function () { resolveConfirm(true); });
  elements.confirmCancel.addEventListener("click", function () { resolveConfirm(false); });
  elements.confirmDialog.addEventListener("cancel", function (event) {
    event.preventDefault();
    resolveConfirm(false);
  });

  elements.exportButton.addEventListener("click", exportBoard);
  elements.importButton.addEventListener("click", function () {
    if (backupBusy) return;
    if (backupSupported) connectBackup("import");
    else elements.importInput.click();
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

  elements.backupSettingsButton.addEventListener("click", function () {
    document.querySelector(".more-menu").removeAttribute("open");
    elements.backupDialog.showModal();
  });
  elements.backupAction.addEventListener("click", async function () {
    if (backupBusy || !backupSupported) return;
    if (!backupRunning) {
      await connectBackup(backupRecord ? "resume" : "new");
      return;
    }
    backupBusy = true;
    await stopBackup("停止中");
    backupBusy = false;
    setBackupStatus(backupMessage);
  });
  document.getElementById("backup-connect-cancel").addEventListener("click", function () { resolveBackupConnect(null); });
  elements.backupConnectImport.addEventListener("click", function () { resolveBackupConnect("import"); });
  document.getElementById("backup-connect-import-only").addEventListener("click", function () { resolveBackupConnect("import-only"); });
  document.getElementById("backup-connect-overwrite").addEventListener("click", function () { resolveBackupConnect("overwrite"); });
  elements.backupConnectDialog.addEventListener("cancel", function (event) { event.preventDefault(); resolveBackupConnect(null); });
  installBackdropDismiss(elements.backupDialog, function () { if (!backupBusy) elements.backupDialog.close(); });
  window.addEventListener("storage", async function (event) {
    if (event.key === STORAGE_KEY || event.key === null) refreshBoard();
    if ((event.key === BACKUP_SIGNAL || event.key === null) && backupSupported) {
      try {
        await withBoardLock(async function () {
          var current = await backupStore(false);
          if (!current || !backupRecord || current.token !== backupRecord.token) {
            stopLocalBackup("別タブで設定が変更されました。このタブでは停止中");
            backupRecord = current;
            setBackupStatus(backupMessage);
          }
        });
      } catch (error) { stopLocalBackup("設定を再取得できません: " + error.message); }
    }
  });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) refreshBoard(); });
  window.addEventListener("pageshow", function (event) { if (event.persisted) refreshBoard(); });
  window.addEventListener("beforeunload", function (event) {
    if (backupRunning && (backupTimer !== null || backupMessage === "保存中" || backupMessage === "保存待ち")) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  initializeTheme();
  loadState();
  render();
  initializeBackup();
}());
