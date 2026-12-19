// @ts-check
// ChatGPT auto-continue: when a reply ends with "STATUS: NEXT - <step>", type the next prompt; on "STATUS: WAIT 30s", wait,
// then continue; on "STATUS: TOOLS - <step>", or when a reply took ChatGPT's no-reasoning path (which never calls tools),
// nudge it to use its tools, then @mention the app (that one turn runs on a paid model); stop and alert on DONE/NEED/BLOCKED.
// Three layers: pure decision logic (no page access, tested offline), a page adapter (every ChatGPT selector lives
// there), and a controller that watches the page, sends prompts, and shows the panel.
(function (root) {
  // ---------------------------------------------------------------------------------------------------------------
  // 1. Pure decision logic
  // ---------------------------------------------------------------------------------------------------------------

  const CONFIG = {
    maxTurns: 30, // automated prompts before waiting for you; resets when you send a message yourself
    skillsEvery: 3,
    checkpointEvery: 5,
    verifyEvery: 7,
    verifyBeforeFinalAfter: 3, // verify before final drafting, if at least this many turns since the last verify
    stallRepeats: 3, // the same next step this many times in a row means it's stuck
    stallSimilarity: 0.75, // word overlap at which two next steps count as "the same"
    shrinkRatio: 0.5, // a reply under half the median length of earlier replies is "shrinking"
    statusLines: 4, // the STATUS line must be within this many non-empty lines from the end
    sendDelayMs: 3000, // wait before typing, so you can step in
    settleMs: 1000, // reply text must stay unchanged this long before it counts as finished
    sendTimeoutMs: 20000, // stop if a sent prompt hasn't appeared by then
    tickMs: 1500, // backup check when the page is quiet; MutationObserver drives the rest
    draftAlertMs: 30000, // alert if text left in the message box holds up a send this long
    waitDefaultSec: 60, // "STATUS: WAIT" with no number waits this long
    waitMinSec: 5,
    waitMaxSec: 600, // cap, so a typo like "WAIT 3000s" doesn't park the chat for an hour
    maxWaits: 10, // this many WAITs in a row means the job isn't finishing; stop and tell you
    mentionApp: "", // app to @mention when a turn needs tools; "" = the last app you @mentioned in this chat
    maxMentions: 6, // @mention turns per run. Each runs on a model that counts against your usage limits
    nrMentionAfter: 2, // no-reasoning replies in a row before the @mention. The first gets a free "use your tools" nudge
    metaTimeoutMs: 4000, // how long to wait for the conversation API before deciding without it
    logLimit: 500,
  };

  const SUFFIX = " (End with the STATUS line.)";
  const FORMAT =
    "End every reply with one line: STATUS: 🔵 NEXT - <next step> | STATUS: 🔵 WAIT <seconds>s - <what's running> | STATUS: 🟣 TOOLS - <what to read or run next> | STATUS: 🟢 DONE | STATUS: 🟡 NEED - <what you need from me> | STATUS: 🔴 BLOCKED - <what's missing>";

  /** @type {Record<string, string>} */
  const PROMPTS = {
    continue: "Continue.",
    skills: "Continue, using all relevant skills.",
    checkpoint:
      "Continue. First, in under 5 lines: what's done, what's left, and is the plan still right given what we've learnt? Revise it if not, then do the most valuable next step.",
    verify:
      "Continue. First verify the key claims the work rests on (check the originals, search again, or recalculate) and fix anything wrong.",
    thorough: "Continue, thoroughly. Do the step fully, not just plan it.",
    write: "Continue. Write it in my writing style.",
    unstick:
      "You've given the same next step several times. Do it a different way, or skip it, note the gap, and move on to the next most valuable step.",
    audit:
      "Before we finish: check the work against my original request and every correction I made in this chat. Fix any gaps. Then give the complete final deliverable.",
    retry: "Try another route, or skip this step and note the gap.",
    format: `Continue. ${FORMAT}`,
    wait: "Continue. Check on what you were waiting for.",
    tooluse: "Continue. Do the step now: use {app} to read or run what it needs, in one batch.",
    // {@} becomes the app's @mention pill
    mention: "{@} Continue. Read or run everything this step needs in as few calls as you can, then do the step.",
  };

  // A STATUS line: the word decides, the emoji is decoration. Tolerates "**", backticks, em dashes and colons.
  const STATUS_RE = /^\W*STATUS\b[^A-Za-z]*\b(NEXT|WAIT|TOOLS|DONE|NEED|BLOCKED)\b\W*(.*?)[\s*_`]*$/i;
  // Steps that reach other people or can't be undone. Stop before them.
  const IRREVERSIBLE_RE =
    /\b(send|sending|sends|submit|submitting|submits|post|posting|posts|publish|publishing|delete|deleting|deletes|pay|paying|purchase|purchasing)\b(?!-)/i;
  const PREPARATORY_RE = /\b(draft|drafting|prepare|preparing|without sending|not send|don't send|before sending)\b/i;
  // DONE after an outward action: stop at once, no audit. "No email was sent" doesn't count.
  const SENT_RE = /\b(sent|submitted|posted|published|emailed)\b/i;
  const NEGATION_RE = /\b(no|not|nothing|never|neither|nor|without|none)\b|n't\b/i;
  const reportsSent = (text) =>
    String(text)
      .split(/[.!?;\n]+/)
      .some((clause) => SENT_RE.test(clause) && !NEGATION_RE.test(clause.slice(0, clause.search(SENT_RE))));
  const WRITING_RE = /\b(draft|write|rewrite|reply|email|message|letter|post|article|blog|memo|write-?up)\b/i;
  const FINAL_RE = /\b(final|finali[sz]e|consolidat\w*|deliverable|write[- ]?up|draft)\b/i;
  // Never type anything that reads as an approval.
  const APPROVAL_RE = /^\W*(yes|y|ok|okay|sure|approve|approved|authori[sz]ed?|send it|go ahead|confirm(ed)?|allow)\b/i;

  /**
   * Last STATUS line in the last few lines of a reply, or null.
   * @param {string} text rendered reply text
   * @param {number} [lines]
   * @returns {{ status: "NEXT" | "WAIT" | "TOOLS" | "DONE" | "NEED" | "BLOCKED", detail: string } | null}
   */
  function parseStatus(text, lines = CONFIG.statusLines) {
    const tail = String(text || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-lines);
    for (const line of tail.reverse()) {
      // A line with several STATUS words is the format being quoted, not a status.
      if ((line.match(/\bSTATUS\b/gi) || []).length !== 1) continue;
      const match = line.match(STATUS_RE);
      if (match)
        return {
          status: /** @type {"NEXT" | "WAIT" | "TOOLS" | "DONE" | "NEED" | "BLOCKED"} */ (match[1].toUpperCase()),
          detail: match[2].trim(),
        };
    }
    return null;
  }

  /**
   * Seconds to wait for "STATUS: WAIT <n>s - ...", clamped to the config bounds. "90", "90s", "2m", "2 min" all work.
   * @param {string} detail text after WAIT
   * @param {Partial<typeof CONFIG>} [options]
   */
  function waitSeconds(detail, options = {}) {
    const config = { ...CONFIG, ...options };
    const match = String(detail || "").match(/^(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?)?\b/i);
    const sec = match ? Number(match[1]) * (/^m/i.test(match[2] || "") ? 60 : 1) : config.waitDefaultSec;
    return Math.round(Math.min(config.waitMaxSec, Math.max(config.waitMinSec, sec)));
  }

  const STOPWORDS = new Set(
    "the and for with from into about then this that these those your you our its are was were will next step steps".split(" "),
  );
  /** Word-set similarity (Jaccard, ignoring stopwords), 0..1 */
  function similarity(a, b) {
    const words = (s) => new Set((String(s).toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !STOPWORDS.has(w)));
    const A = words(a);
    const B = words(b);
    if (!A.size && !B.size) return 1;
    const shared = [...A].filter((w) => B.has(w)).length;
    return shared / (A.size + B.size - shared);
  }

  const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);

  /** Counters for one run of automated turns. Reset whenever you send a message yourself. */
  function newFlow() {
    return {
      turns: 0,
      since: { skills: 0, checkpoint: 0, verify: 0 },
      done: 0,
      blocked: 0,
      waits: 0,
      missing: 0,
      nr: 0, // no-reasoning replies in a row
      mentions: 0,
      lastKind: "",
      /** @type {{ status: string, detail: string, len: number }[]} */
      history: [],
    };
  }

  /**
   * Decide what to do with a finished reply. Pure: returns the next flow instead of changing the one passed in.
   * @param {string} text rendered reply text
   * @param {ReturnType<typeof newFlow>} flow
   * @param {Partial<typeof CONFIG>} [options]
   * @param {{ path?: string, tools?: number } | null} [meta] how the reply was made (see replyPath); unknown if missing
   * @returns {{ action: "send" | "stop", kind?: string, prompt?: string, mention?: boolean, waitMs?: number, status: string, detail: string, reason: string, flow: ReturnType<typeof newFlow> }}
   */
  function decide(text, flow, options = {}, meta = null) {
    const config = { ...CONFIG, ...options };
    const next = /** @type {ReturnType<typeof newFlow>} */ (JSON.parse(JSON.stringify(flow || newFlow())));
    const parsed = parseStatus(text, config.statusLines);
    const status = parsed?.status ?? "NONE";
    const detail = parsed?.detail ?? "";
    const len = String(text || "").length;
    const earlier = next.history.filter((h) => h.status === "NEXT").map((h) => h.len);
    next.history = [...next.history, { status, detail, len }].slice(-10);
    if (status !== "DONE") next.done = 0;
    if (status !== "BLOCKED") next.blocked = 0;
    if (status !== "WAIT") next.waits = 0;
    if (status !== "NONE") next.missing = 0;
    // The no-reasoning path never calls tools, so a reply that took it and still has work to do likely skipped the work.
    const skipped = meta?.path === "NR" && !meta.tools && (status === "NEXT" || status === "TOOLS");
    next.nr = skipped ? (next.nr || 0) + 1 : 0;

    const stop = (reason) => ({ action: /** @type {const} */ ("stop"), status, detail, reason, flow: next });
    const send = (kind, reason) => {
      next.turns++;
      for (const key of Object.keys(next.since)) next.since[key] = key === kind ? 0 : next.since[key] + 1;
      next.lastKind = kind;
      if (kind === "mention") next.mentions = (next.mentions || 0) + 1;
      const prompt = PROMPTS[kind].replace("{app}", config.mentionApp || "your tools") + SUFFIX;
      if (APPROVAL_RE.test(prompt)) return stop(`refused to send an approval-like prompt: ${prompt}`);
      return { action: /** @type {const} */ ("send"), kind, prompt, mention: kind === "mention", status, detail, reason, flow: next };
    };
    // @mention the app, unless there's none to mention or the run has used its share of paid turns
    const useTools = (reason) => {
      if (!config.mentionApp) return send("tooluse", `${reason}; no app to @mention, so nudging`);
      if ((next.mentions || 0) >= config.maxMentions) return send("tooluse", `${reason}; @mention limit reached, so nudging`);
      return send("mention", reason);
    };
    const due = (kind, every) => next.since[kind] >= every - 1;

    if (status === "NEED") return stop(`ChatGPT needs you: ${detail || "(no detail)"}`);
    if (next.turns >= config.maxTurns) return stop(`turn limit reached (${config.maxTurns})`);

    if (status === "NONE") {
      if (++next.missing >= 2) return stop("no STATUS line, even after asking for it");
      return send("format", "no STATUS line; asked for it once");
    }
    if (status === "BLOCKED") {
      if (++next.blocked >= 2) return stop(`blocked again: ${detail || "(no detail)"}`);
      return send("retry", `blocked: ${detail || "(no detail)"}; retrying once`);
    }
    if (status === "WAIT") {
      next.waits = (next.waits || 0) + 1; // history keeps only 10 replies, so count WAITs separately
      if (next.waits > config.maxWaits) return stop(`still waiting after ${config.maxWaits} waits in a row: ${detail}`);
      const sec = waitSeconds(detail, config);
      return { ...send("wait", `waiting ${sec}s: ${detail || "(no detail)"}`), waitMs: sec * 1000 };
    }
    if (status === "DONE") {
      if (reportsSent(`${detail}\n${String(text).slice(-800)}`)) return stop("done, and it reports sending or submitting something");
      if (++next.done >= 2 || flow?.lastKind === "audit") return stop("done after the audit");
      return send("audit", "done; auditing once");
    }

    // NEXT or TOOLS
    if (IRREVERSIBLE_RE.test(detail) && !PREPARATORY_RE.test(detail))
      return stop(`next step would send, post, submit, delete or pay: ${detail}`);
    // Tools worked on this turn, so the next may get them free. Only a reply that couldn't use them gets the @mention
    if (status === "TOOLS" && meta?.path === "R" && meta.tools)
      return send("tooluse", "ChatGPT asked for tools, and its tools worked this turn; trying the free way first");
    if (status === "TOOLS") return useTools("ChatGPT asked for tools");
    if (next.nr >= config.nrMentionAfter) return useTools(`${next.nr} no-reasoning replies in a row`);
    if (next.nr) return send("tooluse", "no-reasoning reply, no tool calls");
    const nexts = next.history.filter((h) => h.status === "NEXT").slice(-config.stallRepeats);
    const repeats = next.history.slice(-config.stallRepeats).every((h) => h.status === "NEXT");
    if (
      repeats &&
      nexts.length >= config.stallRepeats &&
      nexts.every((h, i) => !i || similarity(h.detail, nexts[i - 1].detail) >= config.stallSimilarity)
    )
      return next.lastKind === "unstick" ? stop(`stuck on the same step: ${detail}`) : send("unstick", "same next step 3 times");
    if (due("verify", config.verifyEvery)) return send("verify", `verify every ${config.verifyEvery} turns`);
    if (next.since.verify >= config.verifyBeforeFinalAfter - 1 && FINAL_RE.test(detail) && next.lastKind !== "verify")
      return send("verify", "verify before final drafting");
    if (due("checkpoint", config.checkpointEvery)) return send("checkpoint", `re-plan every ${config.checkpointEvery} turns`);
    if (earlier.length >= 3 && len < config.shrinkRatio * median(earlier) && next.lastKind !== "thorough")
      return send("thorough", "replies are shrinking");
    if (WRITING_RE.test(detail) && next.lastKind !== "write") return send("write", "next step is a draft");
    if (due("skills", config.skillsEvery)) return send("skills", `skills nudge every ${config.skillsEvery} turns`);
    return send("continue", "next step declared");
  }

  /**
   * Model, stored reasoning effort and thinking time of one reply, from ChatGPT's conversation API data.
   * Effort and thinking time sit on earlier messages of the same turn, so walk back to the user message.
   * @returns {{ model?: string, thinkingEffort?: string, thinkingSeconds?: number } | null}
   */
  function replyModel(conversation, messageId) {
    const mapping = conversation?.mapping || {};
    let node = Object.values(mapping).find((n) => n?.message?.id === messageId);
    if (!node) return null;
    const turn = [];
    while (node?.message && (turn.length === 0 || node.message.author?.role !== "user")) {
      turn.push(node.message);
      node = mapping[node.parent];
    }
    const model = turn.map((m) => m.metadata?.model_slug || m.metadata?.resolved_model_slug).find(Boolean);
    const thinkingEffort = turn.map((m) => m.metadata?.thinking_effort).find((v) => typeof v === "string" && v);
    const thinkingSeconds = turn
      .filter((m) => m.content?.content_type === "reasoning_recap")
      .reduce((total, m) => total + (Number(m.metadata?.finished_duration_sec) || 0), 0);
    return { ...(model && { model }), ...(thinkingEffort && { thinkingEffort }), ...(thinkingSeconds && { thinkingSeconds }) };
  }

  /**
   * How ChatGPT made one reply: path "R" (its reasoning path, which can call tools), "NR" (the no-reasoning path, which
   * never does) or "" (can't tell), and how many tool calls the turn made.
   * @returns {{ path: "R" | "NR" | "", tools: number } | null}
   */
  function replyPath(conversation, messageId) {
    const mapping = conversation?.mapping || {};
    let node = Object.values(mapping).find((n) => n?.message?.id === messageId);
    if (!node) return null;
    let reasoned = false;
    let plain = false;
    let tools = 0;
    for (let first = true; node?.message && (first || node.message.author?.role !== "user"); first = false) {
      const { metadata = {}, author, recipient } = node.message;
      if ("dil_v2_reasoning" in metadata || "reasoning_status" in metadata) reasoned = true;
      if ("model_dil_v2" in metadata) plain = true;
      if (author?.role === "assistant" && recipient && recipient !== "all") tools++;
      node = mapping[node.parent];
    }
    return { path: reasoned ? "R" : plain ? "NR" : "", tools };
  }

  /**
   * The app to @mention: the last one you @mentioned in this chat ("[$localmcp2](app://...)" in your messages), else the
   * last app ChatGPT called a tool on (a call's path starts "/LocalMCP2/...").
   */
  function mentionedApp(conversation) {
    const messages = Object.values(conversation?.mapping || {})
      .map((n) => n?.message)
      .filter(Boolean)
      .sort((a, b) => (b.create_time || 0) - (a.create_time || 0));
    const said = (m) => (m.content?.parts || []).filter((part) => typeof part === "string").join(" ");
    for (const m of messages.filter((m) => m.author?.role === "user")) {
      const match = said(m).match(/\[\$([^\]]+)\]\(app:\/\//);
      if (match) return match[1];
    }
    for (const m of messages.filter((m) => m.author?.role === "assistant" && m.recipient && m.recipient !== "all")) {
      const match = String(m.content?.text || "").match(/"path"\s*:\s*"\/([^/"]+)\//);
      if (match) return match[1];
    }
    return "";
  }

  const formatSeconds = (seconds) =>
    seconds >= 60 ? `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s` : `${Math.round(seconds)}s`;

  /**
   * One line for the panel, e.g. "gpt-6-thinking · Thinking · effort standard · thought 1m 5s".
   * @param {{ model?: string, label?: string, effort?: string, thinkingSeconds?: number } | null | undefined} info
   */
  function describeModel(info) {
    if (!info) return "";
    return [
      info.model,
      info.label && info.label !== info.model && info.label,
      info.effort && `effort ${info.effort}`,
      info.thinkingSeconds && `thought ${formatSeconds(info.thinkingSeconds)}`,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 2. Page adapter: the only code that knows ChatGPT's DOM. Newest selectors first; older ones as fallbacks.
  // ---------------------------------------------------------------------------------------------------------------

  const SELECTORS = {
    turn: '[data-turn-key], [data-testid^="conversation-turn-"]',
    turnState: "[data-talvt-turn-state]",
    userMessage: '[data-accepted-prompt-id], [data-message-author-role="user"][data-message-id]',
    userText: '[data-user-message-bubble], [data-message-author-role="user"]',
    reply: '[data-final-response], [data-message-author-role="assistant"][data-message-id]',
    replyBody: '[data-response-body], [data-markdown-copy="contents"], .markdown',
    replyContent: '[data-markdown-copy="contents"], .markdown, [data-message-author-role="assistant"]',
    copyButton: 'button[data-testid="copy-turn-action-button"], button[aria-label]',
    copyLabel: /^copy( response)?$/i,
    // Any editable element. The composer is the one outside the conversation (replies can hold editable writing blocks).
    editable: '[contenteditable="true"], textarea',
    transcript: '[data-turn-key], [data-testid^="conversation-turn-"], [data-message-author-role], [data-accepted-prompt-id], [data-final-response]',
    sendButton:
      '[data-testid="send-button"], #composer-submit-button, form[data-chatgpt-composer] button[aria-label*="Send" i], button[aria-label="Send prompt"]',
    stopButton:
      '[data-testid="stop-button"], form[data-chatgpt-composer] button[aria-label*="Stop" i], button[aria-label="Stop streaming"]',
    streaming: '[data-message-streaming="true"], .result-streaming',
    approvalLabel: /^(allow|always allow|approve|confirm|deny|decline|reject|authori[sz]e)\b/i,
    alert: '[role="alert"], [data-testid*="error" i], .text-token-text-error',
    errorText:
      /something went wrong|error (in|generating|while)|network error|rate limit|too many requests|usage (cap|limit)|reached (your|the) .*limit|hit (your|the) .*limit|limit reached|try again later/i,
    retryLabel: /^(retry|try again|regenerate)$/i,
    modelPicker: 'button[aria-label="Select ChatGPT model"], [data-composer-model-picker] button, button[data-selected-reasoning-effort]',
    effortAttr: "data-selected-reasoning-effort",
    session: "/api/auth/session",
    conversation: (id) => `/backend-api/conversation/${id}`,
    panelId: "chatgpt-auto-continue-panel",
  };

  /** @param {Document} doc */
  function pageAdapter(doc) {
    const outsidePanel = (el) => !el.closest(`#${SELECTORS.panelId}`);
    const all = (selector, scope = doc) => [...scope.querySelectorAll(selector)].filter(outsidePanel);
    const textOf = (el) => String(el?.innerText ?? el?.textContent ?? "").trim();
    const labelOf = (el) => (el.getAttribute("aria-label") || el.textContent || "").trim();
    const turnOf = (el) => el.closest(SELECTORS.turn) || el.parentElement || el;

    function chatKey(loc = doc.location) {
      return loc.hostname === "chatgpt.com" ? (loc.pathname.match(/\/c\/([^/?#]+)/)?.[1] ?? null) : null;
    }

    function lastUser() {
      const el = all(SELECTORS.userMessage).at(-1);
      if (!el) return null;
      const id = el.getAttribute("data-accepted-prompt-id") || el.getAttribute("data-message-id") || "";
      const bubble = el.matches(SELECTORS.userText) ? el : el.querySelector(SELECTORS.userText) || el;
      return { el, id, text: textOf(bubble) };
    }

    function lastReply() {
      const el = all(SELECTORS.reply).at(-1);
      if (!el) return null;
      const user = lastUser();
      // The reply must answer the latest user message, not an earlier one.
      if (user && !(user.el.compareDocumentPosition(el) & 4)) return null;
      const body = el.querySelector(SELECTORS.replyBody);
      const id =
        body?.getAttribute("data-response-body") ||
        el.getAttribute("data-chatgpt-search-message-ids")?.split(/\s+/)[0] ||
        el.getAttribute("data-message-id") ||
        turnOf(el).getAttribute("data-turn-key") ||
        "";
      const copyReady = all(SELECTORS.copyButton, turnOf(el)).some(
        (b) => SELECTORS.copyLabel.test(labelOf(b)) || b.getAttribute("data-testid") === "copy-turn-action-button",
      );
      return { el, id, text: textOf(body || el), copyReady };
    }

    function generating() {
      if (all(SELECTORS.stopButton).length || all(SELECTORS.streaming).length) return true;
      const state = all(SELECTORS.turnState).at(-1)?.getAttribute("data-talvt-turn-state");
      return Boolean(state && state !== "complete");
    }

    /** Why automation must wait for you, or "" */
    function blocker() {
      const turn = all(SELECTORS.turn).at(-1);
      // Buttons inside the reply's own content (widgets, links) aren't ChatGPT's controls.
      const buttons = turn ? all("button", turn).filter((b) => !b.closest(SELECTORS.replyContent)) : [];
      const approval = buttons.find((b) => SELECTORS.approvalLabel.test(labelOf(b)));
      if (approval) return `a tool is waiting for approval ("${labelOf(approval)}")`;
      const alert = all(SELECTORS.alert).find((el) => SELECTORS.errorText.test(textOf(el)));
      if (alert) return `ChatGPT shows an error: ${textOf(alert).slice(0, 120)}`;
      const retry = buttons.find((b) => SELECTORS.retryLabel.test(labelOf(b)));
      if (retry && !generating()) return `ChatGPT offers "${labelOf(retry)}"`;
      return "";
    }

    /** The message box: an editable element outside the conversation and not hidden, preferring one in a form. */
    function composer() {
      const boxes = all(SELECTORS.editable).filter(
        (el) => !el.closest(SELECTORS.transcript) && !el.closest("[hidden], [aria-hidden='true']") && !el.matches("[readonly], [disabled]"),
      );
      return /** @type {HTMLElement | null} */ (boxes.find((el) => el.closest("form")) ?? boxes[0] ?? null);
    }
    const composerText = () => {
      const box = composer();
      return box ? ("value" in box ? String(box.value) : textOf(box)).trim() : "";
    };

    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const insert = (text) => {
      try {
        return doc.execCommand?.("insertText", false, text) ?? false;
      } catch {
        return false;
      }
    };

    /** Type "@app" a letter at a time (the editor's suggestion list watches keystrokes), then pick the app's own entry. */
    async function mention(app, timeoutMs) {
      for (const ch of `@${app}`) {
        insert(ch);
        await pause(40);
      }
      // The entry whose whole text is the app's name: not "Old <app>", and not a pill in the conversation or the box
      const until = Date.now() + timeoutMs;
      let entry = null;
      while (!entry && Date.now() < until) {
        await pause(150);
        entry = all("body *").find(
          (el) =>
            !el.children.length &&
            textOf(el).toLowerCase() === app.toLowerCase() &&
            !el.closest(`${SELECTORS.transcript}, ${SELECTORS.editable}, a`) &&
            !el.closest("[hidden], [aria-hidden='true']") &&
            (typeof el.checkVisibility !== "function" || el.checkVisibility()),
        );
      }
      if (!entry) throw new Error(`no "${app}" entry in the @ list`);
      const target = entry.closest('[role="option"], [role="menuitem"], button, li') || entry;
      const View = doc.defaultView;
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
        target.dispatchEvent(new (View?.MouseEvent ?? Event)(type, { bubbles: true, cancelable: true }));
      await pause(300);
      if (composerText().toLowerCase().includes(`@${app.toLowerCase()}`)) throw new Error(`"${app}" didn't become a mention`);
    }

    /**
     * Type text into the empty composer, wait for ChatGPT to show its Send button, and click it. Rejects on failure.
     * "{@}" in the text becomes an @mention of `app`.
     */
    async function typeAndSend(text, timeoutMs = 3000, app = "") {
      const box = composer();
      if (!box) throw new Error("message box not found");
      box.focus();
      let afterMention = 0;
      if (text.includes("{@}")) {
        if (!app) throw new Error("no app to @mention");
        afterMention = 600; // after a mention the Send button is already showing; give the editor time to take the text
        const [before, after] = text.split("{@}");
        if (before.trim()) insert(before);
        await mention(app, timeoutMs);
        text = after.trimStart() ? ` ${after.trimStart()}` : "";
        if (!text) return clickSend(timeoutMs);
      }
      const typed = insert(text);
      if (!typed || !composerText()) {
        if ("value" in box) box.value = text;
        else box.textContent = text;
        box.dispatchEvent(new (doc.defaultView?.InputEvent ?? Event)("input", { bubbles: true }));
      }
      if (!composerText()) throw new Error("could not type into the message box");
      if (afterMention) await pause(afterMention);
      return clickSend(timeoutMs);
    }

    async function clickSend(timeoutMs) {
      // The Send button renders a moment after typing. (A synthetic Enter key is ignored by the editor.)
      const until = Date.now() + timeoutMs;
      for (;;) {
        const button = /** @type {HTMLButtonElement | undefined} */ (all(SELECTORS.sendButton).find((b) => !b.disabled));
        if (button) {
          button.click();
          return "button";
        }
        if (Date.now() > until) throw new Error("Send button not found");
        await pause(100);
      }
    }

    /** What the composer will use for the next message, e.g. { label: "Instant", effort: "none" } */
    function composerModel() {
      const button = all(SELECTORS.modelPicker)[0];
      if (!button) return null;
      const label = textOf(button).split("\n")[0].trim();
      const effort = button.getAttribute(SELECTORS.effortAttr) || "";
      return label || effort ? { ...(label && { label }), ...(effort && { effort }) } : null;
    }

    // The conversation API needs the session's bearer token. It's read from and sent to chatgpt.com only.
    let token = "";
    async function fetchConversation(id) {
      const fetchFn = doc.defaultView?.fetch?.bind(doc.defaultView);
      if (!fetchFn) return null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!token) {
          const session = await fetchFn(SELECTORS.session, { credentials: "same-origin" });
          token = session.ok ? ((await session.json())?.accessToken ?? "") : "";
        }
        const response = await fetchFn(SELECTORS.conversation(id), {
          credentials: "same-origin",
          ...(token && { headers: { Authorization: `Bearer ${token}` } }),
        });
        if (response.ok) return response.json();
        token = ""; // expired? fetch a fresh one once
      }
      return null;
    }

    return { chatKey, lastUser, lastReply, generating, blocker, composerText, typeAndSend, composerModel, fetchConversation };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 3. Controller: watch, decide, send, alert. State lives in sessionStorage, keyed by chat.
  // ---------------------------------------------------------------------------------------------------------------

  const STORE = "chatgpt-auto-continue:";
  const COLORS = { NEXT: "#0d6efd", WAIT: "#0dcaf0", TOOLS: "#6f42c1", DONE: "#198754", NEED: "#ffc107", BLOCKED: "#dc3545", NONE: "#6c757d" };
  const TITLE_PREFIX = "⏸ Auto-continue stopped · ";

  const sameText = (a, b) => {
    const clean = (s) => String(s).replace(/\s+/g, " ").trim();
    const x = clean(a);
    const y = clean(b);
    return Boolean(x && y) && (x === y || x.includes(y.slice(0, 60)) || y.includes(x.slice(0, 60)));
  };

  function start(options = {}) {
    const win = root;
    const doc = win.document;
    const config = { ...CONFIG, ...options };
    const page = pageAdapter(doc);
    const key = page.chatKey();
    if (!key) return null;
    const storeKey = STORE + key;

    const load = () => {
      try {
        return JSON.parse(win.sessionStorage.getItem(storeKey) || "null");
      } catch {
        return null;
      }
    };
    const run = {
      mode: "running", // running | paused | waiting (stopped, until you send a message) | off
      flow: newFlow(),
      lastReplyId: "",
      lastUserId: "",
      lastSent: "",
      /** @type {string[]} */ sentIds: [],
      /** @type {{ prompt: string, at: number } | null} */ pending: null,
      /** @type {{ prompt: string, kind: string, replyId: string, at: number, app?: string } | null} */ queued: null,
      app: "", // the app to @mention when a turn needs tools
      /** @type {object[]} */ log: [],
      status: "NONE",
      /** @type {{ label?: string, effort?: string } | null} */ sentWith: null, // composer setting when the latest message went out
      /** @type {{ model?: string, label?: string, effort?: string, thinkingSeconds?: number } | null} */ lastModel: null,
      note: "Watching for the next finished reply",
      reason: "",
      ...load(),
    };
    // It opens paused, with fresh counters: nothing is sent until you click Run.
    Object.assign(run, { mode: "paused", flow: newFlow(), pending: null, queued: null, reason: "", note: "Click Run to act on the latest reply." });
    run.lastUserId = page.lastUser()?.id ?? "";

    let settle = { id: "", text: "", at: 0 };
    let lastTick = 0;
    let timer = 0;
    let timerAt = 0;
    let sending = false;
    let deciding = false; // reading the conversation API before deciding
    let notified = false;
    /** Text in the message box that's holding up a send: { text, since, alerted } */
    let draft = null;
    let actNow = false; // Run: skip the send delay once
    const originalTitle = () => doc.title.replace(TITLE_PREFIX, "");

    const save = () => {
      try {
        win.sessionStorage.setItem(storeKey, JSON.stringify(run));
      } catch {}
    };
    const record = (entry) => {
      run.log = [...run.log, { at: new Date().toISOString(), ...entry }].slice(-config.logLimit);
    };

    // ---- Panel ----
    doc.getElementById(SELECTORS.panelId)?.remove();
    const panel = doc.createElement("div");
    panel.id = SELECTORS.panelId;
    panel.setAttribute("role", "status");
    panel.style.cssText =
      "position:fixed;right:16px;bottom:96px;z-index:2147483647;width:280px;padding:10px 12px;border-radius:12px;" +
      "background:#1f1f1f;color:#f5f5f5;font:12px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.35)";
    panel.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;font-weight:600">
        <span data-ac="dot" style="width:10px;height:10px;border-radius:50%;flex:none"></span>
        <span data-ac="title" style="flex:1">Auto-continue</span>
        <span data-ac="turns"></span>
        <button type="button" data-ac="stop" aria-label="Stop auto-continue" title="Stop auto-continue">×</button>
      </div>
      <div data-ac="note" style="margin:6px 0;color:#d0d0d0;overflow-wrap:anywhere"></div>
      <div style="margin:0 0 6px;color:#b8b8b8;overflow-wrap:anywhere">
        <div>Using: <span data-ac="using">—</span></div>
        <div>Last reply: <span data-ac="last">—</span></div>
      </div>
      <div style="display:flex;gap:6px">
        <button type="button" data-ac="toggle">Pause</button>
        <button type="button" data-ac="export">Export log</button>
      </div>`;
    for (const button of panel.querySelectorAll("button"))
      button.style.cssText =
        "flex:1;padding:3px 6px;border:1px solid #555;border-radius:6px;background:#2d2d2d;color:inherit;font:inherit;cursor:pointer";
    /** @type {HTMLElement} */ (panel.querySelector('[data-ac="stop"]')).style.cssText =
      "flex:none;padding:0 4px;border:0;background:none;color:inherit;font:16px/1 system-ui,sans-serif;cursor:pointer";
    doc.body.append(panel);
    const part = (name) => /** @type {HTMLElement} */ (panel.querySelector(`[data-ac="${name}"]`));

    // Write only what changed, so the panel doesn't feed the MutationObserver.
    const set = (el, prop, value) => {
      if (el[prop] !== value) el[prop] = value;
    };
    function render() {
      const dot = part("dot");
      const color = COLORS[run.status] ?? COLORS.NONE;
      if (dot.dataset.color !== color) {
        dot.dataset.color = color;
        dot.style.background = color;
      }
      set(part("title"), "textContent", { running: "Auto-continue", paused: "Paused", waiting: "Waiting for you" }[run.mode] ?? "Auto-continue");
      set(part("turns"), "textContent", `${run.flow.turns}/${config.maxTurns} · ${Math.max(0, config.maxTurns - run.flow.turns)} left`);
      set(part("note"), "textContent", run.note);
      const selection = page.composerModel();
      set(part("using"), "textContent", describeModel(selection) || "—");
      set(part("last"), "textContent", describeModel(run.lastModel) || "—");
      const toggle = part("toggle");
      set(toggle, "textContent", run.mode === "running" ? "Pause" : "Run");
      set(toggle, "title", run.mode === "running" ? "" : "Act on the latest reply now (clear the message box first)");
      if (run.mode === "waiting" || draft?.alerted) {
        if (!doc.title.startsWith(TITLE_PREFIX)) doc.title = TITLE_PREFIX + originalTitle();
      } else if (doc.title.startsWith(TITLE_PREFIX)) doc.title = originalTitle();
    }

    function beep() {
      try {
        const Audio = win.AudioContext || /** @type {any} */ (win).webkitAudioContext;
        if (!Audio) return;
        const ctx = new Audio();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.value = 0.15;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.25);
        osc.onended = () => ctx.close();
      } catch {}
    }

    function notify(reason, title = "ChatGPT auto-continue stopped") {
      try {
        if (win.Notification?.permission === "granted")
          new win.Notification(title, { body: reason, tag: storeKey });
      } catch {}
    }

    /** Stop and wait for you: keep watching, resume when you send a message. */
    function halt(reason, logged = false) {
      run.mode = "waiting";
      run.reason = reason;
      run.queued = null;
      run.note = `Stopped: ${reason}. Send a message to resume.`;
      if (!logged) record({ action: "stop", reason });
      save();
      render();
      if (!notified) {
        notified = true;
        beep();
        notify(reason);
      }
    }

    function steer(user) {
      record({ action: "user", reason: "you sent a message; counters reset", userId: user.id });
      Object.assign(run, { flow: newFlow(), queued: null, pending: null, reason: "" });
      if (run.mode === "waiting") run.mode = "running";
      run.note = "You sent a message: counters reset. Watching for the reply.";
      notified = false;
    }

    function tick() {
      lastTick = Date.now();
      if (run.mode === "off") return;
      if (page.chatKey() !== key) {
        if (run.mode !== "waiting") halt("switched to another chat");
        return;
      }

      const user = page.lastUser();
      if (user && user.text && user.id !== run.lastUserId) {
        run.lastUserId = user.id;
        // Ours if it matches what we just sent, or repeats our last prompt (ChatGPT can re-render it with a new ID).
        if (sameText(user.text, run.pending?.prompt ?? "") || sameText(user.text, run.lastSent)) {
          run.sentIds = [...run.sentIds, user.id].slice(-200);
          run.pending = null;
        } else if (!run.sentIds.includes(user.id)) {
          run.sentWith = page.composerModel();
          steer(user);
        }
        save();
      }
      if (run.mode !== "running") return render();

      if (run.pending && Date.now() - run.pending.at > config.sendTimeoutMs) {
        run.pending = null;
        run.lastReplyId = ""; // clicking the bookmarklet again retries this reply
        return halt("the prompt it sent didn't appear");
      }
      if (run.pending) return render();

      const problem = page.blocker();
      if (problem) return halt(problem);
      if (page.generating()) {
        settle = { id: "", text: "", at: 0 };
        run.note = run.queued ? run.note : "ChatGPT is writing…";
        return render();
      }

      if (sending || deciding) return;
      if (run.queued) return trySend();

      const reply = page.lastReply();
      if (!reply || !reply.id || reply.id === run.lastReplyId || !reply.copyReady) return render();
      if (settle.id !== reply.id || settle.text !== reply.text) {
        settle = { id: reply.id, text: reply.text, at: Date.now() };
        return schedule(config.settleMs);
      }
      if (Date.now() - settle.at < config.settleMs) return schedule(config.settleMs - (Date.now() - settle.at));

      // How the reply was made (reasoning path, tool calls) and which app to @mention come from the conversation API
      deciding = true;
      const timeout = new Promise((resolve) => setTimeout(() => resolve(null), config.metaTimeoutMs));
      Promise.race([page.fetchConversation(key).catch(() => null), timeout])
        .then((conversation) => act(reply, conversation))
        .finally(() => {
          deciding = false;
          schedule();
        });
    }

    /** Decide on a finished reply and queue the next prompt. */
    function act(reply, conversation) {
      if (run.mode !== "running" || page.lastReply()?.id !== reply.id || run.lastReplyId === reply.id) return;
      run.app = config.mentionApp || mentionedApp(conversation) || run.app || "";
      const meta = replyPath(conversation, reply.id);
      const result = decide(reply.text, run.flow, { ...config, mentionApp: run.app }, meta);
      run.flow = result.flow;
      run.lastReplyId = reply.id;
      run.status = result.status;
      lookUpModel(reply.id, conversation);
      record({
        replyId: reply.id,
        status: result.status,
        detail: result.detail.slice(0, 300),
        action: result.action,
        kind: result.kind,
        reason: result.reason,
        turns: run.flow.turns,
        ...(meta && { path: meta.path, tools: meta.tools }),
      });
      if (result.action === "stop") return halt(result.reason, true); // the decision above is the log entry
      const delay = actNow ? 0 : (result.waitMs ?? config.sendDelayMs);
      run.queued = {
        prompt: /** @type {string} */ (result.prompt),
        kind: /** @type {string} */ (result.kind),
        replyId: reply.id,
        at: Date.now() + delay,
        ...(result.mention && { app: run.app }),
      };
      actNow = false;
      run.note = result.waitMs
        ? `Waiting until ${new Date(Date.now() + delay).toLocaleTimeString()}, then "${PROMPTS.wait}" (${result.reason})`
        : `Sending "${PROMPTS[result.kind ?? ""]?.slice(0, 40)}…" (${result.reason})`;
      save();
      render();
      schedule(delay);
    }

    /** Fill "Last reply" from the conversation API; the reasoning level comes from the composer when it was sent. */
    function lookUpModel(replyId, fetched = null) {
      const used = { ...(run.sentWith?.label && { label: run.sentWith.label }), ...(run.sentWith?.effort && { effort: run.sentWith.effort }) };
      run.lastModel = Object.keys(used).length ? used : null;
      (fetched ? Promise.resolve(fetched) : page.fetchConversation(key))
        .then((conversation) => {
          if (run.lastReplyId !== replyId) return;
          const info = replyModel(conversation, replyId);
          if (!info) return;
          run.lastModel = { ...used, ...info, ...(info.thinkingEffort && { effort: info.thinkingEffort }) };
          delete (/** @type {any} */ (run.lastModel)).thinkingEffort;
          const entry = run.log.findLast?.((e) => e.replyId === replyId);
          if (entry) Object.assign(entry, { model: run.lastModel });
          save();
          render();
        })
        .catch(() => {});
    }

    /** Never type over your text. Say what's in the box, and alert if it sits there unchanged. */
    function holdForDraft(text) {
      const now = Date.now();
      if (draft?.text !== text) draft = { text, since: now, alerted: false };
      const quoted = text.length > 40 ? `${text.slice(0, 40)}…` : text;
      run.note = `Waiting: the message box has "${quoted}". Clear it or send it.`;
      if (!draft.alerted && now - draft.since >= config.draftAlertMs) {
        draft.alerted = true;
        record({ action: "hold", reason: `message box not empty: "${quoted}"` });
        save();
        beep();
        notify(`The message box has "${quoted}". Clear it or send it.`, "ChatGPT auto-continue is waiting");
      }
      render();
      // Typing triggers the MutationObserver; this wake-up covers text that just sits there.
      schedule(draft.alerted ? config.tickMs : Math.max(0, draft.since + config.draftAlertMs - now));
    }

    function trySend() {
      const queued = /** @type {NonNullable<typeof run.queued>} */ (run.queued);
      if (Date.now() < queued.at) return schedule(queued.at - Date.now());
      // Re-check right before sending.
      if (page.lastReply()?.id !== queued.replyId) {
        run.queued = null;
        return render();
      }
      const text = page.composerText();
      if (text) return holdForDraft(text);
      if (draft) {
        if (draft.alerted) record({ action: "resume", reason: "message box cleared" });
        draft = null;
      }
      sending = true;
      run.sentWith = page.composerModel();
      // Record the attempt first: if the click lands but the page changes, the prompt must still count as ours.
      const shown = queued.prompt.replace("{@}", "").trim(); // the pill's text shows up in front of it
      run.pending = { prompt: shown, at: Date.now() };
      run.lastSent = shown;
      run.queued = null;
      page
        .typeAndSend(queued.prompt, 3000, queued.app)
        .then((via) => {
          run.note = `Sent ${queued.kind}: ${run.log.at(-1)?.reason ?? ""}`;
          record({ action: "sent", kind: queued.kind, via, ...(run.sentWith && { with: run.sentWith }) });
          save();
          render();
        })
        .catch((error) => {
          run.pending = null;
          run.lastReplyId = ""; // clicking the bookmarklet again retries this reply
          halt(`couldn't send: ${error instanceof Error ? error.message : error}`);
        })
        .finally(() => {
          sending = false;
          schedule();
        });
    }

    // MutationObserver drives checks (timers are throttled in background tabs); a slow interval is the backup.
    // Keeps the earliest pending check; ticks at most every 200ms.
    function schedule(delay = 0) {
      if (run.mode === "off") return;
      const at = Date.now() + Math.max(delay, lastTick + 200 - Date.now(), 0);
      if (timer && timerAt <= at) return;
      if (timer) win.clearTimeout(timer);
      timerAt = at;
      timer = win.setTimeout(() => {
        timer = 0;
        tick();
      }, at - Date.now());
    }
    const observer = new win.MutationObserver((records) => {
      if (records.some((r) => !panel.contains(r.target))) schedule();
    });
    observer.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true });
    const interval = win.setInterval(() => schedule(), config.tickMs);

    panel.addEventListener("click", (event) => {
      const action = /** @type {HTMLElement} */ (event.target).closest?.("[data-ac]")?.getAttribute("data-ac");
      if (action === "toggle" && run.mode !== "running") runNow();
      else if (action === "toggle") {
        run.mode = "paused";
        run.queued = null;
        run.lastReplyId = ""; // Run decides on the latest reply again
        draft = null;
        run.note = "Paused. Run acts on the latest reply.";
        record({ action: "pause" });
        save();
        render();
      } else if (action === "stop") stop();
      else if (action === "export") exportLog();
    });

    /** Run: you stepping in. Fresh counters, then decide on the latest reply right away, whatever the mode. */
    function runNow() {
      if (sending) return;
      Object.assign(run, { mode: "running", flow: newFlow(), queued: null, pending: null, reason: "", lastReplyId: "" });
      run.note = "Acting on the latest reply";
      notified = false;
      draft = null;
      actNow = true;
      record({ action: "now" });
      save();
      render();
      schedule();
    }

    function exportLog() {
      const blob = new Blob([JSON.stringify({ chat: key, url: doc.location.href, config, log: run.log }, null, 2)], {
        type: "application/json",
      });
      const link = doc.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `chatgpt-auto-continue-${key}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    function stop() {
      if (run.queued) run.lastReplyId = ""; // an unsent decision gets made again next time
      run.mode = "off";
      run.queued = null;
      record({ action: "off" });
      save();
      observer.disconnect();
      win.clearInterval(interval);
      if (timer) win.clearTimeout(timer);
      panel.remove();
      if (doc.title.startsWith(TITLE_PREFIX)) doc.title = originalTitle();
      delete (/** @type {any} */ (win).stopChatGPTAutoContinue);
    }

    // Ask now: the bookmarklet click is the user gesture browsers require.
    try {
      if (win.Notification?.permission === "default") win.Notification.requestPermission();
    } catch {}
    record({ action: "start" });
    save();
    render();
    tick();
    return { stop, tick, run };
  }

  /** Run once to start, again to stop. */
  function toggle(options = {}) {
    const win = /** @type {any} */ (root);
    if (win.stopChatGPTAutoContinue) {
      win.stopChatGPTAutoContinue();
      return null;
    }
    const controller = start(options);
    if (controller) win.stopChatGPTAutoContinue = controller.stop;
    return controller;
  }

  root.chatgptAutoContinue = {
    CONFIG,
    PROMPTS,
    SUFFIX,
    FORMAT,
    SELECTORS,
    parseStatus,
    waitSeconds,
    similarity,
    newFlow,
    decide,
    replyModel,
    replyPath,
    mentionedApp,
    describeModel,
    pageAdapter,
    toggle,
  };
})(typeof window === "undefined" ? globalThis : window);
