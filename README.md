# Video Grabber

A Chrome extension that downloads every video file on a page, and the subtitle files next to them, one by one, into a folder you choose.

It is made for pages that link straight to video files, such as a folder listing with a season of episodes. Open the page, tick the videos you want, and press Download.

## What it does

- Lists every video file linked on the current page, with its size.
- Lists subtitle files too, in the same list, so they can be saved with their videos.
- Quick picks: All, None, "Not downloaded yet" (videos not already in your folder) and "Episodes…" (a range, such as 1 to 4).
- Saves straight into a folder you choose, and remembers that folder for next time.
- Downloads one video after another, and keeps going after the pop-up closes.
- Pause and Resume. A paused video carries on where it stopped.
- Finished videos are skipped next time. A video that fails is not left half-saved.
- Light and dark look.

## Supported file types

Video Grabber recognises a file by the ending of its name.

**Video (46):** `mp4` `mkv` `webm` `avi` `mov` `m4v` `wmv` `flv` `mpg` `mpeg` `ts` `m2ts` `3gp` `ogv` `vob` `divx` `rmvb` `3g2` `3gpp` `3gp2` `asf` `f4v` `m1v` `m2v` `m2t` `mts` `mpe` `mpv` `mp4v` `qt` `rm` `ogm` `mxf` `wtv` `dv` `dvr-ms` `mk3d` `xvid` `amv` `tp` `trp` `evo` `mod` `tod` `vro` `nsv`

**Subtitles (17):** `srt` `ass` `ssa` `vtt` `sub` `idx` `sup` `smi` `sami` `ttml` `dfxp` `sbv` `stl` `scc` `usf` `lrc` `mks`

Streaming sites that play video in pieces (such as YouTube or Netflix) are not supported: there is no single file to download.

### Adding a file type

Both lists live in [`extensions.js`](extensions.js). Add the ending to `VIDEO_EXTENSIONS` or `SUBTITLE_EXTENSIONS` (lower case, no dot), then press the reload arrow on the Video Grabber card at `chrome://extensions`.

## Requirements

Google Chrome 116 or newer.

## Install

1. Download this repository (**Code → Download ZIP**, then unzip it) or clone it.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the folder that contains `manifest.json`.
5. Pin **Video Grabber** from the puzzle-piece menu so its button stays in the toolbar.

Already installed? Press the reload arrow on the Video Grabber card instead.

## Use

1. Open the page that lists the videos.
2. Click the Video Grabber button. The pop-up lists every video on the page.
3. Tick the videos you want. The panel on the right shows how many are ticked and their size, and its quick-pick buttons tick groups at once.
4. Press **Download**. The first time, a small window asks where to save the videos: choose a folder, and allow Video Grabber to save into it ("Allow on every visit" if Chrome offers it). The download starts right away. Next time it uses the same folder; **Change folder…** picks another one.
5. The videos download one after another. You can close the pop-up: it keeps going. Click the Video Grabber button again to see the progress, or to Pause / Resume.

### Prefer a full page?

The **Open** button at the top of the pop-up's panel opens the Video Grabber page in a new tab, with the same videos listed. You can also paste a link there. Keep that tab open while it downloads.

### Incognito windows

- On `chrome://extensions`, open Video Grabber's **Details** and turn on **Allow in Incognito**.
- In an incognito window, downloads use that window's logins.
- The light/dark choice is kept separately there and is forgotten when all incognito windows close.

## Permissions

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Read the page you opened the pop-up on, to find its video links. |
| Access to all sites | Fetch the videos from whatever site the page is on. |
| `storage` | Hold your ticked list while you choose a folder. |
| `offscreen` | Keep downloading after the pop-up closes. |

Video Grabber talks only to the site you are downloading from. It has no server of its own and collects nothing.

## License

[MIT](LICENSE)
