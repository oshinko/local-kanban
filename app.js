(function () {
  "use strict";

  var STORAGE_KEY = "simple-kanban:data";
  var THEME_KEY = "simple-kanban:theme";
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
      }
    } catch (error) {
      showStorageWarning("保存データを読み込めませんでした。インポートから保管済みのJSONファイルを読み込んでください。");
      storageAvailable = false;
    }
  }

  function saveState() {
    normalizeOrders(state.cards);
    if (!storageAvailable) {
      return false;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (error) {
      storageAvailable = false;
      showStorageWarning("保存に失敗しました。この画面を閉じる前にエクスポートしてください。");
      return false;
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
    STATUSES.forEach(function (status) {
      var list = document.querySelector('[data-list="' + status + '"]');
      var cards = activeCards(status);
      list.replaceChildren();
      cards.forEach(function (card) { list.appendChild(createCardNode(card)); });
      var count = document.querySelector('[data-count="' + status + '"]');
      count.textContent = String(cards.length);
      count.setAttribute("aria-label", cards.length + "件");
    });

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

    function finish(shouldCreate) {
      if (finished) return;
      if (activeAddFinisher === finish) activeAddFinisher = null;
      var title = input.value.trim();
      if (shouldCreate && title) {
        finished = true;
        var timestamp = now();
        state.cards.push({
          id: makeId(),
          title: title,
          description: "",
          status: status,
          order: activeCards(status).length,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null
        });
        saveState();
        render();
        toast("カードを追加しました");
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
    originalDraft = { title: card.title, description: card.description };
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

  function commitCardEditor(destination) {
    var card = findCard(activeCardId);
    if (!card) return false;
    var title = elements.cardTitleInput.value.trim();
    if (!title) {
      elements.titleError.hidden = false;
      elements.cardTitleInput.setAttribute("aria-invalid", "true");
      elements.cardTitleInput.focus();
      return false;
    }
    var changed = title !== card.title || elements.cardDescriptionInput.value !== card.description;
    card.title = title;
    card.description = elements.cardDescriptionInput.value;
    if (destination && destination !== card.status) {
      card.status = destination;
      card.order = activeCards(destination).length;
      changed = true;
    }
    if (changed) card.updatedAt = now();
    saveState();
    elements.cardDialog.close();
    activeCardId = null;
    originalDraft = null;
    render();
    if (destination) toast("「" + STATUS_LABELS[destination] + "」へ移動しました");
    return true;
  }

  function cancelCardEditor() {
    if (activeCardId && originalDraft) {
      elements.cardTitleInput.value = originalDraft.title;
      elements.cardDescriptionInput.value = originalDraft.description;
    }
    elements.cardDialog.close();
    activeCardId = null;
    originalDraft = null;
  }

  function moveToTrash(id) {
    var card = findCard(id);
    if (!card || card.deletedAt !== null) return;
    card.deletedAt = now();
    card.updatedAt = card.deletedAt;
    saveState();
    render();
    toast("カードをごみ箱へ移動しました");
  }

  function restoreCard(id) {
    var card = findCard(id);
    if (!card || card.deletedAt === null) return;
    card.deletedAt = null;
    card.order = activeCards(card.status).length;
    card.updatedAt = now();
    saveState();
    render();
    renderTrash();
    toast("「" + STATUS_LABELS[card.status] + "」へ復元しました");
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
        state.cards = state.cards.filter(function (itemCard) { return itemCard.id !== card.id; });
        saveState();
        render();
        renderTrash();
        toast("カードを完全に削除しました");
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
      syncStateFromBoard();
      toast("カードを移動しました");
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

  function syncStateFromBoard() {
    var timestamp = now();
    document.querySelectorAll(".card-list").forEach(function (list) {
      var status = list.dataset.list;
      Array.from(list.querySelectorAll(".card")).forEach(function (node, order) {
        var card = findCard(node.dataset.id);
        if (card && (card.status !== status || card.order !== order)) {
          card.status = status;
          card.order = order;
          card.updatedAt = timestamp;
        }
      });
    });
    saveState();
    render();
  }

  function exportBoard() {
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
      var merged = mergeData(state, incoming);
      if (!merged.added) {
        toast("追加するカードはありません（重複 " + merged.skipped + "件）");
        return;
      }
      var accepted = await askConfirm(
        "カードをインポートしますか？",
        merged.added + "件を追加します（ごみ箱のカードを含む）。同じIDの" + merged.skipped + "件はスキップし、現在の内容を保持します。",
        "インポートする"
      );
      if (!accepted) return;
      merged = mergeData(state, incoming);
      state = merged.data;
      if (!storageAvailable && testStorage()) {
        storageAvailable = true;
        elements.storageWarning.hidden = true;
      }
      saveState();
      render();
      toast(merged.added + "件をインポートしました（重複 " + merged.skipped + "件をスキップ）");
    } catch (error) {
      toast(error instanceof Error ? error.message : "JSONファイルを読み込めませんでした");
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
      syncStateFromBoard();
      toast("カードを移動しました");
    });
  });

  elements.cardTitleInput.addEventListener("input", clearTitleError);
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
    var count = trashedCards().length;
    if (!count) return;
    var accepted = await askConfirm("ごみ箱を空にしますか？", count + "件のカードを完全に削除します。この操作は取り消せません。", "空にする");
    if (!accepted) return;
    state.cards = state.cards.filter(function (card) { return card.deletedAt === null; });
    saveState();
    render();
    renderTrash();
    toast("ごみ箱を空にしました");
  });

  elements.trashAllButton.addEventListener("click", async function () {
    var cards = state.cards.filter(function (card) { return card.deletedAt === null; });
    document.querySelector(".more-menu").removeAttribute("open");
    if (!cards.length) return;
    var accepted = await askConfirm("すべてごみ箱へ移動しますか？", cards.length + "件のカードをボードからごみ箱へ移動します。", "移動する");
    if (!accepted) return;
    var timestamp = now();
    cards.forEach(function (card) { card.deletedAt = timestamp; card.updatedAt = timestamp; });
    saveState();
    render();
    toast("すべてのカードをごみ箱へ移動しました");
  });

  elements.confirmOk.addEventListener("click", function () { resolveConfirm(true); });
  elements.confirmCancel.addEventListener("click", function () { resolveConfirm(false); });
  elements.confirmDialog.addEventListener("cancel", function (event) {
    event.preventDefault();
    resolveConfirm(false);
  });

  elements.exportButton.addEventListener("click", exportBoard);
  elements.importButton.addEventListener("click", function () { elements.importInput.click(); });
  elements.importInput.addEventListener("change", async function () {
    await importFromFile(elements.importInput.files[0]);
    elements.importInput.value = "";
  });

  elements.themeButton.addEventListener("click", function () {
    var next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    try { window.localStorage.setItem(THEME_KEY, next); } catch (error) { /* Theme persistence is optional. */ }
  });

  initializeTheme();
  loadState();
  render();
}());
