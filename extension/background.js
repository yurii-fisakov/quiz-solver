const HOST_URL = "http://127.0.0.1:17321/solve";
const PAGE_TIMEOUT_MS = 20_000;
const AGENT_TIMEOUT_MS = 200_000;

function setStatus(status) {
  return chrome.storage.session.set({ status });
}

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function inject(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["content.js"],
    });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
  }
}

async function pageSnapshot(tabId) {
  await inject(tabId);

  let extracted;
  try {
    extracted = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => (window.__quizHelper ? window.__quizHelper.extract() : null),
    });
  } catch {
    extracted = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (window.__quizHelper ? window.__quizHelper.extract() : null),
    });
  }

  const frames = [];
  let truncated = false;
  let total = 0;

  for (const frame of extracted) {
    const snapshot = frame.result;
    if (!snapshot || !Array.isArray(snapshot.elements) || snapshot.elements.length === 0) {
      continue;
    }
    if (snapshot.truncated) truncated = true;
    const prefix = `f${frame.frameId}-`;
    const elements = [];
    for (const el of snapshot.elements) {
      if (total >= 450) {
        truncated = true;
        break;
      }
      elements.push({
        id: prefix + el.id,
        parentId: el.parentId === "-" ? "-" : prefix + el.parentId,
        tag: el.tag,
        text: el.text,
      });
      total += 1;
    }
    if (elements.length > 0) {
      frames.push({ frameId: frame.frameId, url: snapshot.url, elements });
    }
  }

  const tab = await chrome.tabs.get(tabId);
  return {
    url: tab.url || frames[0]?.url || "",
    title: tab.title || "",
    frames,
    truncated,
  };
}

async function applyAnnotations(tabId, annotations) {
  const byFrame = new Map();
  for (const item of annotations) {
    const match = /^f(\d+)-qh-\d+$/.exec(item.questionId || "");
    if (!match) continue;
    const frameId = Number(match[1]);
    const list = byFrame.get(frameId) || [];
    list.push(item);
    byFrame.set(frameId, list);
  }

  let applied = 0;
  for (const [frameId, items] of byFrame) {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (payload) => (window.__quizHelper ? window.__quizHelper.apply(payload) : 0),
      args: [items],
    });
    applied += Number(result?.result || 0);
  }
  return applied;
}

async function runSolve(tabId, report) {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url || "";
  if (!url || /^(chrome|chrome-extension|edge|about|devtools|view-source):/.test(url)) {
    throw new Error("This page cannot be read by the extension.");
  }

  await report({ state: "running", message: "Reading the page." });
  const page = await withTimeout(pageSnapshot(tabId), PAGE_TIMEOUT_MS, "Reading the page took too long.");
  if (page.frames.length === 0) {
    throw new Error("No readable text on this page.");
  }

  await report({ state: "running", message: "Asking the local agent. This can take a minute." });
  let response;
  try {
    response = await fetch(HOST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(page),
      signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("The agent took too long. See host/logs/latest.log.");
    }
    throw new Error("Local agent host is not running. Start it with node host/server.mjs");
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Host returned ${response.status}.`);
  }

  const annotations = Array.isArray(body.annotations) ? body.annotations : [];
  if (annotations.length === 0) {
    await report({ state: "done", message: "The agent found no quiz questions." });
    return;
  }

  await report({ state: "running", message: "Marking answers on the page." });
  const applied = await applyAnnotations(tabId, annotations);
  await report({
    state: "done",
    message: applied > 0 ? `Marked ${applied} answer${applied === 1 ? "" : "s"}.` : "The answers could not be placed on the page.",
  });
}

async function runClear(tabId) {
  await inject(tabId);
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => {
      if (window.__quizHelper) window.__quizHelper.clear();
    },
  });
  await setStatus({ state: "idle", message: "Marks cleared." });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "solve") return;

  const report = async (status) => {
    await setStatus(status);
    try {
      port.postMessage(status);
    } catch {
      // The popup can close while the agent is still running.
    }
  };

  port.onMessage.addListener((message) => {
    const tabId = Number(message?.tabId);
    if (!Number.isInteger(tabId)) {
      report({ state: "error", message: "No active tab." });
      return;
    }
    runSolve(tabId, report).catch((error) => {
      report({
        state: "error",
        message: error instanceof Error ? error.message : "Solve failed.",
      });
    });
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "clear") return false;
  const tabId = Number(message.tabId);
  runClear(tabId).catch(async (error) => {
    await setStatus({
      state: "error",
      message: error instanceof Error ? error.message : "Clear failed.",
    });
  });
  sendResponse({ accepted: true });
  return false;
});
