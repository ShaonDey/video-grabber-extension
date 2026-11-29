// Remembering the folder chosen last time (in this browser only), shared by the pop-up,
// the folder window, the background downloader and the Video Grabber tab.

function folderStore(mode, work) {
  return new Promise((resolve) => {
    const open = indexedDB.open("video-grabber", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("folders");
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      try {
        const tx = open.result.transaction("folders", mode);
        const req = work(tx.objectStore("folders"));
        tx.oncomplete = () => resolve(req ? req.result : null);
        tx.onerror = tx.onabort = () => resolve(null);
      } catch (_) {
        resolve(null); // can't be stored here: just don't remember it
      }
    };
  });
}
const loadLastFolder = () => folderStore("readonly", (st) => st.get("last")).catch(() => null);
const saveLastFolder = (dir) => folderStore("readwrite", (st) => st.put(dir, "last")).catch(() => null);
