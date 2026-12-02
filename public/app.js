/**
 * Terra AI — Frontend Application Logic
 * ------------------------------------------------------------
 * Manages:
 *  - Multi-chat persistence in localStorage (grouped by date, searchable)
 *  - Sending messages with up to 5 attached photos/files to /api/chat
 *  - "+" menu: upload files or take a picture with the camera
 *  - Sharing a conversation (copy, share sheet, WhatsApp, email, .txt)
 *  - Safe Markdown rendering (headings, lists, tables, code blocks)
 *  - Web Speech API voice input & speech synthesis output
 *  - Multilingual support (English, Kannada, Hindi, Telugu, Tamil, Marathi)
 *  - Light/dark theme toggle (dark by default)
 */

(() => {
  "use strict";

  /* ------------------------------------------------------------------------
     Storage Keys, Limits & State
     ------------------------------------------------------------------------ */
  const STORAGE_KEYS = {
    CHATS: "terra_ai_chats_v1",
    ACTIVE_ID: "terra_ai_active_chat_v1",
    THEME: "terra_ai_theme_v2", // dark by default
    LANGUAGE: "terra_ai_language_v1"
  };

  // Attachment rules (the server enforces the same limits)
  const MAX_FILES = 5;
  const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per file
  const MAX_TOTAL_BYTES = 12 * 1024 * 1024; // 12 MB for all files in one message
  const ALLOWED_FILE_TYPES = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/pdf",
    "text/plain"
  ];
  const DEFAULT_CHAT_TITLE = "New chat";
  const HISTORY_GROUPS = ["Today", "Yesterday", "Previous 7 days", "Last 30 days", "Older"];

  let chats = [];
  let activeChatId = null;
  let historyQuery = "";
  let isGenerating = false;
  let ttsEnabled = false;
  let recognition = null;
  let isListening = false;
  let lastFailedHistory = null; // Stores payload for Retry on API error

  // Files chosen by the user but not sent yet
  let pendingAttachments = []; // [{ id, name, mimeType, size, data, thumb }]
  let attachmentSeq = 0;

  // Full file data for messages sent in this browser session.
  // Kept in memory only (files are too big for localStorage), keyed by message timestamp.
  const attachmentStore = new Map(); // timestamp -> [{ mimeType, data }]

  // Live camera stream while the "Take a picture" window is open
  let cameraStream = null;

  /* ------------------------------------------------------------------------
     DOM References
     ------------------------------------------------------------------------ */
  const el = {
    sidebar: document.getElementById("sidebar"),
    sidebarBackdrop: document.getElementById("sidebarBackdrop"),
    openSidebarBtn: document.getElementById("openSidebarBtn"),
    closeSidebarBtn: document.getElementById("closeSidebarBtn"),
    newChatBtn: document.getElementById("newChatBtn"),
    historyList: document.getElementById("historyList"),
    historySearch: document.getElementById("historySearch"),

    mainPanel: document.querySelector(".main-panel"),
    shareBtn: document.getElementById("shareBtn"),
    moreBtn: document.getElementById("moreBtn"),
    moreMenu: document.getElementById("moreMenu"),
    ttsToggleBtn: document.getElementById("ttsToggleBtn"),
    ttsWave: document.getElementById("ttsWave"),
    ttsStatus: document.getElementById("ttsStatus"),
    downloadBtn: document.getElementById("downloadBtn"),
    clearBtn: document.getElementById("clearBtn"),
    themeToggleBtn: document.getElementById("themeToggleBtn"),
    sunIcon: document.getElementById("sunIcon"),
    moonIcon: document.getElementById("moonIcon"),

    chatContainer: document.getElementById("chatContainer"),
    welcomeSection: document.getElementById("welcomeSection"),
    suggestionChips: document.getElementById("suggestionChips"),
    messagesList: document.getElementById("messagesList"),

    chatForm: document.getElementById("chatForm"),
    messageInput: document.getElementById("messageInput"),
    sendBtn: document.getElementById("sendBtn"),
    micBtn: document.getElementById("micBtn"),
    languageSelect: document.getElementById("languageSelect"),
    plusBtn: document.getElementById("plusBtn"),
    plusMenu: document.getElementById("plusMenu"),
    uploadMenuItem: document.getElementById("uploadMenuItem"),
    cameraMenuItem: document.getElementById("cameraMenuItem"),
    fileInput: document.getElementById("fileInput"),
    attachmentPreview: document.getElementById("attachmentPreview"),
    voiceStatus: document.getElementById("voiceStatus"),
    voiceStatusText: document.getElementById("voiceStatusText"),

    confirmModal: document.getElementById("confirmModal"),
    cancelClearBtn: document.getElementById("cancelClearBtn"),
    confirmClearBtn: document.getElementById("confirmClearBtn"),

    shareModal: document.getElementById("shareModal"),
    shareCopyBtn: document.getElementById("shareCopyBtn"),
    shareNativeBtn: document.getElementById("shareNativeBtn"),
    shareWhatsAppBtn: document.getElementById("shareWhatsAppBtn"),
    shareEmailBtn: document.getElementById("shareEmailBtn"),
    shareDownloadBtn: document.getElementById("shareDownloadBtn"),
    closeShareBtn: document.getElementById("closeShareBtn"),

    cameraModal: document.getElementById("cameraModal"),
    cameraVideo: document.getElementById("cameraVideo"),
    captureBtn: document.getElementById("captureBtn"),
    cancelCameraBtn: document.getElementById("cancelCameraBtn"),
    switchCameraBtn: document.getElementById("switchCameraBtn"),

    scrollDownBtn: document.getElementById("scrollDownBtn"),

    toast: document.getElementById("toast")
  };

  /* ------------------------------------------------------------------------
     Icons used by attachments
     ------------------------------------------------------------------------ */
  const FILE_ICON_SVG = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path>
      <path d="M14 3v5h5"></path>
      <path d="M9 13h6"></path>
      <path d="M9 17h4"></path>
    </svg>`;

  const CLOSE_ICON_SVG = `
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18"></line>
      <line x1="6" y1="6" x2="18" y2="18"></line>
    </svg>`;

  /* ------------------------------------------------------------------------
     Initialization
     ------------------------------------------------------------------------ */
  function init() {
    loadTheme();
    loadLanguage();
    loadChats();
    bindEvents();
    renderHistory();
    renderActiveChat();

    // Show "Share via..." only where the browser has a share sheet (most phones)
    if (navigator.share) el.shareNativeBtn.classList.remove("hidden");
  }

  /* ------------------------------------------------------------------------
     Theme Management (Light / Dark)
     ------------------------------------------------------------------------ */
  function loadTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME) || "dark";
    applyTheme(saved);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(STORAGE_KEYS.THEME, theme);
    const isDark = theme === "dark";
    el.sunIcon.classList.toggle("hidden", !isDark);
    el.moonIcon.classList.toggle("hidden", isDark);

    // Keep the phone's browser bar in step with the theme
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isDark ? "#090c12" : "#eef2fa");
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme");
    applyTheme(current === "dark" ? "light" : "dark");
  }

  /* ------------------------------------------------------------------------
     Language Selection
     ------------------------------------------------------------------------ */
  function loadLanguage() {
    const savedLang = localStorage.getItem(STORAGE_KEYS.LANGUAGE);
    if (savedLang) {
      el.languageSelect.value = savedLang;
    }
  }

  function getSelectedLanguage() {
    const option = el.languageSelect.options[el.languageSelect.selectedIndex];
    return {
      name: el.languageSelect.value,
      bcp47: option?.dataset?.bcp || "en-IN"
    };
  }

  /* ------------------------------------------------------------------------
     Popover menus ("+" menu and "more" menu)
     ------------------------------------------------------------------------ */
  function closeMenus() {
    [
      [el.plusBtn, el.plusMenu],
      [el.moreBtn, el.moreMenu]
    ].forEach(([btn, menu]) => {
      menu.classList.add("hidden");
      btn.setAttribute("aria-expanded", "false");
    });
  }

  function toggleMenu(btn, menu) {
    const willOpen = menu.classList.contains("hidden");
    closeMenus();
    if (willOpen) {
      menu.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
    }
  }

  /* ------------------------------------------------------------------------
     Chat History Persistence (localStorage)
     ------------------------------------------------------------------------ */
  function createChatObject() {
    const now = new Date().toISOString();
    return {
      id: "chat_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
      title: DEFAULT_CHAT_TITLE,
      createdAt: now,
      updatedAt: now,
      messages: []
    };
  }

  function loadChats() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CHATS);
      chats = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(chats)) chats = [];
    } catch {
      chats = [];
    }

    // Older versions saved a single "attachment"; convert it to the "attachments" list
    chats.forEach((chat) => {
      if (!Array.isArray(chat.messages)) chat.messages = [];
      chat.messages.forEach((msg) => {
        if (msg.attachment && !msg.attachments) {
          msg.attachments = [msg.attachment];
        }
        delete msg.attachment;
      });
    });

    if (chats.length === 0) {
      const first = createChatObject();
      chats.push(first);
      activeChatId = first.id;
      saveChats();
      return;
    }

    const savedActive = localStorage.getItem(STORAGE_KEYS.ACTIVE_ID);
    const exists = chats.some((c) => c.id === savedActive);
    activeChatId = exists ? savedActive : chats[0].id;
  }

  function saveChats() {
    try {
      localStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(chats));
      localStorage.setItem(STORAGE_KEYS.ACTIVE_ID, activeChatId || "");
    } catch {
      showToast("Browser storage is full. Delete some old chats to keep saving.");
    }
  }

  function getActiveChat() {
    return chats.find((c) => c.id === activeChatId) || null;
  }

  // Frees the in-memory file data that belongs to a chat's messages
  function forgetAttachmentsOf(chat) {
    if (!chat) return;
    chat.messages.forEach((m) => attachmentStore.delete(m.timestamp));
  }

  function startNewChat() {
    if (isGenerating) return;
    stopSpeech();
    const existingEmpty = chats.find((c) => c.messages.length === 0);
    if (existingEmpty) {
      activeChatId = existingEmpty.id;
    } else {
      const fresh = createChatObject();
      chats.unshift(fresh);
      activeChatId = fresh.id;
    }
    clearPendingAttachments();
    saveChats();
    renderHistory();
    renderActiveChat();
    closeSidebar();
    el.messageInput.focus();
  }

  function openChat(chatId) {
    if (isGenerating || chatId === activeChatId) {
      closeSidebar();
      return;
    }
    stopSpeech();
    activeChatId = chatId;
    clearPendingAttachments();
    saveChats();
    renderHistory();
    renderActiveChat();
    closeSidebar();
  }

  function deleteChat(chatId) {
    if (isGenerating) return;
    forgetAttachmentsOf(chats.find((c) => c.id === chatId));
    chats = chats.filter((c) => c.id !== chatId);
    if (chats.length === 0) {
      const fresh = createChatObject();
      chats.push(fresh);
      activeChatId = fresh.id;
    } else if (activeChatId === chatId) {
      activeChatId = chats[0].id;
    }
    saveChats();
    renderHistory();
    renderActiveChat();
    showToast("Chat deleted");
  }

  // Which sidebar group (Today, Yesterday...) a chat belongs to
  function getHistoryGroup(iso) {
    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfDay(new Date()) - startOfDay(new Date(iso))) / 86400000);
    if (diffDays <= 0) return "Today";
    if (diffDays === 1) return "Yesterday";
    if (diffDays <= 7) return "Previous 7 days";
    if (diffDays <= 30) return "Last 30 days";
    return "Older";
  }

  function createHistoryItem(chat) {
    const item = document.createElement("div");
    item.className = "history-item" + (chat.id === activeChatId ? " active" : "");
    item.setAttribute("role", "listitem");

    const meta = document.createElement("div");
    meta.className = "history-meta";

    const title = document.createElement("div");
    title.className = "history-title";
    title.textContent = chat.title;

    const date = document.createElement("div");
    date.className = "history-date";
    date.textContent = formatShortDate(chat.updatedAt || chat.createdAt);

    meta.appendChild(title);
    meta.appendChild(date);

    const delBtn = document.createElement("button");
    delBtn.className = "history-delete-btn";
    delBtn.type = "button";
    delBtn.title = "Delete chat";
    delBtn.setAttribute("aria-label", `Delete ${chat.title}`);
    delBtn.innerHTML = `
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="3 6 5 6 21 6"></polyline>
        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
      </svg>`;

    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteChat(chat.id);
    });

    item.addEventListener("click", () => openChat(chat.id));
    item.appendChild(meta);
    item.appendChild(delBtn);
    return item;
  }

  function renderHistory() {
    el.historyList.innerHTML = "";

    const query = historyQuery.trim().toLowerCase();
    const visible = chats
      .filter((c) => !query || String(c.title).toLowerCase().includes(query))
      .sort(
        (a, b) =>
          new Date(b.updatedAt || b.createdAt).getTime() -
          new Date(a.updatedAt || a.createdAt).getTime()
      );

    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.textContent = query ? "No chats match your search." : "No saved chats yet.";
      el.historyList.appendChild(empty);
      return;
    }

    HISTORY_GROUPS.forEach((groupName) => {
      const inGroup = visible.filter(
        (c) => getHistoryGroup(c.updatedAt || c.createdAt) === groupName
      );
      if (inGroup.length === 0) return;

      const label = document.createElement("div");
      label.className = "history-group-label";
      label.textContent = groupName;
      el.historyList.appendChild(label);

      inGroup.forEach((chat) => el.historyList.appendChild(createHistoryItem(chat)));
    });
  }

  /* ------------------------------------------------------------------------
     Rendering Messages & Welcome Screen
     ------------------------------------------------------------------------ */
  function renderActiveChat() {
    const chat = getActiveChat();
    el.messagesList.innerHTML = "";

    if (!chat || chat.messages.length === 0) {
      el.welcomeSection.classList.remove("hidden");
      updateScrollButton();
      return;
    }

    el.welcomeSection.classList.add("hidden");
    chat.messages.forEach((msg) => appendMessageBubble(msg));
    scrollToBottom();
  }

  // Builds the photos/files block shown inside a sent message
  function buildBubbleAttachments(list) {
    const wrap = document.createElement("div");
    wrap.className = "bubble-attachments";

    list.forEach((attachment) => {
      if (attachment.thumb) {
        const img = document.createElement("img");
        img.className = "bubble-attachment-img";
        img.src = attachment.thumb;
        img.alt = attachment.name || "Attached photo";
        wrap.appendChild(img);
      } else {
        const box = document.createElement("div");
        box.className = "bubble-attachment-file";
        box.innerHTML = FILE_ICON_SVG;
        const name = document.createElement("span");
        name.textContent = attachment.name || "Attached file";
        box.appendChild(name);
        wrap.appendChild(box);
      }
    });

    return wrap;
  }

  function appendMessageBubble(msg) {
    const row = document.createElement("div");
    row.className = `message-row ${msg.role}`;

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = msg.role === "user" ? "You" : "T";

    const wrap = document.createElement("div");
    wrap.className = "bubble-wrap";

    const bubble = document.createElement("div");
    bubble.className = "bubble" + (msg.role === "assistant" ? " markdown-body" : "");

    if (msg.role === "assistant") {
      bubble.innerHTML = renderMarkdown(msg.text);
      attachCopyListeners(bubble);
    } else if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
      bubble.appendChild(buildBubbleAttachments(msg.attachments));
      const textBlock = document.createElement("div");
      textBlock.textContent = msg.text;
      bubble.appendChild(textBlock);
    } else {
      bubble.textContent = msg.text;
    }

    const time = document.createElement("div");
    time.className = "msg-time";
    time.textContent = formatTime(msg.timestamp);

    wrap.appendChild(bubble);
    wrap.appendChild(time);

    if (msg.role === "assistant") {
      row.appendChild(avatar);
      row.appendChild(wrap);
    } else {
      row.appendChild(wrap);
      row.appendChild(avatar);
    }

    el.messagesList.appendChild(row);
    return row;
  }

  function showTypingIndicator() {
    const row = document.createElement("div");
    row.id = "typingIndicator";
    row.className = "message-row assistant";
    row.innerHTML = `
      <div class="avatar">T</div>
      <div class="bubble-wrap">
        <div class="bubble">
          <div class="typing-dots" aria-label="Terra AI is typing">
            <span></span><span></span><span></span>
          </div>
        </div>
      </div>`;
    el.messagesList.appendChild(row);
    scrollToBottom();
  }

  function removeTypingIndicator() {
    const indicator = document.getElementById("typingIndicator");
    if (indicator) indicator.remove();
  }

  function showErrorBubble(message) {
    removeErrorBubble();
    const row = document.createElement("div");
    row.id = "errorBubbleRow";
    row.className = "message-row assistant";

    row.innerHTML = `
      <div class="avatar">!</div>
      <div class="bubble-wrap">
        <div class="error-bubble">
          <div><strong>Oops!</strong> ${escapeHtml(message)}</div>
          <div class="error-bubble-actions">
            <button id="retryBtn" class="btn btn-primary" type="button">Retry</button>
          </div>
        </div>
      </div>`;

    el.messagesList.appendChild(row);
    document.getElementById("retryBtn").addEventListener("click", retryLastRequest);
    scrollToBottom();
  }

  function removeErrorBubble() {
    const err = document.getElementById("errorBubbleRow");
    if (err) err.remove();
  }

  /* ------------------------------------------------------------------------
     Photo & File Attachments (up to 5 per message)
     ------------------------------------------------------------------------ */
  function openFilePicker() {
    if (isGenerating) return;
    el.fileInput.click();
  }

  // Works out a safe MIME type, even if the browser leaves file.type empty
  function resolveMimeType(file) {
    if (ALLOWED_FILE_TYPES.includes(file.type)) return file.type;
    const name = (file.name || "").toLowerCase();
    if (name.endsWith(".txt")) return "text/plain";
    if (name.endsWith(".pdf")) return "application/pdf";
    if (name.endsWith(".png")) return "image/png";
    if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
    if (name.endsWith(".webp")) return "image/webp";
    return null;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Could not read file"));
      reader.readAsDataURL(file);
    });
  }

  // Small preview image (also saved with the chat so it still shows after a reload)
  function makeThumbnail(dataUrl, maxSize = 240) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.75));
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fileTypeLabel(mimeType) {
    if (mimeType === "application/pdf") return "PDF";
    if (mimeType === "text/plain") return "Text file";
    return "Photo";
  }

  // Checks the count and size limits; shows a message and returns false if a limit is hit
  function canAddAttachment(name, size) {
    if (pendingAttachments.length >= MAX_FILES) {
      showToast(`You can attach up to ${MAX_FILES} files per message.`);
      return false;
    }
    if (size > MAX_FILE_BYTES) {
      showToast(`"${name}" is over 10 MB. Please choose a smaller file.`);
      return false;
    }
    const total = pendingAttachments.reduce((sum, a) => sum + a.size, 0);
    if (total + size > MAX_TOTAL_BYTES) {
      showToast("Files can total up to 12 MB per message. Remove one or choose smaller files.");
      return false;
    }
    return true;
  }

  // Adds one or more files (from the picker, drag-and-drop or paste)
  async function addFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    for (const file of files) {
      const mimeType = resolveMimeType(file);
      if (!mimeType) {
        showToast(`"${file.name}" is not supported. Please use PNG, JPG, WEBP, PDF or TXT.`);
        continue;
      }
      if (!canAddAttachment(file.name, file.size)) {
        if (pendingAttachments.length >= MAX_FILES) break;
        continue;
      }

      try {
        const dataUrl = await readFileAsDataUrl(file);
        const data = String(dataUrl).split(",")[1] || "";
        if (!data) throw new Error("Empty file");

        const thumb = mimeType.startsWith("image/") ? await makeThumbnail(dataUrl) : null;
        pendingAttachments.push({
          id: ++attachmentSeq,
          name: file.name || "file",
          mimeType,
          size: file.size,
          data,
          thumb
        });
        renderAttachmentPreview();
      } catch {
        showToast(`Could not read "${file.name}". Please try again.`);
      }
    }
  }

  function handleFileInputChange() {
    const files = Array.from(el.fileInput.files || []);
    el.fileInput.value = ""; // lets the same file be chosen again later
    addFiles(files);
  }

  function renderAttachmentPreview() {
    const box = el.attachmentPreview;
    box.innerHTML = "";

    if (pendingAttachments.length === 0) {
      box.classList.add("hidden");
      return;
    }

    box.classList.remove("hidden");

    pendingAttachments.forEach((attachment) => {
      const item = document.createElement("div");
      item.className = "attachment-item";

      if (attachment.thumb) {
        const img = document.createElement("img");
        img.className = "attachment-thumb";
        img.src = attachment.thumb;
        img.alt = "";
        item.appendChild(img);
      } else {
        const icon = document.createElement("div");
        icon.className = "attachment-icon";
        icon.innerHTML = FILE_ICON_SVG;
        item.appendChild(icon);
      }

      const info = document.createElement("div");
      info.className = "attachment-info";

      const name = document.createElement("div");
      name.className = "attachment-name";
      name.textContent = attachment.name;

      const meta = document.createElement("div");
      meta.className = "attachment-meta";
      meta.textContent = `${fileTypeLabel(attachment.mimeType)}, ${formatFileSize(attachment.size)}`;

      info.appendChild(name);
      info.appendChild(meta);
      item.appendChild(info);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "attachment-remove";
      removeBtn.title = "Remove";
      removeBtn.setAttribute("aria-label", `Remove ${attachment.name}`);
      removeBtn.innerHTML = CLOSE_ICON_SVG;
      removeBtn.addEventListener("click", () => removeAttachment(attachment.id));
      item.appendChild(removeBtn);

      box.appendChild(item);
    });
  }

  function removeAttachment(id) {
    pendingAttachments = pendingAttachments.filter((a) => a.id !== id);
    renderAttachmentPreview();
  }

  function clearPendingAttachments() {
    pendingAttachments = [];
    renderAttachmentPreview();
  }

  /* ------------------------------------------------------------------------
     Camera: Take a Picture
     ------------------------------------------------------------------------ */
  function isCameraOpen() {
    return !el.cameraModal.classList.contains("hidden");
  }

  async function openCamera() {
    if (isGenerating) return;
    if (pendingAttachments.length >= MAX_FILES) {
      showToast(`You can attach up to ${MAX_FILES} files per message.`);
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast("The camera is not available here. Use Chrome or Edge on localhost or HTTPS.");
      return;
    }
    el.cameraModal.classList.remove("hidden");
    const started = await startCameraStream();
    if (!started) closeCamera();
  }

  // deviceId is optional; without it the phone's back camera (or the laptop webcam) is used
  async function startCameraStream(deviceId) {
    stopCameraStream();
    const isTouch = window.matchMedia("(pointer: coarse)").matches;
    const sizeHints = { width: { ideal: 1280 }, height: { ideal: 720 } };
    const video = deviceId
      ? { deviceId: { exact: deviceId }, ...sizeHints }
      : { facingMode: { ideal: isTouch ? "environment" : "user" }, ...sizeHints };

    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      el.cameraVideo.srcObject = cameraStream;

      const settings = cameraStream.getVideoTracks()[0]?.getSettings() || {};
      const facing = settings.facingMode;
      const mirrored = facing ? facing === "user" : !isTouch;
      el.cameraVideo.classList.toggle("mirrored", mirrored);

      await el.cameraVideo.play().catch(() => {});

      // Show "Switch camera" only when there is more than one camera
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cameras = devices.filter((d) => d.kind === "videoinput");
      el.switchCameraBtn.classList.toggle("hidden", cameras.length < 2);
      return true;
    } catch (err) {
      showToast(cameraErrorMessage(err));
      return false;
    }
  }

  function cameraErrorMessage(err) {
    switch (err && err.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Camera access was blocked. Allow the camera in the address bar and try again.";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "No camera was found on this device.";
      case "NotReadableError":
      case "TrackStartError":
        return "The camera is being used by another app. Close it and try again.";
      default:
        return "Could not start the camera. Please try again.";
    }
  }

  function stopCameraStream() {
    if (cameraStream) {
      cameraStream.getTracks().forEach((track) => track.stop());
      cameraStream = null;
    }
    el.cameraVideo.srcObject = null;
  }

  function closeCamera() {
    stopCameraStream();
    el.cameraModal.classList.add("hidden");
  }

  async function switchCamera() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((d) => d.kind === "videoinput");
    if (cameras.length < 2) return;

    const currentId = cameraStream?.getVideoTracks()[0]?.getSettings().deviceId;
    const index = cameras.findIndex((c) => c.deviceId === currentId);
    const next = cameras[(index + 1) % cameras.length];
    await startCameraStream(next.deviceId);
  }

  function capturePhoto() {
    const video = el.cameraVideo;
    if (!video.videoWidth || !video.videoHeight) {
      showToast("The camera is still starting. Try again in a second.");
      return;
    }

    // Keep the photo a sensible size (longest side 1600 px)
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          showToast("Could not take the picture. Please try again.");
          return;
        }

        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const name = `photo-${stamp}.jpg`;
        if (!canAddAttachment(name, blob.size)) return;

        try {
          const dataUrl = await readFileAsDataUrl(blob);
          const data = String(dataUrl).split(",")[1] || "";
          if (!data) throw new Error("Empty photo");

          const thumb = await makeThumbnail(dataUrl);
          pendingAttachments.push({
            id: ++attachmentSeq,
            name,
            mimeType: "image/jpeg",
            size: blob.size,
            data,
            thumb
          });
          renderAttachmentPreview();
          closeCamera();
          el.messageInput.focus();
        } catch {
          showToast("Could not save the picture. Please try again.");
        }
      },
      "image/jpeg",
      0.9
    );
  }

  /* ------------------------------------------------------------------------
     Sending Messages to /api/chat
     ------------------------------------------------------------------------ */
  async function handleSend(e) {
    if (e) e.preventDefault();
    if (isGenerating) return;

    const typedText = el.messageInput.value.trim();
    if (!typedText && pendingAttachments.length === 0) {
      showToast("Type a question or attach a file first.");
      return;
    }

    if (isListening) stopVoiceInput();

    const chat = getActiveChat();
    if (!chat) return;

    removeErrorBubble();
    el.welcomeSection.classList.add("hidden");

    const files = pendingAttachments;

    // Files with no question get a default request
    const defaultQuestion =
      files.length > 1
        ? "Please describe these files and summarise the key points of each."
        : "Please describe this and summarise the key points.";
    const text = typedText || defaultQuestion;

    const userMsg = {
      role: "user",
      text,
      timestamp: new Date().toISOString()
    };

    if (files.length > 0) {
      userMsg.attachments = files.map((f) => ({
        name: f.name,
        mimeType: f.mimeType,
        size: f.size,
        thumb: f.thumb
      }));
      attachmentStore.set(
        userMsg.timestamp,
        files.map((f) => ({ mimeType: f.mimeType, data: f.data }))
      );
    }

    chat.messages.push(userMsg);
    if (chat.messages.length === 1) {
      let titleSource = typedText;
      if (!titleSource && files.length > 0) {
        titleSource = files.length > 1 ? `${files[0].name} +${files.length - 1} more` : files[0].name;
      }
      titleSource = titleSource || text;
      chat.title = titleSource.length > 42 ? titleSource.slice(0, 42) + "..." : titleSource;
    }
    chat.updatedAt = new Date().toISOString();

    saveChats();
    renderHistory();
    appendMessageBubble(userMsg);

    el.messageInput.value = "";
    autoResizeTextarea();
    clearPendingAttachments();
    scrollToBottom();

    await requestBotReply(buildPayload(chat.messages));
  }

  // Turns saved messages into the payload for the server.
  // Only the most recent set of attachments still held in memory is sent with its data,
  // so follow-up questions about the same files keep working during this session.
  function buildPayload(conversationMessages) {
    let lastWithData = -1;
    conversationMessages.forEach((m, i) => {
      if (Array.isArray(m.attachments) && m.attachments.length && attachmentStore.has(m.timestamp)) {
        lastWithData = i;
      }
    });

    return conversationMessages.map((m, i) => {
      const item = { role: m.role, text: m.text };

      if (Array.isArray(m.attachments) && m.attachments.length > 0) {
        if (i === lastWithData) {
          const stored = attachmentStore.get(m.timestamp);
          item.attachments = m.attachments.map((a, idx) => ({
            name: a.name,
            mimeType: stored[idx].mimeType,
            data: stored[idx].data
          }));
        } else {
          const names = m.attachments.map((a) => `"${a.name}"`).join(", ");
          item.text += `\n\n[The user attached these files here: ${names}.]`;
        }
      }
      return item;
    });
  }

  function setBusy(busy) {
    isGenerating = busy;
    el.sendBtn.disabled = busy;
    el.plusBtn.disabled = busy;
    if (busy) closeMenus();
  }

  async function requestBotReply(payload) {
    setBusy(true);
    lastFailedHistory = payload;
    showTypingIndicator();

    try {
      const { name: language } = getSelectedLanguage();
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: payload,
          language
        })
      });

      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      if (!response.ok) {
        throw new Error(data?.error || "Unable to get a response from Terra AI.");
      }
      if (!data || typeof data.reply !== "string") {
        throw new Error("Terra AI sent back an unexpected response. Please try again.");
      }

      const botMsg = {
        role: "assistant",
        text: data.reply,
        timestamp: new Date().toISOString()
      };

      const chat = getActiveChat();
      if (chat) {
        chat.messages.push(botMsg);
        chat.updatedAt = new Date().toISOString();
        saveChats();
        renderHistory();
      }

      removeTypingIndicator();
      appendMessageBubble(botMsg);
      scrollToBottom();
      lastFailedHistory = null;

      if (ttsEnabled) {
        speakText(botMsg.text);
      }
    } catch (err) {
      removeTypingIndicator();
      showErrorBubble(err.message || "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function retryLastRequest() {
    if (isGenerating || !lastFailedHistory) return;
    removeErrorBubble();
    await requestBotReply(lastFailedHistory);
  }

  /* ------------------------------------------------------------------------
     Voice Input (Web Speech API) & Speech Output (SpeechSynthesis)
     ------------------------------------------------------------------------ */
  function toggleVoiceInput() {
    if (isListening) {
      stopVoiceInput();
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast("Voice input is not supported in this browser. Try Chrome or Edge.");
      return;
    }

    const { name, bcp47 } = getSelectedLanguage();
    recognition = new SpeechRecognition();
    recognition.lang = bcp47;
    recognition.interimResults = true;
    recognition.continuous = false;

    const existingText = el.messageInput.value.trim();

    recognition.onstart = () => {
      isListening = true;
      el.micBtn.classList.add("listening");
      el.voiceStatus.classList.remove("hidden");
      el.voiceStatusText.textContent = `Listening in ${name} (${bcp47})...`;
    };

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      el.messageInput.value = existingText ? `${existingText} ${transcript.trim()}` : transcript.trim();
      autoResizeTextarea();
    };

    recognition.onerror = (event) => {
      stopVoiceInput();
      if (event.error !== "aborted") {
        showToast(`Voice input error: ${event.error}`);
      }
    };

    recognition.onend = () => {
      stopVoiceInput();
      el.messageInput.focus();
    };

    recognition.start();
  }

  function stopVoiceInput() {
    isListening = false;
    el.micBtn.classList.remove("listening");
    el.voiceStatus.classList.add("hidden");
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Ignore already-stopped recognition
      }
      recognition = null;
    }
  }

  function toggleTTS() {
    if (!("speechSynthesis" in window)) {
      showToast("Text-to-speech is not supported in this browser.");
      return;
    }
    ttsEnabled = !ttsEnabled;
    el.ttsToggleBtn.classList.toggle("active", ttsEnabled);
    el.ttsToggleBtn.setAttribute("aria-pressed", String(ttsEnabled));
    el.ttsToggleBtn.title = ttsEnabled ? "Read replies aloud (On)" : "Read replies aloud (Off)";
    el.ttsStatus.textContent = ttsEnabled ? "On" : "Off";
    el.ttsWave.setAttribute("opacity", ttsEnabled ? "1" : "0.35");

    if (!ttsEnabled) {
      stopSpeech();
      showToast("Read replies aloud: Off");
    } else {
      showToast("Read replies aloud: On");
    }
  }

  function speakText(markdownText) {
    if (!("speechSynthesis" in window)) return;
    stopSpeech();
    const cleanText = stripMarkdownForSpeech(markdownText);
    if (!cleanText) return;

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = getSelectedLanguage().bcp47;
    window.speechSynthesis.speak(utterance);
  }

  function stopSpeech() {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  function stripMarkdownForSpeech(text) {
    return text
      .replace(/```[\s\S]*?```/g, " code block omitted. ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/[#>*_~\-|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* ------------------------------------------------------------------------
     Clear, Download & Share Conversation
     ------------------------------------------------------------------------ */
  function openClearModal() {
    const chat = getActiveChat();
    if (!chat || chat.messages.length === 0) {
      showToast("The current chat is already empty.");
      return;
    }
    el.confirmModal.classList.remove("hidden");
  }

  function closeClearModal() {
    el.confirmModal.classList.add("hidden");
  }

  function confirmClearChat() {
    const chat = getActiveChat();
    if (chat) {
      forgetAttachmentsOf(chat);
      chat.messages = [];
      chat.title = DEFAULT_CHAT_TITLE;
      chat.updatedAt = new Date().toISOString();
      saveChats();
      renderHistory();
      renderActiveChat();
      stopSpeech();
      showToast("Conversation cleared");
    }
    closeClearModal();
  }

  function attachmentNames(msg) {
    return Array.isArray(msg.attachments) ? msg.attachments.map((a) => a.name).join(", ") : "";
  }

  function downloadConversation() {
    const chat = getActiveChat();
    if (!chat || chat.messages.length === 0) {
      showToast("Nothing to download yet. Send a message first.");
      return;
    }

    const header = [
      "Terra AI — Conversation Transcript",
      `Title: ${chat.title}`,
      `Exported: ${new Date().toLocaleString()}`,
      "==================================================",
      ""
    ].join("\n");

    const body = chat.messages
      .map((msg) => {
        const sender = msg.role === "user" ? "User" : "Terra AI";
        const ts = new Date(msg.timestamp).toLocaleString();
        const names = attachmentNames(msg);
        const attachmentLine = names ? `[Attachments: ${names}]\n` : "";
        return `[${ts}] ${sender}:\n${attachmentLine}${msg.text}\n`;
      })
      .join("\n--------------------------------------------------\n\n");

    const blob = new Blob([header + body], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `terra-ai-chat-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("Transcript downloaded");
  }

  // Plain-text version of the chat used by Copy, WhatsApp, Email and Share
  function buildShareText(chat) {
    const lines = [`Terra AI conversation: ${chat.title}`, ""];
    chat.messages.forEach((msg) => {
      const sender = msg.role === "user" ? "You" : "Terra AI";
      const names = attachmentNames(msg);
      lines.push(`${sender}:`);
      if (names) lines.push(`[Attached: ${names}]`);
      lines.push(msg.text, "");
    });
    return lines.join("\n").trim();
  }

  // WhatsApp and email links can only carry a limited amount of text
  function shortenForLink(text, limit = 1500) {
    if (text.length <= limit) return text;
    return text.slice(0, limit).trimEnd() + "...\n\n(Shortened. Use Copy text to get the full conversation.)";
  }

  function openShareModal() {
    const chat = getActiveChat();
    if (!chat || chat.messages.length === 0) {
      showToast("Nothing to share yet. Send a message first.");
      return;
    }
    closeMenus();
    el.shareModal.classList.remove("hidden");
  }

  function closeShareModal() {
    el.shareModal.classList.add("hidden");
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for browsers that block the clipboard API
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      area.remove();
      return ok;
    }
  }

  async function shareCopy() {
    const chat = getActiveChat();
    if (!chat) return;
    const ok = await copyText(buildShareText(chat));
    showToast(ok ? "Conversation copied" : "Could not copy. Please try again.");
    if (ok) closeShareModal();
  }

  async function shareNative() {
    const chat = getActiveChat();
    if (!chat || !navigator.share) return;
    try {
      await navigator.share({
        title: `Terra AI: ${chat.title}`,
        text: buildShareText(chat)
      });
      closeShareModal();
    } catch (err) {
      // The user closing the share sheet is not an error
      if (err && err.name !== "AbortError") {
        showToast("Could not open the share sheet.");
      }
    }
  }

  function shareWhatsApp() {
    const chat = getActiveChat();
    if (!chat) return;
    const text = shortenForLink(buildShareText(chat));
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
    closeShareModal();
  }

  function shareEmail() {
    const chat = getActiveChat();
    if (!chat) return;
    const subject = encodeURIComponent(`Terra AI: ${chat.title}`);
    const body = encodeURIComponent(shortenForLink(buildShareText(chat)));
    window.location.href = `mailto:?subject=${subject}&body=${body}`;
    closeShareModal();
  }

  /* ------------------------------------------------------------------------
     Safe Markdown Renderer (Code blocks, Tables, Lists, Inline formatting)
     ------------------------------------------------------------------------ */
  function renderMarkdown(rawText) {
    const codeBlocks = [];
    // Extract fenced code blocks before HTML escaping
    const withPlaceholders = rawText.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push({ lang: lang || "code", code: code.replace(/\n$/, "") });
      return `@@CODEBLOCK_${idx}@@`;
    });

    const lines = withPlaceholders.split(/\r?\n/);
    const htmlParts = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Code block placeholder
      const codeMatch = line.trim().match(/^@@CODEBLOCK_(\d+)@@$/);
      if (codeMatch) {
        const block = codeBlocks[Number(codeMatch[1])];
        htmlParts.push(`
          <div class="code-block-wrap">
            <div class="code-block-header">
              <span>${escapeHtml(block.lang)}</span>
              <button class="copy-code-btn" type="button">Copy</button>
            </div>
            <pre><code>${escapeHtml(block.code)}</code></pre>
          </div>`);
        i++;
        continue;
      }

      // Markdown table detection
      if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
        const tableLines = [line];
        i += 2; // Skip separator row
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          tableLines.push(lines[i]);
          i++;
        }
        htmlParts.push(buildTableHtml(tableLines));
        continue;
      }

      // Headings
      const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        htmlParts.push(`<h${level}>${formatInline(headingMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      // Blockquote
      if (line.startsWith("> ")) {
        htmlParts.push(`<blockquote>${formatInline(line.slice(2))}</blockquote>`);
        i++;
        continue;
      }

      // Unordered list
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(`<li>${formatInline(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
          i++;
        }
        htmlParts.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${formatInline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
          i++;
        }
        htmlParts.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      // Blank line
      if (line.trim() === "") {
        i++;
        continue;
      }

      // Paragraph (group consecutive plain lines)
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !/^(#{1,4}\s+|>\s+|\s*[-*]\s+|\s*\d+\.\s+|@@CODEBLOCK_\d+@@)/.test(lines[i])
      ) {
        paraLines.push(formatInline(lines[i]));
        i++;
      }
      htmlParts.push(`<p>${paraLines.join("<br>")}</p>`);
    }

    // Fallback in case a placeholder appeared inline
    return htmlParts.join("").replace(/@@CODEBLOCK_(\d+)@@/g, (_, idx) => {
      const block = codeBlocks[Number(idx)];
      return `
        <div class="code-block-wrap">
          <div class="code-block-header">
            <span>${escapeHtml(block.lang)}</span>
            <button class="copy-code-btn" type="button">Copy</button>
          </div>
          <pre><code>${escapeHtml(block.code)}</code></pre>
        </div>`;
    });
  }

  function buildTableHtml(rows) {
    const parseRow = (r) =>
      r
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim());

    const headers = parseRow(rows[0]);
    const bodyRows = rows.slice(1).map(parseRow);

    const thead = `<thead><tr>${headers.map((h) => `<th>${formatInline(h)}</th>`).join("")}</tr></thead>`;
    const tbody = `<tbody>${bodyRows
      .map((cols) => `<tr>${cols.map((c) => `<td>${formatInline(c)}</td>`).join("")}</tr>`)
      .join("")}</tbody>`;

    return `<table>${thead}${tbody}</table>`;
  }

  function formatInline(text) {
    let safe = escapeHtml(text);
    // Inline code
    safe = safe.replace(/`([^`]+)`/g, `<code class="inline-code">$1</code>`);
    // Bold
    safe = safe.replace(/\*\*([^*]+)\*\*/g, `<strong>$1</strong>`);
    // Italic
    safe = safe.replace(/\*([^*]+)\*/g, `<em>$1</em>`);
    return safe;
  }

  function attachCopyListeners(container) {
    container.querySelectorAll(".copy-code-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const codeEl = btn.closest(".code-block-wrap")?.querySelector("code");
        if (!codeEl) return;
        const ok = await copyText(codeEl.textContent);
        if (ok) {
          btn.textContent = "Copied!";
          setTimeout(() => (btn.textContent = "Copy"), 1500);
        } else {
          showToast("Could not copy code.");
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
     Helpers & Event Bindings
     ------------------------------------------------------------------------ */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function formatShortDate(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function scrollToBottom() {
    el.chatContainer.scrollTop = el.chatContainer.scrollHeight;
    updateScrollButton();
  }

  // Shows the "scroll down" arrow when the user has scrolled up, away from the latest message
  function updateScrollButton() {
    const box = el.chatContainer;
    const welcomeShown = !el.welcomeSection.classList.contains("hidden");
    const distanceFromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
    el.scrollDownBtn.classList.toggle("hidden", welcomeShown || distanceFromBottom < 160);
  }

  function scrollToLatest() {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.chatContainer.scrollTo({
      top: el.chatContainer.scrollHeight,
      behavior: reduceMotion ? "auto" : "smooth"
    });
  }

  function autoResizeTextarea() {
    el.messageInput.style.height = "auto";
    el.messageInput.style.height = Math.min(el.messageInput.scrollHeight, 160) + "px";
  }

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 3200);
  }

  function openSidebar() {
    el.sidebar.classList.add("open");
    el.sidebarBackdrop.classList.add("visible");
  }

  function closeSidebar() {
    el.sidebar.classList.remove("open");
    el.sidebarBackdrop.classList.remove("visible");
  }

  function hasFiles(event) {
    return Array.from(event.dataTransfer?.types || []).includes("Files");
  }

  function bindEvents() {
    el.chatForm.addEventListener("submit", handleSend);

    // Enter sends message; Shift+Enter adds a newline
    el.messageInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        handleSend();
      }
    });

    el.messageInput.addEventListener("input", autoResizeTextarea);

    // Scroll-down arrow
    el.chatContainer.addEventListener("scroll", updateScrollButton, { passive: true });
    el.scrollDownBtn.addEventListener("click", scrollToLatest);
    window.addEventListener("resize", updateScrollButton);

    // Pasting a screenshot or image attaches it
    el.messageInput.addEventListener("paste", (e) => {
      const files = Array.from(e.clipboardData?.files || []);
      if (files.length > 0) {
        e.preventDefault();
        addFiles(files);
      }
    });

    // Suggestion chips populate input and focus cursor
    el.suggestionChips.querySelectorAll(".chip-btn").forEach((chip) => {
      chip.addEventListener("click", () => {
        el.messageInput.value = chip.dataset.prompt || "";
        autoResizeTextarea();
        el.messageInput.focus();
      });
    });

    // Sidebar
    el.newChatBtn.addEventListener("click", startNewChat);
    el.historySearch.addEventListener("input", () => {
      historyQuery = el.historySearch.value;
      renderHistory();
    });
    el.openSidebarBtn.addEventListener("click", openSidebar);
    el.closeSidebarBtn.addEventListener("click", closeSidebar);
    el.sidebarBackdrop.addEventListener("click", closeSidebar);

    // "+" menu: upload files or take a picture
    el.plusBtn.addEventListener("click", () => toggleMenu(el.plusBtn, el.plusMenu));
    el.uploadMenuItem.addEventListener("click", () => {
      closeMenus();
      openFilePicker();
    });
    el.cameraMenuItem.addEventListener("click", () => {
      closeMenus();
      openCamera();
    });
    el.fileInput.addEventListener("change", handleFileInputChange);

    // Camera window
    el.captureBtn.addEventListener("click", capturePhoto);
    el.cancelCameraBtn.addEventListener("click", closeCamera);
    el.switchCameraBtn.addEventListener("click", switchCamera);

    // Header: share, more menu, theme
    el.shareBtn.addEventListener("click", openShareModal);
    el.moreBtn.addEventListener("click", () => toggleMenu(el.moreBtn, el.moreMenu));
    el.ttsToggleBtn.addEventListener("click", () => {
      closeMenus();
      toggleTTS();
    });
    el.downloadBtn.addEventListener("click", () => {
      closeMenus();
      downloadConversation();
    });
    el.clearBtn.addEventListener("click", () => {
      closeMenus();
      openClearModal();
    });
    el.themeToggleBtn.addEventListener("click", toggleTheme);

    // Voice and language
    el.micBtn.addEventListener("click", toggleVoiceInput);
    el.languageSelect.addEventListener("change", () => {
      localStorage.setItem(STORAGE_KEYS.LANGUAGE, el.languageSelect.value);
      showToast(`Language set to ${el.languageSelect.value}`);
    });

    // Clear-chat window
    el.cancelClearBtn.addEventListener("click", closeClearModal);
    el.confirmClearBtn.addEventListener("click", confirmClearChat);

    // Share window
    el.shareCopyBtn.addEventListener("click", shareCopy);
    el.shareNativeBtn.addEventListener("click", shareNative);
    el.shareWhatsAppBtn.addEventListener("click", shareWhatsApp);
    el.shareEmailBtn.addEventListener("click", shareEmail);
    el.shareDownloadBtn.addEventListener("click", () => {
      closeShareModal();
      downloadConversation();
    });
    el.closeShareBtn.addEventListener("click", closeShareModal);

    // Click outside an open menu closes it
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".menu-wrap")) closeMenus();
    });

    // Escape closes menus and windows
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      closeMenus();
      if (isCameraOpen()) closeCamera();
      closeShareModal();
      closeClearModal();
    });

    // Drag and drop files anywhere on the chat area
    let dragDepth = 0;
    document.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      el.mainPanel.classList.add("drag-over");
    });
    document.addEventListener("dragover", (e) => {
      if (hasFiles(e)) e.preventDefault();
    });
    document.addEventListener("dragleave", (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) el.mainPanel.classList.remove("drag-over");
    });
    document.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      el.mainPanel.classList.remove("drag-over");
      if (!isGenerating) addFiles(e.dataTransfer.files);
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();