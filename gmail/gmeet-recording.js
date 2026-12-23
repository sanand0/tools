// @ts-check
// "GMeet Recording" bookmarklet: turn on recording, notes, transcript & open access for one Google Calendar event.
//
// Meet's "Video call options" dialog is a cross-origin iframe, so a bookmarklet can't click inside it. But the iframe
// doesn't save anything itself: Calendar sends it the current settings on a MessagePort, and on "Save" the iframe replies
// on that port with the changed values + a field mask. So we open the dialog, read what Calendar sends, and answer on
// the iframe's behalf. This is undocumented, so every change is confirmed by re-opening the dialog and reading it back.
//
// Calendar -> iframe: [[code, space, [editableFields], ...], ...] where space[14] is the settings array
// iframe -> Calendar: [null, null, []] when ready. Then, on "Save", [[spaceChanges, [changedFields], null, null,
// [[spaceChanges]]]] or, on "Cancel", [null, []]. Calendar doesn't close the dialog if we answer before it's ready.

(() => {
  const SETTINGS = 14;
  // path: position in the settings array
  const FIELDS = [
    { label: "Host management", mask: "settings.moderation_enabled", path: [4], value: 1 },
    { label: "Open access", mask: "settings.access_type", path: [10], value: 1 },
    { label: "Record the meeting", mask: "settings.auto_start_recording", path: [14], value: 1 },
    { label: "Transcribe the meeting", mask: "settings.auto_start_transcription", path: [15], value: 1 },
    { label: "Take notes with Gemini", mask: "settings.auto_start_smart_notes", path: [16], value: 1 },
    { label: "Include captions", mask: "settings.auto_recording_captions_enabled", path: [28], value: 1 },
    {
      label: "English",
      mask: "settings.auto_artifacts_language_config.spoken_languages",
      path: [29],
      value: [["en-US"]],
      // The array also lists available languages after the chosen one
      matches: (/** @type {any} */ current) => JSON.stringify(current?.[0]) === '["en-US"]',
    },
    { label: "Share notes with all invited guests", mask: "settings.smart_notes_doc_access", path: [38], value: 3 },
  ];
  // Meet's own dialog sends this whenever it changes "Take notes with Gemini"
  const NOTES_MECHANISM = {
    mask: "settings.smart_notes_settings.auto_start_setting_update_mechanism",
    path: [46, 6],
    value: 4,
  };
  const CANCEL = "[null,[]]";

  /** Settings from a Calendar -> iframe message, or null if it's some other message. */
  const parseOptions = (/** @type {unknown} */ data) => {
    if (typeof data !== "string") return null;
    try {
      const [, space, fields] = JSON.parse(data)[0];
      if (!/^spaces\//.test(space[0]) || !Array.isArray(space[SETTINGS])) return null;
      return { space, editable: /** @type {string[]} */ (fields?.[0] ?? []) };
    } catch {
      return null;
    }
  };

  /** FIELDS that don't have the value we want yet. */
  const pendingFields = (/** @type {any[]} */ space) =>
    FIELDS.filter(({ path: [index], value, matches }) => {
      const current = space[SETTINGS][index];
      return !(matches ? matches(current) : current === value);
    });

  /** The reply Meet's iframe would send on "Save" after changing these fields. */
  const buildReply = (/** @type {any[]} */ space, /** @type {typeof FIELDS} */ fields) => {
    const changes = fields.flatMap((field) =>
      field.mask === "settings.auto_start_smart_notes" ? [field, NOTES_MECHANISM] : [field],
    );
    /** @type {any[]} */
    const settings = [];
    for (const { path, value } of changes) {
      let target = settings;
      for (const index of path.slice(0, -1)) target = target[index] ??= [];
      target[/** @type {number} */ (path.at(-1))] = value;
    }
    // Array.from fills holes; JSON needs explicit nulls
    const spaceChanges = Array.from({ length: SETTINGS + 1 }, () => /** @type {any} */ (null));
    [spaceChanges[0], spaceChanges[1]] = space;
    spaceChanges[SETTINGS] = settings;
    return JSON.stringify([[spaceChanges, [changes.map(({ mask }) => mask)], null, null, [[...spaceChanges]]]]);
  };

  const isVisible = (/** @type {Element} */ element) => element.getClientRects().length > 0;
  const textOf = (/** @type {Element} */ element) =>
    (element.getAttribute("aria-label") || element.textContent || "").replace(/\s+/g, " ").trim();
  const findAll = (/** @type {string} */ selector) => [...document.querySelectorAll(selector)].filter(isVisible);
  /** Visible button whose accessible name matches. */
  const findButton = (/** @type {RegExp} */ name, scope = "") =>
    /** @type {HTMLElement | undefined} */ (
      findAll(`${scope} button, ${scope} [role="button"]`).find((element) => name.test(textOf(element)))
    );

  const waitFor = async (/** @type {() => any} */ check, /** @type {string} */ failure, timeout = 15000) => {
    for (const end = Date.now() + timeout; Date.now() < end; ) {
      const result = check();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(failure);
  };

  // Calendar enforces Trusted Types, so build the notification without innerHTML
  const notify = (/** @type {string} */ message, { error = false, done = error } = {}) => {
    const previous = document.querySelector("[data-gmeet-notification]");
    if (previous?.textContent === message) return;
    previous?.remove();
    const notification = document.createElement("div");
    notification.dataset.gmeetNotification = "";
    notification.setAttribute("role", error ? "alert" : "status");
    notification.style.cssText = `position:fixed;left:24px;bottom:24px;z-index:2147483647;max-width:min(480px,calc(100vw - 48px));padding:12px 20px;border-radius:4px;background:${error ? "#b3261e" : "#202124"};color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.3);font:14px/20px system-ui,sans-serif`;
    notification.textContent = message;
    document.body.append(notification);
    if (done) setTimeout(() => notification.remove(), error ? 15000 : 6000);
  };

  const conferenceSection = () => document.querySelector("#xRTCIn");
  const optionsButton = () => findButton(/^Video call options/, "#xRTCIn");

  const optionsFrame = () => document.querySelector('iframe[src*="/calendarsettings"]');

  /** Go from the event popup or the quick-create popup to the full event editor. */
  const openEditor = async () => {
    if (conferenceSection()) return;
    const button = findButton(/^(Edit event|More options)$/);
    if (!button) throw new Error("Open a meeting you can edit in Google Calendar first.");
    button.click();
    await waitFor(conferenceSection, "Google Calendar did not open the event editor.");
  };

  const addMeet = async () => {
    findButton(/^Add Google Meet video conferencing/, "#xRTCIn")?.click();
    await waitFor(
      () => document.querySelector('#xRTCIn a[href*="meet.google.com/"]'),
      "No Google Meet link. If the event uses another video call (e.g. Zoom), remove it first.",
    );
  };

  // Calendar only shows this switch sometimes. It may replace it with "Gemini will take meeting notes" once notes are on.
  // That's fine: applyOptions sets and verifies the same setting, Meet's "Take notes with Gemini"
  const enableNotes = async () => {
    const toggle = () => findButton(/^Turn (on|off) Gemini meeting notes/);
    const isOff = () => toggle()?.getAttribute("aria-checked") === "false";
    if (!isOff()) return;
    toggle()?.click();
    await waitFor(() => !isOff(), 'Could not turn on "Use Gemini to take meeting notes".');
  };

  /**
   * Open "Video call options", pass its settings to respond, and send Calendar the reply it returns.
   * @param {(options: { space: any[], editable: string[] }) => string} respond
   */
  const answerOptions = async (respond) => {
    /** @type {HTMLElement} */
    const button = await waitFor(optionsButton, "You can't change the Google Meet settings of this event.");
    const { postMessage } = MessagePort.prototype;
    try {
      /** @type {{ port: MessagePort, options: { space: any[], editable: string[] } }} */
      const { port, options } = await new Promise((resolve, reject) => {
        MessagePort.prototype.postMessage = function (/** @type {any[]} */ ...args) {
          const options = parseOptions(args[0]);
          if (options) this.addEventListener("message", () => resolve({ port: this, options }), { once: true });
          return Reflect.apply(postMessage, this, args);
        };
        setTimeout(() => reject(new Error("Google Meet settings did not load.")), 20000);
        button.click();
      });
      const visible = { opacityProperty: true, visibilityProperty: true };
      await waitFor(() => optionsFrame()?.checkVisibility(visible), "The Google Meet settings dialog did not open.");
      port.dispatchEvent(new MessageEvent("message", { data: respond(options) }));
    } finally {
      MessagePort.prototype.postMessage = postMessage;
    }
    await waitFor(() => !optionsFrame(), "The Google Meet settings dialog did not close.");
  };

  const applyOptions = async () => {
    /** @type {typeof FIELDS} */
    let pending = [];
    /** @type {typeof FIELDS} */
    let locked = [];
    const read = () =>
      answerOptions(({ space }) => {
        pending = pendingFields(space);
        return CANCEL;
      });

    await answerOptions(({ space, editable }) => {
      pending = pendingFields(space);
      locked = pending.filter(({ mask }) => !editable.includes(mask));
      return pending.length && !locked.length ? buildReply(space, pending) : CANCEL;
    });
    if (locked.length)
      throw new Error(`Google Meet doesn't let you set: ${locked.map(({ label }) => label).join(", ")}.`);
    // Calendar saves asynchronously: allow a few reads for the new values to show up
    for (let attempt = 0; pending.length && attempt < 4; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await read();
    }
    if (pending.length)
      throw new Error(`Google Meet did not save: ${pending.map(({ label }) => label).join(", ")}.`);
  };

  /** Save the event for "All events" if recurring, accepting "Send invitations?" and "Guests from outside your organization". */
  const saveEvent = async () => {
    const save = findButton(/^Save$/);
    if (!save) throw new Error("You can't save this event.");
    save.click();
    /** Buttons already clicked, since dialogs fade out slowly and a second click could re-send. */
    const clicked = new Set();
    // Long timeout: if a recurring event doesn't offer "All events", only the user can choose
    await waitFor(
      () => {
        if (!conferenceSection()) return true;
        const choices = /** @type {HTMLInputElement[]} */ (findAll('[role="dialog"] input[type="radio"]'));
        const allEvents = choices.find(({ labels }) => labels?.[0]?.textContent?.trim() === "All events");
        if (choices.length && !allEvents) return notify("Choose which events to change.");
        if (allEvents && !allEvents.checked) return allEvents.click();
        const names = allEvents ? /^OK$/ : /^(Send|Invite all guests|Invite external guests|Continue)$/;
        const accept = findButton(names, '[role="dialog"]');
        if (accept && !clicked.has(accept)) {
          clicked.add(accept);
          accept.click();
        }
      },
      "The event was not saved. Check for a message from Google Calendar.",
      60000,
    );
  };

  const run = async () => {
    try {
      // Calendar only registers typed text on blur. Without this, a title being typed is lost
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      notify("Opening the event…");
      await openEditor();
      notify("Adding Google Meet…");
      await addMeet();
      notify("Updating Google Meet settings…");
      await applyOptions();
      await enableNotes();
      notify("Saving the event…");
      await saveEvent();
      notify("Meeting will be recorded, transcribed, and open to anyone with the link.", { done: true });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), { error: true });
    }
  };

  // @ts-ignore
  window.gmeetRecording = { parseOptions, pendingFields, buildReply, run };
})();
