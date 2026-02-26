(function () {
  const state = {
    status: null,
    pollTimer: null,
    contactsCursor: null,
    lastContactsResponse: null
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
    debugLog: document.getElementById("debugLog"),
    clearLogBtn: document.getElementById("clearLogBtn")
  };

  ui.apiBaseUrl.value = localStorage.getItem("demo.apiBaseUrl") || window.location.origin || "http://localhost:3000";
  ui.apiKey.value = localStorage.getItem("demo.apiKey") || "changeme";
  ui.accountId.value = localStorage.getItem("demo.accountId") || "crm_account_1";

  bindEvents();
  renderStatus(null);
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
    ui.clearLogBtn.addEventListener("click", () => {
      ui.debugLog.textContent = "";
    });

    [ui.apiBaseUrl, ui.apiKey, ui.accountId].forEach((input) => {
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
      log(`Loaded ${response.items ? response.items.length : 0} contacts`);
    } catch (error) {
      log(`Load contacts failed: ${error.message}`, true);
    }
  }

  function renderContacts(response, options) {
    const items = Array.isArray(response.items) ? response.items : [];
    const replace = options && options.replace;

    if (replace || !ui.contactsTableBody.dataset.hasRows) {
      ui.contactsTableBody.innerHTML = "";
    }

    if (replace && items.length === 0) {
      ui.contactsTableBody.innerHTML = '<tr><td colspan="4" class="muted">No contacts matched the query.</td></tr>';
      ui.contactsTableBody.dataset.hasRows = "";
    } else {
      if (!replace && ui.contactsTableBody.querySelector('tr td[colspan="4"]')) {
        ui.contactsTableBody.innerHTML = "";
      }
      items.forEach((item) => {
        const row = document.createElement("tr");
        row.innerHTML = [
          `<td>${escapeHtml(item.displayName || item.notify || item.verifiedName || "(no name)")}</td>`,
          `<td class="mono">${escapeHtml(item.phoneNumber || "-")}</td>`,
          `<td class="mono">${escapeHtml(item.jid || "-")}</td>`,
          `<td>${escapeHtml(formatDateTime(item.updatedAt))}</td>`
        ].join("");
        ui.contactsTableBody.appendChild(row);
      });
      ui.contactsTableBody.dataset.hasRows = items.length > 0 ? "true" : "";
    }

    const total = response.page && typeof response.page.total === "number" ? response.page.total : null;
    ui.paginationInfo.textContent = total === null ? "" : `Total: ${total}`;
    ui.nextPageBtn.disabled = !state.contactsCursor;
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
    const shouldPoll =
      account &&
      ["connecting", "qr"].includes(account.connectionState) ||
      (account && account.sync && account.sync.status === "running");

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

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
})();
