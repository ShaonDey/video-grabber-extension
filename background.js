// Background: starts the downloader (an invisible page that keeps running after the pop-up
// closes) when needed, and passes the pop-up's requests on to it.

const DOWNLOADER = "downloader.html";

async function downloaderRunning() {
  const found = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(DOWNLOADER)],
  });
  return found.length > 0;
}

async function startDownloader() {
  if (await downloaderRunning()) return;
  try {
    await chrome.offscreen.createDocument({
      url: DOWNLOADER,
      reasons: ["BLOBS"],
      justification: "Keeps saving the chosen videos into the chosen folder after the pop-up closes.",
    });
  } catch (e) {
    if (!String(e).includes("single offscreen")) throw e; // already being created
  }
}

// Ask the downloader, retrying briefly while it is still starting up.
async function askDownloader(msg) {
  for (let i = 0; i < 20; i++) {
    try {
      return await chrome.runtime.sendMessage({ ...msg, target: "downloader" });
    } catch (_) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return { error: "The downloader didn't start." };
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.target !== "background") return;
  (async () => {
    // Just asking what's going on shouldn't start anything.
    if (msg.type === "getJob" && !(await downloaderRunning())) return { job: null };
    await startDownloader();
    return askDownloader(msg);
  })().then(reply, (e) => reply({ error: String(e) }));
  return true; // reply comes later
});
