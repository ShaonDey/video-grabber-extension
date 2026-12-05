// The file types Video Grabber looks for. Add an extension here (lower case, no dot)
// and both the pop-up and the Video Grabber tab pick it up.
// Loaded before find.js, which does the recognising.

const VIDEO_EXTENSIONS = [
  "mp4", "mkv", "webm", "avi", "mov", "m4v", "wmv", "flv", "mpg", "mpeg", "ts", "m2ts", "3gp", "ogv", "vob", "divx", "rmvb", "3g2", "3gpp", "3gp2", "asf", "f4v", "m1v", "m2v", "m2t", "mts", "mpe", "mpv", "mp4v", "qt", "rm", "ogm", "mxf", "wtv", "dv", "dvr-ms", "mk3d", "xvid", "amv", "tp", "trp", "evo", "mod", "tod", "vro", "nsv",
];

// Subtitle files are listed next to the videos, so they can be saved with them.
const SUBTITLE_EXTENSIONS = [
  "srt", "ass", "ssa", "vtt", "sub", "idx", "sup", "smi", "sami", "ttml", "dfxp", "sbv", "stl", "scc", "usf", "lrc", "mks"
];
