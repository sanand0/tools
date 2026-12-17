import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { loadFrom, sleep } from "../common/testutils.js";

// Pure logic: load the bookmarklet into a bare context, with no DOM at all.
const context = {};
vm.runInNewContext(fs.readFileSync(path.join(import.meta.dirname, "chatgpt-auto-continue.js"), "utf8"), context);
const { parseStatus, decide, newFlow, replyModel, describeModel, PROMPTS, SUFFIX, CONFIG } = context.chatgptAutoContinue;

const reply = (status, body = "Did the step.\n\nSome findings here.") => `${body}\n\n${status}`;

/** Feed replies through decide(), returning each decision. */
function replay(replies, flow = newFlow(), options = {}) {
  return replies.map((text) => {
    const result = decide(text, flow, options);
    flow = result.flow;
    return result;
  });
}

describe("parseStatus", () => {
  it.each([
    ["STATUS: 🔵 NEXT - check the sources", "NEXT", "check the sources"],
    ["STATUS: 🔵 NEXT — check the sources", "NEXT", "check the sources"],
    ["STATUS: NEXT: check the sources", "NEXT", "check the sources"],
    ["**STATUS:** 🔵 NEXT - check the sources", "NEXT", "check the sources"],
    ["`STATUS: 🟡 NEED - pick option A or B`", "NEED", "pick option A or B"],
    ["Status: 🟢 Done", "DONE", ""],
    ["STATUS: 🟢 NEXT - word wins over emoji", "NEXT", "word wins over emoji"],
    ["STATUS: 🔴 BLOCKED - no access to the drive", "BLOCKED", "no access to the drive"],
  ])("reads %j", (line, status, detail) => {
    expect(parseStatus(reply(line))).toEqual({ status, detail });
  });

  it("uses the last STATUS line, only near the end, and ignores the quoted format", () => {
    const quoted = "I'll end each reply with STATUS: 🟢 DONE when finished.\nStep 1.\nStep 2.\nStep 3.\nStep 4.\nStep 5.";
    expect(parseStatus(quoted)).toBeNull();
    expect(parseStatus("STATUS: 🔵 NEXT - <next step> | STATUS: 🟢 DONE | STATUS: 🟡 NEED - <x>")).toBeNull();
    expect(parseStatus("STATUS: 🔵 NEXT - old\nmore\nSTATUS: 🟢 DONE")).toEqual({ status: "DONE", detail: "" });
    expect(parseStatus("No status at all.")).toBeNull();
  });
});

describe("decide", () => {
  it("ends every prompt with the STATUS reminder and never types an approval", () => {
    for (const prompt of Object.values(PROMPTS)) {
      expect(prompt + SUFFIX).toMatch(/\(End with the STATUS line\.\)$/);
      expect(prompt).not.toMatch(/^\W*(yes|ok|approve|authori[sz]ed|send it|go ahead)\b/i);
    }
  });

  it("varies Continue on a schedule", () => {
    const steps = ["gather the data", "clean the rows", "chart trends", "compare regions", "rank options", "check outliers", "test assumptions", "list risks"];
    const kinds = replay(steps.map((step) => reply(`STATUS: 🔵 NEXT - ${step}`))).map((r) => r.kind);
    expect(kinds).toEqual(["continue", "continue", "skills", "continue", "checkpoint", "skills", "verify", "continue"]);
  });

  it("verifies before final drafting and asks for my writing style on drafts", () => {
    const [, , , final] = replay([
      reply("STATUS: 🔵 NEXT - gather the data"),
      reply("STATUS: 🔵 NEXT - clean the rows"),
      reply("STATUS: 🔵 NEXT - chart trends"),
      reply("STATUS: 🔵 NEXT - consolidate the final deliverable"),
    ]);
    expect(final.kind).toBe("verify");
    expect(decide(reply("STATUS: 🔵 NEXT - write the reply to Priya"), newFlow()).kind).toBe("write");
  });

  it("asks for thoroughness when replies shrink", () => {
    const long = "x".repeat(3000);
    const results = replay([
      reply("STATUS: 🔵 NEXT - step alpha", long),
      reply("STATUS: 🔵 NEXT - step bravo", long),
      reply("STATUS: 🔵 NEXT - step charlie", long),
      reply("STATUS: 🔵 NEXT - step delta", "Short."),
    ]);
    expect(results.at(-1).kind).toBe("thorough");
  });

  it("audits once on DONE, then stops at the second DONE", () => {
    const [first, second] = replay([reply("STATUS: 🟢 DONE"), reply("STATUS: 🟢 DONE")]);
    expect(first).toMatchObject({ action: "send", kind: "audit" });
    expect(first.prompt).toBe(PROMPTS.audit + SUFFIX);
    expect(second).toMatchObject({ action: "stop", status: "DONE" });
  });

  it("stops at once on a DONE that reports something sent, but not on a denial", () => {
    expect(decide(reply("STATUS: 🟢 DONE", "Email sent to the team."), newFlow())).toMatchObject({ action: "stop" });
    expect(decide(reply("STATUS: 🟢 DONE", "The survey was submitted and verified."), newFlow())).toMatchObject({ action: "stop" });
    for (const body of ["Nothing was published or sent.", "No email has been sent.", "I haven't submitted the form."])
      expect(decide(reply("STATUS: 🟢 DONE", body), newFlow())).toMatchObject({ action: "send", kind: "audit" });
  });

  it("stops on NEED and retries BLOCKED once", () => {
    expect(decide(reply("STATUS: 🟡 NEED - choose a vendor"), newFlow())).toMatchObject({
      action: "stop",
      reason: "ChatGPT needs you: choose a vendor",
    });
    const [retry, again] = replay([reply("STATUS: 🔴 BLOCKED - tool down"), reply("STATUS: 🔴 BLOCKED - still down")]);
    expect(retry).toMatchObject({ action: "send", kind: "retry" });
    expect(again).toMatchObject({ action: "stop" });
  });

  it("asks for a missing STATUS line once", () => {
    const [ask, stop] = replay(["Here is some work.", "More work, still no status."]);
    expect(ask).toMatchObject({ action: "send", kind: "format" });
    expect(ask.prompt).toContain("STATUS: 🔵 NEXT - <next step>");
    expect(stop).toMatchObject({ action: "stop" });
  });

  it.each(["send the email to Ravi", "post the summary on Slack", "submit the form", "delete old drafts", "pay the invoice"])(
    "stops before an irreversible step: %s",
    (step) => {
      expect(decide(reply(`STATUS: 🔵 NEXT - ${step}`), newFlow())).toMatchObject({ action: "stop" });
    },
  );

  it("continues on preparatory steps that mention sending", () => {
    expect(decide(reply("STATUS: 🔵 NEXT - draft the email, without sending"), newFlow())).toMatchObject({ action: "send" });
  });

  it("doesn't mistake similar-looking steps for a repeat", () => {
    const steps = ["Fun fact about anatomy", "Fun fact about intelligence", "Fun fact about camouflage", "One-sentence summary"];
    expect(replay(steps.map((step) => reply(`STATUS: 🔵 NEXT - ${step}`))).map((r) => r.kind)).toEqual([
      "continue",
      "continue",
      "skills",
      "continue",
    ]);
  });

  it("unsticks a repeated next step, then stops", () => {
    const same = reply("STATUS: 🔵 NEXT - run the visual check in Word");
    const results = replay([same, same, same, same]);
    expect(results.map((r) => r.kind ?? r.action)).toEqual(["continue", "continue", "unstick", "stop"]);
  });

  it("stops at the turn limit", () => {
    const results = replay(
      Array.from({ length: 5 }, (_, i) => reply(`STATUS: 🔵 NEXT - step number ${"abcdefgh"[i]} of the plan with topic ${i * 17}`)),
      newFlow(),
      { maxTurns: 3 },
    );
    expect(results.map((r) => r.action)).toEqual(["send", "send", "send", "stop", "stop"]);
    expect(results[3].reason).toMatch(/turn limit/);
    expect(CONFIG.maxTurns).toBe(30);
  });

  it("does not mutate the flow it is given", () => {
    const flow = newFlow();
    decide(reply("STATUS: 🔵 NEXT - step"), flow);
    expect(flow).toEqual(newFlow());
  });
});

describe("model info", () => {
  const node = (id, parent, message) => ({ id, parent, message: { id, ...message } });
  const conversation = {
    mapping: {
      u1: node("u1", null, { author: { role: "user" }, metadata: { thinking_effort: "max" } }),
      recap: node("recap", "u1", {
        author: { role: "assistant" },
        content: { content_type: "reasoning_recap" },
        metadata: { finished_duration_sec: 65, thinking_effort: "standard", model_slug: "gpt-6-thinking" },
      }),
      r1: node("r1", "recap", { author: { role: "assistant" }, metadata: { model_slug: "gpt-6-thinking" } }),
      u2: node("u2", "r1", { author: { role: "user" } }),
      r2: node("r2", "u2", { author: { role: "assistant" }, metadata: { resolved_model_slug: "gpt-6-2-instant" } }),
    },
  };

  it("reads a reply's model, effort and thinking time from its own turn only", () => {
    expect(replyModel(conversation, "r1")).toEqual({ model: "gpt-6-thinking", thinkingEffort: "standard", thinkingSeconds: 65 });
    expect(replyModel(conversation, "r2")).toEqual({ model: "gpt-6-2-instant" });
    expect(replyModel(conversation, "missing")).toBeNull();
    expect(replyModel({}, "r1")).toBeNull();
  });

  it("describes the model for the panel", () => {
    expect(describeModel({ model: "gpt-6-thinking", label: "Thinking", effort: "standard", thinkingSeconds: 65 })).toBe(
      "gpt-6-thinking · Thinking · effort standard · thought 1m 5s",
    );
    expect(describeModel({ label: "Instant", effort: "none" })).toBe("Instant · effort none");
    expect(describeModel(null)).toBe("");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Page integration: a synthetic page shaped like ChatGPT's current DOM.
// ---------------------------------------------------------------------------------------------------------------

const fast = { sendDelayMs: 30, settleMs: 0, tickMs: 40, sendTimeoutMs: 3000, draftAlertMs: 300 };
const SENT = (kind) => PROMPTS[kind] + SUFFIX;

const turnHTML = (n, userText, replyText) => `
  <div data-turn-key="t${n}">
    <div data-talvt-turn-state="${replyText === undefined ? "streaming" : "complete"}">
      <div data-accepted-prompt-id="u${n}"><div data-user-message-bubble="true">${userText}</div>
        <button aria-label="Copy message">c</button></div>
      ${
        replyText === undefined
          ? ""
          : `<div data-final-response data-chatgpt-search-message-ids="r${n}"><div data-response-body="r${n}">
               <div data-markdown-copy="contents">${replyText.split("\n").map((l) => `<p>${l}</p>`).join("")}</div>
               <div data-testid="chatgpt-writing-block"><div contenteditable="true" role="textbox" aria-label="Start writing">An editable draft inside the reply</div></div>
             </div></div>
             <div><button aria-label="Copy">c</button><button aria-label="Feedback">f</button></div>`
      }
    </div>
  </div>`;

async function setup(firstReply, url = "https://chatgpt.com/c/abc") {
  const { page, window, document } = await loadFrom(import.meta.dirname);
  const link = document.querySelector('[data-scraper="chatgpt-auto-continue"]');
  await vi.waitFor(() => expect(link.href).toMatch(/^javascript:/));
  const label = link.textContent.trim();
  const code = decodeURIComponent(link.href.slice("javascript:".length));
  page.url = url;
  document.title = "Plan the offsite";
  document.body.innerHTML = `<main id="thread">${turnHTML(1, "Plan the offsite step by step.", firstReply)}</main>
    <form data-chatgpt-composer><div contenteditable="true" role="textbox" aria-label="Ask ChatGPT"></div>
      <div data-composer-model-picker><button type="button" aria-label="Select ChatGPT model" data-selected-reasoning-effort="none">Instant</button></div>
      <button type="button" data-testid="send-button">Send</button></form>`;
  const box = document.querySelector('[aria-label="Ask ChatGPT"]');
  const sendButton = document.querySelector('[data-testid="send-button"]');
  sendButton.remove();
  // Like ChatGPT, the Send button only renders a moment after there's text in the box.
  document.execCommand = vi.fn((command, ui, text) => {
    box.textContent = text;
    setTimeout(() => box.after(sendButton), 120);
    return true;
  });
  // ChatGPT's conversation API: every reply r<n> was written by gpt-6-2-instant after 12s of thinking.
  window.fetch = vi.fn(async (url) => {
    const mapping = {};
    for (let n = 1; n < 20; n++) {
      mapping[`u${n}`] = { parent: n > 1 ? `r${n - 1}` : null, message: { id: `u${n}`, author: { role: "user" } } };
      mapping[`k${n}`] = { parent: `u${n}`, message: { id: `k${n}`, author: { role: "assistant" }, content: { content_type: "reasoning_recap" }, metadata: { finished_duration_sec: 12 } } };
      mapping[`r${n}`] = { parent: `k${n}`, message: { id: `r${n}`, author: { role: "assistant" }, metadata: { model_slug: "gpt-6-2-instant" } } };
    }
    return { ok: true, json: async () => (String(url).includes("/api/auth/session") ? { accessToken: "token" } : { mapping }) };
  });
  const notes = [];
  window.Notification = class {
    static permission = "granted";
    static requestPermission = vi.fn();
    constructor(title, options) {
      notes.push({ title, ...options });
    }
  };
  // Clicking Send clears the box and shows the message in a new turn whose reply is still streaming.
  const sent = [];
  let turn = 1;
  sendButton.addEventListener("click", () => {
    sent.push(box.textContent);
    turn++;
    document.querySelector("#thread").insertAdjacentHTML("beforeend", turnHTML(turn, box.textContent));
    box.textContent = "";
    sendButton.remove();
  });
  const finish = (text) => {
    document.querySelector(`[data-turn-key="t${turn}"]`).outerHTML = turnHTML(turn, sent.at(-1), text);
  };
  const userSends = (text, replyText) => {
    turn++;
    document.querySelector("#thread").insertAdjacentHTML("beforeend", turnHTML(turn, text, replyText));
  };
  const panel = () => document.getElementById("chatgpt-auto-continue-panel");
  // Load the bookmarklet (it opens paused) and, unless told not to, click Run.
  const start = async ({ run = true } = {}) => {
    await page.evaluate(code.replace(/chatgptAutoContinue\.toggle\(\);$/, ""));
    const result = window.chatgptAutoContinue.toggle(fast);
    if (run) panel().querySelector('[data-ac="toggle"]').click();
    return result;
  };
  return { page, window, document, code, label, box, sent, notes, finish, userSends, panel, start };
}

describe("ChatGPT Auto-continue bookmarklet", () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it("is on the landing page and toggles with one click", async () => {
    const { page, window, code, label, panel, sent } = await setup("Done step one.\nSTATUS: 🔵 NEXT - pick a date");
    expect(label).toBe("ChatGPT Auto-continue");
    expect(code).toMatch(/chatgptAutoContinue\.toggle\(\);$/);
    await page.evaluate(code);
    expect(panel()).not.toBeNull();
    // It opens paused: Run is showing and nothing is sent until it's clicked.
    expect(panel().querySelector('[data-ac="toggle"]').textContent).toBe("Run");
    await sleep(300);
    expect(sent).toHaveLength(0);
    expect(typeof window.stopChatGPTAutoContinue).toBe("function");
    await page.evaluate(code);
    expect(panel()).toBeNull();
    expect(window.stopChatGPTAutoContinue).toBeUndefined();
  });

  it("continues, audits, stops on DONE, and resumes when I send a message", { timeout: 15_000 }, async () => {
    const t = await setup("Plan:\n1. Venue\n2. Agenda\nSTATUS: 🔵 NEXT - shortlist venues");
    const { window, document, sent, notes, finish, userSends, panel, box } = t;
    cleanup = () => window.stopChatGPTAutoContinue?.();
    await t.start();

    await vi.waitFor(() => expect(sent).toEqual([SENT("continue")]), { timeout: 2000 });
    expect(panel().textContent).toContain("1/30 · 29 left");
    expect(panel().textContent).toContain("Using: Instant · effort none");
    // r1 came before the bookmarklet started, so only the API's model is known.
    await vi.waitFor(() => expect(panel().textContent).toContain("Last reply: gpt-6-2-instant · thought 12s"), { timeout: 2000 });
    expect(window.fetch).toHaveBeenCalledWith("/backend-api/conversation/abc", {
      credentials: "same-origin",
      headers: { Authorization: "Bearer token" },
    });

    finish("Shortlisted 3 venues.\nSTATUS: 🟢 DONE");
    await vi.waitFor(() => expect(sent.at(-1)).toBe(SENT("audit")), { timeout: 2000 });
    // r2 answered a prompt the bookmarklet sent with the composer on Instant / none.
    await vi.waitFor(
      () => expect(panel().textContent).toContain("Last reply: gpt-6-2-instant · Instant · effort none · thought 12s"),
      { timeout: 2000 },
    );

    finish("Audited. Final plan below.\nSTATUS: 🟢 DONE");
    await vi.waitFor(() => expect(panel().textContent).toContain("Waiting for you"), { timeout: 2000 });
    expect(document.title).toMatch(/^⏸ Auto-continue stopped · Plan the offsite$/);
    expect(notes).toEqual([expect.objectContaining({ title: "ChatGPT auto-continue stopped", body: "done after the audit" })]);
    await sleep(150);
    expect(sent).toHaveLength(2);

    // I step in: counters reset and it resumes on the reply.
    userSends("Also add a backup venue.", "Added one.\nSTATUS: 🔵 NEXT - check prices");
    await vi.waitFor(() => expect(sent).toHaveLength(3), { timeout: 2000 });
    expect(sent.at(-1)).toBe(SENT("continue"));
    expect(panel().textContent).toContain("1/30 · 29 left");
    expect(document.title).toBe("Plan the offsite");

    // It never types over text in the box: it says what's there, alerts if it sits unchanged, and sends once it's clear.
    box.textContent = "half-typed thought";
    finish("Prices checked.\nSTATUS: 🔵 NEXT - book the call schedule");
    await vi.waitFor(() => expect(panel().textContent).toContain('the message box has "half-typed thought"'), { timeout: 2000 });
    await vi.waitFor(() => expect(notes.at(-1)?.title).toBe("ChatGPT auto-continue is waiting"), { timeout: 2000 });
    expect(document.title).toMatch(/^⏸ Auto-continue stopped · /);
    expect(sent).toHaveLength(3);
    box.textContent = "";
    await vi.waitFor(() => expect(sent).toHaveLength(4), { timeout: 2000 });
    expect(document.title).toBe("Plan the offsite");

    // Each reply is processed once, even across a restart.
    const log = JSON.parse(window.sessionStorage.getItem("chatgpt-auto-continue:abc")).log;
    expect(log.filter((e) => e.replyId === "r1")).toHaveLength(1);
    // Reloading the bookmarklet opens paused: nothing is sent until Run.
    window.stopChatGPTAutoContinue();
    await t.start({ run: false });
    expect(panel().querySelector('[data-ac="toggle"]').textContent).toBe("Run");
    expect(panel().textContent).toContain("Click Run");
    await sleep(200);
    expect(sent).toHaveLength(4);
  });

  it("Run acts on the latest reply after a stop or a pause, once the box is clear", { timeout: 10_000 }, async () => {
    const t = await setup("Plan drafted.\nSTATUS: 🟢 DONE");
    const { window, document, box, sent, panel, finish } = t;
    cleanup = () => window.stopChatGPTAutoContinue?.();
    await t.start();
    await vi.waitFor(() => expect(sent.at(-1)).toBe(SENT("audit")), { timeout: 2000 });
    finish("Audited.\nSTATUS: 🟢 DONE");
    await vi.waitFor(() => expect(panel().textContent).toContain("Waiting for you"), { timeout: 2000 });

    // A stray character holds it; clearing the box lets it act.
    box.textContent = "d";
    expect(panel().querySelector('[data-ac="toggle"]').textContent).toBe("Run");
    panel().querySelector('[data-ac="toggle"]').click();
    await vi.waitFor(() => expect(panel().textContent).toContain('the message box has "d"'), { timeout: 2000 });
    expect(sent).toHaveLength(1);
    box.textContent = "";
    // Fresh counters: the DONE reply gets its audit again.
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 2000 });
    expect(sent.at(-1)).toBe(SENT("audit"));
    const log = JSON.parse(window.sessionStorage.getItem("chatgpt-auto-continue:abc")).log;
    expect(log.map((e) => e.action)).toContain("now");
    expect(log.filter((e) => e.action === "stop")).toHaveLength(1); // one entry per stop

    // Pause drops the queued send; Run decides on the latest reply again.
    finish("Re-audited.\nSTATUS: 🔵 NEXT - check the venue list");
    const toggle = () => panel().querySelector('[data-ac="toggle"]');
    await vi.waitFor(() => expect(panel().textContent).toContain("Sending"), { timeout: 2000 });
    toggle().click();
    expect(toggle().textContent).toBe("Run");
    await sleep(150);
    expect(sent).toHaveLength(2);
    toggle().click();
    await vi.waitFor(() => expect(sent).toHaveLength(3), { timeout: 2000 });
    expect(toggle().textContent).toBe("Pause");

    // The close icon stops it.
    panel().querySelector('[data-ac="stop"]').click();
    expect(panel()).toBeNull();
  });

  it("stops on a pending tool approval without clicking it", { timeout: 10_000 }, async () => {
    const t = await setup("Step one done.\nSTATUS: 🔵 NEXT - read the files");
    const { window, document, sent, panel } = t;
    cleanup = () => window.stopChatGPTAutoContinue?.();
    document.querySelector('[data-turn-key="t1"] [data-talvt-turn-state]').insertAdjacentHTML(
      "beforeend",
      '<div><button type="button" id="approve">Approve</button><button type="button">Deny</button></div>',
    );
    const clicks = vi.fn();
    document.getElementById("approve").addEventListener("click", clicks);
    await t.start();
    await vi.waitFor(() => expect(panel().textContent).toContain("waiting for approval"), { timeout: 2000 });
    await sleep(150);
    expect(sent).toEqual([]);
    expect(clicks).not.toHaveBeenCalled();
  });

  it("stops when I switch to another chat", { timeout: 10_000 }, async () => {
    const t = await setup("Working on it.\nSTATUS: 🟡 NEED - which city?");
    const { page, window, document, sent, panel } = t;
    cleanup = () => window.stopChatGPTAutoContinue?.();
    await t.start();
    await vi.waitFor(() => expect(panel().textContent).toContain("ChatGPT needs you: which city?"), { timeout: 2000 });
    t.userSends("Singapore.", undefined);
    await vi.waitFor(() => expect(panel().textContent).toContain("ChatGPT is writing"), { timeout: 2000 });
    const log = JSON.parse(window.sessionStorage.getItem("chatgpt-auto-continue:abc")).log;
    expect(log.at(-1)).toMatchObject({ action: "user", reason: "you sent a message; counters reset" });
    page.url = "https://chatgpt.com/c/other";
    document.querySelector("#thread").append(document.createElement("div"));
    await vi.waitFor(() => expect(panel().textContent).toContain("switched to another chat"), { timeout: 2000 });
    expect(sent).toEqual([]);
  });
});
