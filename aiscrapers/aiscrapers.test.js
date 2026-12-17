import { describe, it, expect, beforeEach, vi } from "vitest";
import { loadFrom } from "../common/testutils.js";

describe("Copy ChatGPT/Claude Backup Path", () => {
  const chat = "6b0e3e9f-7ed0-83ec-b72e-d904baf44f60";
  const org = "11111111-2222-3333-4444-555555555555";

  it.each([
    [`https://chatgpt.com/c/${chat}`, "Read Aloud for ai-chat-viewer", "", "~/Documents/chatgpt/'Read Aloud for ai chat viewer.md'"],
    [`https://chatgpt.com/g/project/c/${chat}?model=auto`, "東京", "", `~/Documents/chatgpt/'${chat}.md'`],
    [`https://claude.ai/chat/${chat}`, "A title that can change", `lastActiveOrg=${org}`, `~/Documents/claude/'${chat} [${org}].md'`],
  ])("copies the backup path for %s", async (url, title, cookie, expected) => {
    const { page, window, document } = await loadFrom(import.meta.dirname);
    const link = document.querySelector('[data-scraper="backup-path"]');
    expect(link.textContent.trim()).toBe("Copy ChatGPT/Claude Backup Path");
    expect(link.href).toMatch(/^javascript:/);
    const run = decodeURIComponent(link.href.slice("javascript:".length));
    page.url = url;
    document.title = title;
    if (cookie) document.cookie = cookie;
    const writeText = vi.spyOn(window.navigator.clipboard, "writeText").mockResolvedValue(undefined);

    await page.evaluate(run);

    expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
    writeText.mockRestore();
  });
});

describe("Expand ChatGPT Show More", () => {
  it("expands visible disclosures, follows scrolling and new controls, and toggles off", async () => {
    const { page, window, document } = await loadFrom(import.meta.dirname);
    const link = document.querySelector('[data-scraper="chatgpt-show-more"]');
    expect(link.textContent.trim()).toBe("Expand ChatGPT Show More");
    expect(link.href).toMatch(/^javascript:/);
    const run = decodeURIComponent(link.href.slice("javascript:".length));

    page.url = "https://chatgpt.com/c/example";
    document.body.innerHTML = `<main>
      <button aria-expanded="false">Show more</button>
      <button aria-expanded="false">Show more</button>
      <button aria-expanded="true">Show less</button>
      <button aria-expanded="false">Show more results</button>
      <button aria-expanded="false" hidden>Show more</button>
      <button aria-expanded="false">Show more</button>
      <div aria-hidden="true"><button aria-expanded="false">Show more</button></div>
    </main><aside><button aria-expanded="false">Show more</button></aside>`;
    const [first, second, expanded, other, hidden, offscreen, ariaHidden, sidebar] = document.querySelectorAll("button");
    const visible = new Set([first, second, expanded, other, hidden, ariaHidden, sidebar]);
    const clicks = [];
    document.addEventListener("click", ({ target }) => {
      clicks.push(target);
      target.setAttribute("aria-expanded", "true");
      target.textContent = "Show less";
    });
    let nextPosition = 0;
    const positions = new Map();
    function place(button) {
      const left = nextPosition;
      nextPosition += 20;
      positions.set(left + 5, button);
      button.getBoundingClientRect = () => ({
        left, right: left + 10, top: 10, bottom: 20,
      });
    }
    document.elementFromPoint = (x) => {
      const button = positions.get(x);
      return visible.has(button) ? button : null;
    };
    for (const button of document.querySelectorAll("button")) place(button);

    await page.evaluate(run);
    expect(clicks).toEqual([first, second]);

    first.setAttribute("aria-expanded", "false");
    first.textContent = "Show more";
    visible.add(offscreen);
    window.dispatchEvent(new window.Event("scroll"));
    await page.waitUntilComplete();
    expect(clicks).toEqual([first, second, offscreen]);

    const late = hidden.cloneNode(true);
    late.hidden = false;
    place(late);
    visible.add(late);
    document.querySelector("main").append(late);
    await page.waitUntilComplete();
    expect(clicks).toEqual([first, second, offscreen, late]);

    await page.evaluate(run);
    const afterStop = hidden.cloneNode(true);
    afterStop.hidden = false;
    place(afterStop);
    visible.add(afterStop);
    document.querySelector("main").append(afterStop);
    window.dispatchEvent(new window.Event("scroll"));
    await page.waitUntilComplete();
    expect(clicks).toEqual([first, second, offscreen, late]);
  });
});

describe("geminiscraper table handling", () => {
  let window;
  let document;

  beforeEach(async () => {
    ({ window, document } = await loadFrom(import.meta.dirname, "__fixtures__/table.html"));
  });

  it("converts table blocks into markdown tables", () => {
    const markdown = window.geminiscraper.extractConversation(document);

    expect(markdown).toContain("| Context | Recommended Question | Mechanism |");
    expect(markdown).toContain("| --- | --- | --- |");
    expect(markdown).toContain(
      '| **Universal** | "The crystal ball says it failed. What\'s the story?" | Prospective Hindsight |',
    );
  });

  it("preserves footer text outside the markdown table", () => {
    const markdown = window.geminiscraper.extractConversation(document);

    const tableIndex = markdown.indexOf("| Context | Recommended Question | Mechanism |");
    const footerIndex = markdown.indexOf("Export to Sheets");
    expect(tableIndex).toBeGreaterThan(-1);
    expect(footerIndex).toBeGreaterThan(tableIndex);
  });

  it("separates table footer text from following headings", () => {
    const markdown = window.geminiscraper.extractConversation(document);
    expect(markdown).toContain("Export to Sheets\n\n### Next Step");
  });
});

describe("claudescraper conversation extraction", () => {
  it("extracts user and Claude turns in order", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/claude-basic.html");
    const markdown = window.claudescraper.extractConversation(document);

    expect(markdown).toContain('title: "Claude Fixture"');
    expect(markdown).toContain("## User\n\nGive me a short plan.");
    expect(markdown).toContain("## Claude\n\n<details>");
    expect(markdown).toContain("Start with the narrowest useful version.");
    expect(markdown).toContain("* Test it with one real page.");
    expect(markdown).toContain("```");
    expect(markdown).toContain("## User\n\nNow add a table.");
    expect(markdown).toContain("| Item | Status |");
  });

  it("expands thinking traces and nested show-more content before extracting", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/claude-basic.html");
    document.querySelector(".font-claude-response").insertAdjacentHTML(
      "beforeend",
      '<button aria-expanded="false" aria-label="More ways to open">Open artifact</button>',
    );
    await window.claudescraper.expandClaudeContent(document, window);
    const markdown = window.claudescraper.extractConversation(document);

    expect(markdown).toContain("<summary>Checked assumptions before answering</summary>");
    expect(markdown).toContain("> First I checked the brief.");
    expect(markdown).toContain(
      "> * [What is llms.txt? How the New AI Standard Works (2026 Guide)](https://www.bluehost.com/blog/what-is-llms-txt/) - www.bluehost.com",
    );
    expect(markdown).toContain(
      "> * [LLMS.txt 2026 Guide AI Agents & GEO Optimization](https://webscraft.org/blog/llmstxt-povniy-gayd-dlya-vebrozrobnikiv-2026?lang=en) - webscraft.org",
    );
    expect(markdown).not.toContain("www.bluehost.com](https://www.bluehost.com/blog/what-is-llms-txt/)[LLMS.txt");
    expect(markdown).toContain("> Then I compared the options.");
    expect(markdown).toContain("> Nested hidden rationale.");
    expect(markdown).toContain("<summary>Called tool: Bash</summary>");
    expect(markdown).toContain('Request\n\n```\n{\n  "commands": "printf \'Now: \'; date"\n}');
    expect(markdown).toContain("Response\n\n```\nNow: Sat May 16 12:28:03 PM +08 2026");
    expect(markdown).toContain("The preserved answer is inside the same grid as the thinking trace.");
    expect(document.querySelector('[aria-label="More ways to open"]').getAttribute("aria-expanded")).toBe("false");
  });

  it("does not require Claude CSS classes for turn boundaries", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/claude-basic.html");
    document.querySelectorAll("[class]").forEach((node) => node.removeAttribute("class"));
    const markdown = window.claudescraper.extractConversation(document);

    expect(markdown).toContain("## User\n\nGive me a short plan.");
    expect(markdown).toContain("## Claude\n\n<details>");
    expect(markdown).toContain("Start with the narrowest useful version.");
  });

  it("keeps transcript rows revealed by user scrolling", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/claude-basic.html");
    const row = (index, role, text) => `
      <div data-testid="transcript-row" data-index="${index}" data-perf-row="${role}">
        <div data-testid="${role === "human" ? "user-message" : "assistant-message"}" data-is-streaming="false">
          <div class="font-claude-response"><p>${text}</p></div>
        </div>
      </div>`;
    document.body.innerHTML = `
      <header><button data-testid="chat-title-button">Virtualized Claude</button></header>
      <main>${row(0, "human", "First question.")}${row(1, "assistant", "First answer.")}</main>`;
    window.alert = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clearIntervalFn = vi.fn();
    const state = window.claudescraper.createScraperState(document);
    let refresh;
    window.claudescraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      state,
      (callback) => {
        refresh = callback;
        return 42;
      },
      clearIntervalFn,
    );
    await Promise.resolve();
    expect(document.getElementById("claudescraper-copy-markdown-btn").textContent).toBe(
      "Copy 2 messages as Markdown",
    );
    expect(document.getElementById("claudescraper-copy-json-btn").textContent).toBe(
      "Copy 2 messages as JSON",
    );
    expect(document.getElementById("claudescraper-copy-prompts-btn").textContent).toBe(
      "Copy 1 prompts",
    );
    expect(document.getElementById("claudescraper-copy-controls").getAttribute("style")).toContain("font:12px");
    expect(document.getElementById("claudescraper-copy-json-btn").getAttribute("style")).toContain("background:#0d6efd");
    expect(document.getElementById("claudescraper-copy-close-btn").getAttribute("style")).toContain("background:#dc3545");
    expect(document.getElementById("claudescraper-copy-close-btn").getAttribute("style")).toContain("padding:2px 10px");

    document.querySelector('[data-index="0"]').remove();
    document.querySelector("main").insertAdjacentHTML("beforeend", row(2, "human", "Second question."));
    refresh();
    await Promise.resolve();
    expect(state.rows).toHaveLength(3);
    expect(state.rows.map((item) => item.dataset.index)).toEqual(["0", "1", "2"]);

    document.getElementById("claudescraper-copy-markdown-btn").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("First question."));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Second question."));
    expect(writeText.mock.calls[0][0].indexOf("First question.")).toBeLessThan(
      writeText.mock.calls[0][0].indexOf("First answer."),
    );
    expect(writeText.mock.calls[0][0].indexOf("First answer.")).toBeLessThan(
      writeText.mock.calls[0][0].indexOf("Second question."),
    );
    expect(window.alert).not.toHaveBeenCalled();
    expect(document.getElementById("claudescraper-copy-controls")).not.toBeNull();
    document.getElementById("claudescraper-copy-close-btn").click();
    expect(clearIntervalFn).toHaveBeenCalledWith(42);
    expect(state.active).toBe(false);
    expect(document.getElementById("claudescraper-copy-controls")).toBeNull();
  });

  it("copies Claude JSON and prompts in the ChatGPT scraper format", async () => {
    const firstId = "00000000-0000-4000-a000-000000000001";
    const secondId = "00000000-0000-4000-a000-000000000002";
    const createPage = async () => {
      const loaded = await loadFrom(import.meta.dirname, "__fixtures__/claude-basic.html");
      loaded.document.body.innerHTML = `
        <header><button data-testid="chat-title-button">Virtualized Claude</button></header>
        <main>
          <div data-testid="transcript-row" data-index="0" data-perf-row="human">
            <div id="_r_7r_${firstId}" data-testid="user-message"><p>First question.</p></div>
          </div>
          <div data-testid="transcript-row" data-index="1" data-perf-row="assistant">
            <div data-testid="assistant-message" data-is-streaming="false"><div class="font-claude-response"><p>First answer.</p></div></div>
          </div>
          <div data-testid="transcript-row" data-index="2" data-perf-row="human">
            <div id="_r_7r_${secondId}" data-testid="user-message"><p>Second question.</p></div>
          </div>
        </main>`;
      loaded.window.alert = vi.fn();
      return loaded;
    };

    const jsonPage = await createPage();
    const jsonWriteText = vi.fn().mockResolvedValue(undefined);
    jsonPage.window.claudescraper.scrape(
      jsonPage.document,
      jsonPage.window,
      { clipboard: { writeText: jsonWriteText } },
      jsonPage.window.claudescraper.createScraperState(jsonPage.document),
      () => 1,
      vi.fn(),
    );
    jsonPage.document.getElementById("claudescraper-copy-json-btn").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(JSON.parse(jsonWriteText.mock.calls[0][0])).toEqual([
      { id: "0", role: "user", content: "First question." },
      { id: "1", role: "assistant", content: "First answer." },
      { id: "2", role: "user", content: "Second question." },
    ]);
    expect(jsonPage.document.getElementById("claudescraper-copy-controls")).not.toBeNull();
    jsonPage.document.getElementById("claudescraper-copy-close-btn").click();
    expect(jsonPage.document.getElementById("claudescraper-copy-controls")).toBeNull();

    const promptsPage = await createPage();
    promptsPage.window.history.replaceState(null, "", "/chat/test-conversation");
    promptsPage.document.cookie = "lastActiveOrg=test-org; path=/";
    promptsPage.window.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ chat_messages: [
        { sender: "human", uuid: secondId, created_at: "2026-11-18T03:21:43.118000Z" },
        { sender: "assistant", uuid: "answer", created_at: "2026-11-13T08:24:00.000000Z" },
        { sender: "human", uuid: firstId, created_at: "2026-11-13T08:23:30.864000Z" },
      ] }),
    });
    const promptWriteText = vi.fn().mockResolvedValue(undefined);
    promptsPage.window.claudescraper.scrape(
      promptsPage.document,
      promptsPage.window,
      { clipboard: { writeText: promptWriteText } },
      promptsPage.window.claudescraper.createScraperState(promptsPage.document),
      () => 1,
      vi.fn(),
    );
    promptsPage.document.getElementById("claudescraper-copy-prompts-btn").click();
    await vi.waitFor(() => expect(promptWriteText).toHaveBeenCalledWith(
      `<!-- Virtualized Claude: ${promptsPage.window.location.href} (Fri 13 Nov 2026, 4:23 PM SGT) -->\n\n` +
        "First question.\n\n--- <!-- Wed 18 Nov 2026, 11:21 AM SGT -->\n\nSecond question.\n",
    ));
    expect(promptsPage.window.fetch).toHaveBeenCalledWith(
      "/api/organizations/test-org/chat_conversations/test-conversation",
      { credentials: "same-origin" },
    );
    promptsPage.window.fetch.mockResolvedValueOnce({ ok: false, status: 503 });
    promptsPage.document.getElementById("claudescraper-copy-prompts-btn").click();
    await vi.waitFor(() => expect(promptWriteText).toHaveBeenLastCalledWith(
      `<!-- Virtualized Claude: ${promptsPage.window.location.href} -->\n\n` +
        "First question.\n\n---\n\nSecond question.\n",
    ));
    const assistantId = "00000000-0000-4000-a000-000000000003";
    promptsPage.document.querySelector('[data-testid="assistant-message"]').id = `assistant_${assistantId}`;
    promptsPage.window.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        updated_at: "2026-11-18T03:24:00Z",
        chat_messages: [
          { sender: "human", uuid: firstId, created_at: "2026-11-13T08:23:30Z", content: [{ type: "text", text: "First question.\n\n- Use this list marker." }] },
          {
            sender: "assistant", uuid: assistantId, content: [
              { type: "tool_use", id: "tool", name: "search", input: { query: "Result" } },
              { type: "tool_result", tool_use_id: "tool", content: [{ type: "text", text: "Result contains " + "`".repeat(4) }] },
              { type: "text", text: "First answer." },
            ],
          },
        ],
      }),
    });
    const tool = '<details>\n<summary>Called tool: search</summary>\n\nRequest\n\n```\n{\n  "query": "Result"\n}\n```\n\nResponse\n\n`````\nResult contains ````\n`````\n\n</details>';
    promptsPage.document.getElementById("claudescraper-copy-markdown-btn").click();
    const markdown = `---\ntitle: "Virtualized Claude"\ndate: 2026-11-18T03:24:00.000Z\nsource: "${promptsPage.window.location.href}"\n---\n\n` +
      `## User\n\nFirst question.\n\n- Use this list marker.\n\n---\n\n## Claude\n\n${tool}\n\nFirst answer.\n\n---\n\n## User\n\nSecond question.\n\n---\n\n`;
    await vi.waitFor(() => expect(promptWriteText).toHaveBeenLastCalledWith(markdown));
    promptsPage.document.getElementById("claudescraper-copy-prompts-btn").click();
    await vi.waitFor(() => expect(promptWriteText).toHaveBeenLastCalledWith(
      `<!-- Virtualized Claude: ${promptsPage.window.location.href} (Fri 13 Nov 2026, 4:23 PM SGT) -->\n\n` +
        "First question.\n\n- Use this list marker.\n\n---\n\nSecond question.\n",
    ));
    promptsPage.document.getElementById("claudescraper-copy-close-btn").click();
  });
});

describe("chatgptscraper conversation extraction", () => {
  const flattenParts = (parts) =>
    parts.flatMap((part) => [part, ...flattenParts(part.children || [])]);

  it("copies plugin mentions inline with just their names", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/chatgpt-basic.html");
    const path = "/plugins/plugin_asdk_app_example";
    const prompt = document.querySelector('[data-message-author-role="user"]');
    prompt.replaceChildren();
    prompt.insertAdjacentHTML("beforeend", `
      <p>Use <a href="${path}">LocalMCP2</a> or <a href="${path}"><img src="icon.png" alt="Image">Remote Desktop Commander</a>.</p>
      <p>Try <a href="${path}?plugin_detail_origin=inline_selection_pill">LocalMCP</a> or <a href="/plugins/chrome@openai-bundled"><span data-prompt-link-href="plugin://chrome@openai-bundled" data-prompt-link-label="@Chrome">Chrome</span></a>.</p>
      <p>Then try <a href="plugin://chrome@openai-bundled">@Chrome</a> or <a href="app://asdk_app_example">$LocalMCP2</a>.<a href="${path}" hidden>Hidden plugin</a></p>
      <p>Older prompt: [LocalMCP](${path}?plugin_detail_origin=inline_selection_pill), [@Chrome](plugin://chrome@openai-bundled), and [$LocalMCP2](app://asdk_app_example).</p>
      <p>Code: <code>[LocalMCP](${path})</code>.</p>
      <p>See <a href="https://chatgpt.com${path}?q=Food">the plugin page</a>.</p>
    `);
    const before = prompt.innerHTML;
    const scraper = window.chatgptscraper;
    const messages = scraper.extractMessages(document);
    const expected = [
      "Use @LocalMCP2 or @Remote Desktop Commander.",
      "Try @LocalMCP or @Chrome.",
      "Then try @Chrome or @LocalMCP2.",
      "Older prompt: @LocalMCP, @Chrome, and @LocalMCP2.",
      `Code: \`[LocalMCP](${path})\`.`,
      `See [the plugin page](https://chatgpt.com${path}?q=Food).`,
    ].join("\n\n");

    expect(messages[0].content).toBe(expected);
    expect(scraper.messagesToPrompts(messages)).toContain(expected);
    expect(scraper.extractConversation(document)).toContain(expected);
    expect(prompt.innerHTML).toBe(before);
  });

  it("exports rich response components as readable Markdown and ordered semantic JSON", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-rich.html",
    );
    const before = document.querySelector("main").outerHTML;
    const messages = window.chatgptscraper.extractMessages(document);
    const answer = messages[1];
    const parts = flattenParts(answer.parts);

    expect(messages.map(({ id, role }) => [id, role])).toEqual([
      ["rich-user", "user"],
      ["rich-assistant", "assistant"],
    ]);
    expect(answer.content).toContain("Choose **carefully**.");
    expect(answer.content).toContain("* Option A cost: **100**");
    expect(answer.content).toContain("* Option B cost: **150**");
    expect(answer.content).not.toContain("# 100");
    expect(answer.content).toContain("Speed — **5**");
    expect(answer.content).toContain("| A | 100 |");
    expect(answer.content).toContain(
      "Chart: Chart chart\n* Option A: Cost index 100, Speed index 100",
    );
    expect(answer.content).toContain("$\\Delta C = 50$");
    expect(answer.content).toContain("Incremental cost: $\\Delta C = 50$.");
    expect(answer.content).toContain(
      "$$\n\\frac{5-3}{3}\\times100\\% = 66.7\\%\n$$",
    );
    expect(answer.content).toContain("* [x] Compare costs");
    expect(answer.content).toContain("* [ ] Confirm budget");
    expect(answer.content).toContain(
      "3. Establish constraints\n  \n  * Determine budget",
    );
    expect(answer.content).toContain("> The fastest option");
    expect(answer.content).toContain("Speed is comparable.");
    expect(answer.content).toContain(
      '```python\noptions = {"A": 100, "B": 150}\n\nfor name, cost in options.items():\n    print(name, cost)\n```',
    );
    expect(answer.content).toContain(
      "Download fictional_options.csv (link: target not exposed)",
    );
    expect(answer.content).toContain(
      "OpenAI Help Center (+1 more sources) (source: target not exposed)",
    );
    expect(answer.content).toContain(
      "See Example.com (link: target not exposed) and OpenAI Help Center",
    );
    expect(answer.content).toContain("[Image unavailable]");
    expect(answer.content).toContain(
      "![Fictional comparison](https://example.com/result.png)",
    );
    expect(answer.content).toContain(
      "Unknown component still has readable text.",
    );
    expect(answer.content).toContain("Action: Build a decision model");
    expect(answer.content).not.toMatch(
      /Worked for|Duplicated formula|Run\n|Share controls|Hidden unrelated|favicon/,
    );
    expect(parts).toContainEqual({
      type: "metric",
      label: "Option A cost",
      value: "100",
    });
    expect(parts).toContainEqual({
      type: "checkbox",
      label: "Confirm budget",
      checked: false,
    });
    expect(parts).toContainEqual({
      type: "citation",
      label: "OpenAI Help Center",
      additionalSources: 1,
      unresolved: true,
    });
    expect(parts).toContainEqual({
      type: "file",
      label: "Download fictional_options.csv",
      name: "fictional_options.csv",
      unresolved: true,
    });
    expect(parts).toContainEqual({
      type: "action",
      label: "Build a decision model",
    });
    expect(parts.find((part) => part.type === "chart").summary).toEqual([
      "Option A: Cost index 100, Speed index 100",
      "Option B: Cost index 150, Speed index 166.7",
    ]);
    expect(parts.find((part) => part.type === "table").rows).toEqual([
      ["Option", "Cost"],
      ["A", "100"],
      ["B", "150"],
    ]);
    expect(parts.find((part) => part.type === "code")).toMatchObject({
      language: "python",
      code: expect.stringContaining("    print(name, cost)"),
    });
    expect(parts.find((part) => part.type === "math")).toMatchObject({
      latex: "\\Delta C = 50",
      display: false,
    });
    expect(parts.some((part) => part.component === "future-card")).toBe(true);
    expect(document.querySelector("main").outerHTML).toBe(before);
  });

  it("resolves only associated open link previews and retains their URLs when closed", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-rich.html",
    );
    const trigger = document.querySelector(
      '[data-d-component="popover-trigger"][role="link"]',
    );
    trigger.setAttribute("aria-controls", "example-preview");
    trigger.setAttribute("aria-expanded", "true");
    document
      .querySelector('section[aria-label="Chart chart"]')
      .insertAdjacentHTML(
        "afterbegin",
        '<span data-d-component="popover-trigger" role="link" aria-controls="chart-preview">Chart reference</span>',
      );
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div role="dialog" id="example-preview"><span role="button" aria-label="https://example.com/">https://example.com/...</span></div><div role="dialog" id="chart-preview"><a href="https://chart.example/">Chart source</a></div><div role="dialog"><a href="https://unrelated.example/">Unrelated</a></div>',
    );
    const click = vi.spyOn(trigger, "click");
    const extract = () => window.chatgptscraper.extractMessages(document)[1];
    expect(flattenParts(extract().parts)).toContainEqual({
      type: "link",
      label: "Example.com",
      url: "https://example.com/",
    });
    document.getElementById("example-preview").remove();
    trigger.removeAttribute("aria-controls");
    trigger.setAttribute("aria-expanded", "false");
    expect(extract().content).toContain("[Example.com](https://example.com/)");
    expect(extract().content).not.toContain("https://unrelated.example/");
    const remounted = trigger.cloneNode(true);
    trigger.replaceWith(remounted);
    expect(extract().content).toContain("[Example.com](https://example.com/)");
    remounted.replaceWith(trigger);
    trigger.textContent = "Different source in recycled node";
    expect(flattenParts(extract().parts)).toContainEqual({
      type: "link",
      label: "Different source in recycled node",
      unresolved: true,
    });
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("retains source-card titles exposed by a citation preview without inventing URLs", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-rich.html",
    );
    const trigger = document.querySelector(
      '[data-d-component="popover-trigger"][role="button"]',
    );
    trigger.setAttribute("aria-controls", "source-preview");
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="source-preview" role="dialog"><div data-d-component="col">
      <button data-d-component="pressable" aria-label="Open OpenAI"><span data-d-component="text">OpenAI</span><span data-d-component="text">Search documentation</span></button>
      <button data-d-component="pressable" aria-label="Open Example"><span data-d-component="text">Example</span><span data-d-component="text">Another resource</span></button>
    </div></div>`,
    );
    const answer = window.chatgptscraper.extractMessages(document)[1];
    expect(
      flattenParts(answer.parts).find((part) => part.type === "citation")
        .sources,
    ).toEqual([
      { label: "OpenAI — Search documentation", unresolved: true },
      { label: "Example — Another resource", unresolved: true },
    ]);
    expect(answer.content).toContain(
      "Sources: OpenAI — Search documentation; Example — Another resource",
    );
  });

  it("exports chart-only messages with their semantic parts", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-rich.html",
    );
    const answer = document.querySelector(
      '[data-markdown-text-style="assistant-message"]',
    );
    const chart = answer.querySelector('section[aria-label="Chart chart"]');
    answer.replaceChildren(chart);
    const message = window.chatgptscraper.extractMessages(document)[1];
    expect(message.parts).toEqual([
      expect.objectContaining({
        type: "chart",
        summary: expect.arrayContaining([
          "Option B: Cost index 150, Speed index 166.7",
        ]),
        caption: "Option A = 100 for each metric",
      }),
    ]);
  });

  it("copies rich JSON without losing parts while virtualized turns disappear", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-rich.html",
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    const state = window.chatgptscraper.createScraperState(document);
    window.chatgptscraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      state,
      () => 1,
      vi.fn(),
    );
    const captured = JSON.stringify(state.messages);
    document
      .querySelector('[data-content-search-turn-key="turn-rich"]')
      .remove();
    document.getElementById("chatgptscraper-copy-json-btn").click();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(
      JSON.parse(captured),
    );
    expect(
      flattenParts(JSON.parse(writeText.mock.calls[0][0])[1].parts),
    ).toContainEqual({ type: "action", label: "Build a decision model" });
    document.getElementById("chatgptscraper-copy-close-btn").click();
  });

  it("extracts ChatGPT's current semantic message DOM", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-current-dom.html",
    );
    const messages = window.chatgptscraper.extractMessages(document);

    expect(
      document.querySelectorAll("[data-message-author-role]"),
    ).toHaveLength(0);
    expect(messages).toEqual([
      {
        id: "user-a",
        role: "user",
        content: "First question with **emphasis**.",
        timestamp: "2026-09-26T08:00:00.000Z",
      },
      {
        id: "assistant-a",
        role: "assistant",
        content: "First answer.\n\n```\nconst answer = true;\n```",
        timestamp: "2026-09-26T08:00:00.000Z",
      },
      {
        id: "user-b",
        role: "user",
        content: "Second question.",
        timestamp: "2026-09-26T08:01:00.000Z",
      },
      {
        id: "assistant-b",
        role: "assistant",
        content: "Second answer.",
        timestamp: "2026-09-26T08:01:00.000Z",
      },
    ]);
  });

  it("extracts semantic ChatGPT turns as copy-button-equivalent Markdown", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    const ogTitle = document.createElement("meta");
    ogTitle.setAttribute("property", "og:title");
    ogTitle.content = "ChatGPT";
    document.head.appendChild(ogTitle);
    document
      .querySelector("[data-testid='conversation-turn-1']")
      .insertAdjacentHTML(
        "beforeend",
        '<time datetime="2026-08-27T09:10:11.000Z"></time>',
      );
    document
      .querySelector("[data-testid='conversation-turn-2']")
      .insertAdjacentHTML(
        "beforeend",
        '<time datetime="2026-08-27T09:11:12.000Z"></time>',
      );
    document
      .querySelector('[data-message-author-role="assistant"] .markdown')
      .insertAdjacentHTML(
        "beforeend",
        `<div>Inspecting files</div>
      <div>Called toolCalled tool</div>
      <pre class="overflow-visible"><div><div>Python</div><button>Run</button><pre><code><span>bash -lc ls -la</span><br><span>printf done</span></code></pre></div></pre>
      <div data-testid="writing-block-container"><div contenteditable="true"><p>Before answering, test the framing.</p><p>When reframing, write <code>Reframed question: …</code> in one concise sentence.</p></div></div>`,
      );
    const markdown = window.chatgptscraper.extractConversation(document);

    expect(markdown).toMatch(
      /^---\ntitle: "ChatGPT Fixture"\nsource: "https:\/\/test\/aiscrapers\/__fixtures__\/chatgpt-basic.html"\n---\n\n# User\n\n_2026-08-27T09:10:11.000Z_\n\n/,
    );
    expect(markdown).toContain(
      "# User\n\n_2026-08-27T09:10:11.000Z_\n\n* Attachment: browsing-history.tsv(1).xz (File)\n\nGive me a compact table.\n\nKeep **this emphasis** and `this code`.\n\n* First item\n* Second item\n\nInclude code too.",
    );
    expect(markdown).not.toContain("\n\nFile\n\nGive me a compact table.");
    expect(markdown).toContain(
      "# ChatGPT\n\n_2026-08-27T09:11:12.000Z_\n\nI will answer directly.",
    );
    expect(markdown).toContain("| Tool | Use |");
    expect(markdown).toContain(
      "<summary>Called tool: Local MCP - Bash</summary>",
    );
    expect(markdown).toContain("Request\n\n```\n{commands:");
    expect(markdown).toContain("Response\n\n```\n{result:");
    expect(markdown).toMatch(
      /Inspecting files\s+```\nbash -lc ls -la\nprintf done\n```/,
    );
    expect(markdown).not.toContain("Pythonbash -lc");
    expect(markdown).not.toContain("Called toolCalled tool");
    expect(markdown).toContain("Before answering, test the framing.");
    expect(markdown).toContain("<writing-block data-markdown>\n\nBefore answering, test the framing.");
    expect(markdown).toContain(
      "When reframing, write `Reframed question: …` in one concise sentence.",
    );
    expect(markdown).toContain("```");
    expect(markdown).not.toContain("Copy response");
    expect(markdown).not.toContain("More actions");
    expect(markdown).not.toContain("Thought for 12s");
    expect(markdown).not.toContain("Worked for 1m");
    expect(markdown.match(/^title:/gm)).toHaveLength(1);
  });

  it("captures generated-image-only replies without activating their preview", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname, "__fixtures__/chatgpt-rich.html",
    );
    const userId = "9992bc25-3ffa-4054-bc1e-55570cbe4173";
    const imageId = "db96d4af-29a3-4940-b4b7-5fae558ff21e";
    document.querySelector("main").innerHTML = `
      <div data-chatgpt-search-message-ids="${userId}">
        <div data-user-message-bubble="true">Draw a comic.</div>
      </div>
      <div data-chatgpt-search-message-ids="${imageId}">
        <span class="sr-only">ChatGPT said:</span>
        <div data-testid="generated-image-gallery">
          <button data-testid="generated-image-preview" aria-label="Generated image 1">
            <img alt="Generated image 1" src="https://example.com/comic.png">
          </button>
          <button aria-label="Edit image">Edit</button>
        </div>
      </div>`;
    const preview = document.querySelector('[data-testid="generated-image-preview"]');
    const click = vi.spyOn(preview, "click");
    const state = window.chatgptscraper.createScraperState(document);
    const messages = window.chatgptscraper.captureMessages(document, state);
    expect(messages.map(m => [m.id, m.role])).toEqual([[userId,"user"],[imageId,"assistant"]]);
    expect(messages[1].content).toBe("![Generated image 1](https://example.com/comic.png)");
    expect(flattenParts(messages[1].parts)).toContainEqual({type:"image",label:"Generated image 1",url:"https://example.com/comic.png"});
    expect(window.chatgptscraper.messagesToMarkdown(messages, state.metadata)).toContain(messages[1].content);
    // Multiple images in one response retain one message identity and both parts.
    preview.insertAdjacentHTML("afterend", preview.outerHTML.replaceAll("image 1","image 2").replace("comic.png","second.png"));
    const again = window.chatgptscraper.extractMessages(document);
    expect(again).toHaveLength(2);
    expect(flattenParts(again[1].parts).filter(p => p.type === "image")).toHaveLength(2);
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("does not mistake agent activity summaries for standalone messages", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-rich.html",
    );
    const before = window.chatgptscraper.extractMessages(document);
    document.querySelector("main").insertAdjacentHTML("beforeend", `
      <div><span><span><div data-markdown-text-style="assistant-message"
        data-markdown-text-tone="tertiary"><p>Planning the migration</p></div></span></span></div>
      <button aria-label="Stop">Stop</button>`);
    const stop = vi.spyOn(document.querySelector('button[aria-label="Stop"]'), "click");
    const state = window.chatgptscraper.createScraperState(document);
    expect(window.chatgptscraper.captureMessages(document, state)).toEqual(before);
    expect(stop).not.toHaveBeenCalled();
    // Unknown primary messages must remain visible to the backup's ID validator.
    document.querySelector("main").insertAdjacentHTML("beforeend", `
      <div data-markdown-text-style="assistant-message"><p>Unidentified reply</p></div>`);
    expect(window.chatgptscraper.extractMessages(document).at(-1)).toMatchObject({
      role: "assistant", content: "Unidentified reply",
    });
    stop.mockRestore();
  });

  it("identifies interrupted agent text by its stable prompt and turn-local position", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/chatgpt-basic.html");
    const prompt = "11111111-1111-4111-8111-111111111111";
    document.querySelector("main").innerHTML = `<div data-content-search-turn-key="fallback-turn-9">
      <div data-chatgpt-search-message-ids="${prompt}"><div data-user-message-bubble="true">Question</div></div>
      <div data-talvt-turn-state="in_progress"><div data-markdown-text-style="assistant-message" data-markdown-text-tone="primary">Interrupted progress</div><div data-markdown-text-style="assistant-message" data-markdown-text-tone="primary">Second update</div></div>
    </div>`;
    const first = window.chatgptscraper.extractMessages(document);
    expect(first[1]).toMatchObject({ id: `local-activity:${prompt}:0`, idSource: "local-activity", role: "assistant", content: "Interrupted progress" });
    expect(first[2]).toMatchObject({ id: `local-activity:${prompt}:1`, idSource: "local-activity", content: "Second update" });
    document.querySelector('[data-content-search-turn-key]').setAttribute('data-content-search-turn-key', 'fallback-turn-2');
    expect(window.chatgptscraper.extractMessages(document)[1]).toEqual(first[1]);
    document.querySelector('[data-chatgpt-search-message-ids]').removeAttribute('data-chatgpt-search-message-ids');
    expect(window.chatgptscraper.extractMessages(document)[1].id).not.toMatch(/^local-activity:/);
  });

  it("does not click or capture reasoning controls", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    const state = window.chatgptscraper.createScraperState();
    window.chatgptscraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      state,
      () => 1,
      vi.fn(),
    );

    expect(
      document.querySelector(".reasoning-toggle").getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      document.querySelector("[aria-label='Reasoning details']"),
    ).toBeNull();
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1].content).not.toContain("Thought for 12s");
    expect(state.messages[1].content).not.toContain(
      "I checked the shape first.",
    );
  });

  it("does not require ChatGPT CSS classes for turn boundaries", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    document
      .querySelectorAll("[class]")
      .forEach((node) => node.removeAttribute("class"));
    const markdown = window.chatgptscraper.extractConversation(document);

    expect(markdown).toContain(
      "# User\n\n* Attachment: browsing-history.tsv(1).xz (File)\n\nGive me a compact table.",
    );
    expect(markdown).toContain("# ChatGPT\n\nI will answer directly.");
    expect(markdown).toContain(
      "<summary>Called tool: Local MCP - Bash</summary>",
    );
    expect(markdown).toContain("Request\n\n```\n{commands:");
  });

  it("accumulates newly revealed turns and copies Markdown or JSON", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    let capture;
    const clearIntervalFn = vi.fn();
    const state = window.chatgptscraper.createScraperState();
    window.chatgptscraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      state,
      (callback) => {
        capture = callback;
        return 42;
      },
      clearIntervalFn,
    );

    expect(
      document.getElementById("chatgptscraper-copy-markdown-btn").textContent,
    ).toBe("Copy 2 messages as Markdown");
    expect(
      document.getElementById("chatgptscraper-copy-json-btn").textContent,
    ).toBe("Copy 2 messages as JSON");
    expect(document.getElementById("chatgptscraper-copy-controls").getAttribute("style")).toContain("font:12px");
    expect(document.getElementById("chatgptscraper-copy-markdown-btn").getAttribute("style")).toContain("background:#0d6efd");
    expect(document.getElementById("chatgptscraper-copy-close-btn").getAttribute("style")).toContain("background:#dc3545");
    expect(document.getElementById("chatgptscraper-copy-close-btn").getAttribute("style")).toContain("padding:2px 10px");
    expect(
      document.getElementById("chatgptscraper-copy-close-btn").textContent,
    ).toBe("×");

    document.querySelector("main").insertAdjacentHTML(
      "beforeend",
      `<section data-testid="conversation-turn-3">
        <div data-message-id="message-3" data-message-author-role="user"><p>Newly revealed question.</p></div>
        <button aria-label="Copy message"></button>
      </section>`,
    );
    capture();
    capture();

    expect(state.messages).toHaveLength(3);
    expect(
      document.getElementById("chatgptscraper-copy-json-btn").textContent,
    ).toBe("Copy 3 messages as JSON");
    document.querySelector("[data-testid='conversation-turn-1']").remove();
    capture();
    expect(state.messages).toHaveLength(3);
    await state.timestampsPromise;
    document.getElementById("chatgptscraper-copy-json-btn").click();
    await Promise.resolve();
    await Promise.resolve();

    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual([
      expect.objectContaining({ id: "conversation-turn-1", role: "user" }),
      expect.objectContaining({ id: "conversation-turn-2", role: "assistant" }),
      {
        id: "message-3",
        role: "user",
        content: "Newly revealed question.",
      },
    ]);
    await vi.waitFor(() => expect(document.getElementById("chatgptscraper-copy-json-btn").textContent).toBe("Copied"));
    expect(clearIntervalFn).not.toHaveBeenCalledWith(42);
    expect(document.getElementById("chatgptscraper-copy-controls")).not.toBeNull();
    document.getElementById("chatgptscraper-copy-close-btn").click();
    expect(clearIntervalFn).toHaveBeenCalledWith(42);
    expect(document.getElementById("chatgptscraper-copy-controls")).toBeNull();
  });

  it("copies only user prompts with a metadata comment and separators", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    document.querySelector('[data-testid="conversation-turn-1"]').insertAdjacentHTML(
      "afterbegin",
      '<time datetime="2026-11-13T08:23:30.864Z"></time>',
    );
    document.querySelector("main").insertAdjacentHTML(
      "beforeend",
      `<section data-testid="conversation-turn-3">
        <time datetime="2026-11-18T03:21:43.118Z"></time>
        <div data-message-id="message-3" data-message-author-role="user"><p>Follow-up question.</p></div>
      </section>
      <section data-testid="conversation-turn-4">
        <div data-message-id="message-4" data-message-author-role="user"><p>Undated prompt.</p></div>
      </section>`,
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    const state = window.chatgptscraper.createScraperState(document);
    window.chatgptscraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      state,
      () => 11,
      vi.fn(),
    );

    const button = document.getElementById("chatgptscraper-copy-prompts-btn");
    expect(button.textContent).toBe("Copy 3 prompts");
    button.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledWith(
      `<!-- ChatGPT Fixture: ${window.location.href} (Fri 13 Nov 2026, 4:23 PM SGT) -->\n\n` +
        `${state.messages[0].content}\n\n--- <!-- Wed 18 Nov 2026, 11:21 AM SGT -->\n\nFollow-up question.\n\n---\n\nUndated prompt.\n`,
    );
    expect(window.chatgptscraper.messagesToPrompts(state.messages.slice(-1), state.metadata)).toBe(
      `<!-- ChatGPT Fixture: ${window.location.href} -->\n\nUndated prompt.\n`,
    );
    const [followUp, undated] = state.messages.slice(-2);
    expect(window.chatgptscraper.messagesToPrompts([undated, followUp], state.metadata)).toBe(
      `<!-- ChatGPT Fixture: ${window.location.href} -->\n\n` +
        "Undated prompt.\n\n--- <!-- Wed 18 Nov 2026, 11:21 AM SGT -->\n\nFollow-up question.\n",
    );
    expect(writeText.mock.calls[0][0]).not.toContain("I will answer directly.");
    expect(writeText.mock.calls[0][0]).not.toContain("# User");
    expect(writeText.mock.calls[0][0]).not.toContain("# ChatGPT");
  });

  it("orders immutable message IDs when pagination reindexes turn containers", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    const [user, assistant] = document.querySelectorAll(
      "[data-message-author-role]",
    );
    user.setAttribute("data-message-id", "latest-user");
    assistant.setAttribute("data-message-id", "latest-assistant");
    const state = window.chatgptscraper.createScraperState();
    window.chatgptscraper.captureMessages(document, state);

    user.closest("section").setAttribute("data-testid", "conversation-turn-11");
    assistant
      .closest("section")
      .setAttribute("data-testid", "conversation-turn-12");
    user
      .closest("section")
      .insertAdjacentHTML(
        "beforebegin",
        `<section data-testid="conversation-turn-2"><div data-message-id="earlier-assistant" data-message-author-role="assistant"><div class="markdown"><p>Earlier answer.</p></div></div></section>`,
      );
    document
      .querySelector("[data-message-id='earlier-assistant']")
      .closest("section")
      .insertAdjacentHTML(
        "beforebegin",
        `<section data-testid="conversation-turn-1"><div data-message-id="earlier-user" data-message-author-role="user"><p>Earlier question.</p></div></section>`,
      );
    window.chatgptscraper.captureMessages(document, state);

    expect(state.messages.map(({ id }) => id)).toEqual([
      "earlier-user",
      "earlier-assistant",
      "latest-user",
      "latest-assistant",
    ]);
  });

  it("enriches Markdown and JSON with API timestamps when available", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    const [user, assistant] = document.querySelectorAll(
      "[data-message-author-role]",
    );
    window.history.replaceState({}, "", "/c/conversation-id");
    user.setAttribute("data-message-id", "user-message");
    assistant.setAttribute("data-message-id", "assistant-message");
    window.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        mapping: {
          user: { message: { id: "user-message", create_time: 1787821811 } },
          assistant: {
            message: { id: "assistant-message", create_time: 1787821872 },
          },
        },
      }),
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const state = window.chatgptscraper.createScraperState(document);
    window.chatgptscraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      state,
      () => 7,
      vi.fn(),
    );
    await state.timestampsPromise;

    expect(state.messages.map(({ timestamp }) => timestamp)).toEqual([
      "2026-08-27T09:10:11.000Z",
      "2026-08-27T09:11:12.000Z",
    ]);
    expect(
      window.chatgptscraper.messagesToMarkdown(state.messages, state.metadata),
    ).toContain("# User\n\n_2026-08-27T09:10:11.000Z_\n\n");
    document.getElementById("chatgptscraper-copy-json-btn").click();
    await Promise.resolve();
    expect(JSON.parse(writeText.mock.calls[0][0])[1]).toMatchObject({
      id: "assistant-message",
      timestamp: "2026-08-27T09:11:12.000Z",
    });
    expect(document.getElementById("chatgptscraper-copy-controls")).not.toBeNull();
    document.getElementById("chatgptscraper-copy-close-btn").click();
    expect(document.getElementById("chatgptscraper-copy-controls")).toBeNull();
  });

  it("copies native Markdown where matched and keeps outer rich blocks from the rendered DOM", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/chatgpt-current-dom.html");
    window.history.replaceState(null, "", "/c/parity");
    document.querySelectorAll('[data-markdown-text-style="assistant-message"]')[1].innerHTML =
      '<div data-d-component="box" data-d-gap="2"><div data-d-component="card"><h2 data-d-component="title">Ready</h2><p>Now</p></div></div>';
    const message = (id, role, create_time, text) => ({
      id, author: { role }, create_time, content: { content_type: "text", parts: [text] },
    });
    window.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        update_time: 1787821930,
        messages: [
          message("user-a", "user", 1787821811, "First question with **emphasis**.\n\n- Preserve this marker."),
          message("assistant-a", "assistant", 1787821872, "First answer.\n\n```js\nconst answer = true;\n```"),
          message("user-b", "user", 1787821910, "Second question."),
          message("assistant-b", "assistant", 1787821930, "<box gap={2}><card><title>Ready</title><text>Now</text></card></box>"),
          message("other-branch", "assistant", 1787821931, "Must not be copied."),
        ],
      }),
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    window.chatgptscraper.scrape(document, window, { clipboard: { writeText } },
      window.chatgptscraper.createScraperState(document), () => 1, vi.fn());
    document.getElementById("chatgptscraper-copy-markdown-btn").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith(
      `---\ntitle: "Current DOM fixture"\ndate: 2026-08-27T09:12:10.000Z\nsource: "${window.location.href}"\n---\n\n` +
      "# User\n\n_2026-08-27T09:10:11.000Z_\n\nFirst question with **emphasis**.\n\n- Preserve this marker.\n\n" +
      "# ChatGPT\n\n_2026-08-27T09:11:12.000Z_\n\nFirst answer.\n\n```js\nconst answer = true;\n```\n\n" +
      "# User\n\n_2026-08-27T09:11:50.000Z_\n\nSecond question.\n\n" +
      "# ChatGPT\n\n_2026-08-27T09:12:10.000Z_\n\n<box data-markdown>\n\n**Ready**\n\nNow\n\n</box>\n",
    ));
    document.getElementById("chatgptscraper-copy-prompts-btn").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith(
      `<!-- Current DOM fixture: ${window.location.href} (Thu 27 Aug 2026, 5:10 PM SGT) -->\n\n` +
      "First question with **emphasis**.\n\n- Preserve this marker.\n\n--- <!-- Thu 27 Aug 2026, 5:11 PM SGT -->\n\nSecond question.\n",
    ));
    // One session lookup for the bearer token, then one conversation fetch.
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/auth/session", "/backend-api/conversation/parity"]);
    document.getElementById("chatgptscraper-copy-close-btn").click();
  });

  it("extracts the current turn markup and skips reasoning groups", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/chatgpt-basic.html");
    window.history.replaceState({}, "", "/c/current");
    // Shaped like chatgpt.com in Dec 2026: one [data-turn-key] per exchange, reasoning groups without message IDs.
    document.querySelector("main").innerHTML = `
      <div data-turn-key="u1"><div data-content-search-turn-key="u1"><div data-talvt-turn-state="complete"><div data-turn-transcript="live">
        <div data-open="true"><div data-transcript-key="user-message-0">
          <h4 data-conversation-role="user">You said:</h4>
          <div data-chatgpt-search-message-ids="u1" data-accepted-prompt-id="u1">
            <div data-user-message-bubble="true"><div data-markdown-copy="contents">Plan the week.</div></div>
            <div data-markdown-copy="exclude"><button aria-label="Copy message">c</button></div>
          </div></div></div>
        <div data-open="false"><div data-transcript-key="chatgpt-reasoning-group-0">
          <span data-chatgpt-agent-turn-start=""></span>
          <div data-markdown-text-style="assistant-message"><p>Checking the calendar first.</p></div>
        </div></div>
        <div data-local-conversation-final-assistant="true" data-turn-response="answer">
          <div data-chatgpt-assistant-response="" data-chatgpt-search-message-ids="r1 r1" data-final-response="">
            <h4 data-conversation-role="assistant">ChatGPT said:</h4>
            <div data-response-body="r1"><div data-markdown-text-style="assistant-message"><div data-markdown-copy="contents">
              <p>Here is the <strong>plan</strong>.</p></div></div></div>
          </div>
        </div>
        <div data-markdown-copy="exclude"><button aria-label="Copy">c</button></div>
      </div></div></div></div>`;

    const messages = window.chatgptscraper.extractMessages(document);
    expect(messages.map(({ id, role }) => `${role}:${id}`)).toEqual(["user:u1", "assistant:r1"]);
    expect(messages[0].content).toBe("Plan the week.");
    expect(messages[1].content).toBe("Here is the **plan**.");
  });

  it("fills turns ChatGPT hasn't rendered from the API, in conversation order", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/chatgpt-basic.html");
    const [user, assistant] = document.querySelectorAll("[data-message-author-role]");
    window.history.replaceState({}, "", "/c/conversation-id");
    // The page renders only the latest turn (u3, a3).
    user.setAttribute("data-message-id", "u3");
    assistant.setAttribute("data-message-id", "a3");
    const msg = (id, role, extra = {}) => ({ id, author: { role }, create_time: 1787821800 + Number(id.at(-1)) * 60, recipient: "all", content: { content_type: "text", parts: [`${id} text`] }, ...extra });
    const chain = [
      ["root", null, null],
      ["sys", "root", msg("sys", "system", { metadata: { is_visually_hidden_from_conversation: true } })],
      ["u1", "sys", msg("u1", "user", { metadata: { attachments: [{ name: "notes.pdf" }] } })],
      ["t1", "u1", msg("t1", "assistant", { recipient: "web.run", content: { content_type: "code", text: "search" } })],
      ["a1", "t1", msg("a1", "assistant", {
        channel: "final",
        content: { content_type: "text", parts: ["a1 text \uE200cite\uE202turn0\uE201"] },
        metadata: { model_slug: "gpt-6-thinking", content_references: [{ items: [{ title: "Source", url: "https://example.com/a?utm_source=chatgpt.com" }] }] },
      })],
      ["u2", "a1", msg("u2", "user")],
      ["a2", "u2", msg("a2", "assistant", { metadata: { model_slug: "gpt-6-2" } })],
      ["a2-other", "u2", msg("a2-other", "assistant")],
      ["u3", "a2", msg("u3", "user")],
      ["a3", "u3", msg("a3", "assistant")],
    ];
    const mapping = Object.fromEntries(chain.map(([id, parent, message]) => [id, { id, parent, message }]));
    // The server's current node is another branch; the page shows a3, so follow the page.
    const conversation = { current_node: "a2-other", mapping };
    window.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (url === "/api/auth/session" ? { accessToken: "t" } : conversation) }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const state = window.chatgptscraper.createScraperState(document);
    window.chatgptscraper.scrape(document, window, { clipboard: { writeText } }, state, () => 7, vi.fn());
    await state.timestampsPromise;

    expect(document.getElementById("chatgptscraper-copy-markdown-btn").textContent).toBe("Copy 6 messages as Markdown");
    document.getElementById("chatgptscraper-copy-json-btn").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    const json = JSON.parse(writeText.mock.calls[0][0]);
    expect(json.map(({ id, source }) => `${id}:${source ?? "page"}`)).toEqual(["u1:api", "a1:api", "u2:api", "a2:api", "u3:page", "a3:page"]);
    expect(json[0].content).toBe("* Attachment: notes.pdf\n\nu1 text");
    expect(json[1]).toMatchObject({ content: "a1 text [Source](https://example.com/a)", model: "gpt-6-thinking", timestamp: "2026-08-27T09:11:00.000Z" });
    document.getElementById("chatgptscraper-copy-markdown-btn").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText.mock.calls[1][0]).toMatch(/# User\n\n_[^_]+_\n\n\* Attachment: notes.pdf\n\nu1 text\n\n# ChatGPT\n\n_[^_]+_\n\n_Model: gpt-6-thinking_\n\na1 text \[Source\]/);
    document.getElementById("chatgptscraper-copy-close-btn").click();
  });

  it("records each reply's model, stored reasoning effort and thinking time", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/chatgpt-basic.html");
    const [user, assistant] = document.querySelectorAll("[data-message-author-role]");
    window.history.replaceState({}, "", "/c/conversation-id");
    user.setAttribute("data-message-id", "user-message");
    assistant.setAttribute("data-message-id", "assistant-message");
    const node = (id, parent, message) => ({ id, parent, message: { id, ...message } });
    const conversation = {
      mapping: {
        "user-message": node("user-message", null, { author: { role: "user" }, create_time: 1787821811 }),
        recap: node("recap", "user-message", {
          author: { role: "assistant" },
          content: { content_type: "reasoning_recap", content: "Worked for 1m 5s" },
          metadata: { finished_duration_sec: 65, thinking_effort: "standard", model_slug: "gpt-6-thinking" },
        }),
        "assistant-message": node("assistant-message", "recap", {
          author: { role: "assistant" },
          create_time: 1787821872,
          metadata: { model_slug: "gpt-6-thinking", default_model_slug: "gpt-6-2" },
        }),
      },
    };
    window.fetch = vi.fn(async (url) => ({
      ok: true,
      json: async () => (url === "/api/auth/session" ? { accessToken: "token-123" } : conversation),
    }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const state = window.chatgptscraper.createScraperState(document);
    window.chatgptscraper.scrape(document, window, { clipboard: { writeText } }, state, () => 7, vi.fn());
    await state.timestampsPromise;

    expect(window.fetch).toHaveBeenCalledWith("/backend-api/conversation/conversation-id", {
      credentials: "same-origin",
      headers: { Authorization: "Bearer token-123" },
    });
    document.getElementById("chatgptscraper-copy-json-btn").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    const [userJson, assistantJson] = JSON.parse(writeText.mock.calls[0][0]);
    expect(userJson.model).toBeUndefined();
    expect(assistantJson).toMatchObject({ model: "gpt-6-thinking", thinkingEffort: "standard", thinkingSeconds: 65 });
    expect(window.chatgptscraper.messagesToMarkdown(state.messages, state.metadata)).toContain(
      "# ChatGPT\n\n_2026-08-27T09:11:12.000Z_\n\n_Model: gpt-6-thinking · Reasoning: standard · Thought for 1m 5s_\n\n",
    );
    document.getElementById("chatgptscraper-copy-close-btn").click();
  });

  it("keeps DOM extraction usable when timestamp APIs fail", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-basic.html",
    );
    window.history.replaceState({}, "", "/c/conversation-id");
    window.fetch = vi.fn().mockResolvedValue({ ok: false });

    const timestamps =
      await window.chatgptscraper.fetchMessageTimestamps(document);

    expect(timestamps.size).toBe(0);
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/auth/session",
      "/backend-api/conversation/conversation-id",
      "/backend-api/conversations/conversation-id?include_has_versions=true&num_turns=100",
    ]);
    expect(window.chatgptscraper.extractConversation(document)).toContain(
      "# User\n\n* Attachment: browsing-history.tsv(1).xz (File)",
    );
  });
});

describe("ChatGPT sidebar scraper", () => {
  it("extracts chat titles and absolute URLs only from chat history", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-sidebar.html",
    );

    expect(window.chatgptSidebarScraper.extractChats(document)).toEqual([
      { title: "First chat", url: "https://test/c/chat-1" },
      {
        title: "Research [notes]",
        url: "https://test/g/project/c/chat-2?messageId=latest",
      },
    ]);
  });

  it("retains chats revealed after scrolling when earlier rows are virtualized", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-sidebar.html",
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clearIntervalFn = vi.fn();
    let capture;
    const state = window.chatgptSidebarScraper.createScraperState();
    window.chatgptSidebarScraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      state,
      (callback) => {
        capture = callback;
        return 23;
      },
      clearIntervalFn,
    );

    expect(
      document.getElementById("chatgpt-sidebar-scraper-copy-json-btn")
        .textContent,
    ).toBe("Copy 2 chats as JSON");
    document.querySelector("nav").insertAdjacentHTML(
      "beforeend",
      '<a href="/c/chat-3" data-sidebar-item="true"><span data-marquee-text="true">Newly revealed chat</span></a>',
    );
    document.querySelector('a[href="/c/chat-1"]').remove();
    capture();

    expect(state.chats).toEqual([
      { title: "First chat", url: "https://test/c/chat-1" },
      {
        title: "Research [notes]",
        url: "https://test/g/project/c/chat-2?messageId=latest",
      },
      { title: "Newly revealed chat", url: "https://test/c/chat-3" },
    ]);
    document.getElementById("chatgpt-sidebar-scraper-copy-json-btn").click();
    await Promise.resolve();
    await Promise.resolve();

    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(state.chats);
    await vi.waitFor(() => expect(document.getElementById("chatgpt-sidebar-scraper-copy-json-btn").textContent).toBe("Copied"));
    expect(clearIntervalFn).not.toHaveBeenCalledWith(23);
    expect(
      document.getElementById("chatgpt-sidebar-scraper-copy-controls"),
    ).not.toBeNull();
    document.getElementById("chatgpt-sidebar-scraper-copy-close-btn").click();
    expect(clearIntervalFn).toHaveBeenCalledWith(23);
    expect(document.getElementById("chatgpt-sidebar-scraper-copy-controls")).toBeNull();
  });

  it("copies a Markdown list with escaped titles", async () => {
    const { window, document } = await loadFrom(
      import.meta.dirname,
      "__fixtures__/chatgpt-sidebar.html",
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    window.chatgptSidebarScraper.scrape(
      document,
      window,
      { clipboard: { writeText } },
      window.chatgptSidebarScraper.createScraperState(),
      () => 9,
      vi.fn(),
    );
    document
      .getElementById("chatgpt-sidebar-scraper-copy-markdown-btn")
      .click();
    await Promise.resolve();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledWith(
      "- [First chat](https://test/c/chat-1)\n" +
        "- [Research \\[notes\\]](https://test/g/project/c/chat-2?messageId=latest)",
    );
  });
});

describe("geminiscraper user formatting", () => {
  it("treats user paragraphs as single line breaks", async () => {
    const { window, document } = await loadFrom(import.meta.dirname, "__fixtures__/user-paragraphs.html");
    const markdown = window.geminiscraper.extractConversation(document);
    expect(markdown).toContain("## User\n\nFirst line\nSecond line\n\n");
  });
});
