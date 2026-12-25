import { describe, expect, test } from "bun:test";
import { detectSite, findPromptInput, insertContextIntoPrompt, readPromptText } from "../src/sites.js";

function makeFakeElement(tagName: string, initialText = "") {
  const events: string[] = [];
  let focused = false;
  const el: Record<string, unknown> = {
    tagName: tagName.toUpperCase(),
    value: initialText,
    textContent: initialText,
    dispatchEvent(ev: Event) {
      events.push(ev.type);
      return true;
    },
    focus() {
      focused = true;
    },
    getEvents: () => events,
    wasFocused: () => focused
  };
  return el;
}

describe("Site adapters and prompt input insertion", () => {
  test("findPromptInput checks selectors in priority order", () => {
    const claudeSite = detectSite("claude.ai")!;
    const editor = makeFakeElement("div", "How did we configure DNR?");
    const queried: string[] = [];
    const fakeDoc = {
      querySelector(sel: string) {
        queried.push(sel);
        return sel === 'div.ProseMirror[contenteditable="true"]' ? editor : null;
      }
    } as unknown as Document;

    const found = findPromptInput(fakeDoc, claudeSite);
    expect(found).toBe(editor as unknown as HTMLElement);
    expect(queried).toEqual(['div.ProseMirror[contenteditable="true"]']);
  });

  test("insertContextIntoPrompt prepends delimited context to textarea without losing existing text", () => {
    const ta = makeFakeElement("textarea", "Explain the auth flow.");
    const el = ta as unknown as HTMLTextAreaElement;
    expect(readPromptText(el)).toBe("Explain the auth flow.");

    const ok = insertContextIntoPrompt(el, '<claude-mem-context project="app">\n- #1 Auth\n</claude-mem-context>');
    expect(ok).toBe(true);
    expect(ta.value).toBe('<claude-mem-context project="app">\n- #1 Auth\n</claude-mem-context>\n\nExplain the auth flow.');
    expect((ta.getEvents as () => string[])()).toEqual(["input", "change"]);
    expect((ta.wasFocused as () => boolean)()).toBe(true);
  });

  test("insertContextIntoPrompt prepends delimited context to contenteditable via textContent", () => {
    const div = makeFakeElement("div", "Summarize recent decisions");
    const el = div as unknown as HTMLElement;
    expect(readPromptText(el)).toBe("Summarize recent decisions");

    const ok = insertContextIntoPrompt(el, '<claude-mem-context project="app">\n- #2 DNR\n</claude-mem-context>');
    expect(ok).toBe(true);
    expect(div.textContent).toBe('<claude-mem-context project="app">\n- #2 DNR\n</claude-mem-context>\n\nSummarize recent decisions');
    expect((div.getEvents as () => string[])()).toEqual(["input"]);
    expect((div.wasFocused as () => boolean)()).toBe(true);
  });
});
