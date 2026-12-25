import { detectSite, findPromptInput, insertContextIntoPrompt, readPromptText } from "./sites.js";
import type { RecallResult, RuntimeRequest, RuntimeResponse, SaveMemoryResult } from "./types.js";

const HOST_ID = "claude-mem-extension-root";

function sendToBackground<T>(msg: RuntimeRequest): Promise<RuntimeResponse<T>> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (response: RuntimeResponse<T> | undefined) => {
      if (chrome.runtime.lastError) {
        resolve({
          ok: false,
          error: chrome.runtime.lastError.message ?? "Extension background unavailable"
        });
        return;
      }
      resolve(response ?? { ok: false, error: "Empty response from background worker" });
    });
  });
}

function buildStyles(): string {
  return `
    :host {
      all: initial;
      position: fixed;
      right: 16px;
      bottom: 84px;
      z-index: 2147483640;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .cmem-dock {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
    }
    .cmem-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      border-radius: 12px;
      background: rgba(17, 24, 39, 0.94);
      color: #f9fafb;
      border: 1px solid rgba(129, 140, 248, 0.35);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
      font-size: 12px;
    }
    .cmem-btn {
      appearance: none;
      border: none;
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      color: #ffffff;
      background: #4f46e5;
    }
    .cmem-btn:hover {
      background: #4338ca;
    }
    .cmem-btn-secondary {
      background: #374151;
    }
    .cmem-btn-secondary:hover {
      background: #4b5563;
    }
    .cmem-status {
      max-width: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: #d1d5db;
      font-size: 11px;
      padding: 0 4px;
    }
    .cmem-panel {
      width: 300px;
      padding: 10px;
      border-radius: 12px;
      background: rgba(17, 24, 39, 0.97);
      color: #f9fafb;
      border: 1px solid rgba(129, 140, 248, 0.35);
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.35);
      display: none;
      flex-direction: column;
      gap: 8px;
      font-size: 12px;
    }
    .cmem-panel.open {
      display: flex;
    }
    .cmem-input, .cmem-textarea {
      width: 100%;
      box-sizing: border-box;
      border-radius: 8px;
      border: 1px solid #4b5563;
      background: #1f2937;
      color: #f9fafb;
      padding: 6px 8px;
      font-family: inherit;
      font-size: 12px;
    }
    .cmem-textarea {
      min-height: 72px;
      resize: vertical;
    }
    .cmem-row {
      display: flex;
      justify-content: flex-end;
      gap: 6px;
    }
    .cmem-hint {
      color: #9ca3af;
      font-size: 11px;
      line-height: 1.35;
    }
  `;
}

function mountOverlay(): void {
  const site = detectSite(window.location.hostname);
  if (!site) return;
  if (document.getElementById(HOST_ID)) return;

  const host = document.createElement("div");
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: "open" });

  const styleEl = document.createElement("style");
  styleEl.textContent = buildStyles();
  shadow.appendChild(styleEl);

  const dock = document.createElement("div");
  dock.className = "cmem-dock";

  // Opt-in Save Memory drawer (never auto-scrapes chats)
  const savePanel = document.createElement("div");
  savePanel.className = "cmem-panel";

  const saveHint = document.createElement("div");
  saveHint.className = "cmem-hint";
  saveHint.textContent = "Opt-in save only (<private> blocks & secrets are redacted before saving).";

  const titleInput = document.createElement("input");
  titleInput.className = "cmem-input";
  titleInput.type = "text";
  titleInput.placeholder = "Optional note title";

  const noteArea = document.createElement("textarea");
  noteArea.className = "cmem-textarea";
  noteArea.placeholder = "Paste or type the decision/note to save to Claude-Mem...";

  const saveActions = document.createElement("div");
  saveActions.className = "cmem-row";

  const cancelSaveBtn = document.createElement("button");
  cancelSaveBtn.type = "button";
  cancelSaveBtn.className = "cmem-btn cmem-btn-secondary";
  cancelSaveBtn.textContent = "Cancel";

  const confirmSaveBtn = document.createElement("button");
  confirmSaveBtn.type = "button";
  confirmSaveBtn.className = "cmem-btn";
  confirmSaveBtn.textContent = "Save Note";

  saveActions.append(cancelSaveBtn, confirmSaveBtn);
  savePanel.append(saveHint, titleInput, noteArea, saveActions);

  // Action bar
  const bar = document.createElement("div");
  bar.className = "cmem-bar";

  const recallBtn = document.createElement("button");
  recallBtn.type = "button";
  recallBtn.className = "cmem-btn";
  recallBtn.textContent = "Recall Memory";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "cmem-btn cmem-btn-secondary";
  saveBtn.textContent = "Save Memory";

  const statusEl = document.createElement("span");
  statusEl.className = "cmem-status";
  statusEl.textContent = `${site.label} ready`;

  bar.append(recallBtn, saveBtn, statusEl);
  dock.append(savePanel, bar);
  shadow.appendChild(dock);
  document.documentElement.appendChild(host);

  function setStatus(text: string): void {
    statusEl.textContent = text;
    statusEl.title = text;
  }

  recallBtn.addEventListener("click", async () => {
    const inputEl = findPromptInput(document, site);
    const promptQuery = inputEl ? readPromptText(inputEl) : "";
    const selectionText = window.getSelection()?.toString().trim() ?? "";
    const query = promptQuery || selectionText;

    setStatus("Recalling...");
    const resp = await sendToBackground<RecallResult>({
      type: "RECALL",
      query
    });

    if (!resp.ok) {
      setStatus(resp.offline ? "Worker offline (127.0.0.1:37777)" : resp.error);
      return;
    }

    if (!resp.data.formattedContext) {
      setStatus(`No memories found for "${resp.data.project}"`);
      return;
    }

    const target = findPromptInput(document, site);
    if (!target) {
      setStatus("Recalled, but prompt input not found");
      return;
    }

    insertContextIntoPrompt(target, resp.data.formattedContext);
    setStatus(`Inserted ${resp.data.observations.length} memories (${resp.data.project})`);
  });

  saveBtn.addEventListener("click", () => {
    const isOpen = savePanel.classList.contains("open");
    if (isOpen) {
      savePanel.classList.remove("open");
      return;
    }
    const selectionText = window.getSelection()?.toString().trim() ?? "";
    if (selectionText && !noteArea.value.trim()) {
      noteArea.value = selectionText;
    }
    savePanel.classList.add("open");
    noteArea.focus();
  });

  cancelSaveBtn.addEventListener("click", () => {
    savePanel.classList.remove("open");
  });

  confirmSaveBtn.addEventListener("click", async () => {
    const text = noteArea.value.trim();
    if (!text) {
      setStatus("Enter a note to save");
      return;
    }
    setStatus("Saving...");
    const resp = await sendToBackground<SaveMemoryResult>({
      type: "SAVE_MEMORY",
      text,
      title: titleInput.value.trim() || undefined,
      site: site.id
    });
    if (!resp.ok) {
      setStatus(resp.offline ? "Worker offline (127.0.0.1:37777)" : resp.error);
      return;
    }
    titleInput.value = "";
    noteArea.value = "";
    savePanel.classList.remove("open");
    setStatus("Saved to Claude-Mem");
  });

  chrome.runtime.onMessage.addListener((msg: { type?: string; context?: string }, _sender, sendResponse) => {
    if (msg?.type === "APPLY_CONTEXT" && typeof msg.context === "string") {
      const target = findPromptInput(document, site);
      if (!target) {
        sendResponse({ ok: false, error: `Prompt box not found on ${site.label}.` });
        return false;
      }
      const inserted = insertContextIntoPrompt(target, msg.context);
      if (inserted) {
        setStatus("Inserted context from popup");
      }
      sendResponse({ ok: inserted, data: inserted });
      return false;
    }
    return false;
  });
}

mountOverlay();
