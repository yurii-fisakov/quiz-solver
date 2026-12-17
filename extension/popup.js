const hostEl = document.getElementById("host");
const promptEl = document.getElementById("prompt");
const statusEl = document.getElementById("status");
const solveButton = document.getElementById("solve");
const clearButton = document.getElementById("clear");

const PROMPT_FALLBACK = "prompts/agent-prompt.txt";

function renderStatus(status) {
  const state = status?.state || "idle";
  const message = status?.message || "";
  statusEl.textContent = message;
  statusEl.className = state === "error" ? "status error" : "status";
  solveButton.disabled = state === "running";
  solveButton.textContent = state === "running" ? "Solving" : "Solve quiz";
}

function renderHealth(health) {
  if (!health) {
    hostEl.textContent = "Local agent host is not running.";
    promptEl.textContent = `Prompt file: ${PROMPT_FALLBACK}`;
    return;
  }
  hostEl.textContent = "Local agent host is running.";
  const ready = health.promptReady ? "Prompt file" : "Prompt file is empty";
  promptEl.textContent = `${ready}: ${health.promptPath || PROMPT_FALLBACK}`;
}

async function refreshHealth() {
  try {
    const response = await fetch("http://127.0.0.1:17321/health");
    if (!response.ok) throw new Error("health failed");
    renderHealth(await response.json());
  } catch {
    renderHealth(null);
  }
}

chrome.storage.session.get("status").then(({ status }) => renderStatus(status));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.status) renderStatus(changes.status.newValue);
});

solveButton.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    renderStatus({ state: "error", message: "No active tab." });
    return;
  }

  renderStatus({ state: "running", message: "Starting." });
  const port = chrome.runtime.connect({ name: "solve" });
  let settled = false;
  port.onMessage.addListener((status) => {
    if (status?.state === "done" || status?.state === "error") settled = true;
    renderStatus(status);
  });
  port.onDisconnect.addListener(() => {
    if (!settled) {
      renderStatus({
        state: "error",
        message: "The extension stopped before the agent replied. Try again.",
      });
    }
  });
  port.postMessage({ tabId: tab.id });
});

clearButton.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  chrome.runtime.sendMessage({ type: "clear", tabId: tab.id });
});

refreshHealth();
