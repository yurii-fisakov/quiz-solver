(() => {
  if (window.__quizHelper) return;

  const SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "SVG",
    "PATH",
    "IFRAME",
    "OBJECT",
    "CANVAS",
    "VIDEO",
    "AUDIO",
    "META",
    "LINK",
    "HEAD",
  ]);
  const MAX_ELEMENTS = 450;
  const MAX_TEXT = 300;
  const remembered = new Map();
  let pending = [];
  let observer = null;
  let painting = false;

  function parentOf(el) {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    if (root instanceof ShadowRoot) return root.host;
    return null;
  }

  function isVisible(el) {
    try {
      if (el.closest("[hidden], [aria-hidden='true']")) return false;
      if (typeof el.checkVisibility === "function") {
        return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      }
      const style = getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden";
    } catch {
      return true;
    }
  }

  function directText(el) {
    let out = "";
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += child.textContent;
    }
    return out.replace(/\s+/g, " ").trim();
  }

  function elementText(el) {
    const tag = el.tagName;
    if (tag === "INPUT") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if ((type === "radio" || type === "checkbox") && el.labels && el.labels.length > 0) {
        return "";
      }
      if (type === "hidden" || type === "password" || type === "file") return "";
      const label = el.getAttribute("aria-label") || el.getAttribute("placeholder") || "";
      return label.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
    }

    const own = directText(el);
    if (own) return own.slice(0, MAX_TEXT);

    const aria = el.getAttribute("aria-label");
    if (aria) return aria.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);

    if (el.matches("button, a, label, summary, option, [role='button'], [role='radio'], [role='checkbox'], [role='option']")) {
      return (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
    }
    return "";
  }

  function ensureStyle() {
    if (document.getElementById("quiz-helper-style")) return;
    const style = document.createElement("style");
    style.id = "quiz-helper-style";
    style.textContent = `
      .qh-correct {
        outline: 3px solid #1f8a4c !important;
        outline-offset: 2px;
        box-shadow: 0 0 0 4px rgba(31, 138, 76, 0.35) !important;
        background-color: rgba(31, 138, 76, 0.14) !important;
      }
      .qh-badge,
      .qh-note {
        font-family: system-ui, sans-serif;
      }
      .qh-badge {
        display: inline-block;
        margin-left: 8px;
        padding: 1px 6px;
        border-radius: 999px;
        background: #1f8a4c;
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.4;
        vertical-align: middle;
      }
      .qh-note {
        display: block;
        margin: 8px 0;
        padding: 8px 10px;
        border-left: 3px solid #1f8a4c;
        background: #f3fbf6;
        color: #143022;
        font-size: 14px;
        line-height: 1.4;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function clearMarks() {
    pending = [];
    const root = document.documentElement;
    if (!root) return;
    root.querySelectorAll(".qh-correct").forEach((el) => el.classList.remove("qh-correct"));
    root.querySelectorAll(".qh-badge, .qh-note").forEach((el) => el.remove());
    root.querySelectorAll("[data-qh-id]").forEach((el) => el.removeAttribute("data-qh-id"));
  }

  function normalize(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function findByText(text) {
    const needle = normalize(text);
    if (needle.length < 2 || !document.body) return null;
    let best = null;
    let bestLen = Infinity;
    for (const el of document.body.querySelectorAll("button, a, label, li, p, span, div, i")) {
      if (el.classList.contains("qh-badge") || el.classList.contains("qh-note")) continue;
      const value = normalize(el.textContent);
      if (!value.includes(needle) || value.length >= bestLen) continue;
      best = el;
      bestLen = value.length;
    }
    return best;
  }

  function walkElements(root, visit) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node) {
      if (visit(node) === false) return;
      if (node.shadowRoot) walkElements(node.shadowRoot, visit);
      node = walker.nextNode();
    }
  }

  function collectElements() {
    const found = [];
    const deadline = performance.now() + 8000;
    let truncated = false;
    const start = document.body || document.documentElement;
    walkElements(start, (el) => {
      if (performance.now() > deadline || found.length >= MAX_ELEMENTS) {
        truncated = true;
        return false;
      }
      if (SKIP_TAGS.has(el.tagName)) return;
      if (el.closest(".qh-note, .qh-badge, script, style, noscript")) return;
      if (!isVisible(el)) return;
      const text = elementText(el);
      if (!text) return;
      found.push({ el, text });
    });
    return { found, truncated };
  }

  function extract() {
    ensureStyle();
    clearMarks();
    const { found, truncated } = collectElements();
    const byEl = new Map();
    const elements = found.map((item, index) => {
      const id = `qh-${index + 1}`;
      item.el.dataset.qhId = id;
      const record = {
        id,
        tag: item.el.tagName.toLowerCase(),
        parentId: "-",
        text: item.text,
      };
      byEl.set(item.el, record);
      return record;
    });

    for (const item of found) {
      const record = byEl.get(item.el);
      let parent = parentOf(item.el);
      while (parent) {
        const hit = byEl.get(parent);
        if (hit) {
          record.parentId = hit.id;
          break;
        }
        parent = parentOf(parent);
      }
    }

    remembered.clear();
    for (const record of elements) remembered.set(record.id, record.text);

    return {
      url: location.href,
      title: document.title || "",
      elements,
      truncated,
    };
  }

  function findLocal(localId, fallbackText) {
    if (/^qh-\d+$/.test(localId)) {
      const byId = document.querySelector(`[data-qh-id="${localId}"]`);
      if (byId) return byId;
      const rememberedText = remembered.get(localId);
      if (rememberedText) {
        const byMemory = findByText(rememberedText);
        if (byMemory) return byMemory;
      }
    }
    return fallbackText ? findByText(fallbackText) : null;
  }

  function localId(prefixedId) {
    const match = /^f\d+-(qh-\d+)$/.exec(prefixedId || "");
    return match ? match[1] : "";
  }

  function paint(scroll) {
    if (painting) return 0;
    painting = true;
    let applied = 0;
    let first = null;
    try {
      document.querySelectorAll(".qh-correct").forEach((el) => el.classList.remove("qh-correct"));
      document.querySelectorAll(".qh-badge, .qh-note").forEach((el) => el.remove());

      for (const item of pending) {
        const answer = normalize(item.correctAnswer);
        if (!answer) continue;
        const option = item.mode === "mark" ? findLocal(localId(item.optionId), answer) : null;
        if (option) {
          const host = option.closest("button, a, label, li") || option;
          host.classList.add("qh-correct");
          const badge = document.createElement("span");
          badge.className = "qh-badge";
          badge.textContent = "Correct";
          host.appendChild(badge);
          first = first || host;
        } else {
          const note = document.createElement("span");
          note.className = "qh-note";
          note.textContent = `Correct answer: ${item.correctAnswer}`;
          const question = findLocal(localId(item.questionId), "");
          if (question) question.after(note);
          else document.body.prepend(note);
          first = first || note;
        }
        applied += 1;
      }
      if (scroll && first) first.scrollIntoView({ block: "center", behavior: "smooth" });
    } finally {
      painting = false;
    }
    return applied;
  }

  function ensureObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(() => {
      if (painting || pending.length === 0) return;
      if (document.querySelector(".qh-correct, .qh-note")) return;
      paint(false);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function apply(annotations) {
    ensureStyle();
    pending = Array.isArray(annotations) ? annotations : [];
    ensureObserver();
    return paint(true);
  }

  window.__quizHelper = {
    extract,
    apply,
    clear() {
      clearMarks();
    },
  };
})();
