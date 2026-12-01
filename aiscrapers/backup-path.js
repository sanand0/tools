// @ts-check
(async () => {
  const { origin, pathname } = location;
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  let path;

  if (origin === "https://chatgpt.com") {
    const chat = pathname.match(/\/c\/([^/]+)\/?$/)?.[1];
    if (!chat || !uuid.test(chat)) return alert("Open a saved ChatGPT conversation first.");

    const activeChat = document.querySelector('a[aria-current="page"][href*="/c/"]');
    const title = [
      document.querySelector('[data-testid="chat-title-button"]')?.textContent,
      activeChat instanceof HTMLAnchorElement && activeChat.pathname === pathname ? activeChat.textContent : "",
      document.title,
    ].map((value) => value?.trim().replace(/\s+-\s+ChatGPT$/i, ""))
      .find((value) => value && !/^(?:ChatGPT|ChatGPT Conversation|New chat)$/i.test(value));
    if (!title) return alert("Wait for the ChatGPT conversation title to load, then try again.");

    // Mirror markdown_stem() in backupchatgpt.py.
    const stem = title.replace(/[^A-Za-z0-9_]+/g, " ").trim() || chat.toLowerCase();
    if (stem.length > 252) return alert("The ChatGPT title exceeds the backup filename limit.");
    path = `~/Documents/chatgpt/'${stem}.md'`;
  } else if (origin === "https://claude.ai") {
    const chat = pathname.match(/^\/chat\/([^/]+)\/?$/)?.[1];
    if (!chat || !uuid.test(chat)) return alert("Open a saved Claude conversation first.");

    const org = document.cookie.match(/(?:^|;\s*)lastActiveOrg=([^;]+)/)?.[1];
    if (!org || !uuid.test(org)) return alert("Claude’s active organization is unavailable. Reload the chat and try again.");
    path = `~/Documents/claude/'${chat} [${org}].md'`;
  } else {
    return alert("Open a ChatGPT or Claude conversation to copy its backup path.");
  }

  try {
    await navigator.clipboard.writeText(path);
  } catch {
    prompt("Copy this backup path:", path);
  }
})();
