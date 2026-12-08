// @ts-check
(() => {
  if (location.hostname !== "chatgpt.com") return;

  const tab = /** @type {Window & { stopChatGPTShowMore?: () => void }} */ (window);
  if (tab.stopChatGPTShowMore) {
    tab.stopChatGPTShowMore();
    return;
  }
  const isConversation = () => /(?:^|\/)c\/[^/]+(?:\/|$)/.test(location.pathname);
  if (!isConversation()) return;

  const selector = 'main button[aria-expanded="false"]:not(:disabled)';
  const clicked = new WeakSet();
  const listeners = new AbortController();
  let frame = 0;

  /** @param {HTMLButtonElement} button */
  function isVisible(button) {
    if (button.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    if (button.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return false;
    const rect = button.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return false;

    // Hit-test through the viewport to account for clipped panes and sticky overlays.
    const x = (left + right) / 2;
    return [(top + bottom) / 2, top, bottom - Math.min(1, (bottom - top) / 2)]
      .some((y) => button.contains(document.elementFromPoint(x, y)));
  }

  function expandVisible() {
    frame = 0;
    if (!isConversation()) return;
    const buttons = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll(selector));
    const visible = [...buttons].filter(
      (button) => !clicked.has(button) && /^show more$/i.test((button.textContent ?? "").trim()) && isVisible(button),
    );
    for (const button of visible) {
      if (!button.isConnected || !button.matches(selector) || !/^show more$/i.test((button.textContent ?? "").trim())) continue;
      clicked.add(button);
      button.click();
    }
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(expandVisible);
  }

  // Coalesce DOM changes and scrolling into one scan per frame. No timer runs at idle.
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-expanded", "aria-hidden", "hidden"],
  });
  for (const type of ["scroll", "resize", "pointerover", "focusin"]) {
    window.addEventListener(type, schedule, { capture: true, passive: true, signal: listeners.signal });
  }

  tab.stopChatGPTShowMore = () => {
    observer.disconnect();
    listeners.abort();
    cancelAnimationFrame(frame);
    delete tab.stopChatGPTShowMore;
  };
  expandVisible();
})();
