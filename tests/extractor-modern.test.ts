import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { extractConversation } from "../src/content/extractor";

const USER = "12345678-1234-1234-1234-123456789abc";
const ANSWER = "abcdef01-1234-1234-1234-123456789abc";
const options = { loadAll: false, includeReasoning: false, includeTools: false, includeTimestamps: true, captureImages: false };

function setup(html: string) {
  const { window } = new JSDOM(html, { url: "https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef" });
  for (const [key, value] of Object.entries({
    document: window.document, location: window.location, Node: window.Node,
    HTMLAnchorElement: window.HTMLAnchorElement, getComputedStyle: window.getComputedStyle.bind(window)
  })) vi.stubGlobal(key, value);
  Object.defineProperty(window.HTMLElement.prototype, "scrollTo", {
    value: function (this: HTMLElement, options: ScrollToOptions) { this.scrollTop = options.top || 0; },
    configurable: true, writable: true
  });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503 })));
  return window;
}
afterEach(() => vi.unstubAllGlobals());

describe("rendered transcript compatibility", () => {
  const layouts = [
    ["legacy", `<main id="thread"><section data-turn-id="turn-u" data-turn="user"><div data-message-author-role="user" data-message-id="${USER}"><div class="whitespace-pre-wrap">Hi</div></div></section><section data-turn-id="turn-a" data-turn="assistant"><div data-message-author-role="assistant" data-message-id="${ANSWER}"><div class="markdown"><p>Answer <strong>bold</strong></p></div></div></section></main>`],
    ["list transcript", `<ol data-conversation-transcript><li data-message-role="user" id="${USER}"><h4 data-message-attribution>You said:</h4><button data-user-message-bubble><p data-user-message-copy>Hi</p></button><div data-message-actions>Copy message</div></li><li data-message-role="assistant" id="${ANSWER}"><h4 data-message-attribution>ChatGPT said:</h4><div data-assistant-markdown-root><p>Answer <strong>bold</strong></p><span data-message-content-controls>Copy</span></div></li></ol>`],
    ["signed-in units", `<main><div data-app-action-timeline-scroll style="display:flex;flex-direction:column-reverse"><div data-turn-key="same-turn"><div data-chatgpt-search-unit-key="fallback-turn-0:0:user" data-chatgpt-search-message-ids="${USER}"><h4 data-conversation-role="user">You said:</h4><div data-user-message-bubble="true"><div dir="auto">Hi</div></div></div><div data-chatgpt-search-unit-key="fallback-turn-0:1:assistant" data-chatgpt-search-message-ids="${ANSWER} ${ANSWER}"><h4 data-conversation-role="assistant">ChatGPT said:</h4><div data-chatgpt-selection-message-id="${ANSWER}"><div data-markdown-text-style><p>Answer <strong>bold</strong></p></div></div></div></div></div></main>`]
  ];
  it.each(layouts)("exports both messages from %s without metadata", async (_name, html) => {
    setup(html);
    const result = await extractConversation(options);
    expect(result.messages.map(m => [m.role, m.messageId, m.markdown])).toEqual([
      ["user", USER, "Hi"], ["assistant", ANSWER, "Answer **bold**"]
    ]);
    expect(result.diagnostics.extractionSource).toBe("dom");
    expect(result.diagnostics.missingTurns).toBe(0);
  });
  it("uses the same modern message IDs for hybrid recovery, without duplicating turns", async () => {
    setup(layouts[2][1]);
    const metadata = { title: "Test", current_node: ANSWER, mapping: {
      [USER]: { parent: null, message: { id: USER, author: {role:"user"}, content:{content_type:"text",parts:["Hi"]} } },
      [ANSWER]: { parent: USER, message: { id: ANSWER, author: {role:"assistant"}, content:{content_type:"text",parts:["Answer **bold**"]}, end_turn:true } }
    }};
    vi.stubGlobal("fetch", vi.fn(async () => ({ok:true, status:200, json:async () => metadata})));
    const result = await extractConversation(options);
    expect(result.messages).toHaveLength(2);
    expect(result.messages.every(m => m.source === "merged")).toBe(true);
    expect(result.diagnostics.extractionSource).toBe("hybrid");
  });
  it("does not mistake message chrome for a conversation", async () => {
    setup('<main><button>New chat</button><div>Ask anything</div></main>');
    await expect(extractConversation(options)).rejects.toThrow("No ChatGPT conversation");
  });
  it("sweeps the negative scroll range and restores the original position", async () => {
    const window = setup(layouts[2][1]);
    const root = window.document.querySelector<HTMLElement>("[data-app-action-timeline-scroll]")!;
    Object.defineProperties(root, {scrollHeight:{value:1600}, clientHeight:{value:600}});
    root.scrollTop = -100;
    const visited: number[] = [];
    root.scrollTo = ((args: ScrollToOptions) => { visited.push(args.top || 0); root.scrollTop = args.top || 0; }) as typeof root.scrollTo;
    const result = await extractConversation({...options, loadAll:true});
    expect(result.messages).toHaveLength(2);
    expect(visited).toContain(-1000);
    expect(visited).toContain(0);
    expect(root.scrollTop).toBe(-100);
  });
});
