// The toolbar pop-up: lists the videos on the current page, lets the person tick
// them (by hand or with quick pick), and hands the download to the background downloader,
// which keeps going after the pop-up closes. Opening the pop-up again shows the progress.

const $ = (id) => document.getElementById(id);

let tab = null;
let link = "";
let host = "";
let pageTitle = "";
let items = [];          // { url, name, size, modified, selected, status, done, error }
let job = null;          // what the downloader is doing (may be another page)
let scanning = true;
let unusable = "";       // why this tab has nothing to list
let activePick = null;
let folderName = "";

// ---------- small helpers ----------
// (humanSize, humanDuration, el, episodeNumber and sizeIn live in find.js, shared with the tab.)

function showMessage(text, warn = true) {
  $("message").textContent = text || "";
  $("message").hidden = !text;
  $("message").classList.toggle("warn", !!warn);
}

const ask = (msg) => chrome.runtime.sendMessage({ ...msg, target: "background" }).catch((e) => ({ error: String(e) }));
const sameLink = (a, b) => !!a && !!b && a.replace(/\/$/, "") === b.replace(/\/$/, "");

// The downloader's job is about this page.
const jobHere = () => job && sameLink(job.link, link);
const busyHere = () => jobHere() && job.running;
const busyElsewhere = () => job && job.running && !jobHere();

// Only videos that aren't saved or downloading can be ticked, and not while this page downloads.
const canToggle = (it) => !busyHere() && ["waiting", "paused", "failed"].includes(it.status);
const chosen = () => items.filter((i) => i.selected);

function setSelected(list, value) {
  list.forEach((i) => { if (canToggle(i)) i.selected = value; });
  activePick = null;
  render();
}

// ---------- reading the page ----------

async function readPage() {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({ html: document.documentElement.outerHTML, url: location.href, title: document.title }),
    });
    if (res && res.result) return res.result;
  } catch (_) { /* fall back to fetching the page */ }
  const resp = await fetch(link, { credentials: "include" });
  return { html: await resp.text(), url: resp.url || link, title: "" };
}

async function fillSizes() {
  for (const it of items) {
    try {
      const r = await fetch(it.url, { method: "HEAD", credentials: "include" });
      if (r.ok) {
        const len = Number(r.headers.get("content-length"));
        if (len) it.size = len;
        render();
      }
    } catch (_) { /* size stays unknown */ }
  }
}

async function scan() {
  scanning = true;
  render();
  try {
    const page = await readPage();
    pageTitle = page.title || "";
    items = extractVideos(page.html, page.url).videos.map((v) => ({ ...v, selected: false, status: "waiting", done: 0 }));
  } catch (_) {
    items = [];
    showMessage("Couldn't read this page.");
  }
  scanning = false;
  render();
  fillSizes();
}

// Use the downloader's copy of this page's videos (with their progress).
function adoptJob() {
  items = job.items.map((i) => ({ ...i }));
  scanning = false;
}

// ---------- quick picks ----------

async function pickNotDownloaded() {
  const dir = await loadLastFolder();
  if (!dir) {
    setSelected(items, true);
    activePick = "new";
    showMessage("No folder used yet, so every video counts as not downloaded.", false);
    render();
    return;
  }
  try {
    const opts = { mode: "read" };
    const ok = (await dir.queryPermission(opts)) === "granted" || (await dir.requestPermission(opts)) === "granted";
    if (!ok) { showMessage(`Chrome didn't allow a look into “${dir.name}”.`); return; }
  } catch (_) {
    showMessage("The folder used last time can't be found any more."); return;
  }
  let missing = 0;
  for (const it of items) {
    if (!canToggle(it)) continue;
    const have = await sizeIn(dir, it.name);
    const there = have >= 0 && (it.size ? have === it.size : have > 0);
    it.selected = !there;
    if (!there) missing++;
  }
  activePick = "new";
  showMessage(missing ? `Ticked the ${missing} videos that aren't in “${dir.name}” yet.` : `Every video is already in “${dir.name}”.`, false);
  render();
}

function toggleRange() {
  const box = $("rangeBox");
  if (!box.hidden) { box.hidden = true; return; }
  const nums = items.map(episodeNumber);
  $("rangeFrom").value = Math.min(...nums);
  $("rangeTo").value = Math.max(...nums);
  box.hidden = false;
  $("rangeFrom").focus();
}

function applyRange() {
  let from = parseInt($("rangeFrom").value, 10), to = parseInt($("rangeTo").value, 10);
  if (isNaN(from) || isNaN(to)) return;
  if (from > to) [from, to] = [to, from];
  items.forEach((it, i) => {
    if (!canToggle(it)) return;
    const n = episodeNumber(it, i);
    it.selected = n >= from && n <= to;
  });
  activePick = "range";
  $("pickRange").textContent = from === to ? `Episode ${from}` : `Episodes ${from}–${to}`;
  $("rangeBox").hidden = true;
  render();
}

// ---------- downloading ----------

function jobPayload() {
  return {
    link,
    title: $("title").textContent,
    items: items.map(({ url, name, size, modified, selected, status, done }) => ({ url, name, size, modified, selected, status, done })),
  };
}

// Chrome's folder chooser would close the pop-up, so new folders are picked in a small window.
async function openFolderWindow(pending) {
  if (pending) await chrome.storage.session.set({ pending });
  else await chrome.storage.session.remove("pending");
  await chrome.windows.create({ url: chrome.runtime.getURL("folder.html"), type: "popup", width: 520, height: 300, focused: true });
  window.close();
}

async function mayWrite(dir) {
  try {
    const opts = { mode: "readwrite" };
    if ((await dir.queryPermission(opts)) === "granted") return true;
    return (await dir.requestPermission(opts)) === "granted";
  } catch (_) {
    return false;
  }
}

async function download() {
  if (!chosen().length || busyHere() || busyElsewhere()) return;
  showMessage("");
  const payload = jobPayload();
  const dir = await loadLastFolder();
  if (!dir || !(await mayWrite(dir))) { await openFolderWindow(payload); return; }
  const res = await ask({ type: "start", job: payload });
  if (res && res.ok) return; // progress arrives from the downloader
  if (res && (res.error === "no-folder" || res.error === "no-permission")) { await openFolderWindow(payload); return; }
  showMessage(res && res.error === "busy" ? "Another download is still going." : "Couldn't start the download.");
}

// ---------- drawing ----------

function render() {
  const has = items.length > 0;
  const here = jobHere();

  // Card.
  $("title").textContent = unusable ? (tab && tab.title) || "This page" : titleFor(link, pageTitle) || (tab && tab.title) || "This page";
  const total = items.every((i) => i.size) ? items.reduce((a, i) => a + i.size, 0) : null;
  if (unusable) $("sub").textContent = unusable;
  else if (scanning) $("sub").textContent = `Looking for videos… · ${host}`;
  else $("sub").textContent = `${items.length} video${items.length === 1 ? "" : "s"}${total ? ` · ${humanSize(total)}` : ""} · ${host}`;

  // List.
  $("cols").hidden = !has;
  $("empty").hidden = has;
  $("empty").textContent = unusable ? "" : scanning ? "Looking for videos on this page…" : "No video files were found on this page.";
  if (unusable) $("empty").hidden = true;
  const picked = chosen();
  const sel = picked.length;
  const all = $("selectAll");
  all.checked = has && sel === items.length;
  all.indeterminate = sel > 0 && sel < items.length;
  all.disabled = busyHere();

  const rows = $("rows");
  rows.textContent = "";
  for (const it of items) {
    const row = el("div", "row" + (it.selected ? " on" : here ? " off" : ""));
    row.title = it.error || it.url;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "pick";
    box.checked = !!it.selected;
    box.disabled = !canToggle(it);
    box.addEventListener("click", (e) => { e.stopPropagation(); setSelected([it], box.checked); });
    row.addEventListener("click", () => { if (canToggle(it)) setSelected([it], !it.selected); });
    const right = el("span", "s");
    if (it.status === "downloading") {
      const frac = it.size ? Math.min(1, it.done / it.size) : 0;
      const bar = el("span", "mini"), fill = el("i");
      fill.style.width = `${frac * 100}%`;
      bar.append(fill);
      right.append(bar, document.createTextNode(it.size ? `${Math.round(frac * 100)}%` : humanSize(it.done)));
    } else if (it.status === "done") right.append(el("span", "ok", "Saved"));
    else if (it.status === "already") right.append(el("span", "ok", "Already there"));
    else if (it.status === "failed") right.append(el("span", "bad", "Failed"));
    else if (it.status === "paused") right.append(el("span", "paused", "Paused"));
    else right.textContent = humanSize(it.size);
    row.append(box, el("span", "name", it.name), right);
    rows.append(row);
  }

  // Panel: selection.
  const selTotal = picked.every((i) => i.size) ? picked.reduce((a, i) => a + i.size, 0) : null;
  $("selCount").textContent = sel;
  $("selOf").textContent = `of ${items.length}` + (sel && selTotal ? ` · ${humanSize(selTotal)}` : "");

  // Quick picks.
  const locked = !has || busyHere();
  ["pickAll", "pickNone", "pickNew", "pickRange"].forEach((id) => { $(id).disabled = locked; });
  $("pickAll").classList.toggle("on", has && sel === items.length);
  $("pickNone").classList.toggle("on", has && sel === 0);
  $("pickNew").classList.toggle("on", activePick === "new");
  $("pickRange").classList.toggle("on", activePick === "range");
  if (activePick !== "range") $("pickRange").textContent = "Episodes…";
  if (locked) $("rangeBox").hidden = true;

  // Panel: folder.
  const shownFolder = here && job.folderName ? job.folderName : folderName;
  $("folderName").textContent = shownFolder || "Chosen when you press Download";
  $("folderLine").classList.toggle("set", !!shownFolder);
  $("changeFolder").disabled = !!(job && job.running);

  // Panel: status and buttons.
  const src = here ? job.items.filter((i) => i.selected) : picked;
  const finished = src.filter((i) => i.status === "done" || i.status === "already").length;
  const failed = src.filter((i) => i.status === "failed").length;
  const paused = src.some((i) => i.status === "paused");
  const srcTotal = src.every((i) => i.size) ? src.reduce((a, i) => a + i.size, 0) : null;
  const doneBytes = src.reduce((a, i) => a + (["done", "already"].includes(i.status) ? i.size || 0 : i.done || 0), 0);
  let text = "";
  if (busyElsewhere()) {
    const others = job.items.filter((i) => i.selected);
    const savedThere = others.filter((i) => i.status === "done" || i.status === "already").length;
    text = `<b>Busy with “${escapeHtml(job.title)}”</b> · ${savedThere} of ${others.length} saved. Download here once it's done.`;
  } else if (busyHere()) {
    const cur = src.findIndex((i) => i.status === "downloading");
    const pos = cur >= 0 ? cur + 1 : Math.min(finished + 1, src.length); // between two videos
    text = `<b>Downloading ${pos} of ${src.length}</b> · ${finished} saved`;
    if (srcTotal && job.speed > 1) text += `<br>${humanSize(job.speed)}/s · about ${humanDuration((srcTotal - doneBytes) / job.speed)} left`;
    text += "<br>You can close this pop-up; it keeps going.";
  } else if (here && paused) text = `<b>Paused</b> · ${finished} of ${src.length} saved`;
  else if (here && failed) text = `<b>Done, ${failed} failed</b> · ${finished} of ${src.length} saved`;
  else if (here && src.length && finished === src.length && !items.some((i) => i.selected && i.status === "waiting")) text = `<b>All done</b> · ${finished} saved in “${escapeHtml(job.folderName)}”`;
  else if (unusable || scanning || !has) text = "";
  else if (sel === 0) text = "Tick the videos you want, then press Download.";
  else text = "Press Download; you can close the pop-up and it keeps going.";
  $("statusText").innerHTML = text;

  const showBar = here && (job.running || paused || finished > 0);
  $("overall").hidden = !showBar;
  $("overall").classList.toggle("done", src.length > 0 && finished === src.length);
  $("overall").firstElementChild.style.width = `${(srcTotal ? doneBytes / srcTotal : finished / Math.max(1, src.length)) * 100}%`;

  const dl = $("download");
  dl.hidden = busyHere();
  dl.textContent = !has || sel === items.length ? "Download all" : `Download ${sel}`;
  if (!has) dl.textContent = "Download";
  dl.disabled = !has || sel === 0 || busyElsewhere() || !!unusable;
  $("pause").hidden = !(job && job.running);
  $("resume").hidden = !(here && !job.running && paused);
  $("retry").hidden = !(here && !job.running && failed);
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// ---------- wiring ----------

$("look").addEventListener("click", () => {
  setLook(!document.documentElement.classList.contains("light"));
  $("look").title = isLight() ? "Switch to the dark look" : "Switch to the light look";
});
$("look").title = isLight() ? "Switch to the dark look" : "Switch to the light look";

$("selectAll").addEventListener("change", (e) => setSelected(items, e.target.checked));
$("pickAll").addEventListener("click", () => setSelected(items, true));
$("pickNone").addEventListener("click", () => setSelected(items, false));
$("pickNew").addEventListener("click", pickNotDownloaded);
$("pickRange").addEventListener("click", toggleRange);
$("rangeGo").addEventListener("click", applyRange);
["rangeFrom", "rangeTo"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") applyRange(); }));
$("changeFolder").addEventListener("click", () => openFolderWindow(null));
$("download").addEventListener("click", download);

// "Open": the Video Grabber page in a new tab, next to this page (as before).
$("openTab").addEventListener("click", async () => {
  const url = /^https?:/i.test(link) ? link : "";
  const page = chrome.runtime.getURL(url ? `grabber.html?link=${encodeURIComponent(url)}&tab=${tab.id}&auto=1` : "grabber.html");
  const opts = { url: page };
  if (tab) { opts.windowId = tab.windowId; opts.index = tab.index + 1; } // same (normal or incognito) window
  await chrome.tabs.create(opts);
  window.close();
});
$("pause").addEventListener("click", () => ask({ type: "pause" }));
$("resume").addEventListener("click", () => ask({ type: "resume" }));
$("retry").addEventListener("click", () => ask({ type: "retry" }));

// Progress from the downloader.
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== "popup" || msg.type !== "job") return;
  job = msg.job;
  if (jobHere()) adoptJob();
  render();
});

(async () => {
  tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  link = (tab && tab.url) || "";
  try { host = new URL(link).host; } catch (_) { host = ""; }

  const last = await loadLastFolder();
  folderName = last ? last.name : "";

  const res = await ask({ type: "getJob" });
  job = (res && res.job) || null;

  if (link.startsWith(chrome.runtime.getURL(""))) {
    unusable = "This is a Video Grabber page. Open the pop-up on the page that lists the videos.";
  } else if (!/^https?:/i.test(link)) {
    unusable = "Not a web page, so there are no videos to list here.";
  }
  if (unusable) { scanning = false; render(); return; }

  if (jobHere()) { adoptJob(); render(); return; }
  scan();
})();
