// The small folder window: Chrome's folder chooser would close the pop-up, so a new folder is
// picked here. If the pop-up was waiting to download, the download starts once it's picked.

const $ = (id) => document.getElementById(id);

function done(title, text, closeAfter) {
  $("fwTitle").textContent = title;
  $("fwText").textContent = text;
  $("fwChoose").hidden = true;
  $("fwCancel").textContent = "Close";
  if (closeAfter) setTimeout(() => window.close(), closeAfter);
}

$("fwCancel").addEventListener("click", async () => {
  await chrome.storage.session.remove("pending");
  window.close();
});

$("fwChoose").addEventListener("click", async () => {
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: "video-grabber", mode: "readwrite", startIn: "downloads" });
  } catch (_) {
    return; // cancelled: stay open so another folder can be picked
  }
  if ((await dir.requestPermission({ mode: "readwrite" })) !== "granted") {
    $("fwText").textContent = "Chrome didn't allow saving into that folder. Choose it again and allow it, or pick another one.";
    return;
  }
  await saveLastFolder(dir);
  const { pending } = await chrome.storage.session.get("pending");
  await chrome.storage.session.remove("pending");
  if (!pending) {
    done("Folder chosen", `Videos will be saved into “${dir.name}”. Open Video Grabber again to start.`, 2500);
    return;
  }
  const res = await chrome.runtime.sendMessage({ target: "background", type: "start", job: pending });
  if (res && res.ok) {
    const n = pending.items.filter((i) => i.selected).length;
    done("Downloading", `${n} video${n === 1 ? "" : "s"} are being saved into “${dir.name}”, one by one. You can close this window; click Video Grabber in the toolbar to see the progress.`, 4000);
  } else {
    done("Couldn't start", "Open Video Grabber again and press Download.", 0);
  }
});
