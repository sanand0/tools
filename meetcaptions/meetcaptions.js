// @ts-check
(function (root) {
  const STABILITY_POLLS = 4; // finalize after this many 1s polls with unchanged text
  const FLUSH_INTERVAL_MS = 10_000; // also commit in-progress turns at least this often
  const AVATAR_SEL = 'img[data-iml], img[src*="googleusercontent.com"]';

  const normalize = (text = "") => String(text).replace(/\s+/g, " ").trim();
  const escapeMarkdown = (text = "") =>
    normalize(text)
      .replace(/\\/g, "\\\\")
      .replace(/([`*_[\]])/g, "\\$1");
  const formatDuration = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, "0")}`;
  };
  const findLast = (arr, pred) => {
    for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i])) return arr[i];
  };

  // ---------- Folder persistence (IndexedDB) & recovery (localStorage) ----------

  const idb = (win, dbName, mode, fn) =>
    new Promise((resolve, reject) => {
      if (!win?.indexedDB) return resolve(null);
      const open = win.indexedDB.open(dbName, 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains("kv")) open.result.createObjectStore("kv");
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        if (!open.result.objectStoreNames.contains("kv")) {
          open.result.close();
          return resolve(null);
        }
        const tx = open.result.transaction("kv", mode);
        tx.oncomplete = tx.onabort = () => open.result.close();
        const req = fn(tx.objectStore("kv"));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      };
    });

  async function loadSavedDir(win) {
    const own = await idb(win, "meetcaptions", "readonly", (s) => s.get("dir")).catch(() => null);
    if (own) return own;
    // Reuse the folder already chosen in Record Meeting on this origin if available.
    try {
      const dbs = await win?.indexedDB?.databases?.();
      if (dbs?.some((d) => d.name === "meetrecord")) {
        return await idb(win, "meetrecord", "readonly", (s) => s.get("dir")).catch(() => null);
      }
    } catch {}
    return null;
  }

  const saveDir = (win, handle) =>
    idb(win, "meetcaptions", "readwrite", (s) => s.put(handle, "dir")).catch(() => null);

  async function ensureDirPermission(handle) {
    if (!handle) return false;
    if (typeof handle.queryPermission !== "function") return true;
    try {
      if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") return true;
      if (typeof handle.requestPermission === "function")
        return (await handle.requestPermission({ mode: "readwrite" })) === "granted";
    } catch {}
    return false;
  }

  const recoveryKey = (provider) => `meetcaptions-recovery-${provider.id}`;
  const posKey = (provider) => `meetcaptions-pos-${provider.id}`;

  function saveRecovery(win, state) {
    try {
      win?.localStorage?.setItem(
        recoveryKey(state.provider),
        JSON.stringify({
          filename: state.filename,
          markdown: renderTranscript(state),
          turns: state.turns.length,
          updatedAt: Date.now(),
        }),
      );
    } catch {}
  }

  function loadRecovery(win, provider) {
    try {
      const raw = win?.localStorage?.getItem(recoveryKey(provider));
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function clearRecovery(win, provider) {
    try {
      win?.localStorage?.removeItem(recoveryKey(provider));
    } catch {}
  }

  // ---------- Provider DOM selectors ----------

  const meetSelectors = {
    region: '[role="region"][aria-label="Captions"]',
    item: ".nMcdL",
    speaker: ".NWpY1d",
    text: ".ygicle",
    timer: '[jsname="W5i7Bf"]',
    moreOptions: '[aria-label^="More options for "]',
  };

  function getMeetRegion(doc = root.document) {
    return (
      doc.querySelector(meetSelectors.region) ||
      [...doc.querySelectorAll('[role="region"][aria-label], [aria-label="Captions"]')].find(
        (node) => normalize(node.getAttribute?.("aria-label")) === "Captions",
      ) ||
      null
    );
  }

  function getMeetItems(doc = root.document) {
    const region = getMeetRegion(doc);
    if (!region) return [];
    const byClass = [...region.querySelectorAll(meetSelectors.item)];
    if (byClass.length) return byClass;
    return [...region.children].filter((el) => el.querySelector(AVATAR_SEL));
  }

  function getMeetSpeakerEl(item) {
    return item.querySelector(meetSelectors.speaker) || item.querySelector("span");
  }

  function getMeetTextEl(item) {
    return (
      item.querySelector(meetSelectors.text) ||
      findLast([...item.children], (el) => el.tagName === "DIV" && !el.querySelector(AVATAR_SEL))
    );
  }

  function readMeetTurn(item) {
    const speaker = normalize(getMeetSpeakerEl(item)?.textContent || "");
    const text = normalize(getMeetTextEl(item)?.textContent || "");
    if (!speaker || !text) return null;
    return { speaker: escapeMarkdown(speaker), rawSpeaker: speaker, text: escapeMarkdown(text) };
  }

  function getMeetMeta(doc = root.document, win = root) {
    const title = normalize(
      doc.querySelector("[data-meeting-title]")?.getAttribute("data-meeting-title") ||
        doc.title.replace(/^Meet\s*[-–]\s*/, ""),
    );
    const code = (win.location?.pathname || "").replace(/^\//, "");
    const duration = doc.querySelector(meetSelectors.timer)?.textContent?.trim() || "";
    const participants = [...doc.querySelectorAll(meetSelectors.moreOptions)]
      .map((b) =>
        b
          .getAttribute("aria-label")
          ?.replace(/^More options for\s+/, "")
          .trim(),
      )
      .filter(Boolean)
      .filter((v, i, a) => a.indexOf(v) === i);
    return { title, code, duration, participants };
  }

  function getTeamsItems(doc = root.document) {
    const items = new Set();
    for (const textEl of doc.querySelectorAll('[data-tid="closed-caption-text"]')) {
      if (!normalize(textEl.textContent)) continue;
      let el = textEl.parentElement;
      while (el && el !== doc.body && !el.querySelector('[data-tid="author"]')) el = el.parentElement;
      if (el && el !== doc.body) items.add(el);
    }
    if (items.size) return [...items];
    return [...doc.querySelectorAll('[role="log"]')].filter(
      (el) => normalize(el.querySelector('[data-tid="closed-caption-text"]')?.textContent || el.textContent).length > 0,
    );
  }

  function getMeetingId(win) {
    const location = win.location || {};
    const raw = location.href || `${location.pathname || "/"}${location.search || ""}${location.hash || ""}`;
    const url = new URL(raw, "https://invalid.local/");
    const hashUrl = url.hash?.startsWith("#/") ? new URL(url.hash.slice(1), "https://invalid.local/") : null;
    const queryId =
      url.searchParams.get("meetingId") ||
      url.searchParams.get("threadId") ||
      hashUrl?.searchParams.get("meetingId") ||
      hashUrl?.searchParams.get("threadId");
    const parseSegments = (pathname) =>
      pathname
        .split("/")
        .filter(Boolean)
        .map((part) => {
          try {
            return decodeURIComponent(part);
          } catch {
            return part;
          }
        });
    const findJoinId = (segments) => {
      const joinIndex = segments.findIndex((part) => part.toLowerCase() === "meetup-join");
      return joinIndex >= 0 ? segments[joinIndex + 1] || "" : "";
    };
    const id = queryId || findJoinId(parseSegments(url.pathname)) || (hashUrl ? findJoinId(parseSegments(hashUrl.pathname)) : "") || "";
    return id.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  }

  function readTeamsTurn(item) {
    const speaker = normalize(item.querySelector('[data-tid="author"]')?.textContent || "");
    const text = normalize(item.querySelector('[data-tid="closed-caption-text"]')?.textContent || "");
    if (!speaker || !text) return null;
    return { speaker: escapeMarkdown(speaker), rawSpeaker: speaker, text: escapeMarkdown(text) };
  }

  function getTeamsTitle(doc) {
    const explicit = normalize(doc.querySelector('[data-tid="call-title"], [data-tid="meeting-title"]')?.textContent || "");
    if (explicit) return explicit;
    return normalize(
      doc.title
        .replace(/^\(\d+\)\s*/, "")
        .replace(/\s*\|\s*Microsoft Teams$/, "")
        .replace(/^(?:Activity|Chat|Teams|Calendar|Calls|Files|Meet)\s*\|\s*/i, ""),
    );
  }

  function getTeamsMeta(doc = root.document, win = root) {
    const domParticipants = [
      ...doc.querySelectorAll(
        '[data-tid="participant-info-nametag"], [data-tid="roster-participant"], [data-tid="attendee-role-name"]',
      ),
    ].map((el) => normalize(el.textContent));
    const captionAuthors = getTeamsItems(doc).map((item) => normalize(item.querySelector('[data-tid="author"]')?.textContent));
    return {
      title: getTeamsTitle(doc),
      code: getMeetingId(win),
      duration: normalize(doc.querySelector('[data-tid="call-duration"]')?.textContent || ""),
      participants: [...new Set([...domParticipants, ...captionAuthors])].filter(Boolean),
    };
  }

  const providers = {
    googleMeet: {
      id: "google-meet",
      stateKey: "__meetcaptionsGoogleMeetState",
      title: "Google Meet Captions",
      filePrefix: "gmeet",
      emptyMessage: "No Google Meet captions found.",
      copiedMessage: "Google Meet captions copied to clipboard as Markdown.",
      getItems: getMeetItems,
      readTurn: readMeetTurn,
      getMeta: getMeetMeta,
    },
    teams: {
      id: "teams",
      stateKey: "__meetcaptionsTeamsState",
      title: "Microsoft Teams Captions",
      filePrefix: "teams",
      emptyMessage: "No Microsoft Teams captions found.",
      copiedMessage: "Microsoft Teams captions copied to clipboard as Markdown.",
      getItems: getTeamsItems,
      readTurn: readTeamsTurn,
      getMeta: getTeamsMeta,
    },
  };

  function suggestedFilename(provider, meta, now = new Date()) {
    const stamp = now.toISOString().slice(0, 19).replace("T", "-").replace(/:/g, "-");
    return `${provider.filePrefix}-${meta.code || "captions"}-${stamp}.md`;
  }

  // Re-read controls on every attempt: meeting apps replace menus and caption panels.
  function maintainCaptions(doc, win, provider) {
    const key = `${provider.stateKey}Controls`;
    const enabledKey = `${provider.stateKey}CaptionsSeen`;
    if (root[key]) return;
    const control = {
      timer: null,
      stepTimer: null,
      lastClick: -Infinity,
      lastAction: null,
      enableClickedAt: -Infinity,
      inCallSeen: false,
    };
    root[key] = control;
    const tick = () => {
      if (!doc.getElementById(ids(provider).panel) && !getStreamState(provider)?.running) {
        win.clearInterval(control.timer);
        win.clearTimeout?.(control.stepTimer);
        root[key] = null;
        return;
      }
      if (provider.id === "teams") {
        const inCall = Boolean(
          doc.querySelector(
            '#hangup-button, [data-tid="hangup-main-btn"], #callingButtons-showMoreBtn, [data-tid="callingButtons-showMoreBtn"]',
          ),
        );
        if (inCall) control.inCallSeen = true;
        else if (control.inCallSeen) {
          // Meeting ended in Teams SPA; reset so the next meeting auto-enables captions.
          control.inCallSeen = false;
          control.enableClickedAt = -Infinity;
          root[enabledKey] = false;
        }
      }
      const elements = [...doc.querySelectorAll('button, [role="button"], [role^="menuitem"], [role="switch"]')].filter(
        (el) =>
          !el.closest('[id^="meetcaptions-"]') &&
          !el.disabled &&
          el.getAttribute("aria-disabled") !== "true" &&
          !el.closest('[hidden], [aria-hidden="true"]') &&
          win.getComputedStyle(el).display !== "none" &&
          win.getComputedStyle(el).visibility !== "hidden",
      );
      const label = (el) => normalize(el.getAttribute("aria-label") || el.textContent);
      const find = (pattern) => elements.find((el) => pattern.test(label(el)));
      const on =
        provider.id === "google-meet"
          ? find(/^(turn off|disable|hide) (live )?captions/i) ||
            elements.find((el) => /captions/i.test(label(el)) && el.getAttribute("aria-pressed") === "true") ||
            getMeetRegion(doc)
          : doc.querySelector(
              '[data-tid="closed-caption-renderer-wrapper"], [data-tid="closed-caption-v2-window-wrapper"], [aria-label="Live Captions"], [data-tid="closed-captions-button-on"], [data-tid="captions-panel-dismiss-button"]',
            ) ||
            find(/^(hide|turn off|disable) (live )?captions/i) ||
            getTeamsItems(doc).some((el) => readTeamsTurn(el));
      const status = doc.getElementById(`${ids(provider).panel}-captions`);
      if (on) root[enabledKey] = true;
      const disabled = !on && root[enabledKey];
      const message = on
        ? "Captions enabled"
        : disabled
          ? "Captions disabled — not capturing speech. Re-enable captions to resume."
          : "Waiting for captions — retrying. You can also enable them manually.";
      if (status && status.textContent !== message) status.textContent = message;
      const panel = doc.getElementById(ids(provider).panel);
      if (panel) {
        panel.style.background = disabled ? "#805719" : "#1e1e2e";
        panel.style.borderColor = disabled ? "#d9a441" : "#313244";
        panel.style.color = disabled ? "#fff4dc" : "#cdd6f4";
        panel.dataset.captionsDisabled = String(Boolean(disabled));
        updatePanel(doc, win, provider);
      }
      // Once captions have been enabled, respect intentional off-the-record pauses.
      if (on || root[enabledKey]) return;
      const enableAction =
        (provider.id === "teams" &&
          elements.find((el) => el.getAttribute("data-tid") === "closed-captions-button-off")) ||
        find(/^(turn on|enable|show) (live )?(closed )?captions/i);
      let action = enableAction;
      const isMenuStep = !enableAction;
      if (!action && provider.id === "google-meet") {
        action = find(/^captions( and translation)?$/i);
      } else if (!action && provider.id === "teams") {
        action =
          elements.find((el) => el.id === "LanguageSpeechMenuControl-id") ||
          find(/^language and speech$/i) ||
          elements.find(
            (el) =>
              el.id === "callingButtons-showMoreBtn" || el.getAttribute("data-tid") === "callingButtons-showMoreBtn",
          ) ||
          find(/^more( actions)?$/i);
      }
      // After clicking the final enable-captions button, give Teams/Meet time to mount captions
      // before re-opening the More menu; traverse distinct menu levels quickly (~150ms).
      const now = Date.now();
      if (isMenuStep && now - control.enableClickedAt < 6000) return;
      const cooldown = action === control.lastAction ? 3000 : 150;
      if (
        action &&
        now - control.lastClick >= cooldown &&
        action.getAttribute("aria-expanded") !== "true" &&
        action.getAttribute("aria-checked") !== "true" &&
        action.getAttribute("aria-pressed") !== "true"
      ) {
        control.lastClick = now;
        control.lastAction = action;
        if (!isMenuStep) control.enableClickedAt = now;
        action.click();
        if (isMenuStep && typeof win.setTimeout === "function") {
          win.clearTimeout?.(control.stepTimer);
          control.stepTimer = win.setTimeout(tick, 160);
        }
      }
    };
    control.timer = win.setInterval(tick, 1000);
    tick();
  }

  function rawTurns(doc = root.document, provider = providers.googleMeet) {
    return provider.getItems(doc).map(provider.readTurn).filter(Boolean);
  }

  function mergeTurns(turns) {
    return turns.reduce((out, turn) => {
      const previous = out.at(-1);
      if (!previous || previous.speaker !== turn.speaker) {
        out.push({ ...turn });
        return out;
      }
      if (turn.text === previous.text || previous.text.endsWith(turn.text)) return out;
      if (turn.text.startsWith(previous.text)) {
        previous.text = turn.text;
        return out;
      }
      previous.text = `${previous.text}\n\n${turn.text}`;
      return out;
    }, []);
  }

  function renderMarkdown(turns, provider) {
    if (turns.length === 0) return "";
    return [`# ${provider.title}`, "", ...turns.flatMap(({ speaker, text }) => [`## ${speaker}`, "", text, ""])]
      .join("\n")
      .trim();
  }

  function extractCaptions(doc = root.document, provider = providers.googleMeet) {
    return renderMarkdown(mergeTurns(rawTurns(doc, provider)), provider);
  }

  async function copyText(text, doc = root.document, nav = root.navigator) {
    try {
      await nav?.clipboard?.writeText?.(text);
      return true;
    } catch {
      const textarea = doc.createElement("textarea");
      textarea.value = text;
      doc.body.appendChild(textarea);
      textarea.select();
      const copied = doc.execCommand?.("copy");
      textarea.remove();
      return Boolean(copied);
    }
  }

  async function copyCaptions(doc = root.document, win = root, nav = root.navigator, provider = providers.googleMeet) {
    const markdown = extractCaptions(doc, provider);
    const notify = win?.alert ?? console.warn;
    if (!markdown) {
      notify(provider.emptyMessage);
      return "";
    }
    const ok = await copyText(markdown, doc, nav);
    notify(ok ? provider.copiedMessage : `Failed to copy ${provider.title}.`);
    return markdown;
  }

  // ---------- Crash-safe streaming ----------

  function getStreamState(provider) {
    return root[provider.stateKey] || null;
  }

  function dirStateKey(provider) {
    return `${provider.stateKey}Dir`;
  }

  async function pickFolder(doc, win, provider) {
    const handle = await win.showDirectoryPicker({ id: "meetcaptions", mode: "readwrite" });
    root[dirStateKey(provider)] = handle;
    await saveDir(win, handle);
    updatePanel(doc, win, provider);
    return handle;
  }

  async function resolveWritableDir(doc, win, provider) {
    let dir = root[dirStateKey(provider)] || (await loadSavedDir(win));
    if (dir && (await ensureDirPermission(dir))) {
      root[dirStateKey(provider)] = dir;
      updatePanel(doc, win, provider);
      return dir;
    }
    return pickFolder(doc, win, provider);
  }

  async function acquireFileHandle(doc, win, provider, filename) {
    if (typeof win.showDirectoryPicker === "function") {
      const dir = await resolveWritableDir(doc, win, provider);
      const fileHandle = await dir.getFileHandle(filename, { create: true });
      return { fileHandle, dirName: dir.name || "" };
    }
    if (typeof win.showSaveFilePicker === "function") {
      const fileHandle = await win.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: "Markdown", accept: { "text/markdown": [".md"] } }],
      });
      return { fileHandle, dirName: "" };
    }
    (win.alert ?? console.warn)("File saving is not supported in this browser.");
    return null;
  }

  const formatIso = (ms) => new Date(ms).toISOString();

  function renderHeader(state) {
    const lines = [`# ${escapeMarkdown(state.title || state.provider.title)}`, ""];
    if (state.code) lines.push(`- **Meeting code**: ${state.code}`);
    lines.push(`- **Started**: ${formatIso(state.startedAt)}`);
    const participants = [...state.participants].filter(Boolean);
    if (participants.length) lines.push(`- **Participants**: ${participants.map(escapeMarkdown).join(", ")}`);
    if (state.lastObservedAt) lines.push(`- **Last observed**: ${formatIso(state.lastObservedAt)}`);
    if (state.endedAt) lines.push(`- **Ended**: ${formatIso(state.endedAt)}`);
    lines.push("", "---", "");
    return lines.join("\n");
  }

  function renderTranscript(state, footer = "") {
    const body = state.turns
      .map((t) => `\n## ${t.speaker} [${formatDuration(t.firstSeenAt - state.startedAt)}]\n\n${t.text}\n`)
      .join("");
    return `${renderHeader(state)}${body}${footer}`;
  }

  function refreshMeta(doc, win, state) {
    const meta = state.provider.getMeta(doc, win);
    let changed = false;
    const isGeneric = (t) => !t || /^(Calendar|Chat|Activity|Teams|Calls|Files|Meet|Microsoft Teams)$/i.test(t);
    if (meta.title && (!state.title || (isGeneric(state.title) && !isGeneric(meta.title)))) {
      state.title = meta.title;
      changed = true;
    }
    if (meta.code && !state.code) {
      state.code = meta.code;
      changed = true;
    }
    for (const p of meta.participants) {
      if (p && !state.participants.has(p)) {
        state.participants.add(p);
        changed = true;
      }
    }
    if (changed) state.dirty = true;
    return meta;
  }

  async function commitFile(fileHandle, content) {
    const writable = await fileHandle.createWritable();
    if (typeof writable.seek === "function") await writable.seek(0);
    await writable.write(content);
    if (typeof writable.truncate === "function") await writable.truncate(new TextEncoder().encode(content).length);
    await writable.close();
  }

  function queueFlush(state, footer = "") {
    state.writeQueue = state.writeQueue.then(async () => {
      if (!state.dirty && !footer) return true;
      const content = renderTranscript(state, footer);
      try {
        await commitFile(state.fileHandle, content);
        state.dirty = false;
        state.lastFlushAt = Date.now();
        state.savedCount = state.turns.length;
        return true;
      } catch {
        return false;
      }
    });
    return state.writeQueue;
  }

  function trackItem(el, state) {
    if (state.seenItems.has(el)) return false;
    const turn = state.provider.readTurn(el);
    if (!turn) return false;
    const now = Date.now();
    const entry = {
      ...turn,
      firstSeenAt: now,
      stalePollCount: 0,
      finalized: false,
    };
    state.seenItems.set(el, entry);
    state.turns.push(entry);
    if (turn.rawSpeaker) state.participants.add(turn.rawSpeaker);
    state.lastObservedAt = now;
    state.dirty = true;
    return true;
  }

  function refreshItem(el, state) {
    const entry = state.seenItems.get(el);
    if (!entry) return false;
    const turn = state.provider.readTurn(el);
    if (!turn) return false;
    if (entry.text !== turn.text || entry.speaker !== turn.speaker) {
      entry.speaker = turn.speaker;
      entry.rawSpeaker = turn.rawSpeaker;
      entry.text = turn.text;
      entry.stalePollCount = 0;
      entry.finalized = false;
      if (turn.rawSpeaker) state.participants.add(turn.rawSpeaker);
      state.lastObservedAt = Date.now();
      state.dirty = true;
      return true;
    }
    if (!entry.finalized) entry.stalePollCount++;
    return false;
  }

  async function startStreaming(doc = root.document, win = root, provider = providers.googleMeet) {
    if (getStreamState(provider)?.running) return;
    if (typeof win.showDirectoryPicker !== "function" && typeof win.showSaveFilePicker !== "function") {
      (win.alert ?? console.warn)("File saving is not supported in this browser.");
      return;
    }

    const meta = provider.getMeta(doc, win);
    const filename = suggestedFilename(provider, meta, new win.Date());
    let picked;
    try {
      picked = await acquireFileHandle(doc, win, provider, filename);
    } catch (e) {
      if (e?.name !== "AbortError") console.error("meetcaptions:", e);
      return;
    }
    if (!picked) return;

    const startedAt = Date.now();
    const state = {
      running: true,
      provider,
      fileHandle: picked.fileHandle,
      filename,
      dirName: picked.dirName,
      title: meta.title || "",
      code: meta.code || "",
      participants: new Set(meta.participants),
      startedAt,
      lastObservedAt: null,
      endedAt: null,
      turns: [],
      seenItems: new Map(),
      observer: null,
      stabilityTimer: null,
      savedCount: 0,
      dirty: true,
      lastFlushAt: startedAt,
      writeQueue: Promise.resolve(),
      cleanupListeners: () => {},
    };
    root[provider.stateKey] = state;

    await queueFlush(state);
    saveRecovery(win, state);

    const scan = (poll = false, forceSnapshot = false) => {
      let changed = false;
      let shouldFlush = false;
      if (poll) refreshMeta(doc, win, state);
      provider.getItems(doc).forEach((el) => {
        if (trackItem(el, state)) changed = true;
      });
      for (const [el, entry] of state.seenItems) {
        if (!el.isConnected) {
          // Preserve final text even when Teams virtualizes or removes the captions region.
          if (refreshItem(el, state)) changed = true;
          entry.finalized = true;
          state.dirty = true;
          shouldFlush = true;
          state.seenItems.delete(el);
        } else if (poll || entry.text !== provider.readTurn(el)?.text) {
          if (refreshItem(el, state)) changed = true;
          if (!entry.finalized && entry.stalePollCount >= STABILITY_POLLS) {
            entry.finalized = true;
            shouldFlush = true;
          }
        }
      }
      if (changed || forceSnapshot) saveRecovery(win, state);
      if (shouldFlush || (state.dirty && Date.now() - state.lastFlushAt >= FLUSH_INTERVAL_MS)) {
        queueFlush(state).then(() => updatePanel(doc, win, provider));
      }
    };

    scan();
    state.observer = new win.MutationObserver(() => scan());
    state.observer.observe(doc.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    state.stabilityTimer = win.setInterval(() => {
      scan(true);
      updatePanel(doc, win, provider);
    }, 1000);
    maintainCaptions(doc, win, provider);

    const onBeforeUnload = (e) => {
      if (!state.running) return;
      scan(false, true);
      e.preventDefault();
      e.returnValue = "";
    };
    const onPageHide = () => {
      if (!state.running) return;
      scan(false, true);
      queueFlush(state);
    };
    const onVisibility = () => {
      if (state.running && doc.visibilityState === "hidden") {
        scan(false, true);
        queueFlush(state);
      }
    };
    win.addEventListener("beforeunload", onBeforeUnload);
    win.addEventListener("pagehide", onPageHide);
    doc.addEventListener("visibilitychange", onVisibility);
    state.cleanupListeners = () => {
      win.removeEventListener("beforeunload", onBeforeUnload);
      win.removeEventListener("pagehide", onPageHide);
      doc.removeEventListener("visibilitychange", onVisibility);
    };
    updatePanel(doc, win, provider);
  }

  async function stopStreaming(doc = root.document, win = root, provider = providers.googleMeet) {
    const state = getStreamState(provider);
    if (!state?.running) return;
    state.running = false;
    win.clearInterval(state.stabilityTimer);
    state.observer?.disconnect();
    state.cleanupListeners?.();
    provider.getItems(doc).forEach((el) => trackItem(el, state));
    for (const [el, entry] of state.seenItems) {
      refreshItem(el, state);
      entry.finalized = true;
    }
    state.endedAt = Date.now();
    if (state.turns.length && !state.lastObservedAt) state.lastObservedAt = state.endedAt;
    const meta = refreshMeta(doc, win, state);
    state.dirty = true;
    saveRecovery(win, state);
    const elapsed = formatDuration(state.endedAt - state.startedAt);
    const footer = `\n---\n\n*Stopped: ${formatIso(state.endedAt)} - Duration: ${meta.duration || elapsed}*\n`;
    const ok = await queueFlush(state, footer);
    if (ok) clearRecovery(win, provider);
    root[provider.stateKey] = null;
    updatePanel(doc, win, provider);
  }

  async function recoverTranscript(doc = root.document, win = root, provider = providers.googleMeet) {
    const rec = loadRecovery(win, provider);
    if (!rec) return false;
    try {
      const picked = await acquireFileHandle(doc, win, provider, rec.filename);
      if (!picked) return false;
      await commitFile(picked.fileHandle, rec.markdown);
      clearRecovery(win, provider);
      updatePanel(doc, win, provider);
      return true;
    } catch (e) {
      if (e?.name !== "AbortError") console.error("meetcaptions:", e);
      return false;
    }
  }

  // ---------- Floating draggable panel ----------

  function ids(provider) {
    const prefix = `meetcaptions-${provider.id}`;
    return {
      panel: `${prefix}-panel`,
      status: `${prefix}-status`,
      record: `${prefix}-record`,
      copy: `${prefix}-copy`,
      folder: `${prefix}-folder`,
      recovery: `${prefix}-recovery`,
      close: `${prefix}-close`,
    };
  }

  function updatePanel(doc = root.document, win = root, provider = providers.googleMeet) {
    const panelIds = ids(provider);
    const statusEl = doc.getElementById(panelIds.status);
    const btn = doc.getElementById(panelIds.record);
    if (!statusEl || !btn) return;
    const state = getStreamState(provider);
    const disabled = doc.getElementById(panelIds.panel)?.dataset.captionsDisabled === "true";
    if (state?.running) {
      const where = state.dirName ? ` in “${state.dirName}”` : "";
      statusEl.textContent = `Recording… (${state.savedCount} turns saved${where})`;
      statusEl.style.color = disabled ? "#fff4dc" : "#f38ba8";
      btn.textContent = "Stop";
      btn.style.background = "#f38ba8";
    } else {
      statusEl.textContent = "Ready";
      statusEl.style.color = disabled ? "#fff4dc" : "#a6e3a1";
      btn.textContent = "Record";
      btn.style.background = "#a6e3a1";
    }
    const folderBtn = doc.getElementById(panelIds.folder);
    if (folderBtn) {
      const dir = root[dirStateKey(provider)];
      folderBtn.textContent = dir?.name ? `Folder: ${dir.name}` : "Folder…";
      folderBtn.style.display = typeof win?.showDirectoryPicker === "function" ? "" : "none";
    }
    const recBox = doc.getElementById(panelIds.recovery);
    if (recBox) {
      const rec = !state?.running ? loadRecovery(win, provider) : null;
      if (rec) {
        recBox.style.display = "";
        const label = recBox.querySelector("[data-recovery-label]");
        if (label) label.textContent = `Unsaved: ${rec.filename} (${rec.turns} turns)`;
      } else {
        recBox.style.display = "none";
      }
    }
  }

  function showPanel(doc = root.document, win = root, nav = root.navigator, provider = providers.googleMeet) {
    const panelIds = ids(provider);
    const existing = doc.getElementById(panelIds.panel);
    if (existing) {
      existing.style.display = existing.style.display === "none" ? "" : "none";
      if (existing.style.display !== "none") updatePanel(doc, win, provider);
      return;
    }
    const panel = doc.createElement("div");
    panel.id = panelIds.panel;
    Object.assign(panel.style, {
      position: "fixed",
      top: "80px",
      right: "16px",
      zIndex: "999999",
      background: "#1e1e2e",
      color: "#cdd6f4",
      borderRadius: "12px",
      padding: "12px 16px",
      fontFamily: "Arial, sans-serif",
      fontSize: "13px",
      boxShadow: "0 4px 24px rgba(0,0,0,.5)",
      minWidth: "240px",
      maxWidth: "320px",
      border: "1px solid #313244",
    });
    const makeEl = (tag, styles, text) => {
      const el = doc.createElement(tag);
      if (styles) Object.assign(el.style, styles);
      if (text) el.textContent = text;
      return el;
    };

    const header = makeEl("div", {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: "8px",
      cursor: "grab",
      touchAction: "none",
      userSelect: "none",
    });
    const title = makeEl("strong", { fontSize: "14px" }, provider.title);
    const closeBtn = makeEl(
      "button",
      {
        background: "none",
        border: "none",
        color: "inherit",
        cursor: "pointer",
        fontSize: "18px",
        padding: "0",
        lineHeight: "1",
      },
      "x",
    );
    closeBtn.id = panelIds.close;
    header.append(title, closeBtn);

    const status = makeEl("div", { marginBottom: "8px", color: "#a6e3a1", fontSize: "12px" }, "Ready");
    status.id = panelIds.status;

    const captionStatus = makeEl("div", {
      marginBottom: "8px",
      fontSize: "12px",
      maxWidth: "280px",
    });
    captionStatus.id = `${panelIds.panel}-captions`;
    captionStatus.setAttribute("role", "status");

    const recBox = makeEl("div", {
      display: "none",
      marginBottom: "8px",
      padding: "6px 8px",
      borderRadius: "8px",
      background: "rgba(250, 179, 135, 0.16)",
      border: "1px solid #fab387",
      fontSize: "12px",
    });
    recBox.id = panelIds.recovery;
    const recLabel = makeEl("div", { marginBottom: "6px", wordBreak: "break-word" });
    recLabel.setAttribute("data-recovery-label", "true");
    const recRow = makeEl("div", { display: "flex", gap: "6px", flexWrap: "wrap" });
    const smallBtnStyle = (bg) => ({
      background: bg,
      color: "#1e1e2e",
      border: "none",
      borderRadius: "5px",
      padding: "3px 8px",
      cursor: "pointer",
      fontSize: "11px",
      fontWeight: "600",
    });
    const recSaveBtn = makeEl("button", smallBtnStyle("#fab387"), "Recover");
    const recCopyBtn = makeEl("button", smallBtnStyle("#89b4fa"), "Copy");
    const recDismissBtn = makeEl(
      "button",
      {
        background: "none",
        color: "inherit",
        border: "1px solid currentColor",
        borderRadius: "5px",
        padding: "3px 8px",
        cursor: "pointer",
        fontSize: "11px",
      },
      "Dismiss",
    );
    recRow.append(recSaveBtn, recCopyBtn, recDismissBtn);
    recBox.append(recLabel, recRow);

    const btnRow = makeEl("div", {
      display: "flex",
      gap: "6px",
      flexWrap: "wrap",
    });
    const recordBtn = makeEl(
      "button",
      {
        background: "#a6e3a1",
        color: "#1e1e2e",
        border: "none",
        borderRadius: "6px",
        padding: "5px 11px",
        cursor: "pointer",
        fontSize: "12px",
        fontWeight: "600",
      },
      "Record",
    );
    recordBtn.id = panelIds.record;
    const copyBtn = makeEl(
      "button",
      {
        background: "#89b4fa",
        color: "#1e1e2e",
        border: "none",
        borderRadius: "6px",
        padding: "5px 11px",
        cursor: "pointer",
        fontSize: "12px",
        fontWeight: "600",
      },
      "Copy",
    );
    copyBtn.id = panelIds.copy;
    const folderBtn = makeEl(
      "button",
      {
        background: "#45475a",
        color: "#cdd6f4",
        border: "none",
        borderRadius: "6px",
        padding: "5px 10px",
        cursor: "pointer",
        fontSize: "12px",
        maxWidth: "160px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      },
      "Folder…",
    );
    folderBtn.id = panelIds.folder;
    btnRow.append(recordBtn, copyBtn, folderBtn);

    panel.append(header, status, captionStatus, recBox, btnRow);
    doc.body.appendChild(panel);

    const clampPanel = (left, top) => {
      const maxLeft = Math.max(0, win.innerWidth - panel.offsetWidth);
      const maxTop = Math.max(0, win.innerHeight - panel.offsetHeight);
      const x = Math.max(0, Math.min(maxLeft, left));
      const y = Math.max(0, Math.min(maxTop, top));
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
      panel.style.right = "auto";
      return { left: x, top: y };
    };

    try {
      const saved = JSON.parse(win.localStorage?.getItem(posKey(provider)) || "null");
      if (saved && typeof saved.left === "number" && typeof saved.top === "number") clampPanel(saved.left, saved.top);
    } catch {}

    let drag = null;
    header.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      const rect = panel.getBoundingClientRect();
      drag = {
        x: event.clientX,
        y: event.clientY,
        left: rect.left,
        top: rect.top,
      };
      header.style.cursor = "grabbing";
      event.preventDefault();
    });
    const movePanel = (event) => {
      if (!drag) return;
      const pos = clampPanel(drag.left + event.clientX - drag.x, drag.top + event.clientY - drag.y);
      try {
        win.localStorage?.setItem(posKey(provider), JSON.stringify(pos));
      } catch {}
    };
    const endDrag = () => {
      drag = null;
      header.style.cursor = "grab";
    };
    const onResize = () => {
      if (panel.style.right === "auto") {
        const rect = panel.getBoundingClientRect();
        clampPanel(rect.left, rect.top);
      }
    };
    doc.addEventListener("pointermove", movePanel);
    doc.addEventListener("pointerup", endDrag);
    doc.addEventListener("pointercancel", endDrag);
    win.addEventListener("resize", onResize);
    closeBtn.onclick = () => {
      endDrag();
      doc.removeEventListener("pointermove", movePanel);
      doc.removeEventListener("pointerup", endDrag);
      doc.removeEventListener("pointercancel", endDrag);
      win.removeEventListener("resize", onResize);
      panel.remove();
    };
    copyBtn.onclick = () => copyCaptions(doc, win, nav, provider);
    recordBtn.onclick = async () => {
      if (getStreamState(provider)?.running) await stopStreaming(doc, win, provider);
      else await startStreaming(doc, win, provider);
    };
    folderBtn.onclick = async () => {
      try {
        await pickFolder(doc, win, provider);
      } catch (e) {
        if (e?.name !== "AbortError") console.error("meetcaptions:", e);
      }
    };
    recSaveBtn.onclick = () => recoverTranscript(doc, win, provider);
    recCopyBtn.onclick = async () => {
      const rec = loadRecovery(win, provider);
      if (rec) await copyText(rec.markdown, doc, nav);
    };
    recDismissBtn.onclick = () => {
      clearRecovery(win, provider);
      updatePanel(doc, win, provider);
    };

    updatePanel(doc, win, provider);
    if (typeof win.showDirectoryPicker === "function" && !root[dirStateKey(provider)]) {
      loadSavedDir(win).then((saved) => {
        if (saved && !root[dirStateKey(provider)]) {
          root[dirStateKey(provider)] = saved;
          updatePanel(doc, win, provider);
        }
      });
    }
  }

  function apiFor(provider) {
    return {
      extractCaptions: (doc = root.document) => extractCaptions(doc, provider),
      copyCaptions: (doc = root.document, win = root, nav = root.navigator) => copyCaptions(doc, win, nav, provider),
      getMeta: (doc = root.document, win = root) => provider.getMeta(doc, win),
      startStreaming: (doc = root.document, win = root) => startStreaming(doc, win, provider),
      stopStreaming: (doc = root.document, win = root) => stopStreaming(doc, win, provider),
      recoverTranscript: (doc = root.document, win = root) => recoverTranscript(doc, win, provider),
      showPanel: (doc = root.document, win = root, nav = root.navigator) => showPanel(doc, win, nav, provider),
      scrape: (doc = root.document, win = root, nav = root.navigator) => {
        showPanel(doc, win, nav, provider);
        maintainCaptions(doc, win, provider);
      },
    };
  }

  root.meetcaptions = {
    googleMeet: apiFor(providers.googleMeet),
    teams: apiFor(providers.teams),
  };
  root.gmeetcaptions = root.meetcaptions.googleMeet;
})(typeof window === "undefined" ? globalThis : window);
