// Video Grabber page: finds every video file on a link and downloads them one by one
// into a folder the person picks (File System Access API).


const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const state = {
  link: "",
  title: "",
  items: [], // {url, name, size, modified, status, done, error, selected}
  folder: null, // FileSystemDirectoryHandle
  running: false,
  paused: false,
  controller: null,
  speed: 0,
};

// ---------- finding videos ----------
// (Recognising video links lives in find.js, shared with the pop-up.)

async function pageFromTab(tabId, link) {
  // Read the page as the browser shows it, so lists drawn by scripts are included.
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({ html: document.documentElement.outerHTML, url: location.href }),
  });
  const r = res && res.result;
  if (!r || r.url.replace(/\/$/, "") !== link.replace(/\/$/, "")) return null;
  return r;
}

async function findVideos(link) {
  link = link.trim();
  if (!link) throw new Error("Paste a link first.");
  if (!/^[a-z]+:\/\//i.test(link)) link = "https://" + link;
  state.link = link;

  let html = null, finalUrl = link;
  const tabId = parseInt(params.get("tab"), 10);
  if (!isNaN(tabId)) {
    try {
      const r = await pageFromTab(tabId, link);
      if (r) { html = r.html; finalUrl = r.url; }
    } catch (_) { /* tab closed or not readable: fetch instead */ }
  }
  if (html === null) {
    let resp;
    try { resp = await fetch(link, { credentials: "include" }); }
    catch (e) { throw new Error("Couldn't reach the site."); }
    if (!resp.ok) throw new Error(`The site answered with error ${resp.status}.`);
    finalUrl = resp.url || link;
    const ctype = (resp.headers.get("content-type") || "").toLowerCase();
    if (ctype.startsWith("video/") || (isWantedUrl(new URL(finalUrl)) && !ctype.includes("html"))) {
      resp.body && resp.body.cancel();
      const u = new URL(finalUrl);
      return {
        title: titleFor(finalUrl),
        videos: [{ url: finalUrl, name: fileNameFor(u), size: Number(resp.headers.get("content-length")) || null, modified: httpDate(resp.headers.get("last-modified")) }],
      };
    }
    html = await resp.text();
  }
  const { videos, pageTitle } = extractVideos(html, finalUrl);
  return { title: titleFor(finalUrl, pageTitle), videos };
}

async function fillSizes() {
  for (const item of state.items) {
    try {
      const r = await fetch(item.url, { method: "HEAD", credentials: "include" });
      if (r.ok) {
        const len = Number(r.headers.get("content-length"));
        if (len) item.size = len;
        const m = httpDate(r.headers.get("last-modified"));
        if (m) item.modified = m;
        render();
      }
    } catch (_) {}
  }
}

// ---------- downloading ----------

async function existingSize(name) {
  try {
    const fh = await state.folder.getFileHandle(name);
    return (await fh.getFile()).size;
  } catch (_) {
    return -1;
  }
}

// A video is written under "<name>.part" and only gets its real name once complete,
// so a broken download never looks like a finished video.
const partName = (name) => `${name}.part`;

async function removeFile(name) {
  try { await state.folder.removeEntry(name); } catch (_) { /* not there */ }
}

async function finishPart(item) {
  const part = await state.folder.getFileHandle(partName(item.name));
  if (typeof part.move === "function") {
    try { await part.move(item.name); return; } catch (_) { /* fall back to copying */ }
  }
  const file = await part.getFile();
  const dest = await state.folder.getFileHandle(item.name, { create: true });
  await file.stream().pipeTo(await dest.createWritable());
  await removeFile(partName(item.name));
}

// carryOn: continue from the unfinished file (after a Pause or a retry);
// otherwise any unfinished file from an earlier run is removed first.
async function downloadOne(item, carryOn) {
  const have = await existingSize(item.name);
  if (have >= 0 && ((item.size && have === item.size) || (!item.size && have > 0))) {
    item.status = "already";
    return;
  }
  if (have >= 0) await removeFile(item.name); // an incomplete file under the real name
  if (!carryOn) await removeFile(partName(item.name));
  const havePart = carryOn ? await existingSize(partName(item.name)) : -1;
  if (havePart > 0 && item.size && havePart >= item.size) {
    await finishPart(item);
    item.status = "done";
    return;
  }
  const start = havePart > 0 ? havePart : 0;
  state.controller = new AbortController();
  const headers = start > 0 ? { Range: `bytes=${start}-` } : {};
  const resp = await fetch(item.url, { headers, credentials: "include", signal: state.controller.signal });
  if (!resp.ok) {
    const err = new Error(`The site answered with error ${resp.status}.`);
    err.fatal = true;
    throw err;
  }
  const resumed = resp.status === 206 && start > 0;
  const len = Number(resp.headers.get("content-length")) || null;
  const total = len ? (resumed ? len + start : len) : item.size;
  if (total) item.size = total;

  const fh = await state.folder.getFileHandle(partName(item.name), { create: true });
  const writable = await fh.createWritable({ keepExistingData: resumed });
  if (resumed) await writable.seek(start);
  item.done = resumed ? start : 0;
  item.status = "downloading";
  const reader = resp.body.getReader();
  let winStart = performance.now(), winBytes = 0, lastDraw = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writable.write(value);
      item.done += value.length;
      winBytes += value.length;
      const now = performance.now();
      if (now - winStart > 1000) {
        const s = (winBytes * 1000) / (now - winStart);
        state.speed = state.speed ? state.speed * 0.6 + s * 0.4 : s;
        winStart = now; winBytes = 0;
      }
      if (now - lastDraw > 250) { render(); lastDraw = now; }
    }
  } finally {
    await writable.close(); // keeps what arrived, so Resume or a retry can carry on
  }
  if (total && item.done < total) throw new Error("The download stopped early.");
  await finishPart(item);
  item.status = "done";
}

async function runAll() {
  if (state.running) return;
  state.running = true;
  state.paused = false;
  render();
  for (const item of state.items) {
    if (state.paused) break;
    if (!item.selected || !["waiting", "paused"].includes(item.status)) continue;
    let attempt = 0;
    const wasPaused = item.status === "paused";
    for (;;) {
      attempt++;
      try {
        await downloadOne(item, wasPaused || attempt > 1);
        break;
      } catch (e) {
        // Paused: keep the unfinished file so Resume carries on where it stopped.
        if (state.paused) { item.status = "paused"; break; }
        if (!e.fatal && attempt < 4) { await new Promise((r) => setTimeout(r, 2000 * attempt)); continue; }
        // Gave up after the retries: don't leave a half-finished file behind.
        await removeFile(partName(item.name));
        item.status = "failed";
        item.error = e.message || String(e);
        break;
      }
    }
    render();
  }
  state.running = false;
  state.speed = 0;
  render();
}

// ---------- remembering the last folder ----------
// The folder chosen last time is kept (in this browser only), so it can be offered again.
// For a folder used before, Chrome's question offers "Allow on every visit", after which
// it stops asking for that folder.
// (loadLastFolder and saveLastFolder live in folder-store.js, shared with the pop-up.)

async function canWrite(dir) {
  const opts = { mode: "readwrite" };
  if ((await dir.queryPermission(opts)) === "granted") return true;
  return (await dir.requestPermission(opts)) === "granted";
}

async function pickNewFolder() {
  const dir = await window.showDirectoryPicker({ id: "video-grabber", mode: "readwrite", startIn: "downloads" });
  if (!(await canWrite(dir))) return null;
  await saveLastFolder(dir);
  return dir;
}

// Ask: same folder as last time, or another one? Resolves to "same", "other" or "cancel".
function askSameFolder(name) {
  const dlg = $("folderAsk");
  $("folderSame").textContent = `Use “${name}”`;
  $("folderAskName").textContent = name;
  return new Promise((resolve) => {
    const done = (answer) => {
      dlg.close();
      ["folderSame", "folderOther", "folderCancel"].forEach((id) => { $(id).onclick = null; });
      resolve(answer);
    };
    $("folderSame").onclick = () => done("same");
    $("folderOther").onclick = () => done("other");
    $("folderCancel").onclick = () => done("cancel");
    dlg.oncancel = () => done("cancel");
    dlg.showModal();
  });
}

async function chooseFolder() {
  if (!window.showDirectoryPicker) {
    showMessage("This browser can't save into a chosen folder. Please use a recent Google Chrome.");
    return null;
  }
  try {
    const last = await loadLastFolder();
    if (last) {
      const answer = await askSameFolder(last.name);
      if (answer === "cancel") return null;
      if (answer === "same") {
        // The click on "Use …" lets Chrome ask for permission again if it needs to.
        if (await canWrite(last)) return last;
        return null;
      }
    }
    return await pickNewFolder();
  } catch (_) {
    return null; // cancelled, or the folder is gone
  }
}

// ---------- page ----------
// (humanSize, humanDuration, el, episodeNumber and sizeIn live in find.js, shared with the pop-up.)

// A short line under the link: problems in amber, everything else quiet.
function showMessage(text, warn = true) {
  const m = $("message");
  m.textContent = text || "";
  m.hidden = !text;
  m.classList.toggle("warn", !!warn);
}

// Only videos that aren't saved or downloading can be ticked or unticked.
const canToggle = (it) => ["waiting", "paused", "failed"].includes(it.status);
const chosen = () => state.items.filter((i) => i.selected);

// Which quick pick made the current selection (shown highlighted until the ticks change by hand).
let activePick = null;

function setSelected(items, value) {
  items.forEach((i) => { if (canToggle(i)) i.selected = value; });
  activePick = null;
  render();
}

// ---------- the link, shown as readable folder names ----------

let editingLink = true;

function decodeSeg(seg) {
  try { return decodeURIComponent(seg); } catch (_) { return seg; }
}

function crumbParts(link) {
  try {
    const u = new URL(link);
    return [u.host, ...u.pathname.split("/").filter(Boolean).map(decodeSeg)];
  } catch (_) {
    return [];
  }
}

function showLink() {
  const link = $("link").value.trim();
  const parts = crumbParts(link);
  const asCrumb = !editingLink && parts.length > 0;
  $("crumb").hidden = !asCrumb;
  $("editLink").hidden = !asCrumb;
  $("link").hidden = asCrumb;
  if (!asCrumb) return;
  // Long paths: the site, "…", then the last two folders.
  const shown = parts.length > 4 ? [parts[0], "…", ...parts.slice(-2)] : parts;
  const crumb = $("crumb");
  crumb.textContent = "";
  shown.forEach((p, i) => crumb.append(el("span", i === shown.length - 1 ? "last" : "", p)));
  crumb.title = `${parts.join(" › ")}\n\nClick to change the link`;
}

function editLink() {
  if (state.running) return;
  editingLink = true;
  showLink();
  $("link").focus();
  $("link").select();
}

// ---------- quick picks ----------

// Tick the videos that aren't already (complete) in the folder used last time.
async function pickNotDownloaded() {
  const dir = state.folder || (await loadLastFolder());
  if (!dir) {
    setSelected(state.items, true);
    activePick = "new";
    showMessage("No folder used yet, so every video counts as not downloaded.", false);
    render();
    return;
  }
  try {
    const opts = { mode: "read" };
    const allowed = (await dir.queryPermission(opts)) === "granted" || (await dir.requestPermission(opts)) === "granted";
    if (!allowed) { showMessage(`Chrome didn't allow a look into “${dir.name}”, so nothing was changed.`); return; }
  } catch (_) {
    showMessage("The folder used last time can't be found any more."); return;
  }
  let missing = 0;
  for (const it of state.items) {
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

function pickRange() {
  const box = $("rangeBox");
  if (!box.hidden) { box.hidden = true; return; }
  const nums = state.items.map(episodeNumber);
  $("rangeFrom").value = Math.min(...nums);
  $("rangeTo").value = Math.max(...nums);
  box.hidden = false;
  $("rangeFrom").focus();
}

function applyRange() {
  let from = parseInt($("rangeFrom").value, 10), to = parseInt($("rangeTo").value, 10);
  if (isNaN(from) || isNaN(to)) return;
  if (from > to) [from, to] = [to, from];
  state.items.forEach((it, i) => {
    if (!canToggle(it)) return;
    const n = episodeNumber(it, i);
    it.selected = n >= from && n <= to;
  });
  activePick = "range";
  $("pickRange").textContent = from === to ? `Episode ${from}` : `Episodes ${from}–${to}`;
  $("rangeBox").hidden = true;
  render();
}

// ---------- drawing the page ----------

function render() {
  const has = state.items.length > 0;
  $("empty").hidden = has;
  $("list").classList.toggle("downloading", !!state.folder);
  showLink();

  // Tick-all box.
  const picked = chosen();
  const sel = picked.length;
  const all = $("selectAll");
  all.hidden = !has;
  all.checked = has && sel === state.items.length;
  all.indeterminate = sel > 0 && sel < state.items.length;

  // Rows.
  const rows = $("rows");
  rows.textContent = "";
  for (const it of state.items) {
    // While choosing, every row looks normal; once downloading starts, unticked ones dim.
    const row = el("div", "row" + (it.selected ? " on" : state.folder ? " off" : ""));
    row.title = it.error || it.url;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "pick";
    box.checked = !!it.selected;
    box.disabled = !canToggle(it);
    box.addEventListener("click", (e) => { e.stopPropagation(); setSelected([it], box.checked); });
    row.addEventListener("click", () => { if (canToggle(it)) setSelected([it], !it.selected); });
    const iconCls = { waiting: "wait", done: "ok", already: "ok", failed: "bad", downloading: "busy", paused: "paused" }[it.status];
    row.append(box, el("span", `icon ${iconCls}`), el("span", "name", it.name));
    const prog = el("span", "prog");
    if (it.status === "downloading") {
      prog.classList.add("busy");
      const mini = el("div", "mini"), fill = el("div");
      const frac = it.size ? Math.min(1, it.done / it.size) : 0;
      fill.style.width = `${frac * 100}%`;
      mini.append(fill);
      prog.append(mini, document.createTextNode(it.size ? `${Math.round(frac * 100)}%` : humanSize(it.done)));
    } else if (!it.selected) {
      prog.textContent = state.folder && canToggle(it) ? "Not chosen" : "";
    } else {
      const map = { waiting: ["", "Waiting"], done: ["ok", "Saved"], already: ["ok", "Already in folder"], failed: ["bad", "Failed (hover for why)"], paused: ["paused", "Paused"] };
      const [c, t] = map[it.status];
      if (c) prog.classList.add(c);
      prog.textContent = t;
    }
    row.append(prog, el("span", "date", it.modified || ""), el("span", "size", humanSize(it.size)));
    rows.append(row);
  }

  // Side panel: what's ticked.
  const found = state.items.length;
  const total = picked.every((i) => i.size) ? picked.reduce((a, i) => a + i.size, 0) : null;
  $("selCount").textContent = sel;
  $("selOf").textContent = `of ${found} video${found === 1 ? "" : "s"}` + (sel && total ? ` · ${humanSize(total)}` : "");

  // Quick picks.
  ["pickAll", "pickNone", "pickNew", "pickRange"].forEach((id) => { $(id).disabled = !has || state.running; });
  $("pickAll").classList.toggle("on", has && sel === found);
  $("pickNone").classList.toggle("on", has && sel === 0);
  $("pickNew").classList.toggle("on", activePick === "new");
  $("pickRange").classList.toggle("on", activePick === "range");
  if (activePick !== "range") $("pickRange").textContent = "Episodes…";
  if (!has) $("rangeBox").hidden = true;

  // Where it saves.
  $("saveInto").textContent = state.folder ? state.folder.name : "Chosen when you press Download";
  $("saveInto").parentElement.classList.toggle("set", !!state.folder);

  // Status, progress and buttons.
  const finished = picked.filter((i) => i.status === "done" || i.status === "already").length;
  const failed = picked.filter((i) => i.status === "failed").length;
  const doneBytes = picked.reduce((a, i) => a + (["done", "already"].includes(i.status) ? i.size || 0 : i.done || 0), 0);
  const paused = picked.some((i) => i.status === "paused");
  let text;
  if (!state.title) text = "Ready. Paste a link above to begin.";
  else if (!found) text = "Looking for videos…";
  else if (state.running) {
    const cur = picked.findIndex((i) => i.status === "downloading");
    text = `<b>Downloading ${Math.max(cur, 0) + 1} of ${sel}</b> · ${finished} saved`;
    if (total) text += `<br>${humanSize(doneBytes)} of ${humanSize(total)}`;
    if (total && state.speed > 1) text += ` · ${humanSize(state.speed)}/s · about ${humanDuration((total - doneBytes) / state.speed)} left`;
  } else if (!state.folder) text = sel === 0 ? `${found} videos found. Tick the ones you want, then press Download.` : `Press Download to choose the folder.`;
  else if (paused) text = `<b>Paused</b> · ${finished} of ${sel} saved`;
  else if (sel && finished === sel) text = `<b>All done</b> · ${sel} video${sel === 1 ? "" : "s"} saved`;
  else if (picked.some((i) => i.status === "waiting")) text = `${sel - finished} ticked video${sel - finished === 1 ? "" : "s"} still to download.`;
  else if (failed) text = `<b>Done, ${failed} failed</b> · ${finished} of ${sel} saved`;
  else text = `${found} videos found.`;
  $("statusText").innerHTML = text;

  const ov = $("overall");
  ov.hidden = !(sel && state.folder);
  ov.classList.toggle("done", sel > 0 && finished === sel);
  ov.firstElementChild.style.width = `${(total ? doneBytes / total : finished / Math.max(1, sel)) * 100}%`;

  const dl = $("downloadAll");
  dl.hidden = state.running;
  dl.textContent = !has ? "Download…" : sel === found ? "Download all…" : `Download ${sel}…`;
  dl.disabled = !has || sel === 0;
  dl.title = has && sel === 0 ? "Tick the videos you want first" : "";
  $("pause").hidden = !state.running;
  $("resume").hidden = state.running || !paused;
  $("retry").hidden = state.running || !failed;
  document.title = state.running ? `(${finished}/${sel}) Video Grabber` : "Video Grabber";
}

async function doFind() {
  if (state.running) { showMessage("Wait for the current downloads to finish, or pause them first."); return false; }
  showMessage("");
  activePick = null;
  state.items = [];
  state.folder = null;
  state.title = titleFor($("link").value.trim());
  editingLink = false;
  render();
  try {
    const r = await findVideos($("link").value);
    $("link").value = state.link;
    state.title = r.title;
    state.items = r.videos.map((v) => ({ ...v, status: "waiting", done: 0, selected: false }));
    if (!state.items.length) showMessage("No video files were found on this page.");
    render();
    fillSizes();
    return state.items.length > 0;
  } catch (e) {
    editingLink = true;
    showMessage(e.message || String(e));
    render();
    return false;
  }
}

$("look").addEventListener("click", () => {
  setLook(!document.documentElement.classList.contains("light"));
  $("look").title = isLight() ? "Switch to the dark look" : "Switch to the light look";
});
$("look").title = isLight() ? "Switch to the dark look" : "Switch to the light look";

$("crumb").addEventListener("click", editLink);
$("editLink").addEventListener("click", editLink);
$("link").addEventListener("keydown", (e) => {
  if (e.key === "Enter") doFind();
  if (e.key === "Escape" && state.link) { $("link").value = state.link; editingLink = false; showLink(); }
});
$("link").addEventListener("blur", () => {
  // Leaving the box without changing the link goes back to the folder names.
  if (state.link && $("link").value.trim() === state.link) { editingLink = false; showLink(); }
});
$("find").addEventListener("click", doFind);

$("selectAll").addEventListener("change", (e) => setSelected(state.items, e.target.checked));
$("pickAll").addEventListener("click", () => setSelected(state.items, true));
$("pickNone").addEventListener("click", () => setSelected(state.items, false));
$("pickNew").addEventListener("click", pickNotDownloaded);
$("pickRange").addEventListener("click", pickRange);
$("rangeGo").addEventListener("click", applyRange);
["rangeFrom", "rangeTo"].forEach((id) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") applyRange(); }));

$("downloadAll").addEventListener("click", async () => {
  if (state.running) return;
  if (!chosen().length) { showMessage("Tick at least one video first."); return; }
  // Ask for the folder (the browser only allows this straight after a click).
  const folder = await chooseFolder();
  if (!folder) { showMessage("No folder chosen, so nothing was downloaded."); return; }
  showMessage("");
  state.folder = folder;
  state.items.forEach((i) => { if (i.selected && i.status === "failed") i.status = "waiting"; });
  render();
  runAll();
});

$("pause").addEventListener("click", () => {
  state.paused = true;
  if (state.controller) state.controller.abort();
});
$("resume").addEventListener("click", () => runAll());
$("retry").addEventListener("click", () => {
  state.items.forEach((i) => { if (i.selected && i.status === "failed") { i.status = "waiting"; i.error = null; } });
  runAll();
});

window.addEventListener("beforeunload", (e) => {
  if (state.running) { e.preventDefault(); e.returnValue = ""; }
});

// Opened from the toolbar button: fill in the page's link and list its videos.
const startLink = params.get("link");
if (startLink && /^https?:/i.test(startLink)) {
  $("link").value = startLink;
  doFind();
}
render();
