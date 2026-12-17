(function () {
  "use strict";

  var STORAGE_KEY = "local-kanban:data";
  var THEME_KEY = "local-kanban:theme";
  var DESCRIPTION_VIEW_KEY = "local-kanban:description-view";
  var LEGACY_STORAGE_KEY = "simple-kanban:data";
  var LEGACY_THEME_KEY = "simple-kanban:theme";
  var DATA_VERSION = "0.1";
  var MAX_LANES = 10;
  var MAX_LANE_NAME_LENGTH = 80;
  var DEFAULT_LANE_COLOR = "#e5845c";
  var LANE_COLORS = new Map([
    [DEFAULT_LANE_COLOR, { label: "オレンジ", token: "todo" }],
    ["#4f83b6", { label: "青", token: "doing" }],
    ["#5a967a", { label: "緑", token: "done" }],
    ["#9776bd", { label: "紫", token: "lane-purple" }],
    ["#c3963e", { label: "黄", token: "lane-yellow" }],
    ["#80909e", { label: "グレー", token: "lane-gray" }]
  ]);
  var DEFAULT_LANES = [
    { id: "todo", name: "ToDo", color: DEFAULT_LANE_COLOR },
    { id: "doing", name: "Doing", color: "#4f83b6" },
    { id: "done", name: "Done", color: "#5a967a" }
  ];

  var state = { version: DATA_VERSION, lanes: DEFAULT_LANES.slice(), cards: [] };
  var editingLaneId = null;
  var storageAvailable = false;
  var activeCardId = null;
  var descriptionPreviewEnabled = false;
  var originalDraft = null;
  var draggedId = null;
  var dragDropped = false;
  var confirmResolver = null;
  var activeAddFinisher = null;
  var touchDrag = null;
  var suppressClickId = null;

  var elements = {
    board: document.querySelector(".board"),
    laneTemplate: document.getElementById("lane-template"),
    laneAddButton: document.getElementById("lane-add-button"),
    laneDialog: document.getElementById("lane-dialog"),
    laneForm: document.getElementById("lane-form"),
    laneDialogTitle: document.getElementById("lane-dialog-title"),
    laneNameInput: document.getElementById("lane-name-input"),
    laneColorSelect: document.getElementById("lane-color-select"),
    laneColorSwatch: document.getElementById("lane-color-swatch"),
    laneError: document.getElementById("lane-error"),
    laneMoveFieldset: document.getElementById("lane-move-fieldset"),
    laneMoveLeft: document.getElementById("lane-move-left"),
    laneMoveRight: document.getElementById("lane-move-right"),
    lanePosition: document.getElementById("lane-position"),
    laneDeleteButton: document.getElementById("lane-delete-button"),
    laneDeleteHint: document.getElementById("lane-delete-hint"),
    laneSubmitButton: document.getElementById("lane-submit-button"),
    moveButtons: document.getElementById("card-move-buttons"),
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
    cardDescriptionPreview: document.getElementById("card-description-preview"),
    descriptionPreviewToggle: document.getElementById("description-preview-toggle"),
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

  function readStoredValue(key, legacyKey, decode) {
    var storage = window.localStorage;
    var saved = storage.getItem(key);
    if (saved !== null) return decode(saved);

    var legacy = storage.getItem(legacyKey);
    if (legacy === null) return null;
    var value = decode(legacy);
    if (value !== null) {
      try {
        storage.setItem(key, legacy);
        storage.removeItem(legacyKey);
      } catch (error) { /* Keep the readable value when storage cannot complete the move. */ }
    }
    return value;
  }

  function showStorageWarning(message) {
    elements.storageWarning.hidden = false;
    if (message) {
      elements.storageWarning.querySelector("span").textContent = message;
    }
  }

  function normalizeOrders(cards, lanes) {
    lanes.forEach(function (lane) {
      cards
        .filter(function (card) { return card.deletedAt === null && card.status === lane.id; })
        .sort(function (a, b) { return a.order - b.order; })
        .forEach(function (card, index) { card.order = index; });
    });
    return cards;
  }

  function isValidLaneName(name) {
    return name.length > 0 && name.length <= MAX_LANE_NAME_LENGTH && !/[\r\n]/.test(name);
  }

  function validateData(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("データ全体の形式が正しくありません。");
    }
    if (input.version !== DATA_VERSION && !(Number.isInteger(input.version) && input.version > 0)) {
      throw new Error("対応していないバージョンのJSONファイルです。");
    }
    var sourceLanes = Object.hasOwn(input, "lanes") ? input.lanes : DEFAULT_LANES;
    if (!Array.isArray(sourceLanes) || sourceLanes.length < 1 || sourceLanes.length > MAX_LANES) {
      throw new Error("レーンの一覧は1〜" + MAX_LANES + "列で指定してください。");
    }
    var laneIds = new Set();
    var lanes = sourceLanes.map(function (lane, index) {
      if (!lane || typeof lane.id !== "string" || !lane.id.trim() || laneIds.has(lane.id) ||
          typeof lane.name !== "string" || !isValidLaneName(lane.name.trim())) {
        throw new Error((index + 1) + "列目のレーンIDまたは名前が正しくありません。");
      }
      laneIds.add(lane.id);
      var color = typeof lane.color === "string" ? lane.color.toLowerCase() : lane.color;
      if (!Object.hasOwn(lane, "color")) {
        color = DEFAULT_LANES.find(function (item) { return item.id === lane.id; })?.color || DEFAULT_LANE_COLOR;
      }
      if (!LANE_COLORS.has(color)) throw new Error((index + 1) + "列目のレーンの色が正しくありません。");
      return { id: lane.id, name: lane.name.trim(), color: color };
    });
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
      if (!laneIds.has(source.status)) {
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

    return { version: DATA_VERSION, lanes: lanes, cards: normalizeOrders(cards, lanes) };
  }

  function loadState() {
    storageAvailable = testStorage();
    if (!storageAvailable) {
      showStorageWarning("この画面を閉じる前にエクスポートしてください。");
    }
    try {
      var saved = readStoredValue(STORAGE_KEY, LEGACY_STORAGE_KEY, function (value) {
        return validateData(JSON.parse(value));
      });
      if (saved) state = saved;
    } catch (error) {
      showStorageWarning("保存データを読み込めませんでした。インポートから保管済みのJSONファイルを読み込んでください。");
      storageAvailable = false;
    }
  }

  function saveState() {
    normalizeOrders(state.cards, state.lanes);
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

  function findLane(id) {
    return state.lanes.find(function (lane) { return lane.id === id; });
  }

  function applyLaneColor(element, color) {
    var token = LANE_COLORS.get(color).token;
    element.style.setProperty("--accent", "var(--" + token + ")");
    element.style.setProperty("--accent-soft", "var(--" + token + "-soft)");
  }

  function laneDeletionReason(id) {
    if (state.lanes.length === 1) return "レーンは1列以上必要です。";
    if (state.cards.some(function (card) { return card.status === id && card.deletedAt === null; })) {
      return "カードを移動すると、このレーンを削除できます。";
    }
    if (state.cards.some(function (card) { return card.status === id; })) {
      return "このレーンに復元できるカードがごみ箱に残っています。";
    }
    return "";
  }

  function openLaneEditor(lane) {
    if (activeAddFinisher) activeAddFinisher(true);
    editingLaneId = lane ? lane.id : null;
    var reason = lane ? laneDeletionReason(lane.id) : "";
    elements.laneDialogTitle.textContent = lane ? "レーンを編集" : "レーンを追加";
    elements.laneNameInput.value = lane ? lane.name : "";
    elements.laneColorSelect.value = lane ? lane.color : DEFAULT_LANE_COLOR;
    applyLaneColor(elements.laneColorSwatch, elements.laneColorSelect.value);
    elements.laneNameInput.removeAttribute("aria-invalid");
    elements.laneError.hidden = true;
    elements.laneDeleteButton.hidden = !lane;
    elements.laneDeleteButton.disabled = !lane || Boolean(reason);
    elements.laneDeleteHint.hidden = !reason;
    elements.laneDeleteHint.textContent = reason;
    elements.laneSubmitButton.hidden = Boolean(lane);
    renderLanePosition();
    elements.laneDialog.showModal();
    elements.laneNameInput.focus();
    elements.laneNameInput.select();
  }

  function confirmLaneAndClose() {
    if (editingLaneId === null && !elements.laneNameInput.value.trim()) {
      elements.laneDialog.close();
      return;
    }
    commitLaneEditor(false);
  }

  function commitLaneEditor(remove) {
    if (remove && editingLaneId === null) return;
    var name = elements.laneNameInput.value.trim();
    var lane = findLane(editingLaneId);
    var reason = "";
    if (editingLaneId && !lane) reason = "対象のレーンが見つかりません。レーン編集を開き直してください。";
    else if (remove && lane) reason = laneDeletionReason(lane.id);
    else if (!lane && state.lanes.length >= MAX_LANES) reason = "レーンは" + MAX_LANES + "列までです。";
    elements.laneNameInput.removeAttribute("aria-invalid");
    if (!remove && !isValidLaneName(name)) {
      reason = "レーン名を1〜" + MAX_LANE_NAME_LENGTH + "文字で入力してください。";
      elements.laneNameInput.setAttribute("aria-invalid", "true");
      elements.laneNameInput.focus();
    }
    if (reason) {
      elements.laneError.textContent = reason;
      elements.laneError.hidden = false;
      return;
    }

    var lanes;
    var focusId;
    var color = elements.laneColorSelect.value;
    if (remove) {
      var index = state.lanes.indexOf(lane);
      focusId = (state.lanes[index + 1] || state.lanes[index - 1]).id;
      lanes = state.lanes.filter(function (item) { return item !== lane; });
    } else if (lane) {
      focusId = lane.id;
      lanes = state.lanes.map(function (item) { return item === lane ? { id: lane.id, name: name, color: color } : item; });
    } else {
      focusId = makeId();
      lanes = state.lanes.concat({ id: focusId, name: name, color: color });
    }
    if (!saveLaneChanges(lanes)) return;
    elements.laneDialog.close();
    render();
    var focusedLane = Array.from(elements.board.children).find(function (section) { return section.dataset.status === focusId; });
    focusedLane.querySelector(".lane-edit-button").focus();
  }

  function saveLaneChanges(lanes) {
    var previousLanes = state.lanes;
    state.lanes = lanes;
    if (storageAvailable && !saveState()) {
      state.lanes = previousLanes;
      elements.laneError.textContent = "ブラウザへの保存に失敗しました。レーンの変更は確定していません。";
      elements.laneError.hidden = false;
      return false;
    }
    return true;
  }

  function renderLanePosition() {
    var index = state.lanes.indexOf(findLane(editingLaneId));
    elements.laneMoveFieldset.hidden = index === -1;
    elements.laneMoveLeft.disabled = index <= 0;
    elements.laneMoveRight.disabled = index === -1 || index === state.lanes.length - 1;
    elements.lanePosition.textContent = index === -1 ? "" : "左から" + (index + 1) + "番目（全" + state.lanes.length + "列）";
  }

  function moveLane(offset) {
    var index = state.lanes.indexOf(findLane(editingLaneId));
    var destination = index + offset;
    if (index === -1 || destination < 0 || destination >= state.lanes.length) return;

    var focusedButton = document.activeElement;
    var lanes = state.lanes.slice();
    lanes[index] = lanes[destination];
    lanes[destination] = state.lanes[index];
    if (!saveLaneChanges(lanes)) return;
    elements.laneError.hidden = true;
    elements.laneNameInput.removeAttribute("aria-invalid");
    render();
    if (focusedButton === elements.laneMoveLeft && focusedButton.disabled) elements.laneMoveRight.focus();
    if (focusedButton === elements.laneMoveRight && focusedButton.disabled) elements.laneMoveLeft.focus();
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
    var laneNodes = new Map(Array.from(elements.board.children, function (section) {
      return [section.dataset.status, section];
    }));
    laneNodes.forEach(function (section, id) {
      if (!findLane(id)) section.remove();
    });
    state.lanes.forEach(function (lane, index) {
      var section = laneNodes.get(lane.id) || createLaneNode(lane.id);
      applyLaneColor(section, lane.color);
      if (section !== elements.board.children[index]) elements.board.insertBefore(section, elements.board.children[index] || null);
      var title = section.querySelector("h2");
      title.textContent = lane.name;
      title.title = lane.name;
      section.setAttribute("aria-label", lane.name);
      section.querySelector(".lane-edit-button").setAttribute("aria-label", "レーンを編集: " + lane.name);
      var list = section.querySelector(".card-list");
      var cards = activeCards(lane.id);
      list.replaceChildren();
      cards.forEach(function (card) { list.appendChild(createCardNode(card)); });
      var count = section.querySelector(".lane-count");
      count.textContent = String(cards.length);
      count.setAttribute("aria-label", cards.length + "件");
    });
    elements.laneAddButton.disabled = state.lanes.length >= MAX_LANES;
    if (elements.laneDialog.open) renderLanePosition();

    var trashLength = trashedCards().length;
    elements.trashCount.textContent = String(trashLength);
    elements.trashCount.hidden = trashLength === 0;
    elements.emptyTrashButton.disabled = trashLength === 0;
    elements.trashAllButton.disabled = state.cards.every(function (card) { return card.deletedAt !== null; });
    if (elements.trashDialog.open) renderTrash();
  }

  function openAddForm(list) {
    if (activeAddFinisher) activeAddFinisher(true);
    var status = list.dataset.list;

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
      if (shouldCreate && title && findLane(status)) {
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
    setDescriptionPreview(descriptionPreviewEnabled);
    elements.cardIdInput.value = card.id;
    elements.cardInfo.open = false;
    clearTitleError();
    var destinations = state.lanes.filter(function (lane) { return lane.id !== card.status; });
    elements.moveButtons.replaceChildren(...destinations.map(function (lane) {
      var button = document.createElement("button");
      button.type = "button";
      button.textContent = lane.name + "へ";
      button.addEventListener("click", function () { commitCardEditor(lane.id); });
      return button;
    }));
    elements.moveButtons.parentElement.hidden = destinations.length === 0;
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
    var destinationLane = destination ? findLane(destination) : null;
    if (destination && !destinationLane) return false;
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
    if (destinationLane) toast("「" + destinationLane.name + "」へ移動しました");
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

  function setDescriptionPreview(show) {
    var preview = elements.cardDescriptionPreview;
    var description = elements.cardDescriptionInput;
    preview.replaceChildren();
    if (show) {
      if (description.value.trim()) renderMarkdown(preview, description.value);
      else preview.textContent = "説明はありません。";
    }
    preview.hidden = !show;
    description.hidden = show;
    elements.descriptionPreviewToggle.setAttribute("aria-checked", String(show));
  }

  var markdownInlineTokens = new RegExp([
    /\\(?<escaped>[\\\x60*_\[\]()!#<>~+.-])/.source,
    /<[^<>]*>|\x60{2,}|\*{3,}|_{3,}|~{3,}/.source,
    /\x60(?<code>[^\x60]+)\x60(?!\x60)/.source,
    /(?<image>!)?\[(?<label>[^\[\]]*)\]\((?<destination>[^()\s<>]+)\)/.source,
    /\*\*(?<strong>[^*]+)\*\*(?!\*)|__(?<strongUnderscore>[^_]+)__(?![\w_])/.source,
    /~~(?<deleted>[^\s~](?:[^~]*[^\s~])?)~~(?!~)/.source,
    /\*(?<emphasis>[^*]+)\*(?!\*)|_(?<emphasisUnderscore>[^_]+)_(?![\w_])/.source
  ].join("|"), "g");

  function appendMarkdownInline(parent, text) {
    var end = 0;
    for (var match of text.matchAll(markdownInlineTokens)) {
      parent.append(text.slice(end, match.index));
      end = match.index + match[0].length;
      var parts = match.groups;
      var node;
      if (parts.destination !== undefined) {
        var url = markdownUrl(parts.destination, Boolean(parts.image));
        if (!url) {
          parent.append(match[0]);
          continue;
        }
        if (parts.image) {
          parent.append(createMarkdownImage(url, parts.label));
          continue;
        }
        node = document.createElement("a");
        node.href = url;
        node.target = "_blank";
        node.rel = "noopener noreferrer";
        node.textContent = parts.label || url;
      } else if (parts.code !== undefined) {
        node = document.createElement("code");
        node.textContent = parts.code;
      } else if (parts.deleted !== undefined) {
        node = document.createElement("del");
        node.textContent = parts.deleted;
      } else if (parts.strong !== undefined || (parts.strongUnderscore !== undefined && !/\w/.test(text.charAt(match.index - 1)))) {
        node = document.createElement("strong");
        node.textContent = parts.strong ?? parts.strongUnderscore;
      } else if (parts.emphasis !== undefined || (parts.emphasisUnderscore !== undefined && !/\w/.test(text.charAt(match.index - 1)))) {
        node = document.createElement("em");
        node.textContent = parts.emphasis ?? parts.emphasisUnderscore;
      } else {
        parent.append(parts.escaped ?? match[0]);
        continue;
      }
      parent.append(node);
    }
    parent.append(text.slice(end));
  }

  function markdownUrl(destination, image) {
    if (!/^https?:\/\//i.test(destination)) return null;
    try {
      var url = new URL(destination);
      return image && url.protocol !== "https:" ? null : url.href;
    } catch (error) {
      return null;
    }
  }

  function createMarkdownImage(url, alt) {
    var container = document.createElement("span");
    container.className = "markdown-image";
    var description = document.createElement("span");
    description.textContent = alt || "画像";
    var button = document.createElement("button");
    button.className = "secondary-button";
    button.type = "button";
    button.textContent = "画像を表示";
    if (alt) button.setAttribute("aria-label", "画像を表示: " + alt);
    var status = document.createElement("span");
    status.setAttribute("role", "status");
    container.append(description, button, status);
    button.addEventListener("click", function () {
      if (button.getAttribute("aria-disabled") === "true") return;
      button.setAttribute("aria-disabled", "true");
      status.textContent = "読み込み中…";
      var image = document.createElement("img");
      image.alt = alt;
      image.referrerPolicy = "no-referrer";
      image.decoding = "async";
      image.addEventListener("load", function () {
        var hadFocus = document.activeElement === button;
        image.tabIndex = -1;
        container.replaceChildren(image);
        if (hadFocus) image.focus({ preventScroll: true });
      }, { once: true });
      image.addEventListener("error", function () {
        status.textContent = "画像を読み込めませんでした。";
        button.removeAttribute("aria-disabled");
      }, { once: true });
      image.src = url;
    });
    return container;
  }

  function markdownIndent(whitespace, column) {
    for (var character of whitespace) {
      column += character === "\t" ? 4 - column % 4 : 1;
    }
    return column;
  }

  function appendMarkdownListItem(parent, lists, indent, marker, spacing, text) {
    while (lists.length && indent < lists[lists.length - 1].indent) lists.pop();
    var current = lists[lists.length - 1];
    var tag = /^\d/.test(marker) ? "ol" : "ul";
    var nested = current && indent >= current.contentIndent;
    if (!current || nested || current.node.localName !== tag) {
      if (current && !nested) lists.pop();
      var enclosing = lists[lists.length - 1];
      var list = document.createElement(tag);
      if (tag === "ol") list.start = parseInt(marker, 10);
      (enclosing ? enclosing.item : parent).append(list);
      current = { node: list, indent: indent };
      lists.push(current);
    }

    var row = document.createElement("li");
    var task = /^\[([ xX])\](?:[ \t]+|$)/.exec(text);
    if (task) {
      row.className = "markdown-task";
      var checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = task[1] !== " ";
      checkbox.disabled = true;
      checkbox.setAttribute("aria-label", "タスクの完了状態");
      row.append(checkbox, " ");
      text = text.slice(task[0].length);
    }
    appendMarkdownInline(row, text);
    current.node.append(row);
    current.item = row;
    current.contentIndent = markdownIndent(spacing, indent + marker.length);
  }

  function renderMarkdown(parent, markdown) {
    var lines = markdown.replace(/\r\n?/g, "\n").split("\n");
    var quoteMarker = /^ {0,3}>[ \t]?(.*)$/;
    var paragraph = null;
    var lists = [];

    for (var index = 0; index < lines.length; index++) {
      var line = lines[index];
      if (!line.trim()) {
        paragraph = null;
        continue;
      }
      var leading = /^[ \t]*/.exec(line)[0];
      var indent = markdownIndent(leading, 0);
      var separator = /^ {0,3}(?:-(?:[ \t]*-){2,}|\*(?:[ \t]*\*){2,}|_(?:[ \t]*_){2,})[ \t]*$/.test(line);
      var item = separator ? null : /^([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(line.slice(leading.length));
      if (item && (indent < 4 || lists.length)) {
        appendMarkdownListItem(parent, lists, indent, item[1], item[2], item[3]);
        paragraph = null;
        continue;
      }

      var fence = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
      var heading = /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(line);
      var quote = parent.localName !== "blockquote" && quoteMarker.exec(line);

      if (fence) {
        var body = [];
        var closing = new RegExp("^ {0,3}" + fence[1][0] + "{" + fence[1].length + ",}[ \\t]*$");
        while (++index < lines.length && !closing.test(lines[index])) body.push(lines[index]);
        var pre = document.createElement("pre");
        var code = document.createElement("code");
        code.textContent = body.join("\n");
        pre.append(code);
        parent.append(pre);
      } else if (heading) {
        var title = document.createElement("h" + heading[1].length);
        appendMarkdownInline(title, heading[2].replace(/[ \t]+#+[ \t]*$/, ""));
        parent.append(title);
      } else if (quote) {
        var quoteLines = [quote[1]];
        while (index + 1 < lines.length && (quote = quoteMarker.exec(lines[index + 1]))) {
          quoteLines.push(quote[1]);
          index++;
        }
        var blockquote = document.createElement("blockquote");
        renderMarkdown(blockquote, quoteLines.join("\n"));
        parent.append(blockquote);
      } else if (separator) {
        parent.append(document.createElement("hr"));
      } else {
        while (lists.length && indent < lists[lists.length - 1].contentIndent) lists.pop();
        if (lists.length) {
          var current = lists[lists.length - 1].item;
          current.append(document.createElement("br"));
          appendMarkdownInline(current, line.slice(leading.length));
          continue;
        }
        if (!paragraph) {
          paragraph = document.createElement("p");
          parent.append(paragraph);
        } else {
          paragraph.append(document.createElement("br"));
        }
        appendMarkdownInline(paragraph, line);
        continue;
      }

      paragraph = null;
      lists.length = 0;
    }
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
    toast("「" + findLane(card.status).name + "」へ復元しました");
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
      meta.textContent = formatDate(card.deletedAt) + " に削除 · " + findLane(card.status).name;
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
    document.querySelectorAll(".lane.is-over").forEach(function (lane) { lane.classList.remove("is-over"); });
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
    var lane = document.elementFromPoint(event.clientX, event.clientY)?.closest(".lane");
    document.querySelectorAll(".lane").forEach(function (candidate) {
      candidate.classList.toggle("is-over", candidate === lane);
    });
    if (lane && placeDraggedCard(touchDrag.node, lane.querySelector(".card-list"), event.clientY)) {
      // Moving the card in the DOM can release the handle's pointer capture.
      touchDrag.handle.setPointerCapture(event.pointerId);
    }
  }

  function endTouchDrag(event, shouldCommit) {
    if (!touchDrag || touchDrag.pointerId !== event.pointerId) return;
    var wasActive = touchDrag.active;
    var id = touchDrag.id;
    var lane = wasActive && shouldCommit && document.elementFromPoint(event.clientX, event.clientY)?.closest(".lane");
    if (lane) placeDraggedCard(touchDrag.node, lane.querySelector(".card-list"), event.clientY);
    if (touchDrag.ghost) touchDrag.ghost.remove();
    touchDrag.node.classList.remove("is-dragging");
    document.querySelectorAll(".lane.is-over").forEach(function (section) { section.classList.remove("is-over"); });
    touchDrag = null;
    if (!wasActive) return;

    suppressClickId = id;
    window.setTimeout(function () {
      if (suppressClickId === id) suppressClickId = null;
    }, 450);
    if (lane) {
      syncStateFromBoard();
      toast("カードを移動しました");
    } else {
      render();
    }
  }

  function placeDraggedCard(card, list, y) {
    var bounds = list.getBoundingClientRect();
    var before = null;
    if (y < bounds.top) before = list.querySelector(".card:not(.is-dragging)");
    else if (y <= bounds.bottom) before = dragBeforeElement(list, y);
    if (card.parentElement === list && card.nextElementSibling === before) return false;
    list.insertBefore(card, before);
    return true;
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
    normalizeOrders(state.cards, state.lanes);
    var content = JSON.stringify(state, null, 2);
    var blob = new Blob([content], { type: "application/json;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    var date = new Date();
    var localDate = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
    link.href = url;
    link.download = "local-kanban-" + localDate + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast("エクスポートしました");
  }

  function mergeData(current, incoming) {
    var cards = current.cards.map(function (card) { return Object.assign({}, card); });
    var hasDefaultLanes = function (data) {
      return data.lanes.length === DEFAULT_LANES.length && data.lanes.every(function (lane, index) {
        var initial = DEFAULT_LANES[index];
        return lane.id === initial.id && lane.name === initial.name && lane.color === initial.color;
      });
    };
    var knownIds = new Set(cards.map(function (card) { return card.id; }));
    var additions = incoming.cards.filter(function (card) { return !knownIds.has(card.id); });
    var usedLaneIds = new Set(additions.map(function (card) { return card.status; }));
    var knownLaneIds = new Set(current.lanes.map(function (lane) { return lane.id; }));
    var restoreLanes = cards.length === 0 && hasDefaultLanes(current) && !hasDefaultLanes(incoming);
    var lanes = restoreLanes ? incoming.lanes : current.lanes.concat(incoming.lanes.filter(function (lane) {
      return usedLaneIds.has(lane.id) && !knownLaneIds.has(lane.id);
    }));
    if (lanes.length > MAX_LANES) throw new Error("インポートするとレーンが" + MAX_LANES + "列を超えます。");
    var nextOrders = new Map(lanes.map(function (lane) {
      return [lane.id, cards.filter(function (card) { return card.status === lane.id && card.deletedAt === null; }).length];
    }));
    additions.sort(function (a, b) { return a.order - b.order; }).forEach(function (source) {
      var card = Object.assign({}, source);
      if (card.deletedAt === null) {
        card.order = nextOrders.get(card.status);
        nextOrders.set(card.status, card.order + 1);
      }
      cards.push(card);
    });
    return {
      data: { version: DATA_VERSION, lanes: lanes, cards: cards },
      added: additions.length,
      skipped: incoming.cards.length - additions.length,
      lanesChanged: restoreLanes || lanes.length !== current.lanes.length
    };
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
      if (!merged.added && !merged.lanesChanged) {
        toast("追加するカードはありません（重複 " + merged.skipped + "件）");
        return;
      }
      var accepted = await askConfirm(
        "ボードをインポートしますか？",
        merged.added + "件を追加します（ごみ箱のカードを含む）。同じIDの" + merged.skipped + "件はスキップします。" +
          (merged.lanesChanged ? " レーン構成も更新します。" : ""),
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
      return readStoredValue(THEME_KEY, LEGACY_THEME_KEY, function (saved) {
        return saved === "light" || saved === "dark" ? saved : null;
      });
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

  function createLaneNode(id) {
    var section = elements.laneTemplate.content.firstElementChild.cloneNode(true);
    section.dataset.status = id;
    var list = section.querySelector(".card-list");
    list.dataset.list = id;
    section.querySelector(".add-card-button").addEventListener("click", function () { openAddForm(list); });
    section.querySelector(".lane-edit-button").addEventListener("click", function () { openLaneEditor(findLane(id)); });
    section.addEventListener("dragover", function (event) {
      if (!draggedId) return;
      event.preventDefault();
      section.classList.add("is-over");
      var dragging = document.querySelector('.card[data-id="' + CSS.escape(draggedId) + '"]');
      if (!dragging) return;
      placeDraggedCard(dragging, list, event.clientY);
    });
    section.addEventListener("dragleave", function (event) {
      if (!section.contains(event.relatedTarget)) section.classList.remove("is-over");
    });
    section.addEventListener("drop", function (event) {
      if (!draggedId) return;
      var dragging = document.querySelector('.card[data-id="' + CSS.escape(draggedId) + '"]');
      if (!dragging) return;
      event.preventDefault();
      placeDraggedCard(dragging, list, event.clientY);
      dragDropped = true;
      draggedId = null;
      section.classList.remove("is-over");
      syncStateFromBoard();
      toast("カードを移動しました");
    });
    return section;
  }

  elements.laneAddButton.addEventListener("click", function () { openLaneEditor(null); });
  LANE_COLORS.forEach(function (preset, color) {
    var option = document.createElement("option");
    option.value = color;
    option.textContent = preset.label;
    elements.laneColorSelect.appendChild(option);
  });
  elements.laneColorSelect.addEventListener("change", function () {
    applyLaneColor(elements.laneColorSwatch, elements.laneColorSelect.value);
  });
  elements.laneForm.addEventListener("submit", function (event) {
    event.preventDefault();
    commitLaneEditor(false);
  });
  document.getElementById("lane-close-button").addEventListener("click", confirmLaneAndClose);
  elements.laneDeleteButton.addEventListener("click", function () { commitLaneEditor(true); });
  elements.laneMoveLeft.addEventListener("click", function () { moveLane(-1); });
  elements.laneMoveRight.addEventListener("click", function () { moveLane(1); });
  installBackdropDismiss(elements.laneDialog, confirmLaneAndClose);

  elements.cardTitleInput.addEventListener("input", clearTitleError);
  elements.descriptionPreviewToggle.addEventListener("click", function () {
    descriptionPreviewEnabled = !descriptionPreviewEnabled;
    setDescriptionPreview(descriptionPreviewEnabled);
    try {
      window.localStorage.setItem(DESCRIPTION_VIEW_KEY, descriptionPreviewEnabled ? "preview" : "edit");
    } catch (error) { /* Keep the selected view for this page when storage is unavailable. */ }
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
  try {
    descriptionPreviewEnabled = window.localStorage.getItem(DESCRIPTION_VIEW_KEY) === "preview";
  } catch (error) { /* The initial view is edit when storage is unavailable. */ }
  loadState();
  render();
}());
