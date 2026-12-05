// Shared by the pop-up and the Video Grabber tab: recognising video and subtitle links in a page's HTML,
// turning addresses into readable names, and (at the end) the small helpers both screens use.
// Nothing here downloads anything.

// VIDEO_EXTENSIONS and SUBTITLE_EXTENSIONS live in extensions.js, which is loaded first.
const WANTED_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, ...SUBTITLE_EXTENSIONS]);

// True when the address ends in a video or subtitle file name.
function isWantedUrl(u) {
  const last = u.pathname.toLowerCase().split("/").pop() || "";
  const dot = last.lastIndexOf(".");
  return dot > 0 && WANTED_EXTENSIONS.has(last.slice(dot + 1));
}

function sanitize(name) {
  const t = name.replace(/[\/\\:*?"<>|\u0000-\u001f]/g, "_").trim().replace(/^\.+|\.+$/g, "");
  return t || "video";
}

function fileNameFor(u) {
  const seg = u.pathname.split("/").pop() || "";
  let d = seg;
  try { d = decodeURIComponent(seg); } catch (_) {}
  return sanitize(d);
}

function titleFor(link, pageTitle) {
  try {
    const u = new URL(link);
    const segs = u.pathname.split("/").filter(Boolean);
    if (segs.length) {
      let last = segs[segs.length - 1];
      try { last = decodeURIComponent(last); } catch (_) {}
      if (!last.includes(".") || last.length > 24) return last;
    }
    if (pageTitle) {
      const t = pageTitle.replace(/^Index of /, "").trim();
      if (t) return t;
    }
    return u.host;
  } catch (_) {
    return link;
  }
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function dateFrom(text) {
  let m = text.match(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}`;
  m = text.match(/(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}:\d{2})/);
  if (m) {
    const mon = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    if (mon > 0) return `${m[3]}-${String(mon).padStart(2, "0")}-${m[1]} ${m[4]}`;
  }
  return null;
}

function sizeFrom(text) {
  const m = text.match(/\b(\d+(?:\.\d+)?)\s?([KMGT])(i?B)?\b/i);
  if (!m) return null;
  const pow = { K: 1, M: 2, G: 3, T: 4 }[m[2].toUpperCase()];
  // "KiB" and Apache's bare "771M" count in 1024s; "KB" in 1000s (as h5ai does).
  const base = m[3] && m[3].toLowerCase() === "b" ? 1000 : 1024;
  return Math.round(parseFloat(m[1]) * Math.pow(base, pow));
}

function httpDate(s) {
  if (!s) return null;
  const d = new Date(s);
  if (isNaN(d)) return null;
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function extractVideos(html, baseUrl) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  let base = baseUrl;
  const baseEl = doc.querySelector("base[href]");
  if (baseEl) { try { base = new URL(baseEl.getAttribute("href"), baseUrl).href; } catch (_) {} }

  const seen = new Set();
  const out = [];
  const add = (raw, el) => {
    if (!raw) return;
    raw = raw.trim();
    if (!raw || raw.startsWith("#") || raw.startsWith("javascript:")) return;
    let u;
    try { u = new URL(raw, base); } catch (_) { return; }
    if (!/^https?:$/.test(u.protocol) || !isWantedUrl(u)) return;
    u.hash = "";
    if (seen.has(u.href)) return;
    seen.add(u.href);
    let rowText = "";
    if (el) {
      const row = el.closest("tr, li") || el.parentElement;
      rowText = row ? row.textContent.replace(el.textContent, " ") : "";
    }
    out.push({ url: u.href, name: fileNameFor(u), size: sizeFrom(rowText), modified: dateFrom(rowText) });
  };

  doc.querySelectorAll("a[href], video[src], source[src], [data-src], [data-href], [data-url], [data-file]").forEach((el) => {
    for (const attr of ["href", "src", "data-src", "data-href", "data-url", "data-file"]) {
      if (el.hasAttribute(attr)) add(el.getAttribute(attr), el);
    }
  });
  // Links written into scripts or JSON, also with escaped slashes.
  const raw = html.replace(/\\\//g, "/").match(/https?:\/\/[^\s"'<>\\`]+/g) || [];
  raw.forEach((r) => add(r.replace(/[,);\]}]+$/, "").replace(/&amp;/g, "&"), null));

  // Same file name from two links: keep both.
  const names = new Set();
  for (const v of out) {
    if (names.has(v.name.toLowerCase())) {
      const dot = v.name.lastIndexOf(".");
      const stem = dot > 0 ? v.name.slice(0, dot) : v.name;
      const ext = dot > 0 ? v.name.slice(dot) : "";
      let i = 2;
      while (names.has(`${stem} (${i})${ext}`.toLowerCase())) i++;
      v.name = `${stem} (${i})${ext}`;
    }
    names.add(v.name.toLowerCase());
  }
  return { videos: out, pageTitle: doc.title };
}

// ---------- small helpers both screens use ----------

function humanSize(b) {
  if (b == null) return "—";
  const K = 1000;
  if (b < K) return `${b} B`;
  if (b < K * K) return `${(b / K).toFixed(1)} KB`;
  if (b < K * K * K) return `${(b / K / K).toFixed(1)} MB`;
  return `${(b / K / K / K).toFixed(2)} GB`;
}

function humanDuration(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// The episode a file name points at ("S01E04", "Episode 4"), or its place in the list.
function episodeNumber(item, index) {
  const m = item.name.match(/S\d{1,2}\s*[._ -]?\s*E(\d{1,3})/i) ||
    item.name.match(/\b(?:E|EP|Episode)[ ._-]?(\d{1,3})\b/i);
  return m ? parseInt(m[1], 10) : index + 1;
}

// Size of a file already in a folder, or -1 when it isn't there.
async function sizeIn(dir, name) {
  try {
    const fh = await dir.getFileHandle(name);
    return (await fh.getFile()).size;
  } catch (_) {
    return -1;
  }
}
