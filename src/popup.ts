import { validateWorkerUrl } from "./sanitize.js";
import type {
  ExtensionSettings,
  HealthStatus,
  RecallResult,
  RuntimeRequest,
  RuntimeResponse,
  SaveMemoryResult
} from "./types.js";

function sendMsg<T>(req: RuntimeRequest): Promise<RuntimeResponse<T>> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(req, (res: RuntimeResponse<T> | undefined) => {
      if (chrome.runtime.lastError) {
        resolve({
          ok: false,
          error: chrome.runtime.lastError.message ?? "Extension worker unavailable"
        });
        return;
      }
      resolve(res ?? { ok: false, error: "Empty response from background worker" });
    });
  });
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing DOM element #${id}`);
  }
  return el as T;
}

let lastFormattedContext = "";

async function refreshHealth(): Promise<void> {
  const badge = getEl<HTMLSpanElement>("health-badge");
  const resp = await sendMsg<HealthStatus>({ type: "HEALTH" });
  if (!resp.ok) {
    badge.className = "badge badge-offline";
    badge.textContent = "Offline";
    badge.title = resp.error;
    return;
  }
  if (resp.data.ok) {
    badge.className = "badge badge-ok";
    badge.textContent = "Online";
    badge.title = resp.data.statusText;
  } else {
    badge.className = "badge badge-offline";
    badge.textContent = resp.data.offline ? "Offline" : "Error";
    badge.title = resp.data.statusText;
  }
}

async function initPopup(): Promise<void> {
  const searchInput = getEl<HTMLInputElement>("search-input");
  const searchBtn = getEl<HTMLButtonElement>("search-btn");
  const searchStatus = getEl<HTMLDivElement>("search-status");
  const resultsList = getEl<HTMLUListElement>("results-list");
  const insertBtn = getEl<HTMLButtonElement>("insert-btn");

  const saveTitle = getEl<HTMLInputElement>("save-title");
  const saveText = getEl<HTMLTextAreaElement>("save-text");
  const saveNoteBtn = getEl<HTMLButtonElement>("save-note-btn");
  const saveStatus = getEl<HTMLDivElement>("save-status");

  const projectInput = getEl<HTMLInputElement>("project-input");
  const workerUrlInput = getEl<HTMLInputElement>("worker-url-input");
  const limitInput = getEl<HTMLInputElement>("limit-input");
  const tokenInput = getEl<HTMLInputElement>("token-input");
  const saveSettingsBtn = getEl<HTMLButtonElement>("save-settings-btn");
  const settingsStatus = getEl<HTMLDivElement>("settings-status");

  const settingsResp = await sendMsg<ExtensionSettings>({ type: "GET_SETTINGS" });
  if (settingsResp.ok) {
    projectInput.value = settingsResp.data.project;
    workerUrlInput.value = settingsResp.data.workerUrl;
    limitInput.value = String(settingsResp.data.limit);
    tokenInput.value = settingsResp.data.token;
  }

  await refreshHealth();

  searchBtn.addEventListener("click", async () => {
    resultsList.replaceChildren();
    insertBtn.classList.add("hidden");
    lastFormattedContext = "";
    searchStatus.textContent = "Searching...";

    const resp = await sendMsg<RecallResult>({
      type: "SEARCH",
      query: searchInput.value.trim(),
      project: projectInput.value.trim(),
      limit: Number(limitInput.value) || 5
    });

    if (!resp.ok) {
      searchStatus.textContent = resp.offline
        ? "Worker offline — start local Claude-Mem on 127.0.0.1:37777."
        : resp.error;
      return;
    }

    const obs = resp.data.observations;
    if (obs.length === 0) {
      searchStatus.textContent = `No matching memories in "${resp.data.project}".`;
      return;
    }

    searchStatus.textContent = `Found ${obs.length} memory item(s) in "${resp.data.project}".`;
    for (const item of obs) {
      const li = document.createElement("li");
      li.className = "result-item";

      const titleDiv = document.createElement("div");
      titleDiv.className = "result-title";
      titleDiv.textContent = `#${item.id} ${item.title ?? "Observation"}`;

      const bodyDiv = document.createElement("div");
      bodyDiv.className = "result-body";
      bodyDiv.textContent = (item.narrative ?? item.text ?? item.subtitle ?? "").slice(0, 180);

      li.append(titleDiv, bodyDiv);
      resultsList.appendChild(li);
    }

    if (resp.data.formattedContext) {
      lastFormattedContext = resp.data.formattedContext;
      insertBtn.classList.remove("hidden");
    }
  });

  insertBtn.addEventListener("click", async () => {
    if (!lastFormattedContext) return;
    const resp = await sendMsg<boolean>({
      type: "INSERT_CONTEXT",
      context: lastFormattedContext
    });
    searchStatus.textContent = resp.ok ? "Inserted context into active chat." : resp.error;
  });

  saveNoteBtn.addEventListener("click", async () => {
    saveStatus.textContent = "Saving...";
    const resp = await sendMsg<SaveMemoryResult>({
      type: "SAVE_MEMORY",
      title: saveTitle.value.trim() || undefined,
      text: saveText.value.trim(),
      project: projectInput.value.trim()
    });
    if (!resp.ok) {
      saveStatus.textContent = resp.offline
        ? "Worker offline — cannot save until 127.0.0.1:37777 is running."
        : resp.error;
      return;
    }
    saveTitle.value = "";
    saveText.value = "";
    saveStatus.textContent = "Saved (with <private> & secret redaction).";
  });

  saveSettingsBtn.addEventListener("click", async () => {
    try {
      const validatedUrl = validateWorkerUrl(workerUrlInput.value);
      const project = projectInput.value.trim();
      if (!project) {
        settingsStatus.textContent = "Project cannot be empty (fail-closed isolation).";
        return;
      }
      const resp = await sendMsg<ExtensionSettings>({
        type: "SAVE_SETTINGS",
        settings: {
          workerUrl: validatedUrl,
          project,
          limit: Number(limitInput.value) || 5,
          token: tokenInput.value.trim()
        }
      });
      if (!resp.ok) {
        settingsStatus.textContent = resp.error;
        return;
      }
      settingsStatus.textContent = `Saved settings for project "${resp.data.project}".`;
      await refreshHealth();
    } catch (err) {
      settingsStatus.textContent = err instanceof Error ? err.message : String(err);
    }
  });
}

void initPopup();
