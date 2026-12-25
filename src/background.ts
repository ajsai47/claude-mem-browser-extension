import { ClaudeMemWorkerClient } from "./client.js";
import { clampLimit, requireProject, validateWorkerUrl } from "./sanitize.js";
import {
  DEFAULT_LIMIT,
  DEFAULT_WORKER_URL,
  type ExtensionSettings,
  type RuntimeRequest,
  type RuntimeResponse
} from "./types.js";

const SETTINGS_STORAGE_KEY = "claudeMemSettings";

const DEFAULT_SETTINGS: ExtensionSettings = {
  workerUrl: DEFAULT_WORKER_URL,
  project: "",
  token: "",
  limit: DEFAULT_LIMIT
};

export async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  const raw = (stored?.[SETTINGS_STORAGE_KEY] ?? {}) as Partial<ExtensionSettings>;
  let safeUrl = DEFAULT_WORKER_URL;
  if (typeof raw.workerUrl === "string" && raw.workerUrl.trim()) {
    try {
      safeUrl = validateWorkerUrl(raw.workerUrl);
    } catch {
      safeUrl = DEFAULT_WORKER_URL;
    }
  }
  return {
    workerUrl: safeUrl,
    project: typeof raw.project === "string" ? raw.project.trim() : "",
    token: typeof raw.token === "string" ? raw.token.trim() : "",
    limit: clampLimit(raw.limit)
  };
}

export async function persistSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const nextWorkerUrl =
    patch.workerUrl !== undefined
      ? validateWorkerUrl(patch.workerUrl)
      : validateWorkerUrl(current.workerUrl);

  const next: ExtensionSettings = {
    workerUrl: nextWorkerUrl,
    project: patch.project !== undefined ? patch.project.trim() : current.project,
    token: patch.token !== undefined ? patch.token.trim() : current.token,
    limit: patch.limit !== undefined ? clampLimit(patch.limit) : current.limit
  };

  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}

async function handleRequest(message: RuntimeRequest): Promise<RuntimeResponse> {
  try {
    switch (message.type) {
      case "GET_SETTINGS": {
        const settings = await loadSettings();
        return { ok: true, data: settings };
      }
      case "SAVE_SETTINGS": {
        const settings = await persistSettings(message.settings);
        return { ok: true, data: settings };
      }
      case "HEALTH": {
        const settings = await loadSettings();
        const client = new ClaudeMemWorkerClient({
          workerUrl: settings.workerUrl,
          token: settings.token
        });
        const health = await client.checkHealth();
        return { ok: true, data: health };
      }
      case "SEARCH":
      case "RECALL": {
        const settings = await loadSettings();
        const project = requireProject(message.project ?? settings.project);
        const limit = clampLimit(message.limit ?? settings.limit);
        const client = new ClaudeMemWorkerClient({
          workerUrl: settings.workerUrl,
          token: settings.token
        });
        const result = await client.recallMemory(message.query, project, limit);
        if (!result.ok) {
          return {
            ok: false,
            error: result.error ?? "Recall failed",
            offline: result.offline
          };
        }
        return { ok: true, data: result };
      }
      case "SAVE_MEMORY": {
        const settings = await loadSettings();
        const project = requireProject(message.project ?? settings.project);
        const client = new ClaudeMemWorkerClient({
          workerUrl: settings.workerUrl,
          token: settings.token
        });
        const result = await client.saveMemory({
          text: message.text,
          title: message.title,
          project,
          site: message.site
        });
        if (!result.ok) {
          return {
            ok: false,
            error: result.error ?? "Save failed",
            offline: result.offline
          };
        }
        return { ok: true, data: result };
      }
      case "INSERT_CONTEXT": {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeTab = tabs[0];
        if (!activeTab?.id) {
          return { ok: false, error: "No active browser tab found." };
        }
        const tabReply = (await chrome.tabs.sendMessage(activeTab.id, {
          type: "APPLY_CONTEXT",
          context: message.context
        })) as RuntimeResponse<boolean> | undefined;
        if (!tabReply?.ok) {
          return {
            ok: false,
            error: tabReply?.error ?? "Open ChatGPT, Claude, Gemini, or Perplexity to insert context."
          };
        }
        return { ok: true, data: true };
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

chrome.runtime.onMessage.addListener((message: RuntimeRequest, _sender, sendResponse) => {
  handleRequest(message)
    .then((response) => sendResponse(response))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    );
  return true;
});
