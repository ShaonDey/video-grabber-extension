// Dark look by default; the light look is remembered once chosen.
// (Loaded in <head> so the page never flashes the wrong colours.)
function isLight() {
  try { return localStorage.getItem("video-grabber-look") === "light"; } catch (_) { return false; }
}
function setLook(light) {
  document.documentElement.classList.toggle("light", light);
  try { localStorage.setItem("video-grabber-look", light ? "light" : "dark"); } catch (_) {}
}
document.documentElement.classList.toggle("light", isLight());
