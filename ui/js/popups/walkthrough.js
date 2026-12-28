import { el } from "../dom.js";
import { invoke, listen, currentWindow } from "../tauri.js";
import { followTheme } from "./theme.js";
import { loadLanguage } from "../i18n.js";
import {
  choiceCount,
  nextChoice,
  raw,
  routeArt,
  routeId,
  say,
  secret,
  stepId,
  stepRow,
} from "../components/walkthrough.js";

const box = document.getElementById("guide");

let state = null;
let spoilers = false;
let english = true;
const asked = new Set();

function translateIfNeeded() {
  const saved = state?.found && state.walkthrough;
  if (!english || !saved || saved.translated || asked.has(state.key)) {
    return;
  }
  asked.add(state.key);
  invoke("walkthrough_translate", { key: state.key })
    .then(apply)
    .catch(() => {});
}

async function refresh() {
  state = await invoke("walkthrough_current").catch(() => null);
  render();
  translateIfNeeded();
}

async function apply(result) {
  if (result?.found) {
    state = { ...state, ...result };
    render();
  }
}

const mark = (id, done) => invoke("walkthrough_mark", { key: state.key, id, done }).then(apply);

function route(step) {
  const saved = state.walkthrough;
  const count = saved.routes.length;
  invoke("walkthrough_route", { key: state.key, route: (saved.route + step + count) % count }).then(
    apply,
  );
}

function undo() {
  const saved = state.walkthrough;
  const prefix = `${saved.route}-`;
  const last = [...saved.done].reverse().find((id) => id.startsWith(prefix));
  if (last) {
    mark(last, false);
  }
}

function header(title) {
  const bar = el(
    "div",
    { class: "guide-bar" },
    title,
    el(
      "button",
      { class: "guide-close", title: "Hide", onclick: () => invoke("toggle_walkthrough_overlay") },
      "×",
    ),
  );
  bar.addEventListener("pointerdown", (event) => {
    if (event.button === 0 && !event.target.closest("button")) {
      currentWindow().startDragging();
    }
  });
  return bar;
}

function grip() {
  const handle = el("div", { class: "guide-grip", title: "Drag to resize" });
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const from = {
      x: event.screenX,
      y: event.screenY,
      w: window.innerWidth,
      h: window.innerHeight,
    };
    let size = null;
    let queued = false;
    const send = (save) => size && invoke("walkthrough_resize", { ...size, save }).catch(() => {});
    const move = (e) => {
      size = { width: from.w + e.screenX - from.x, height: from.h + e.screenY - from.y };
      if (!queued) {
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          send(false);
        });
      }
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      send(true);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  });
  return handle;
}

const resizer = grip();

function render() {
  paint();
  box.append(resizer);
}

function paint() {
  if (!state?.key) {
    box.replaceChildren(
      header(el("b", {}, "Walkthrough")),
      el("p", { class: "muted" }, "Start a VN to see its walkthrough here."),
    );
    return;
  }
  if (!state.found) {
    box.replaceChildren(
      header(raw("b", {}, state.name || "")),
      el(
        "p",
        { class: "muted" },
        "No walkthrough found for this VN. Pick it on its page in Shiori.",
      ),
    );
    return;
  }

  const saved = state.walkthrough;
  const current = saved.routes[saved.route];
  const next = nextChoice(saved);
  const count = choiceCount(saved);
  const finished = saved.done.includes(routeId(saved.route));
  const nav = el(
    "div",
    { class: "guide-route" },
    el("button", { onclick: () => route(-1), title: "Previous route" }, "‹"),
    secret(
      "span",
      { class: `guide-route-name${finished ? " finished" : ""}` },
      say(saved, current.name, english),
      false,
    ),
    el("button", { onclick: () => route(1), title: "Next route" }, "›"),
    el("span", { class: "muted" }, `${count.done}/${count.total}`),
  );

  let start = next;
  if (start < 0) {
    start = current.steps.length;
  }
  let first = start;
  for (let i = start - 1; i >= 0; i--) {
    first = i;
    if (current.steps[i].kind === "save" || current.steps[i].kind === "heading") {
      break;
    }
    if (current.steps[i].kind === "choice") {
      first = i + 1;
      break;
    }
  }
  const rows = [];
  for (let i = first; i < current.steps.length; i++) {
    rows.push(
      stepRow(saved, saved.route, i, { spoilers, english, onMark: mark, current: i === next }),
    );
  }

  box.replaceChildren(
    ...[
      header(nav),
      routeArt(current),
      next < 0
        ? el(
            "p",
            { class: "muted guide-done" },
            finished ? "Route finished" : "Every choice of this route is ticked.",
          )
        : el("div", { class: "guide-steps" }, rows),
      el(
        "div",
        { class: "guide-actions" },
        el(
          "button",
          {
            class: "btn secondary small",
            onclick: undo,
            disabled: !saved.done.some((id) => id.startsWith(`${saved.route}-`)),
          },
          "Undo",
        ),
        next >= 0 &&
          el(
            "button",
            { class: "btn small", onclick: () => mark(stepId(saved.route, next), true) },
            "Done",
          ),
        next < 0 &&
          !finished &&
          el(
            "button",
            { class: "btn small", onclick: () => mark(routeId(saved.route), true) },
            "Mark this route as finished",
          ),
      ),
    ].filter(Boolean),
  );
}

function look(settings) {
  const alpha = Math.min(100, Math.max(0, Number(settings?.walkthrough_opacity ?? 90)));
  box.style.setProperty("--guide-a", String(alpha / 100));
  box.classList.toggle("see-through", alpha < 60);
  box.classList.toggle("hover-controls", !!settings?.walkthrough_hover_controls);
}

async function start() {
  await loadLanguage(await invoke("ui_language"));
  await followTheme();
  const settings = (await invoke("get_state")).settings;
  spoilers = !!settings.walkthrough_spoilers;
  english = settings.walkthrough_english !== false;
  look(settings);
  await listen("settings-changed", (event) => {
    look(event.payload);
    spoilers = !!event.payload?.walkthrough_spoilers;
    english = event.payload?.walkthrough_english !== false;
    translateIfNeeded();
    render();
  });
  await listen("walkthrough-changed", refresh);
  await listen("snapshot", (event) => {
    const key = event.payload?.detected ? event.payload.key : "";
    if (key !== (state?.key || "")) {
      refresh();
    }
  });
  refresh();
}

start();
