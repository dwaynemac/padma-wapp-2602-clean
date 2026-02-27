(function () {
  const state = {
    status: null,
    pollTimer: null,
    contactsCursor: null,
    lastContactsResponse: null,
    contactsByJid: new Map(),
    selectedContactJid: null,
    loadingConversationJid: null,
    avatarCache: new Map(),
    avatarRequestSeq: 0
  };

  const ui = {
    apiBaseUrl: document.getElementById("apiBaseUrl"),
    apiKey: document.getElementById("apiKey"),
    accountId: document.getElementById("accountId"),
    ensureAccountBtn: document.getElementById("ensureAccountBtn"),
    connectBtn: document.getElementById("connectBtn"),
    refreshStatusBtn: document.getElementById("refreshStatusBtn"),
    syncBtn: document.getElementById("syncBtn"),
    disconnectBtn: document.getElementById("disconnectBtn"),
    logoutBtn: document.getElementById("logoutBtn"),
    statusBadge: document.getElementById("statusBadge"),
    statusList: document.getElementById("statusList"),
    qrImage: document.getElementById("qrImage"),
    qrPlaceholder: document.getElementById("qrPlaceholder"),
    contactsSearch: document.getElementById("contactsSearch"),
    loadContactsBtn: document.getElementById("loadContactsBtn"),
    contactsTableBody: document.getElementById("contactsTableBody"),
    nextPageBtn: document.getElementById("nextPageBtn"),
    paginationInfo: document.getElementById("paginationInfo"),
    conversationTitle: document.getElementById("conversationTitle"),
    conversationMeta: document.getElementById("conversationMeta"),
    contactAvatarImage: document.getElementById("contactAvatarImage"),
    contactAvatarFallback: document.getElementById("contactAvatarFallback"),
    contactAvatarName: document.getElementById("contactAvatarName"),
    contactAvatarJid: document.getElementById("contactAvatarJid"),
    contactAvatarStatus: document.getElementById("contactAvatarStatus"),
    avatarQualitySelect: document.getElementById("avatarQualitySelect"),
    refreshAvatarBtn: document.getElementById("refreshAvatarBtn"),
    conversationEmpty: document.getElementById("conversationEmpty"),
    conversationList: document.getElementById("conversationList"),
    debugLog: document.getElementById("debugLog"),
    clearLogBtn: document.getElementById("clearLogBtn")
  };

  ui.apiBaseUrl.value = localStorage.getItem("demo.apiBaseUrl") || window.location.origin || "http://localhost:3333";
  ui.apiKey.value = localStorage.getItem("demo.apiKey") || "changeme";
  ui.accountId.value = localStorage.getItem("demo.accountId") || "crm_account_1";
  ui.avatarQualitySelect.value = localStorage.getItem("demo.avatarQuality") || "low";
  if (!["low", "high"].includes(ui.avatarQualitySelect.value)) {
    ui.avatarQualitySelect.value = "low";
  }

  bindEvents();
  renderStatus(null);
  renderAvatarPanel(null);
  renderConversationPlaceholder("No conversation selected.", "Click a contact to load recent messages.");
  log("Client ready.");
  if (ui.apiKey.value.trim() === "changeme") {
    log("Reminder: update the API Key field if your server .env API_KEY is not 'changeme'.");
  }

  function bindEvents() {
    ui.ensureAccountBtn.addEventListener("click", () => runAccountAction("PUT", "/accounts/{id}", "Ensure account"));
    ui.connectBtn.addEventListener("click", () => runAccountAction("POST", "/accounts/{id}/connect", "Connect"));
    ui.refreshStatusBtn.addEventListener("click", () => refreshStatus());
    ui.syncBtn.addEventListener("click", () => triggerSync());
    ui.disconnectBtn.addEventListener("click", () => runAccountAction("POST", "/accounts/{id}/disconnect", "Disconnect"));
    ui.logoutBtn.addEventListener("click", () => runAccountAction("POST", "/accounts/{id}/logout", "Logout"));
    ui.loadContactsBtn.addEventListener("click", () => loadContacts({reset: true}));
    ui.nextPageBtn.addEventListener("click", () => loadContacts({reset: false}));
    ui.refreshAvatarBtn.addEventListener("click", () => {
      void refreshSelectedAvatar({force: true});
    });
    ui.avatarQualitySelect.addEventListener("change", () => {
      persistSettings();
      void refreshSelectedAvatar({force: false});
    });
    ui.contactsSearch.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        loadContacts({reset: true});
      }
    });
    ui.clearLogBtn.addEventListener("click", () => {
      ui.debugLog.textContent = "";
    });

    [ui.apiBaseUrl, ui.apiKey, ui.accountId, ui.avatarQualitySelect].forEach((input) => {
      input.addEventListener("change", persistSettings);
      input.addEventListener("blur", persistSettings);
    });
  }

  async function runAccountAction(method, templatePath, label) {
    try {
      const response = await request(method, templatePath.replace("{id}", encodeURIComponent(getAccountId())));
      if (response.account) {
        state.status = response.account;
        renderStatus(response.account);
      }
      log(`${label}: success`);
      refreshPollingMode();
    } catch (error) {
      log(`${label}: ${error.message}`, true);
    }
  }

  async function refreshStatus() {
    try {
      const response = await request("GET", `/accounts/${encodeURIComponent(getAccountId())}/status`);
      if (response.account) {
        state.status = response.account;
        renderStatus(response.account);
      }
      log("Status refreshed");
      refreshPollingMode();
    } catch (error) {
      log(`Status refresh failed: ${error.message}`, true);
    }
  }

  async function triggerSync() {
    try {
      const response = await request("POST", `/accounts/${encodeURIComponent(getAccountId())}/sync`);
      if (response.account) {
        state.status = response.account;
        renderStatus(response.account);
      }
      if (response.sync) {
        log(`Sync status: ${response.sync.status}`);
      } else {
        log("Sync triggered");
      }
      refreshPollingMode();
    } catch (error) {
      log(`Sync failed: ${error.message}`, true);
    }
  }

  async function loadContacts(options) {
    const reset = Boolean(options && options.reset);
    try {
      if (reset) {
        state.contactsCursor = null;
        state.contactsByJid = new Map();
      }

      const params = new URLSearchParams();
      const q = ui.contactsSearch.value.trim();
      if (q) params.set("q", q);
      params.set("limit", "50");
      if (state.contactsCursor) params.set("cursor", state.contactsCursor);

      const response = await request(
        "GET",
        `/accounts/${encodeURIComponent(getAccountId())}/contacts?${params.toString()}`
      );
      state.lastContactsResponse = response;
      state.contactsCursor = response.page && response.page.nextCursor ? response.page.nextCursor : null;

      renderContacts(response, {replace: reset});
      log(`Loaded ${Array.isArray(response.items) ? response.items.length : 0} contacts`);

      if (reset && Array.isArray(response.items) && response.items.length > 0 && !state.selectedContactJid) {
        selectContact(response.items[0]);
      } else {
        highlightSelectedContactRow();
      }
    } catch (error) {
      log(`Load contacts failed: ${error.message}`, true);
    }
  }

  function renderContacts(response, options) {
    const items = Array.isArray(response.items) ? response.items : [];
    const replace = options && options.replace;

    items.forEach((item) => {
      if (item && item.jid) {
        state.contactsByJid.set(item.jid, item);
      }
    });

    if (replace || !ui.contactsTableBody.dataset.hasRows) {
      ui.contactsTableBody.innerHTML = "";
    }

    if (replace && items.length === 0) {
      ui.contactsTableBody.innerHTML = '<tr><td colspan="5" class="muted">No contacts matched the query.</td></tr>';
      ui.contactsTableBody.dataset.hasRows = "";
    } else {
      if (!replace && ui.contactsTableBody.querySelector('tr td[colspan="5"]')) {
        ui.contactsTableBody.innerHTML = "";
      }

      items.forEach((item) => {
        const row = document.createElement("tr");
        row.className = "contact-row";
        row.tabIndex = 0;
        row.dataset.jid = item.jid;

        row.innerHTML = [
          `<td>${escapeHtml(contactLabel(item))}</td>`,
          `<td>${escapeHtml(formatDateTime(item.lastActivityAt || item.updatedAt))}</td>`,
          `<td class="cell-preview">${escapeHtml(formatLastMessagePreview(item))}</td>`,
          `<td class="mono">${escapeHtml(item.phoneNumber || "-")}</td>`,
          `<td class="mono">${escapeHtml(item.jid || "-")}</td>`
        ].join("");

        row.addEventListener("click", () => {
          selectContact(item);
        });
        row.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            selectContact(item);
          }
        });

        ui.contactsTableBody.appendChild(row);
      });

      ui.contactsTableBody.dataset.hasRows = items.length > 0 ? "true" : "";
      highlightSelectedContactRow();
    }

    const total = response.page && typeof response.page.total === "number" ? response.page.total : null;
    ui.paginationInfo.textContent = total === null ? "" : `Total: ${total}`;
    ui.nextPageBtn.disabled = !state.contactsCursor;
  }

  function selectContact(item) {
    if (!item || !item.jid) {
      return;
    }

    state.selectedContactJid = item.jid;
    state.contactsByJid.set(item.jid, item);
    highlightSelectedContactRow();
    renderAvatarPanel(item, {
      status: `Loading ${selectedAvatarQuality()} quality avatar...`,
      tone: "neutral",
      loading: true
    });
    void loadAvatar(item, {force: false});
    renderConversationPlaceholder(`Conversation: ${contactLabel(item)}`, "Loading recent messages...");
    void loadConversation(item);
  }

  async function loadConversation(contact) {
    const jid = contact && contact.jid;
    if (!jid) {
      return;
    }

    state.loadingConversationJid = jid;

    try {
      const response = await request(
        "GET",
        `/accounts/${encodeURIComponent(getAccountId())}/contacts/${encodeURIComponent(jid)}/conversation?limit=50`
      );

      if (state.loadingConversationJid !== jid) {
        return;
      }

      renderConversation(response, contact);
      log(`Loaded ${Array.isArray(response.items) ? response.items.length : 0} messages for ${contactLabel(contact)}`);
    } catch (error) {
      if (state.loadingConversationJid !== jid) {
        return;
      }

      renderConversationPlaceholder(`Conversation: ${contactLabel(contact)}`, `Failed to load conversation: ${error.message}`);
      log(`Load conversation failed for ${contactLabel(contact)}: ${error.message}`, true);
    } finally {
      if (state.loadingConversationJid === jid) {
        state.loadingConversationJid = null;
      }
    }
  }

  async function refreshSelectedAvatar(options) {
    const contact = getSelectedContact();
    if (!contact) {
      renderAvatarPanel(null);
      return;
    }

    await loadAvatar(contact, {force: Boolean(options && options.force)});
  }

  async function loadAvatar(contact, options) {
    const jid = contact && contact.jid;
    if (!jid) {
      return;
    }

    const force = Boolean(options && options.force);
    const quality = selectedAvatarQuality();
    let accountId;
    try {
      accountId = getAccountId();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      renderAvatarPanel(contact, {
        status: `Avatar load failed: ${message}`,
        tone: "bad",
        loading: false,
        preserveImage: true
      });
      log(`Load avatar failed for ${contactLabel(contact)}: ${message}`, true);
      return;
    }
    const cacheKey = avatarCacheKey(accountId, jid, quality);
    const cached = state.avatarCache.get(cacheKey);

    if (!force && cached) {
      renderAvatarPanel(contact, {
        avatarUrl: cached.avatarUrl,
        status: cached.avatarUrl
          ? `Showing cached ${quality} quality avatar (${formatDateTime(cached.fetchedAt)})`
          : `Avatar unavailable (${quality} quality, cached ${formatDateTime(cached.fetchedAt)})`,
        tone: cached.avatarUrl ? "good" : "warn",
        loading: false
      });
      return;
    }

    const requestSeq = ++state.avatarRequestSeq;
    renderAvatarPanel(contact, {
      status: `Loading ${quality} quality avatar...`,
      tone: "neutral",
      loading: true,
      preserveImage: true
    });

    try {
      const response = await request(
        "GET",
        `/accounts/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(jid)}/avatar?quality=${encodeURIComponent(quality)}`
      );

      if (!isAvatarRequestStillCurrent({requestSeq, jid, accountId})) {
        return;
      }

      const avatar = {
        jid: response && typeof response.jid === "string" ? response.jid : jid,
        quality: quality,
        avatarUrl: response && typeof response.avatarUrl === "string" ? response.avatarUrl : null,
        fetchedAt:
          response && typeof response.fetchedAt === "string" && response.fetchedAt.trim()
            ? response.fetchedAt
            : new Date().toISOString()
      };

      state.avatarCache.set(cacheKey, avatar);
      if (avatar.jid !== jid) {
        state.avatarCache.set(avatarCacheKey(accountId, avatar.jid, quality), avatar);
      }

      renderAvatarPanel(contact, {
        avatarUrl: avatar.avatarUrl,
        status: avatar.avatarUrl
          ? `Showing ${quality} quality avatar (${formatDateTime(avatar.fetchedAt)})`
          : `Avatar unavailable (${quality} quality, hidden or not set)`,
        tone: avatar.avatarUrl ? "good" : "warn",
        loading: false
      });

      log(
        avatar.avatarUrl
          ? `Loaded ${quality} quality avatar for ${contactLabel(contact)}`
          : `Avatar unavailable for ${contactLabel(contact)} (${quality} quality)`
      );
    } catch (error) {
      if (!isAvatarRequestStillCurrent({requestSeq, jid, accountId})) {
        return;
      }

      const message = error instanceof Error ? error.message : String(error);

      renderAvatarPanel(contact, {
        status: `Avatar load failed: ${message}`,
        tone: "bad",
        loading: false,
        preserveImage: true
      });
      log(`Load avatar failed for ${contactLabel(contact)}: ${message}`, true);
    }
  }

  function isAvatarRequestStillCurrent({requestSeq, jid, accountId}) {
    return (
      state.avatarRequestSeq === requestSeq &&
      state.selectedContactJid === jid &&
      ui.accountId.value.trim() === accountId
    );
  }

  function renderAvatarPanel(contact, options) {
    const config = options || {};
    const hasContact = Boolean(contact && contact.jid);
    const loading = Boolean(config.loading);
    const statusText =
      typeof config.status === "string"
        ? config.status
        : hasContact
          ? "Avatar preview is ready to load."
          : "Avatar preview will load on demand.";

    ui.contactAvatarName.textContent = hasContact ? contactLabel(contact) : "No contact selected";
    ui.contactAvatarJid.textContent = hasContact ? contact.jid : "Select a contact to load avatar and recent messages.";
    ui.avatarQualitySelect.disabled = !hasContact || loading;
    ui.refreshAvatarBtn.disabled = !hasContact || loading;

    if (!config.preserveImage) {
      setContactAvatarImage(contact, config.avatarUrl || null);
    } else if (hasContact && !ui.contactAvatarImage.hidden) {
      ui.contactAvatarImage.alt = `${contactLabel(contact)} avatar`;
    }

    setAvatarStatus(statusText, config.tone || "neutral");
  }

  function setContactAvatarImage(contact, avatarUrl) {
    const initials = contact ? contactInitials(contact) : "?";
    ui.contactAvatarFallback.textContent = initials;

    if (avatarUrl) {
      ui.contactAvatarImage.src = avatarUrl;
      ui.contactAvatarImage.alt = `${contactLabel(contact)} avatar`;
      ui.contactAvatarImage.hidden = false;
      ui.contactAvatarFallback.hidden = true;
      return;
    }

    ui.contactAvatarImage.hidden = true;
    ui.contactAvatarImage.removeAttribute("src");
    ui.contactAvatarImage.alt = "Selected contact avatar";
    ui.contactAvatarFallback.hidden = false;
  }

  function setAvatarStatus(message, tone) {
    ui.contactAvatarStatus.textContent = message;
    ui.contactAvatarStatus.className = "avatar-status";
    if (tone === "good" || tone === "warn" || tone === "bad") {
      ui.contactAvatarStatus.classList.add(tone);
      return;
    }

    ui.contactAvatarStatus.classList.add("muted");
  }

  function getSelectedContact() {
    if (!state.selectedContactJid) {
      return null;
    }

    return state.contactsByJid.get(state.selectedContactJid) || {jid: state.selectedContactJid};
  }

  function renderConversation(response, contact) {
    const items = Array.isArray(response.items) ? response.items : [];
    const title = `Conversation: ${contactLabel(contact)}`;
    const metaParts = [
      contact && contact.jid ? contact.jid : response.chatJid || "-",
      response.page && typeof response.page.total === "number" ? `${response.page.total} cached messages` : null,
      response.page && response.page.hasMore ? "showing latest page" : null
    ].filter(Boolean);

    ui.conversationTitle.textContent = title;
    ui.conversationMeta.textContent = metaParts.join(" | ");

    if (items.length === 0) {
      ui.conversationList.hidden = true;
      ui.conversationList.innerHTML = "";
      ui.conversationEmpty.hidden = false;
      ui.conversationEmpty.textContent = "No cached messages for this contact yet. Wait for history sync or new messages.";
      return;
    }

    ui.conversationEmpty.hidden = true;
    ui.conversationList.hidden = false;
    ui.conversationList.innerHTML = items
      .map((item) => {
        const body = item.text || `[${item.messageType || "message"}]`;
        const senderLabel = item.fromMe ? "You" : (item.senderJid || item.chatJid || "Unknown");
        return [
          `<article class="message-item ${item.fromMe ? "me" : "them"}">`,
          '  <div class="message-meta">',
          `    <span>${escapeHtml(senderLabel)}</span>`,
          `    <span>${escapeHtml(formatDateTime(item.timestamp))}</span>`,
          "  </div>",
          `  <div class="message-body">${escapeHtml(body)}</div>`,
          "</article>"
        ].join("");
      })
      .join("");

    ui.conversationList.scrollTop = ui.conversationList.scrollHeight;
  }

  function renderConversationPlaceholder(title, message) {
    ui.conversationTitle.textContent = title || "Conversation";
    ui.conversationMeta.textContent = message || "";
    ui.conversationList.hidden = true;
    ui.conversationList.innerHTML = "";
    ui.conversationEmpty.hidden = false;
    ui.conversationEmpty.textContent = message || "No conversation selected.";
  }

  function highlightSelectedContactRow() {
    const rows = ui.contactsTableBody.querySelectorAll("tr.contact-row");
    rows.forEach((row) => {
      row.classList.toggle("selected", row.dataset.jid === state.selectedContactJid);
    });
  }

  function renderStatus(account) {
    if (!account) {
      ui.statusList.innerHTML = "<dt>State</dt><dd>Unknown</dd>";
      ui.statusBadge.textContent = "unknown";
      ui.statusBadge.className = "status-pill neutral";
      updateQr(null);
      return;
    }

    const rows = [
      ["Account", account.accountId],
      ["Connection", account.connectionState],
      ["Connected", String(Boolean(account.isConnected))],
      ["Contacts", String(account.contactCount || 0)],
      ["Sync", account.sync ? account.sync.status : "idle"],
      ["Last Sync", account.sync && account.sync.completedAt ? formatDateTime(account.sync.completedAt) : "-"],
      ["Last Error", account.lastError || "-"],
      ["Updated", formatDateTime(account.updatedAt)]
    ];

    ui.statusList.innerHTML = rows
      .map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(String(value))}</dd>`)
      .join("");

    ui.statusBadge.textContent = account.connectionState || "unknown";
    ui.statusBadge.className = `status-pill ${statusTone(account.connectionState)}`;
    updateQr(account.qrDataUrl || null);
  }

  function updateQr(qrDataUrl) {
    if (qrDataUrl) {
      ui.qrImage.src = qrDataUrl;
      ui.qrImage.hidden = false;
      ui.qrPlaceholder.hidden = true;
    } else {
      ui.qrImage.hidden = true;
      ui.qrImage.removeAttribute("src");
      ui.qrPlaceholder.hidden = false;
    }
  }

  function refreshPollingMode() {
    const account = state.status;
    const shouldPoll = Boolean(
      account &&
      (["connecting", "qr"].includes(account.connectionState) || (account.sync && account.sync.status === "running"))
    );

    if (shouldPoll && !state.pollTimer) {
      state.pollTimer = window.setInterval(() => {
        refreshStatus();
      }, 2000);
      log("Polling enabled (2s)");
      return;
    }

    if (!shouldPoll && state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
      log("Polling stopped");
    }
  }

  async function request(method, path) {
    persistSettings();
    const baseUrl = ui.apiBaseUrl.value.trim().replace(/\/+$/, "");
    if (!baseUrl) {
      throw new Error("API Base URL is required");
    }

    const apiKey = ui.apiKey.value.trim();
    if (!apiKey) {
      throw new Error("API key is required");
    }

    const url = `${baseUrl}${path}`;
    log(`${method} ${url}`);

    const response = await fetch(url, {
      method,
      headers: {
        "x-api-key": apiKey,
        "content-type": "application/json"
      }
    });

    const text = await response.text();
    let payload = {};
    try {
      payload = text ? JSON.parse(text) : {};
    } catch (_error) {
      payload = {raw: text};
    }

    if (!response.ok) {
      const message =
        payload && payload.error && payload.error.message
          ? payload.error.message
          : `Request failed with status ${response.status}`;
      if (response.status === 401) {
        throw new Error(`${message} (check the API Key field matches server .env API_KEY)`);
      }
      throw new Error(message);
    }

    return payload;
  }

  function getAccountId() {
    const accountId = ui.accountId.value.trim();
    if (!accountId) {
      throw new Error("Account ID is required");
    }
    return accountId;
  }

  function persistSettings() {
    localStorage.setItem("demo.apiBaseUrl", ui.apiBaseUrl.value.trim());
    localStorage.setItem("demo.apiKey", ui.apiKey.value.trim());
    localStorage.setItem("demo.accountId", ui.accountId.value.trim());
    localStorage.setItem("demo.avatarQuality", selectedAvatarQuality());
  }

  function log(message, isError) {
    const time = new Date().toLocaleTimeString();
    const line = `[${time}] ${isError ? "ERROR " : ""}${message}`;
    ui.debugLog.textContent = `${line}\n${ui.debugLog.textContent}`.slice(0, 12000);
  }

  function statusTone(connectionState) {
    if (connectionState === "open") return "good";
    if (connectionState === "error" || connectionState === "logged_out") return "bad";
    if (connectionState === "qr" || connectionState === "connecting" || connectionState === "close") return "warn";
    return "neutral";
  }

  function formatDateTime(value) {
    if (!value) return "-";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString();
  }

  function contactLabel(item) {
    return item.displayName || item.notify || item.verifiedName || item.phoneNumber || item.jid || "(no name)";
  }

  function contactInitials(item) {
    const raw = contactLabel(item)
      .replace(/\([^)]*\)/g, " ")
      .trim();
    const parts = raw.split(/\s+/).filter(Boolean);

    if (parts.length >= 2) {
      return `${parts[0][0] || ""}${parts[1][0] || ""}`.toUpperCase() || "?";
    }

    const compact = raw.replace(/[^a-z0-9]/gi, "");
    return (compact.slice(0, 2) || "?").toUpperCase();
  }

  function selectedAvatarQuality() {
    return ui.avatarQualitySelect.value === "high" ? "high" : "low";
  }

  function avatarCacheKey(accountId, jid, quality) {
    return `${accountId}::${jid}::${quality}`;
  }

  function formatLastMessagePreview(item) {
    if (item.lastMessagePreview) {
      const prefix = item.lastMessageFromMe ? "You: " : "";
      return `${prefix}${item.lastMessagePreview}`;
    }

    if (item.lastMessageType) {
      const prefix = item.lastMessageFromMe ? "You: " : "";
      return `${prefix}[${item.lastMessageType}]`;
    }

    return "-";
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
})();
