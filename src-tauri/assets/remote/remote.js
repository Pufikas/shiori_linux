function readBoot() {
  try {
    const value = JSON.parse(document.getElementById("boot").textContent);
    if (value && typeof value === "object") return value;
  } catch {}
  return { strings: {}, locked: false, lang: "en" };
}

const boot = readBoot();
const T = (text) => (boot.strings && boot.strings[text]) || text;
const KEY = new URLSearchParams(location.search).get("k") || "";
const $ = (selector) => document.querySelector(selector);
const app = $("#app");
const stage = $("#stage");
const canvas = $("#screen");
const paint = canvas.getContext("2d");
const LEVELS = { sharp: [2560, 90], normal: [1600, 80], light: [960, 62] };
const LONG_PRESS = 480;

document.documentElement.lang = boot.lang || "en";
for (const node of document.querySelectorAll("[data-t]")) node.textContent = T(node.dataset.t);
for (const node of document.querySelectorAll("[data-t-placeholder]")) node.placeholder = T(node.dataset.tPlaceholder);
for (const node of document.querySelectorAll("[data-t-title]")) node.title = T(node.dataset.tTitle);
for (let n = 1; n <= 12; n++) {
  const key = document.createElement("button");
  key.dataset.key = `f${n}`;
  key.textContent = `F${n}`;
  $("#fkeys").append(key);
}

const prefs = Object.assign({ taps: "click", quality: "sharp", sound: "on", bare: false }, read());

function read() {
  try {
    return JSON.parse(localStorage.getItem("shiori-remote") || "{}");
  } catch {
    return {};
  }
}

function save() {
  try {
    localStorage.setItem("shiori-remote", JSON.stringify(prefs));
  } catch {}
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const buzz = (ms = 8) => navigator.vibrate && navigator.vibrate(ms);

let seq = 0;
let online = false;
let locked = !!boot.locked;
let note = "start";

function cover() {
  let text = "";
  let spinning = false;
  let action = "";
  if (locked) {
    text = T("This link doesn't work anymore. Scan the code in Shiori again.");
  } else if (!online && note === "start") {
    text = T("Connecting to Shiori…");
    spinning = true;
  } else if (!online) {
    text = T("Lost the connection to Shiori. Trying again…");
    spinning = true;
  } else if (note === "nogame") {
    text = T("Start a VN on your PC and it shows up here.");
  } else if (note === "minimized") {
    text = T("The game is minimized.");
    action = T("Show it");
  } else if (note === "blocked") {
    text = T("Couldn't reach the game. Is the PC locked?");
  }
  $("#cover").hidden = !text;
  $("#cover-text").textContent = text;
  $("#spinner").hidden = !spinning;
  $("#cover-action").hidden = !action;
  $("#cover-action").textContent = action;
  app.classList.toggle("dim", !!text && canvas.width > 0);
  app.classList.toggle("locked", locked);
}

let toastTimer = 0;
function toast(text) {
  const box = $("#toast");
  box.textContent = text;
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), 2600);
}

const ERRORS = {
  focus: "Couldn't reach the game. Is the PC locked?",
  blocked: "Windows blocked the input. Is the game running as administrator?",
  nogame: "Start a VN on your PC and it shows up here.",
};

let shown = null;

function fit() {
  if (!shown) return;
  const box = stage.getBoundingClientRect();
  const scale = Math.min(box.width / shown.width, box.height / shown.height);
  const width = Math.max(1, Math.floor(shown.width * scale));
  const height = Math.max(1, Math.floor(shown.height * scale));
  const ratio = window.devicePixelRatio || 1;
  const backW = Math.round(width * ratio);
  const backH = Math.round(height * ratio);
  if (canvas.width !== backW || canvas.height !== backH) {
    canvas.width = backW;
    canvas.height = backH;
  }
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  paint.imageSmoothingEnabled = true;
  paint.imageSmoothingQuality = "high";
  paint.drawImage(shown, 0, 0, backW, backH);
}

function level() {
  return LEVELS[prefs.quality] || LEVELS.sharp;
}

function wanted() {
  const longest = Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1);
  return Math.round(Math.min(level()[0], Math.max(640, longest)));
}

async function bitmap(blob) {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(blob);
    } catch {}
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function draw(blob) {
  const image = await bitmap(blob);
  const old = shown;
  shown = image;
  fit();
  if (old && old !== image && old.close) old.close();
}

function lock() {
  locked = true;
  cover();
}

let frameLine = null;

function restartFrames() {
  if (frameLine) frameLine.abort();
}

function reader(body) {
  const source = body.getReader();
  const parts = [];
  let have = 0;
  return async (count) => {
    while (have < count) {
      const { value, done } = await source.read();
      if (done) throw new Error("end");
      parts.push(value);
      have += value.length;
    }
    const out = new Uint8Array(count);
    let at = 0;
    while (at < count) {
      const part = parts[0];
      const take = Math.min(part.length, count - at);
      out.set(part.subarray(0, take), at);
      at += take;
      if (take === part.length) parts.shift();
      else parts[0] = part.subarray(take);
    }
    have -= count;
    return out;
  };
}

const words = new TextDecoder();
const size32 = (bytes) => ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
const canStream = typeof ReadableStream !== "undefined" && "body" in Response.prototype;

async function streamFrames() {
  while (!locked) {
    if (document.hidden) {
      await wait(400);
      continue;
    }
    const line = new AbortController();
    frameLine = line;
    try {
      const answer = await fetch(`/stream?k=${encodeURIComponent(KEY)}&w=${wanted()}&q=${level()[1]}`, {
        cache: "no-store",
        signal: line.signal,
      });
      if (answer.status === 403) return lock();
      if (!answer.ok || !answer.body) throw new Error(String(answer.status));
      const take = reader(answer.body);
      while (!locked && !document.hidden) {
        note = words.decode(await take((await take(1))[0]));
        const size = size32(await take(4));
        if (size) await draw(new Blob([await take(size)], { type: "image/jpeg" }));
        online = true;
        cover();
      }
      line.abort();
    } catch {
      if (line.signal.aborted) continue;
      online = false;
      cover();
      await wait(1200);
    }
  }
}

const sound = { ctx: null, session: null, line: null, at: 0, lead: 0.12 };

function wakeSound() {
  if (prefs.sound !== "on" || locked) return;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  if (!sound.ctx) {
    try {
      if (navigator.audioSession) navigator.audioSession.type = "playback";
    } catch {}
    sound.ctx = new Context({ latencyHint: "interactive" });
  }
  const begin = () => {
    if (prefs.sound === "on" && !sound.session) listenSound();
  };
  if (sound.ctx.state === "running") begin();
  else sound.ctx.resume().then(begin, () => {});
}

function muteSound() {
  sound.session = null;
  if (sound.line) sound.line.abort();
  if (sound.ctx) sound.ctx.suspend().catch(() => {});
}

function play(bytes) {
  const ctx = sound.ctx;
  const frames = bytes.length >> 2;
  if (!ctx || ctx.state !== "running" || !frames) return;
  const buffer = ctx.createBuffer(2, frames, 48000);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const view = new DataView(bytes.buffer, bytes.byteOffset, frames * 4);
  for (let i = 0; i < frames; i++) {
    left[i] = view.getInt16(i * 4, true) / 32768;
    right[i] = view.getInt16(i * 4 + 2, true) / 32768;
  }
  const now = ctx.currentTime;
  if (sound.at < now + 0.02) {
    if (sound.at && now - sound.at < 0.5) sound.lead = Math.min(0.4, sound.lead + 0.04);
    sound.at = now + sound.lead;
  } else if (sound.at > now + sound.lead + 0.5) {
    sound.at = now + sound.lead;
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start(sound.at);
  sound.at += buffer.duration;
}

async function listenSound() {
  const session = {};
  sound.session = session;
  while (sound.session === session && !locked) {
    if (document.hidden) {
      await wait(400);
      continue;
    }
    const line = new AbortController();
    sound.line = line;
    try {
      const answer = await fetch(`/audio?k=${encodeURIComponent(KEY)}`, { cache: "no-store", signal: line.signal });
      if (answer.status === 403) return lock();
      if (!answer.ok || !answer.body) throw new Error(String(answer.status));
      const take = reader(answer.body);
      sound.at = 0;
      while (sound.session === session && !document.hidden) {
        const size = size32(await take(4));
        if (size) play(await take(size));
      }
      line.abort();
    } catch {
      if (sound.session !== session) return;
      if (!line.signal.aborted) await wait(1500);
    }
  }
}

for (const type of ["pointerup", "touchend", "click"]) {
  document.addEventListener(type, wakeSound, { capture: true, passive: true });
}

async function pump() {
  while (!locked) {
    if (document.hidden) {
      await wait(400);
      continue;
    }
    try {
      const answer = await fetch(`/frame?k=${encodeURIComponent(KEY)}&after=${seq}&w=${wanted()}&q=${level()[1]}`, { cache: "no-store" });
      if (answer.status === 403) {
        lock();
        break;
      }
      if (answer.status !== 200 && answer.status !== 204) throw new Error(String(answer.status));
      const next = Number(answer.headers.get("X-Seq")) || 0;
      seq = next < seq ? 0 : next;
      note = answer.headers.get("X-Note") || "";
      if (answer.status === 200) await draw(await answer.blob());
      online = true;
      cover();
    } catch {
      online = false;
      cover();
      await wait(1500);
    }
  }
}

let queue = Promise.resolve();
function send(action) {
  queue = queue.then(() => post(action)).catch(() => {});
  return queue;
}

async function post(action) {
  try {
    const answer = await fetch(`/input?k=${encodeURIComponent(KEY)}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(action),
    });
    if (answer.status === 403) return lock();
    if (answer.status === 409) {
      const { error } = await answer.json().catch(() => ({}));
      if (ERRORS[error]) toast(T(ERRORS[error]));
    }
  } catch {
    online = false;
    cover();
  }
}

function ripple(x, y, long) {
  const box = stage.getBoundingClientRect();
  const dot = document.createElement("i");
  dot.className = long ? "ripple long" : "ripple";
  dot.style.left = `${x - box.left}px`;
  dot.style.top = `${y - box.top}px`;
  $("#ripples").append(dot);
  setTimeout(() => dot.remove(), 500);
}

function spot(event) {
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

let touch = null;

stage.addEventListener("pointerdown", (event) => {
  if (closeSheets()) return;
  if (event.target.closest("button")) return;
  if (touch) {
    clearTimeout(touch.timer);
    touch = null;
    return;
  }
  touch = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, long: false };
  touch.timer = setTimeout(() => {
    if (!touch || touch.moved) return;
    touch.long = true;
    buzz(18);
    ripple(touch.x, touch.y, true);
    const at = spot(touch) || { x: 0.5, y: 0.5 };
    send({ do: "menu", x: at.x, y: at.y });
  }, LONG_PRESS);
  try {
    stage.setPointerCapture(event.pointerId);
  } catch {}
});

stage.addEventListener("pointermove", (event) => {
  if (!touch || event.pointerId !== touch.id) return;
  if (Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 14) {
    touch.moved = true;
    clearTimeout(touch.timer);
  }
});

stage.addEventListener("pointerup", (event) => {
  if (!touch || event.pointerId !== touch.id) return;
  const done = touch;
  touch = null;
  clearTimeout(done.timer);
  if (done.long) return;
  const dx = event.clientX - done.x;
  const dy = event.clientY - done.y;
  if (done.moved) {
    if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx)) {
      const notches = Math.max(1, Math.min(5, Math.round(Math.abs(dy) / 90)));
      buzz();
      send({ do: "wheel", dy: dy > 0 ? notches : -notches });
    }
    return;
  }
  if (locked || !online || note === "nogame") return;
  ripple(event.clientX, event.clientY);
  buzz();
  const at = spot(event);
  if (!at || prefs.taps === "next") send({ do: "key", key: "enter" });
  else send({ do: "tap", x: at.x, y: at.y });
});

stage.addEventListener("pointercancel", () => {
  if (touch) clearTimeout(touch.timer);
  touch = null;
});

document.addEventListener("contextmenu", (event) => {
  if (event.target.id !== "photo-img") event.preventDefault();
});

let skipping = false;
let skipBeat = 0;

function setSkip(on) {
  skipping = on;
  $('[data-act="skip"]').classList.toggle("on", on);
  clearInterval(skipBeat);
  if (on) {
    post({ do: "hold", key: "ctrl", on: true });
    skipBeat = setInterval(() => !document.hidden && post({ do: "hold", key: "ctrl", on: true }), 400);
  } else {
    post({ do: "hold", key: "ctrl", on: false });
  }
}

const ACTIONS = {
  back: () => send({ do: "wheel", dy: 1 }),
  next: () => send({ do: "key", key: "enter" }),
  skip: () => setSkip(!skipping),
  menu: () => send({ do: "menu" }),
  keys: () => openSheet("#keys-sheet"),
  capture: () => openSheet("#capture-sheet"),
  more: () => openSheet("#more-sheet"),
};

for (const button of document.querySelectorAll("#bar button[data-act]")) {
  button.addEventListener("click", () => {
    buzz();
    ACTIONS[button.dataset.act]();
  });
}

function openSheet(id) {
  closeSheets();
  $(id).classList.add("open");
}

function closeSheets() {
  const open = document.querySelector(".sheet.open");
  if (!open) return false;
  open.classList.remove("open");
  document.activeElement && document.activeElement.blur && document.activeElement.blur();
  return true;
}

for (const button of document.querySelectorAll(".close")) button.addEventListener("click", closeSheets);

document.addEventListener("click", (event) => {
  const key = event.target.closest("[data-key]");
  if (!key) return;
  buzz();
  send({ do: "key", key: key.dataset.key });
});

$("#type-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const field = $("#type");
  const text = field.value;
  if (!text) return;
  buzz();
  if (/^[a-z0-9]$/i.test(text)) send({ do: "key", key: text.toLowerCase() });
  else send({ do: "text", text });
  field.value = "";
});

function showPrefs() {
  for (const group of document.querySelectorAll("[data-pref]")) {
    for (const button of group.children) button.classList.toggle("on", prefs[group.dataset.pref] === button.dataset.v);
  }
  app.classList.toggle("bare", !!prefs.bare);
  $("#tuck").title = T(prefs.bare ? "Show the buttons" : "Hide the buttons");
  requestAnimationFrame(fit);
}

for (const group of document.querySelectorAll("[data-pref]")) {
  group.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const changed = prefs[group.dataset.pref] !== button.dataset.v;
    prefs[group.dataset.pref] = button.dataset.v;
    save();
    showPrefs();
    if (!changed) return;
    if (group.dataset.pref === "quality") restartFrames();
    if (group.dataset.pref === "sound") prefs.sound === "on" ? wakeSound() : muteSound();
  });
}

const fullscreen = $("#fullscreen");
const root = document.documentElement;
const canFull = !!(root.requestFullscreen || root.webkitRequestFullscreen);
const standalone =
  navigator.standalone === true ||
  matchMedia("(display-mode: standalone)").matches ||
  matchMedia("(display-mode: fullscreen)").matches;
fullscreen.hidden = standalone;
fullscreen.addEventListener("click", () => {
  if (!canFull) {
    $("#home-help").hidden = !$("#home-help").hidden;
    return;
  }
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  } else {
    (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
  }
  closeSheets();
});

$("#hide-bar").addEventListener("click", () => {
  prefs.bare = true;
  save();
  closeSheets();
  showPrefs();
});

$("#tuck").addEventListener("click", () => {
  buzz();
  prefs.bare = !prefs.bare;
  save();
  showPrefs();
});

$("#cover-action").addEventListener("click", () => send({ do: "show" }));

const clip = { recording: false, since: 0, replay: false, beat: 0 };

function clock(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function setClip(state) {
  if (!state) return;
  const elapsed = (state.seconds || 0) * 1000;
  const drift = Math.abs(performance.now() - clip.since - elapsed);
  if (state.recording && (!clip.recording || drift > 1500)) clip.since = performance.now() - elapsed;
  clip.recording = !!state.recording;
  clip.replay = !!state.replay;
  if (clip.recording && !clip.beat) clip.beat = setInterval(showClip, 1000);
  if (!clip.recording && clip.beat) {
    clearInterval(clip.beat);
    clip.beat = 0;
  }
  showClip();
}

function showClip() {
  const time = clock((performance.now() - clip.since) / 1000);
  const button = $('[data-act="capture"]');
  button.classList.toggle("rec", clip.recording);
  button.querySelector(".label").textContent = clip.recording ? time : T("Capture");
  $('[data-cap="clip"]').classList.toggle("rec", clip.recording);
  $("#clip-label").textContent = T(clip.recording ? "Stop the clip" : "Record a clip");
  $("#clip-time").textContent = clip.recording ? time : T("Saved in Shiori on your PC");
  $('[data-cap="replay"]').hidden = !clip.replay;
  $("#tiles").classList.toggle("three", !clip.replay);
}

function flash() {
  const layer = $("#flash");
  layer.classList.remove("go");
  void layer.offsetWidth;
  layer.classList.add("go");
}

async function capture(what, tile) {
  tile.classList.add("busy");
  if (what === "shot") closeSheets();
  try {
    const answer = await fetch(`/capture?k=${encodeURIComponent(KEY)}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ what }),
    });
    if (answer.status === 403) return lock();
    const reply = await answer.json().catch(() => ({}));
    if (!answer.ok) {
      toast(T(what === "clip" ? "Couldn't record. Look at Shiori on your PC." : "No screenshot"));
    } else if (what === "shot") {
      flash();
      toast(T("Screenshot saved"));
    } else if (what === "clip") {
      setClip({ recording: reply.recording, seconds: 0, replay: clip.replay });
      toast(T(reply.recording ? "Recording a clip" : "Clip saved"));
    } else if (what === "replay") {
      toast(T("Saving the clip…"));
    }
  } catch {
    online = false;
    cover();
  } finally {
    tile.classList.remove("busy");
    refresh();
  }
}

for (const tile of document.querySelectorAll("[data-cap]")) {
  tile.addEventListener("click", () => {
    buzz();
    if (tile.dataset.cap === "photo") openPhoto();
    else if (!tile.classList.contains("busy")) capture(tile.dataset.cap, tile);
  });
}

const photo = $("#photo");
const picture = $("#photo-img");

function openPhoto() {
  closeSheets();
  picture.hidden = true;
  $("#photo-wait").hidden = false;
  photo.classList.add("open");
  picture.onload = () => {
    $("#photo-wait").hidden = true;
    picture.hidden = false;
  };
  picture.onerror = () => {
    closePhoto();
    toast(T("No screenshot"));
  };
  picture.src = `/photo?k=${encodeURIComponent(KEY)}&t=${Date.now()}`;
}

function closePhoto() {
  picture.onload = picture.onerror = null;
  picture.removeAttribute("src");
  picture.hidden = true;
  photo.classList.remove("open");
}

$("#photo-close").addEventListener("click", closePhoto);

async function refresh() {
  try {
    const answer = await fetch(`/state?k=${encodeURIComponent(KEY)}`, { cache: "no-store" });
    if (answer.status === 403) return lock();
    const state = await answer.json();
    $("#game-name").textContent = state.game || "Shiori";
    document.title = state.game || "Shiori";
    setClip(state.clip);
    if (skipping && state.holding !== "ctrl" && !document.hidden) post({ do: "hold", key: "ctrl", on: true });
  } catch {}
}

async function poll() {
  while (!locked) {
    if (!document.hidden) await refresh();
    await wait(3000);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden && skipping) setSkip(false);
  if (!document.hidden && sound.ctx && prefs.sound === "on") sound.ctx.resume().catch(() => {});
});

window.addEventListener("resize", fit);
new ResizeObserver(fit).observe(stage);

showPrefs();
cover();
if (!locked) {
  canStream ? streamFrames() : pump();
  poll();
}
