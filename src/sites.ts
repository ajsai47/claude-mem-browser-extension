import type { SupportedSiteId } from "./types.js";

export interface SiteAdapter {
  id: SupportedSiteId;
  label: string;
  hostnames: readonly string[];
  inputSelectors: readonly string[];
}

export const SITE_ADAPTERS: readonly SiteAdapter[] = [
  {
    id: "chatgpt",
    label: "ChatGPT",
    hostnames: ["chatgpt.com"],
    inputSelectors: [
      "#prompt-textarea",
      'div[contenteditable="true"][id="prompt-textarea"]',
      'textarea[name="prompt-textarea"]',
      'div[contenteditable="true"][role="textbox"]'
    ]
  },
  {
    id: "claude",
    label: "Claude",
    hostnames: ["claude.ai"],
    inputSelectors: [
      'div.ProseMirror[contenteditable="true"]',
      'div[contenteditable="true"][data-testid="chat-input"]',
      'div[contenteditable="true"][role="textbox"]'
    ]
  },
  {
    id: "gemini",
    label: "Gemini",
    hostnames: ["gemini.google.com"],
    inputSelectors: [
      'rich-textarea div.ql-editor[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]'
    ]
  },
  {
    id: "perplexity",
    label: "Perplexity",
    hostnames: ["www.perplexity.ai"],
    inputSelectors: [
      'textarea[placeholder*="Ask"]',
      "textarea",
      'div[contenteditable="true"][role="textbox"]'
    ]
  }
];

export function detectSite(hostname: string): SiteAdapter | null {
  const normalized = hostname.trim().toLowerCase();
  return SITE_ADAPTERS.find((site) => site.hostnames.includes(normalized)) ?? null;
}

export function findPromptInput(doc: Document, site: SiteAdapter): HTMLElement | null {
  for (const selector of site.inputSelectors) {
    const el = doc.querySelector<HTMLElement>(selector);
    if (el) {
      return el;
    }
  }
  return null;
}

function isTextInputControl(el: HTMLElement): el is HTMLTextAreaElement | HTMLInputElement {
  if (typeof HTMLTextAreaElement !== "undefined" && el instanceof HTMLTextAreaElement) {
    return true;
  }
  if (typeof HTMLInputElement !== "undefined" && el instanceof HTMLInputElement) {
    return true;
  }
  return el.tagName === "TEXTAREA" || el.tagName === "INPUT";
}

export function readPromptText(el: HTMLElement): string {
  if (isTextInputControl(el)) {
    return el.value.trim();
  }
  return (el.textContent ?? "").trim();
}

export function insertContextIntoPrompt(el: HTMLElement, contextBlock: string): boolean {
  const block = contextBlock.trim();
  if (!block) return false;

  if (isTextInputControl(el)) {
    const existing = el.value.trim();
    el.value = existing ? `${block}\n\n${el.value}` : `${block}\n\n`;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.focus();
    return true;
  }

  // ContentEditable editors (ProseMirror / Quill / ChatGPT rich composer)
  // Uses textContent / Text nodes strictly for XSS safety.
  const existing = (el.textContent ?? "").trim();
  const nextText = existing ? `${block}\n\n${existing}` : `${block}\n\n`;
  el.textContent = nextText;
  const ev =
    typeof InputEvent !== "undefined"
      ? new InputEvent("input", { bubbles: true, inputType: "insertText", data: block })
      : new Event("input", { bubbles: true });
  el.dispatchEvent(ev);
  el.focus();
  return true;
}
