import saveform from "https://cdn.jsdelivr.net/npm/saveform@1.2";
import { copyText } from "../common/clipboard-utils.js";
import { bootstrapAlert } from "https://cdn.jsdelivr.net/npm/bootstrap-alert@1";
import { loadConfigJson, readParam } from "../common/demo.js";

const $form = document.querySelector("#form");
const $json = document.querySelector("#json");
const $threads = document.querySelector("#threadContainer");
const $spinner = document.querySelector("#spinner");
const $alertContainer = document.querySelector("#alertContainer");
const $sampleContainer = document.querySelector("#sampleContainer");
const $jsonError = document.querySelector("#jsonError");
const copyBtn = document.querySelector("#copyMarkdown");
const defaultCopyLabel = copyBtn?.innerHTML ?? "";
let currentThreads = [];
let config;

const alert = (options) =>
  bootstrapAlert({
    container: $alertContainer ?? undefined,
    replace: true,
    ...options,
  });

if ($form) saveform("#form");

const setLoading = (loading) => {
  if (!$spinner) return;
  $spinner.classList.toggle("d-none", !loading);
};

function renderSamples(chats) {
  if (!$sampleContainer) return;
  if (!Array.isArray(chats) || !chats.length) {
    $sampleContainer.replaceChildren();
    return;
  }
  const label = document.createElement("span");
  label.className = "text-body-secondary small fw-semibold me-1";
  label.textContent = "Examples";
  $sampleContainer.replaceChildren(
    label,
    ...chats.map((chat) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-sm btn-outline-secondary";
      button.textContent = chat.name || chat.id;
      button.addEventListener("click", () => void loadChat(chat.id, { parse: true }));
      return button;
    }),
  );
}

async function loadChat(id, { parse = false } = {}) {
  const chat = config?.chats?.find((item) => item.id === id);
  if (!chat?.path) return;
  setLoading(true);
  try {
    const response = await fetch(chat.path);
    if (!response.ok) throw new Error(`Failed to load ${chat.path}: HTTP ${response.status}`);
    $json.value = await response.text();
    if (parse) render();
  } catch (error) {
    alert({ title: "Load failed", body: error.message, color: "danger" });
  } finally {
    setLoading(false);
  }
}

// Render as soon as JSON is pasted or typed. Invalid JSON (e.g. mid-typing) shows inline, not as an alert.
function render() {
  copyBtn.innerHTML = defaultCopyLabel;
  const text = $json.value.trim();
  let messages = [];
  try {
    messages = text ? JSON.parse(text) : [];
    $json.classList.remove("is-invalid");
  } catch (error) {
    $json.classList.add("is-invalid");
    $jsonError.textContent = `Not valid JSON yet: ${error.message}`;
  }
  currentThreads = threadMessages(Array.isArray(messages) ? messages : []);
  $threads.replaceChildren();
  $threads.insertAdjacentHTML("beforeend", renderThreads(currentThreads));
  copyBtn.disabled = !currentThreads.length;
}

let renderTimer;
$json.addEventListener("input", (e) => {
  clearTimeout(renderTimer);
  // Paste is one big input event: render now. Typing is debounced so large chats don't re-render per key.
  if (/** @type {InputEvent} */ (e).inputType === "insertFromPaste") render();
  else renderTimer = setTimeout(render, 300);
});
$form?.addEventListener("submit", (e) => e.preventDefault());

copyBtn?.addEventListener("click", async () => {
  if (!currentThreads.length) return;
  const ok = await copyText(messagesToMarkdown(currentThreads));
  copyBtn.innerHTML = ok
    ? '<i class="bi bi-clipboard-check"></i> Copied!'
    : '<i class="bi bi-clipboard-x"></i> Copy failed';
  setTimeout(() => (copyBtn.innerHTML = defaultCopyLabel), 2000);
});

function threadMessages(messages) {
  const lookup = new Map(messages.map((m) => [m.messageId, m]));
  const threads = [];
  for (const message of messages) {
    // Quotes of messages outside this export start their own thread
    const quote = message.quoteMessageId && lookup.get(message.quoteMessageId);
    if (quote) {
      if (!quote.replies) quote.replies = [];
      quote.replies.push(message);
    } else {
      threads.push(message);
    }
  }
  return threads;
}

// Chat text is untrusted (anyone in the group wrote it): escape before it reaches innerHTML
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function renderThreads(threads) {
  let lastDate = null;

  return threads
    .filter((d) => d.text && d.time)
    .map((thread) => {
      const dateTime = new Date(thread.time);
      const date = dateTime.toLocaleDateString("en-US", {
        day: "numeric",
        month: "short",
      });
      const time = dateTime
        .toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
        .toLowerCase();

      // Check if we should show the date (only if different from previous message)
      const showDate = date !== lastDate;
      lastDate = date;

      // Generate thread HTML with replies
      let threadHtml = `
          <div class="thread mb-3">
            <div class="d-flex justify-content-between align-items-start">
                <div class="message-content d-flex">
                  <strong class="author">${esc(thread.author)}</strong>
                  <span class="message-text ms-2">${esc(thread.text)}${thread.reactions ? ` [${esc(thread.reactions)}]` : ""}</span>
                </div>
                <div class="message-meta text-end text-muted small text-nowrap">
                  ${showDate ? `${date}` : ""} ${time}
                </div>
              </div>
        `;

      // Add replies if they exist
      if (thread.replies && thread.replies.length > 0) {
        let replyLastDate = date;

        threadHtml += '<div class="replies ms-4 mt-2 border-start border-dark ps-3">';
        threadHtml += thread.replies
          .map((reply) => {
            const replyDateTime = new Date(reply.time);
            const replyDate = replyDateTime.toLocaleDateString("en-US", {
              day: "numeric",
              month: "short",
            });
            const replyTime = replyDateTime
              .toLocaleTimeString("en-US", {
                hour: "numeric",
                minute: "2-digit",
                hour12: true,
              })
              .toLowerCase();

            // Check if we should show the date for this reply
            const showReplyDate = replyDate !== replyLastDate;
            replyLastDate = replyDate;

            return `
              <div class="reply d-flex justify-content-between align-items-start mb-2">
                <div class="message-content">
                  <strong class="author">${esc(reply.author)}</strong>
                  <span class="message-text ms-2">${esc(reply.text)}${reply.reactions ? ` [${esc(reply.reactions)}]` : ""}</span>
                </div>
                <div class="message-meta text-end text-muted small text-nowrap">
                  ${showReplyDate ? `${replyDate}` : ""} ${replyTime}
                </div>
              </div>
            `;
          })
          .join("");
        threadHtml += "</div>";
      }

      threadHtml += "</div>";
      return threadHtml;
    })
    .join("");
}

function messagesToMarkdown(threads) {
  const formatDateParts = (value) => {
    const dateTime = value ? new Date(value) : null;
    if (!dateTime || Number.isNaN(dateTime.getTime())) return { date: "", time: "" };
    return {
      date: dateTime.toLocaleDateString("en-US", { day: "numeric", month: "short" }),
      time: dateTime.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase(),
    };
  };

  const lines = [];
  const walk = (message, depth) => {
    if (!message.text || !message.time) return;
    const { date, time } = formatDateParts(message.time);
    const when = [date, time].filter(Boolean).join(" ").trim() || "unknown time";
    const author = escapeMarkdown(message.author || "Unknown");
    const text = escapeMarkdown(message.text).replace(/\s+/g, " ").trim();
    let line = `${"  ".repeat(depth)}- **${author}**: ${text} (${when})`;
    if (message.reactions) line += ` [${escapeMarkdown(message.reactions)}]`;
    lines.push(line);
    if (message.replies) for (const reply of message.replies) walk(reply, depth + 1);
  };
  for (const thread of threads) walk(thread, 0);
  return lines.join("\n");
}

function escapeMarkdown(text) {
  return String(text).replace(/([\\`*_{}[\]()#+\-!.>])/g, "\\$1");
}

async function init() {
  // saveform restored the last pasted JSON: show it straight away
  if ($json.value.trim()) render();
  try {
    config = await loadConfigJson("config.json");
    renderSamples(config.chats);
    const chatId = readParam("chat", { fallback: "" });
    if (chatId) await loadChat(chatId, { parse: true });
  } catch (error) {
    alert({ title: "Config error", body: error.message, color: "danger" });
  }
}

void init();
