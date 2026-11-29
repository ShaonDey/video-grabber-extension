// The downloader: an invisible extension page that saves the ticked videos one by one into
// the chosen folder, and keeps going after the pop-up closes. The pop-up shows its progress.

let job = null;        // { link, title, folderName, items: [...], running, paused, speed }
let folder = null;     // FileSystemDirectoryHandle
let controller = null; // stops the current download on Pause

// ---------- telling the pop-up ----------

let lastSent = 0, sendTimer = null;
function publish(now = false) {
  const send = () => {
    lastSent = Date.now();
    sendTimer = null;
    chrome.runtime.sendMessage({ target: "popup", type: "job", job }).catch(() => {}); // pop-up may be closed
  };
  if (now) { clearTimeout(sendTimer); send(); return; }
  if (!sendTimer) sendTimer = setTimeout(send, Math.max(0, 250 - (Date.now() - lastSent)));
}

// ---------- saving one video ----------

const partName = (name) => `${name}.part`;

async function sizeOf(name) {
  try { return (await (await folder.getFileHandle(name)).getFile()).size; } catch (_) { return -1; }
}

async function removeFile(name) {
  try { await folder.removeEntry(name); } catch (_) { /* not there */ }
}

// A video is written under "<name>.part" and only gets its real name once complete,
// so a broken download never looks like a finished video.
async function finishPart(item) {
  const part = await folder.getFileHandle(partName(item.name));
  if (typeof part.move === "function") {
    try { await part.move(item.name); return; } catch (_) { /* fall back to copying */ }
  }
  const file = await part.getFile();
  const dest = await folder.getFileHandle(item.name, { create: true });
  await file.stream().pipeTo(await dest.createWritable());
  await removeFile(partName(item.name));
}

// carryOn: continue from the unfinished file (after a Pause or a retry);
// otherwise any unfinished file from an earlier run is removed first.
async function downloadOne(item, carryOn) {
  const have = await sizeOf(item.name);
  if (have >= 0 && ((item.size && have === item.size) || (!item.size && have > 0))) {
    item.status = "already";
    return;
  }
  if (have >= 0) await removeFile(item.name); // an incomplete file under the real name
  if (!carryOn) await removeFile(partName(item.name));
  const havePart = carryOn ? await sizeOf(partName(item.name)) : -1;
  if (havePart > 0 && item.size && havePart >= item.size) {
    await finishPart(item);
    item.status = "done";
    return;
  }
  const start = havePart > 0 ? havePart : 0;
  controller = new AbortController();
  const headers = start > 0 ? { Range: `bytes=${start}-` } : {};
  const resp = await fetch(item.url, { headers, credentials: "include", signal: controller.signal });
  if (!resp.ok) {
    const err = new Error(`The site answered with error ${resp.status}.`);
    err.fatal = true;
    throw err;
  }
  const resumed = resp.status === 206 && start > 0;
  const len = Number(resp.headers.get("content-length")) || null;
  const total = len ? (resumed ? len + start : len) : item.size;
  if (total) item.size = total;

  const fh = await folder.getFileHandle(partName(item.name), { create: true });
  const writable = await fh.createWritable({ keepExistingData: resumed });
  if (resumed) await writable.seek(start);
  item.done = resumed ? start : 0;
  item.status = "downloading";
  publish();
  const reader = resp.body.getReader();
  let winStart = performance.now(), winBytes = 0;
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
        job.speed = job.speed ? job.speed * 0.6 + s * 0.4 : s;
        winStart = now; winBytes = 0;
      }
      publish();
    }
  } finally {
    await writable.close(); // keeps what arrived, so Resume or a retry can carry on
  }
  if (total && item.done < total) throw new Error("The download stopped early.");
  await finishPart(item);
  item.status = "done";
}

// ---------- the ticked videos, one by one ----------

async function runAll() {
  if (!job || job.running) return;
  job.running = true;
  job.paused = false;
  publish(true);
  for (const item of job.items) {
    if (job.paused) break;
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
        if (job.paused) { item.status = "paused"; break; }
        if (!e.fatal && attempt < 4) { await new Promise((r) => setTimeout(r, 2000 * attempt)); continue; }
        // Gave up after the retries: don't leave a half-finished file behind.
        await removeFile(partName(item.name));
        item.status = "failed";
        item.error = e.message || String(e);
        break;
      }
    }
    publish(true);
  }
  job.running = false;
  job.speed = 0;
  publish(true);
}

async function start(newJob) {
  if (job && job.running) return { error: "busy" };
  const dir = await loadLastFolder();
  if (!dir) return { error: "no-folder" };
  try {
    if ((await dir.queryPermission({ mode: "readwrite" })) !== "granted") return { error: "no-permission" };
  } catch (_) {
    return { error: "no-folder" };
  }
  folder = dir;
  job = { ...newJob, folderName: dir.name, running: false, paused: false, speed: 0 };
  job.items.forEach((i) => {
    if (!i.status || i.status === "failed") i.status = "waiting";
    i.done = i.done || 0;
  });
  runAll();
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.target !== "downloader") return;
  switch (msg.type) {
    case "getJob":
      reply({ job });
      return;
    case "start":
      start(msg.job).then(reply);
      return true;
    case "pause":
      if (job) { job.paused = true; if (controller) controller.abort(); }
      reply({ ok: true });
      return;
    case "resume":
      if (job && !job.running) runAll();
      reply({ ok: true });
      return;
    case "retry":
      if (job && !job.running) {
        job.items.forEach((i) => { if (i.selected && i.status === "failed") { i.status = "waiting"; i.error = null; } });
        runAll();
      }
      reply({ ok: true });
      return;
  }
});
