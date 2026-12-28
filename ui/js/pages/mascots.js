import { $, el, html, svg, template } from "../dom.js";
import { fileUrl, invoke, pickFile, pickFiles, pickSaveFile } from "../tauri.js";
import { register } from "../router.js";
import { store, subscribe } from "../store.js";
import { call, confirmButton, openDialog, toast, toggle } from "../ui.js";
import { t } from "../i18n.js";
import { platformHotkey } from "../components/hotkey-input.js";
import { discordButton } from "../components/discord-button.js";
import { githubButton } from "../components/github-button.js";
import { MASCOT_MAKER } from "../links.js";
import {
  applyBalloon,
  BALLOON_DEFAULT,
  BALLOON_PRESETS,
  balloonStyle,
  playBalloon,
  pointBalloon,
} from "../balloon-style.js";
import { isLinux } from "../os.js";

const TEMPLATE = await template("mascots");

const CUSTOM = "custom";

const LINE_FIELDS = [
  ["start", "When you start a VN", "{name} becomes the VN's title."],
  ["stop", "When you stop reading"],
  ["idle", "When you go idle"],
  ["back", "When you come back"],
  ["section", "New chapter or route", "{section} becomes its name."],
  ["screenshot", "After a screenshot"],
];

const LIST_FIELDS = [
  ["pokes", "When you click it"],
  ["chatter", "Now and then"],
  ["reading", "About the VN you're reading", "{name}: the VN · {total}: time on it · {session}: this session."],
];

const VOICE_MOMENTS = [
  ...LINE_FIELDS.map(([key, label]) => [key, label]),
  ["poke", "When you click it"],
  ["chatter", "Now and then"],
];

const CHATTER_MINUTES = [0, 1, 3, 5, 10, 15, 30];

const TURN_MODES = [
  ["random", "At random"],
  ["no_repeat", "At random, never twice in a row"],
  ["order", "In turn, in the list's order"],
];

const LINE_ORDERS = [
  ["shuffle", "Shuffled"],
  ["order", "In order"],
];

let linux_warned = false;
function warnLinux() {
  if (linux_warned) return;
  linux_warned = true;
  const answer = openDialog({
      title: "Not fully implemented",
      body: el(
        "p",
        { class: "muted" },
        t("Mascots are experimental on Linux and may crash the app.")
      ),
      actions: [
        { label: "Got it", value: true },
      ],
    });
  
  if (answer !== true) {
    return;
  }
}

function choice(list, current, onPick) {
  const select = el(
    "select",
    {},
    ...list.map(([value, label]) => el("option", { value, selected: value === current }, t(label))),
  );
  select.onchange = () => onPick(select.value);
  return select;
}

const PACK_EXTENSION = "shiorimascot";
const MASCOT_FILTERS = [
  { name: "Images or shared mascots", extensions: ["png", "webp", "gif", PACK_EXTENSION] },
];
const MASCOT_IMAGE_FILTERS = [{ name: "Images", extensions: ["png", "webp", "gif"] }];
const PACK_FILTERS = [{ name: "Shared mascot", extensions: [PACK_EXTENSION] }];
const AUDIO_FILTERS = [
  { name: "Audio", extensions: ["mp3", "wav", "ogg", "m4a", "opus", "flac"] },
];

let root;

const part = (id) => $(`[data-id="${id}"]`, root);

function build(container) {
  root = container;
  root.append(html(TEMPLATE));
  part("add").onclick = addMascot;
  part("new-folder").onclick = newFolder;
  part("discord-slot").append(discordButton({ label: "Share on Discord" }));
  part("maker-slot").append(githubButton({ label: "Make your mascot easily", url: MASCOT_MAKER }));
  subscribe("settings", () => root.classList.contains("active") && load());
}

const save = (changes) => call("update_settings", { changes });

function hideApps() {
  const chips = el("div", { class: "chips" });
  const picker = el("select", {});
  const current = () => store.settings.mascot_hide_apps || [];
  const keep = (apps) => {
    store.settings.mascot_hide_apps = apps;
    save({ mascot_hide_apps: apps });
    render();
  };

  const render = () => {
    chips.replaceChildren(
      ...current().map((exe) =>
        el(
          "span",
          { class: "chip" },
          exe,
          el("button", { title: "Remove", onclick: () => keep(current().filter((e) => e !== exe)) }, "✕"),
        ),
      ),
    );
  };

  const fill = async () => {
    const windows = await call("list_windows");
    const taken = new Set(current());
    const seen = new Set();
    const items = [el("option", { value: "" }, t("Add an open app…"))];
    for (const win of windows) {
      const exe = win.exe_path.split("\\").pop().toLowerCase();
      if (!exe || seen.has(exe) || taken.has(exe)) {
        continue;
      }
      seen.add(exe);
      items.push(el("option", { value: exe }, `${win.title}  —  ${exe}`));
    }
    picker.replaceChildren(...items);
  };
  picker.onmousedown = fill;
  picker.onfocus = fill;
  picker.onchange = () => {
    if (picker.value) {
      keep([...current(), picker.value]);
      picker.value = "";
      fill();
    }
  };

  render();
  fill();
  return [
    el("div", { class: "field" }, el("span", {}, "Hide them over these apps"), picker),
    chips,
    el(
      "div",
      { class: "hint-text" },
      "When one of these is the window in front, the mascots turn invisible and come back when you switch.",
    ),
  ];
}

function options() {
  const settings = store.settings;
  const backToCorner = el("button", { class: "btn secondary" }, "Put them back in the corner");
  backToCorner.onclick = () => save({ mascot_positions: {}, mascot_pos: null });

  const chatter = el(
    "select",
    {},
    ...CHATTER_MINUTES.map((minutes) =>
      el(
        "option",
        { value: minutes, selected: minutes === (settings.mascot_chatter_minutes || 0) },
        minutes ? t("Every {n} min", { n: minutes }) : t("Never"),
      ),
    ),
  );
  chatter.onchange = () => save({ mascot_chatter_minutes: Number(chatter.value) });

  const volume = el("input", {
    type: "range",
    min: 0,
    max: 100,
    step: 5,
    value: settings.mascot_voice_volume ?? 80,
  });
  const volumeLabel = el("span", { class: "muted", style: { width: "44px", textAlign: "right" } });
  const showVolume = () =>
    (volumeLabel.textContent = Number(volume.value) ? `${volume.value}%` : t("Off"));
  volume.oninput = showVolume;
  volume.onchange = () => save({ mascot_voice_volume: Number(volume.value) });
  showVolume();

  const clickKey = platformHotkey("mascot", settings.mascot_click_hotkey, (value) => 
    save({ mascot_click_hotkey: value }),
  );

  const group = (title, ...children) =>
    el("section", { class: "option-group" }, el("div", { class: "option-group-title" }, title), ...children);

  return [
    group(
      "Talking",
      toggle("Speech balloons", settings.mascot_talk, (on) => save({ mascot_talk: on })),
      toggle(
        "Clicks go through the balloon",
        !!settings.mascot_balloon_click_through,
        (on) => save({ mascot_balloon_click_through: on }),
        "So you don't close it by accident when it pops up where you click.",
      ),
      el("div", { class: "field" }, el("span", {}, "Talk on their own"), chatter),
      el("div", { class: "hint-text" }, "After this long without saying anything."),
      el(
        "div",
        { class: "field" },
        el("span", {}, "Who talks"),
        choice(TURN_MODES, settings.mascot_turns || "random", (value) => save({ mascot_turns: value })),
      ),
      el("div", { class: "hint-text" }, "When several mascots are out. Clicking one always makes that one talk."),
      el(
        "div",
        { class: "field" },
        el("span", {}, "Order of the lines"),
        choice(LINE_ORDERS, settings.mascot_line_order || "shuffle", (value) => save({ mascot_line_order: value })),
      ),
      el(
        "div",
        { class: "hint-text" },
        "Shuffled never says the same line twice in a row. Sounds and pictures follow their line.",
      ),
      el("div", { class: "field" }, el("span", {}, "Voice volume"), el("div", { class: "row" }, volume, volumeLabel)),
      el("div", { class: "hint-text" }, "For the sounds you give a mascot with “Voices…”."),
    ),
    group(
      "On the desktop",
      toggle(
        "Keep them above other windows",
        settings.mascot_topmost,
        (on) => save({ mascot_topmost: on }),
        "Off: they stay on the desktop, behind your windows.",
      ),
      el("div", { class: "field" }, el("span", {}, "Key to switch clicks on or off"), clickKey),
      el(
        "div",
        { class: "hint-text" },
        "Works everywhere, even in a game: every mascot lets clicks go through, or becomes clickable " +
          "again. Handy if you play with the mascots on screen. Each mascot also has its own “View only”.",
      ),
      el("div", { class: "row" }, backToCorner),
    ),
    group(
      "When to hide them",
      toggle(
        "Hide them over fullscreen apps",
        settings.mascot_hide_fullscreen,
        (on) => save({ mascot_hide_fullscreen: on }),
        "Movies, videos, games… except the VN you're reading.",
      ),
      ...hideApps(),
    ),
  ];
}

async function load({ fresh = false } = {}) {
  if (isLinux) warnLinux();
  const [items, personalities, aiReady] = await Promise.all([
    call("list_mascots"),
    call("mascot_personalities"),
    fresh || !part("options").childElementCount ? call("cutout_ready") : null,
  ]);
  part("enabled").replaceChildren(
    toggle("Show on desktop", store.settings.mascot_enabled, (on) => save({ mascot_enabled: on })),
  );
  if (aiReady !== null) {
    part("options").replaceChildren(...options(), ...(aiReady ? [cutoutRow()] : []));
  }
  renderGrid(items, personalities);
}

const MASCOT_DRAG = "application/x-shiori-mascot";
let openFolder = null;
let dragging = null;
let rootTokens = [];

const folders = () => (Array.isArray(store.settings.mascot_folders) ? store.settings.mascot_folders : []);
const rootOrder = () => (Array.isArray(store.settings.mascot_order) ? store.settings.mascot_order : []);

function saveFolders(list) {
  store.settings.mascot_folders = list;
  return save({ mascot_folders: list });
}

function saveRootOrder(list) {
  store.settings.mascot_order = list;
  return save({ mascot_order: list });
}

const folderOf = (id) => folders().find((folder) => folder.items.includes(id)) || null;

function moveTo(ids, folderId) {
  const moving = new Set(ids);
  const list = folders().map((folder) => ({
    ...folder,
    items: [
      ...folder.items.filter((id) => !moving.has(id)),
      ...(folder.id === folderId ? [...moving] : []),
    ],
  }));
  return saveFolders(list);
}

function placed(list, token, target, after) {
  const rest = list.filter((entry) => entry !== token);
  const at = rest.indexOf(target);
  if (at < 0) {
    return list;
  }
  rest.splice(after ? at + 1 : at, 0, token);
  return rest;
}

function sortByOrder(tokens, order) {
  const rank = (token, index) => {
    const at = order.indexOf(token);
    return at < 0 ? order.length + index : at;
  };
  return tokens
    .map((token, index) => [token, rank(token, index)])
    .sort((a, b) => a[1] - b[1])
    .map(([token]) => token);
}

function clearDrop(node) {
  node.classList.remove("drop-here", "drop-before", "drop-after");
}

function sortable(node, token, scope) {
  node.setAttribute("draggable", "true");
  node.addEventListener("dragstart", (event) => {
    dragging = token;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(MASCOT_DRAG, token);
    node.classList.add("dragging");
  });
  node.addEventListener("dragend", () => {
    dragging = null;
    node.classList.remove("dragging");
    root.querySelectorAll(".drop-here, .drop-before, .drop-after").forEach(clearDrop);
  });
  const zone = (event) => {
    const box = node.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    if (token.startsWith("f:") && dragging?.startsWith("m:")) {
      return "into";
    }
    return x < 0.5 ? "before" : "after";
  };
  node.addEventListener("dragover", (event) => {
    if (!dragging || dragging === token) {
      return;
    }
    event.preventDefault();
    clearDrop(node);
    node.classList.add({ into: "drop-here", before: "drop-before", after: "drop-after" }[zone(event)]);
  });
  node.addEventListener("dragleave", (event) => !node.contains(event.relatedTarget) && clearDrop(node));
  node.addEventListener("drop", (event) => {
    clearDrop(node);
    const moved = dragging;
    if (!moved || moved === token) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const where = zone(event);
    if (where === "into") {
      moveTo([moved.slice(2)], token.slice(2));
    } else if (scope === "root") {
      saveRootOrder(placed(rootTokens, moved, token, where === "after"));
    } else {
      const ids = placed(
        folders().find((folder) => folder.id === scope)?.items || [],
        moved.slice(2),
        token.slice(2),
        where === "after",
      );
      saveFolders(folders().map((folder) => (folder.id === scope ? { ...folder, items: ids } : folder)));
    }
  });
}

function dropTarget(node, folderId) {
  node.addEventListener("dragover", (event) => {
    if (dragging?.startsWith("m:")) {
      event.preventDefault();
      node.classList.add("drop-here");
    }
  });
  node.addEventListener("dragleave", (event) => !node.contains(event.relatedTarget) && node.classList.remove("drop-here"));
  node.addEventListener("drop", (event) => {
    node.classList.remove("drop-here");
    if (dragging?.startsWith("m:")) {
      event.preventDefault();
      moveTo([dragging.slice(2)], folderId);
    }
  });
}

function renderGrid(items, personalities) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const folder = openFolder && folders().find((entry) => entry.id === openFolder);
  if (!folder) {
    openFolder = null;
  }
  const bar = part("folder-bar");
  bar.hidden = !folder;
  if (folder) {
    const inside = folder.items.filter((id) => byId.has(id)).map((id) => byId.get(id));
    bar.replaceChildren(...folderBar(folder, inside));
    part("grid").replaceChildren(
      ...(inside.length
        ? inside.map((item) => card(item, personalities, folder.id))
        : [el("p", { class: "muted mascot-folder-empty" }, "Drag mascots here from the main page, or add new ones while this folder is open.")]),
    );
    return;
  }
  const filed = new Set(folders().flatMap((entry) => entry.items));
  const tokens = [
    ...folders().map((entry) => `f:${entry.id}`),
    ...items.filter((item) => !filed.has(item.id)).map((item) => `m:${item.id}`),
  ];
  rootTokens = sortByOrder(tokens, rootOrder());
  part("grid").replaceChildren(
    ...rootTokens.map((token) => {
      const id = token.slice(2);
      if (token.startsWith("m:")) {
        return card(byId.get(id), personalities, "root");
      }
      const entry = folders().find((one) => one.id === id);
      return folderCard(entry, entry.items.filter((one) => byId.has(one)).map((one) => byId.get(one)));
    }),
  );
}

function folderIcon() {
  const box = svg("svg", { viewBox: "0 0 24 24", class: "mascot-folder-icon", "aria-hidden": "true" });
  box.append(svg("path", { d: "M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }));
  return box;
}

function folderCard(folder, inside) {
  const open = () => {
    openFolder = folder.id;
    load();
  };
  const shown = inside.filter((item) => item.shown).length;
  const thumbs = inside.slice(0, 4).map((item) => el("img", { src: pictureOf(item), alt: "", draggable: "false" }));
  const node = el(
    "div",
    {
      class: `mascot-card mascot-folder ${shown ? "on" : ""}`,
      role: "button",
      tabindex: "0",
      onclick: open,
      onkeydown: (event) => event.key === "Enter" && event.target === event.currentTarget && open(),
    },
    el("div", { class: `mascot-pic folder-pics n${thumbs.length}` }, ...(thumbs.length ? thumbs : [folderIcon()])),
    el(
      "div",
      { class: "mascot-foot" },
      folderIcon(),
      el(
        "div",
        { class: "mascot-meta" },
        el("b", {}, folder.name),
        el(
          "span",
          { class: "small-text" },
          shown
            ? t("{shown} of {count} on your desktop", { shown, count: inside.length })
            : t(inside.length === 1 ? "1 mascot" : "{count} mascots", { count: inside.length }),
        ),
      ),
    ),
  );
  sortable(node, `f:${folder.id}`, "root");
  return node;
}

function folderBar(folder, inside) {
  const back = el("button", { class: "btn secondary small mascot-folder-back" }, "← All mascots");
  back.onclick = () => {
    openFolder = null;
    load();
  };
  dropTarget(back, null);

  const name = el("input", { type: "text", maxlength: 40, class: "mascot-folder-name", "aria-label": t("Folder name") });
  name.value = folder.name;
  name.onchange = () => {
    const value = name.value.trim();
    if (!value) {
      name.value = folder.name;
      return;
    }
    saveFolders(folders().map((entry) => (entry.id === folder.id ? { ...entry, name: value } : entry)));
  };
  name.onkeydown = (event) => event.key === "Enter" && name.blur();

  const anyOff = inside.some((item) => !item.shown);
  const all = el("button", { class: "btn secondary small" }, anyOff ? "Show all" : "Hide all");
  all.disabled = !inside.length;
  all.onclick = async () => {
    for (const item of inside) {
      if (item.shown !== anyOff) {
        await call("show_mascot", { id: item.id, shown: anyOff });
      }
    }
    load();
  };

  const remove = el("button", { class: "btn danger small", title: t("The mascots inside go back to the main page.") });
  confirmButton(remove, "Delete folder", async () => {
    openFolder = null;
    await saveFolders(folders().filter((entry) => entry.id !== folder.id));
  });

  const others = folders()
    .filter((entry) => entry.id !== folder.id)
    .map((entry) => {
      const chip = el("button", { class: "btn secondary small mascot-folder-chip" }, folderIcon(), entry.name);
      chip.onclick = () => {
        openFolder = entry.id;
        load();
      };
      dropTarget(chip, entry.id);
      return chip;
    });

  return [
    back,
    el("label", { class: "mascot-folder-title" }, folderIcon(), name),
    all,
    remove,
    others.length ? el("div", { class: "mascot-folder-chips" }, ...others) : null,
  ];
}

async function askFolderName() {
  const input = el("input", { type: "text", maxlength: 40, style: { width: "100%", boxSizing: "border-box" } });
  const answer = await openDialog({
    title: "New folder",
    body: el("div", { class: "line-fields" }, input),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Create", value: "save" },
    ],
    onOpen: (finish) => {
      input.focus();
      input.addEventListener("keydown", (event) => event.key === "Enter" && finish("save"));
    },
  });
  const name = input.value.trim();
  return answer === "save" && name ? name : null;
}

async function newFolder() {
  const name = await askFolderName();
  if (!name) {
    return;
  }
  const id = `f${Date.now().toString(36)}`;
  openFolder = id;
  await saveFolders([...folders(), { id, name, items: [] }]);
}

function folderPicker(item) {
  const select = el(
    "select",
    {},
    el("option", { value: "" }, "None"),
    ...folders().map((folder) => el("option", { value: folder.id, selected: folderOf(item.id)?.id === folder.id }, folder.name)),
  );
  select.onchange = () => moveTo([item.id], select.value || null);
  return select;
}

function cutoutRow() {
  const remove = el("button", { class: "btn danger small" });
  confirmButton(remove, "Remove", async () => {
    await call("remove_cutout");
    load({ fresh: true });
  });
  return el(
    "section",
    { class: "option-group" },
    el("div", { class: "field" }, el("span", {}, "AI model for cutouts (185 MB)"), remove),
  );
}

const GEAR =
  "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z";

const pictureChanged = {};

function pictureOf(item) {
  const fresh = pictureChanged[item.id] ? `?v=${pictureChanged[item.id]}` : "";
  return item.built_in ? "assets/mascot.png" : fileUrl(item.file) + fresh;
}

function gearIcon() {
  const box = svg("svg", { viewBox: "0 0 24 24", class: "mascot-gear", "aria-hidden": "true" });
  box.append(svg("path", { d: GEAR }));
  return box;
}

function card(item, personalities, scope = "root") {
  const picture = el("img", { src: pictureOf(item), alt: "", draggable: "false" });
  const flip = () => call("show_mascot", { id: item.id, shown: !item.shown });

  const settings = el("button", { class: "mascot-settings", title: "Settings", "aria-label": "Settings" }, gearIcon());
  settings.onclick = (event) => {
    event.stopPropagation();
    mascotSettings(item, personalities);
  };

  const node = el(
    "div",
    {
      class: `mascot-card ${item.shown ? "on" : ""}`,
      role: "button",
      tabindex: "0",
      onclick: flip,
      onkeydown: (event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) {
          flip();
        }
      },
    },
    el("div", { class: "mascot-pic" }, picture),
    el(
      "div",
      { class: "mascot-foot" },
      el(
        "div",
        { class: "mascot-meta" },
        el("b", {}, item.name),
        el("span", { class: "small-text" }, item.shown ? "On your desktop" : "Click to show"),
      ),
      settings,
    ),
  );
  sortable(node, `m:${item.id}`, scope);
  return node;
}

const STUDIO_TOOLS = [
  ["general", "General", "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"],
  ["bubble", "Bubble", "M21 11.5a8.4 8.4 0 0 1-9 8.5 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7A8.4 8.4 0 0 1 4 11.5 8.5 8.5 0 0 1 12.5 3h.5a8.5 8.5 0 0 1 8 8z"],
  ["voices", "Voices & pictures", "M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z"],
  ["preview", "Preview", "M6 4l14 8-14 8z"],
];

const STUDIO_BACKGROUNDS = [
  ["checker", "Checkered"],
  ["dark", "Dark"],
  ["light", "Light"],
  ["desktop", "Desktop"],
];

function strokeIcon(d) {
  const box = svg("svg", { viewBox: "0 0 24 24", class: "studio-icon", "aria-hidden": "true" });
  box.append(svg("path", { d }));
  return box;
}

function mascotSettings(item, personalities) {
  return new Promise((resolve) => {
    const studio = el("dialog", { class: "mascot-studio" });
    let tool = "general";
    let zoom = 1;
    let shown = item.shown;
    let fitted = false;

    const picture = el("img", { class: "studio-picture", src: pictureOf(item), alt: "", draggable: "false" });
    const sampleText = t("Hi! This is how I'll talk to you while you read.");
    const words = el("span", { class: "balloon-text" }, sampleText);
    const bubble = el("div", { class: "balloon to-right" }, words);
    const figure = el("div", { class: "studio-figure" }, picture);
    const stage = el("div", { class: "studio-stage" }, figure, bubble);
    let areas = new Map();
    let base = null;
    let shape = null;
    let swapping = false;
    const areaOf = (sprite) => {
      const key = sprite || "";
      if (!areas.has(key)) {
        const src = sprite ? fileUrl(sprite) : pictureOf(item);
        areas.set(
          key,
          visibleArea(src).then((area) => area || call("mascot_area", { id: item.id, sprite: sprite || null }).catch(() => null)),
        );
      }
      return areas.get(key);
    };
    const canvas = el("div", { class: "studio-canvas", tabindex: "-1" }, stage);

    let draft = balloonStyle(store.settings, item.id);
    let bubbleTimer = null;
    const writeBubble = async () => {
      bubbleTimer = null;
      const balloons = { ...(store.settings.mascot_balloons || {}) };
      if (sameStyle(draft, BALLOON_DEFAULT)) {
        delete balloons[item.id];
      } else {
        balloons[item.id] = draft;
      }
      store.settings.mascot_balloons = balloons;
      await call("update_settings", { changes: { mascot_balloons: balloons } });
    };
    const saveBubble = () => {
      clearTimeout(bubbleTimer);
      bubbleTimer = setTimeout(writeBubble, 400);
    };

    let onBubbleMoved = () => {};
    const placeBubble = draggableBubble(
      bubble,
      figure,
      stage,
      () => draft.pos,
      (pos) => {
        draft.pos = pos;
        onBubbleMoved();
        saveBubble();
      },
    );
    applyBalloon(bubble, draft);

    const zoomLabel = el("button", { class: "studio-zoom-label", title: "Actual size" });
    const sizeStatus = el("span", { class: "muted small-text" });
    const baseRatio = () => (base ? (base.area[2] * base.width) / (base.area[3] * base.height) : 0.5);
    const layout = () => {
      const height = item.height * zoom;
      const width = height * baseRatio();
      figure.style.width = `${width}px`;
      figure.style.height = `${height}px`;
      picture.style.visibility = shape ? "" : "hidden";
      if (!shape) {
        return;
      }
      const [x, y, w, h] = shape.area;
      const pictureHeight = height / h;
      const pictureWidth = (pictureHeight * shape.width) / shape.height;
      const left = shape.centered ? (width - w * pictureWidth) / 2 - x * pictureWidth : -x * pictureWidth;
      picture.style.width = `${pictureWidth}px`;
      picture.style.height = `${pictureHeight}px`;
      picture.style.left = `${left}px`;
      picture.style.top = `${-y * pictureHeight}px`;
    };
    const paintZoom = () => {
      layout();
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
      sizeStatus.textContent = t("{size}px on the desktop", { size: item.height });
      requestAnimationFrame(placeBubble);
    };
    const setZoom = (value) => {
      zoom = Math.min(4, Math.max(0.1, value));
      paintZoom();
    };
    const fit = () => {
      const room = Math.min((canvas.clientHeight - 140) / item.height, (canvas.clientWidth - 140) / (item.height * baseRatio()));
      setZoom(Math.min(1, room));
      canvas.scrollTo(0, 0);
    };
    const firstFit = () => {
      if (!fitted && studio.open && base) {
        fitted = true;
        fit();
      }
    };
    const measure = async () => {
      const sprite = picture.dataset.sprite || null;
      const src = picture.src;
      const size = { width: picture.naturalWidth || 1, height: picture.naturalHeight || 1 };
      if (!sprite) {
        base = { area: (await areaOf(null)) || [0, 0, 1, 1], ...size };
      } else if (!base) {
        return;
      }
      if (picture.src !== src) {
        return;
      }
      if (!sprite) {
        shape = { ...base, centered: false };
      } else {
        const same = Math.abs(size.width / size.height - base.width / base.height) < 0.01 * (base.width / base.height);
        shape = same
          ? { area: base.area, ...size, centered: false }
          : { area: (await areaOf(sprite)) || [0, 0, 1, 1], ...size, centered: true };
        if (picture.src !== src) {
          return;
        }
      }
      layout();
      firstFit();
      requestAnimationFrame(placeBubble);
      if (swapping) {
        swapping = false;
        animateSwap();
      }
    };
    picture.addEventListener("load", measure);

    const SWAPS = ["hop", "swap-dissolve", "swap-bounce", "swap-pop"];
    const animateSwap = () => {
      picture.classList.remove(...SWAPS);
      const effect = store.settings.mascot_sprite_effects?.[item.id] || "dissolve";
      if (effect === "none") {
        return;
      }
      void picture.offsetWidth;
      picture.classList.add(`swap-${effect}`);
    };
    picture.addEventListener("animationend", () => picture.classList.remove(...SWAPS));
    const swapPicture = (path) => {
      const src = path ? fileUrl(path) : pictureOf(item);
      if (path) {
        picture.dataset.sprite = path;
      } else {
        delete picture.dataset.sprite;
      }
      if (picture.getAttribute("src") === src) {
        animateSwap();
        return;
      }
      swapping = true;
      picture.src = src;
    };

    let pinned = null;
    let onPinChange = () => {};
    let media = { voices: {}, sprites: {} };
    let stripItems = [];
    const viewingName = el("span", { class: "studio-viewing-name" });
    const viewingBack = el(
      "button",
      { class: "studio-viewing-back", title: "Back to its usual look", "aria-label": "Back to its usual look" },
      "✕",
    );
    const viewing = el("div", { class: "studio-viewing", hidden: true }, viewingName, viewingBack);
    const strip = el("div", { class: "studio-strip", hidden: true });
    const stripLabel = (entry) => (entry.path ? `${t(momentLabel(entry.moment))} · ${entry.index + 1}` : t("Usual look"));
    const paintStrip = () => {
      for (const node of strip.children) {
        const on = (node.dataset.path || "") === (pinned?.path || "");
        node.classList.toggle("on", on);
        if (on && strip.scrollWidth > strip.clientWidth) {
          node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
        }
      }
    };
    const pin = (entry) => {
      pinned = entry?.path ? entry : null;
      viewing.hidden = !pinned;
      if (pinned) {
        viewingName.textContent = stripLabel(pinned);
      }
      paintStrip();
      onPinChange();
      if (!talkTimer && (picture.dataset.sprite || "") !== (pinned?.path || "")) {
        swapPicture(pinned?.path || null);
      }
    };
    viewingBack.onclick = () => pin(null);
    const renderStrip = () => {
      stripItems = [{ path: "", moment: "", index: 0 }];
      for (const [moment] of VOICE_MOMENTS) {
        (media.sprites?.[moment] || []).forEach((path, index) => stripItems.push({ path, moment, index }));
      }
      strip.hidden = stripItems.length < 2;
      strip.replaceChildren(
        ...stripItems.map((entry) => {
          const label = stripLabel(entry);
          const button = el(
            "button",
            { class: "strip-item", "data-path": entry.path, title: label, "aria-label": label },
            el(
              "span",
              { class: "strip-pic" },
              el("img", { src: entry.path ? fileUrl(entry.path) : pictureOf(item), alt: "", draggable: "false", loading: "lazy" }),
            ),
            el("span", { class: "strip-name" }, entry.path ? `${entry.index + 1} · ${t(momentLabel(entry.moment))}` : label),
          );
          button.onclick = () => pin(entry.path ? entry : null);
          return button;
        }),
      );
      paintStrip();
    };
    const stepStrip = (step) => {
      if (stripItems.length < 2) {
        return;
      }
      const at = stripItems.findIndex((entry) => entry.path === (pinned?.path || ""));
      const next = stripItems[(Math.max(0, at) + step + stripItems.length) % stripItems.length];
      pin(next.path ? next : null);
    };
    const loadMedia = async () => {
      const [voices, sprites] = await Promise.all([
        call("mascot_voices", { id: item.id }),
        call("mascot_sprites", { id: item.id }),
      ]);
      media = { voices: voices || {}, sprites: sprites || {} };
      if (pinned && !Object.values(media.sprites).flat().includes(pinned.path)) {
        pin(null);
      }
      renderStrip();
      return media;
    };
    const studioHooks = {
      reload: loadMedia,
      pin,
      pinned: () => pinned,
      onPinned: (fn) => (onPinChange = fn),
      replay: animateSwap,
    };

    const zoomOut = el("button", { class: "studio-tool-btn", title: "Zoom out" }, "−");
    zoomOut.onclick = () => setZoom(zoom / 1.2);
    const zoomIn = el("button", { class: "studio-tool-btn", title: "Zoom in" }, "+");
    zoomIn.onclick = () => setZoom(zoom * 1.2);
    zoomLabel.onclick = () => setZoom(1);
    const fitButton = el("button", { class: "studio-tool-btn wide" }, "Fit");
    fitButton.onclick = fit;

    let background = "checker";
    try {
      background = localStorage.getItem("mascot-studio-bg") || "checker";
    } catch {}
    const paintBackground = () => {
      canvas.dataset.bg = background;
      backgrounds.forEach((button) => button.classList.toggle("on", button.dataset.bg === background));
    };
    const backgrounds = STUDIO_BACKGROUNDS.map(([key, label]) => {
      const button = el("button", { class: `studio-swatch ${key}`, title: label, "data-bg": key });
      button.onclick = () => {
        background = key;
        paintBackground();
        try {
          localStorage.setItem("mascot-studio-bg", key);
        } catch {}
      };
      return button;
    });
    paintBackground();

    const zoomBar = el(
      "div",
      { class: "studio-zoombar" },
      zoomOut,
      zoomLabel,
      zoomIn,
      fitButton,
      el("span", { class: "studio-sep" }),
      ...backgrounds,
      el("span", { class: "studio-sep" }),
      sizeStatus,
    );

    canvas.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey) {
          return;
        }
        event.preventDefault();
        setZoom(zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
      },
      { passive: false },
    );

    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 && event.button !== 1) {
        return;
      }
      if (event.target.closest(".balloon")) {
        return;
      }
      event.preventDefault();
      const startX = event.clientX;
      const startY = event.clientY;
      const left = canvas.scrollLeft;
      const top = canvas.scrollTop;
      stage.setPointerCapture(event.pointerId);
      stage.classList.add("panning");
      const move = (e) => {
        canvas.scrollLeft = left - (e.clientX - startX);
        canvas.scrollTop = top - (e.clientY - startY);
      };
      const up = () => {
        stage.classList.remove("panning");
        stage.removeEventListener("pointermove", move);
        stage.removeEventListener("pointerup", up);
        stage.removeEventListener("pointercancel", up);
      };
      stage.addEventListener("pointermove", move);
      stage.addEventListener("pointerup", up);
      stage.addEventListener("pointercancel", up);
    });

    let talkTimer = null;
    const stopTalking = () => {
      clearTimeout(talkTimer);
      clearInterval(bubble._typing);
      talkTimer = null;
      studio.classList.remove("talking");
      bubble.style.removeProperty("width");
      bubble.style.removeProperty("height");
      words.textContent = sampleText;
      if ((picture.dataset.sprite || "") !== (pinned?.path || "")) {
        swapPicture(pinned?.path || null);
      }
      requestAnimationFrame(placeBubble);
    };
    const playLine = (line) => {
      clearTimeout(talkTimer);
      studio.classList.add("talking");
      if ((line.sprite || "") !== (picture.dataset.sprite || "")) {
        swapPicture(line.sprite || null);
      } else {
        picture.classList.remove(...SWAPS);
        void picture.offsetWidth;
        picture.classList.add("hop");
      }
      playBalloon(bubble, words, line.text, draft);
      requestAnimationFrame(placeBubble);
      if (line.voice && !line.desktop) {
        playPreview(line.voice, item.id);
      }
      talkTimer = setTimeout(stopTalking, 6000);
    };

    const nameTitle = el("b", { class: "studio-name" }, t(item.name));

    const showButton = el("button", { class: "btn small" });
    const paintShow = () => {
      showButton.textContent = t(shown ? "Take it off the desktop" : "Put it on the desktop");
      showButton.classList.toggle("secondary", shown);
    };
    showButton.onclick = () => {
      shown = !shown;
      item.shown = shown;
      paintShow();
      call("show_mascot", { id: item.id, shown });
    };
    paintShow();

    const share = el("button", { class: "btn secondary small" }, "Share…");
    share.onclick = () => shareMascot(item);

    const close = () => {
      if (!studio.open) {
        return;
      }
      if (bubbleTimer) {
        clearTimeout(bubbleTimer);
        writeBubble();
      }
      stopPreview();
      clearTimeout(talkTimer);
      studio.close();
    };

    const done = el("button", { class: "btn small" }, "Done");
    done.onclick = close;
    const back = el("button", { class: "studio-back", title: "Go back", "aria-label": "Go back" }, "←");
    back.onclick = close;

    const topbar = el(
      "header",
      { class: "studio-top" },
      back,
      el("div", { class: "studio-heading" }, nameTitle, el("span", { class: "muted small-text" }, "Mascot editor")),
      el("div", { class: "row studio-actions" }, share, showButton, done),
    );

    const panelTitle = el("h3", { class: "studio-panel-title" });
    const panelBody = el("div", { class: "studio-panel-body" });
    const panel = el("aside", { class: "studio-panel" }, panelTitle, panelBody);

    const railButtons = STUDIO_TOOLS.map(([key, label, icon]) => {
      const button = el("button", { class: "studio-rail-btn", title: label, "data-tool": key }, strokeIcon(icon), el("span", {}, label));
      button.onclick = () => pick(key);
      return button;
    });
    const rail = el("nav", { class: "studio-rail" }, ...railButtons);

    const panels = {
      general: () =>
        generalPanel(item, personalities, {
          rename: (value) => (nameTitle.textContent = value),
          resize: () => paintZoom(),
          pictureChanged: () => {
            areas = new Map();
            base = null;
            pinned = null;
            viewing.hidden = true;
            delete picture.dataset.sprite;
            picture.src = pictureOf(item);
            renderStrip();
          },
          removed: close,
        }),
      bubble: () =>
        bubblePanel({
          bubble,
          words,
          sampleText,
          getDraft: () => draft,
          setDraft: (value) => {
            draft = value;
            applyBalloon(bubble, draft);
            placeBubble();
            saveBubble();
          },
          reset: async () => {
            clearTimeout(bubbleTimer);
            const balloons = { ...(store.settings.mascot_balloons || {}) };
            delete balloons[item.id];
            store.settings.mascot_balloons = balloons;
            await call("update_settings", { changes: { mascot_balloons: balloons } });
            draft = balloonStyle(store.settings, item.id);
            applyBalloon(bubble, draft);
            placeBubble();
            pick("bubble");
          },
          placeBubble,
          onMoved: (fn) => (onBubbleMoved = fn),
        }),
      voices: () => voicesPanel(item, studioHooks),
      preview: () => previewPanel(item, playLine),
    };

    function pick(key) {
      tool = key;
      studio.dataset.tool = key;
      railButtons.forEach((button) => button.classList.toggle("on", button.dataset.tool === key));
      panelTitle.textContent = t(STUDIO_TOOLS.find(([id]) => id === key)[1]);
      onBubbleMoved = () => {};
      onPinChange = () => {};
      stopPreview();
      stopTalking();
      panelBody.replaceChildren(panels[key]());
      panelBody.scrollTop = 0;
      requestAnimationFrame(placeBubble);
    }

    studio.append(
      topbar,
      el(
        "div",
        { class: "studio-body" },
        rail,
        el("div", { class: "studio-work" }, el("div", { class: "studio-view" }, canvas, zoomBar, viewing), strip),
        panel,
      ),
    );

    studio.addEventListener("keydown", (event) => {
      if (event.target.closest("input, textarea, select")) {
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        stepStrip(event.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) {
        return;
      }
      const actions = { "0": fit, "1": () => setZoom(1), "=": () => setZoom(zoom * 1.2), "+": () => setZoom(zoom * 1.2), "-": () => setZoom(zoom / 1.2) };
      if (actions[event.key]) {
        event.preventDefault();
        actions[event.key]();
      }
    });
    studio.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    studio.addEventListener("close", () => {
      studio.remove();
      resolve();
      load();
    });

    document.body.append(studio);
    studio.showModal();
    canvas.focus({ preventScroll: true });
    pick(tool);
    paintZoom();
    firstFit();
    loadMedia();
  });
}

function generalPanel(item, personalities, hooks) {
  const name = el("input", { type: "text", maxlength: 60 });
  name.value = t(item.name);
  name.onchange = async () => {
    const value = name.value.trim();
    if (!value) {
      name.value = t(item.name);
      return;
    }
    if (value !== t(item.name)) {
      await call("rename_mascot", { id: item.id, name: value });
      item.name = value;
      hooks.rename(value);
    }
  };
  name.onkeydown = (event) => {
    if (event.key === "Enter") {
      name.blur();
    }
  };

  const sizeLabel = el("span", { class: "muted" }, `${item.height}px`);
  const size = el("input", { type: "range", min: 120, max: 1200, step: 10, value: item.height });
  size.oninput = () => {
    sizeLabel.textContent = `${size.value}px`;
    item.height = Number(size.value);
    hooks.resize();
  };
  size.onchange = () => {
    item.height = Number(size.value);
    call("set_mascot_size", { id: item.id, height: item.height });
  };

  const personality = el("select", {});
  const editLines = el("button", { class: "btn secondary small" });
  const paintLines = () => {
    const id = personality.value;
    editLines.textContent = t(id === CUSTOM ? "Write its lines…" : isPreset(id) ? "Edit preset…" : "See its lines");
  };
  const refreshChoices = () => {
    if (isPreset(item.personality) && !presets()[item.personality]) {
      item.personality = "cheerful";
    }
    personality.replaceChildren(
      ...personalityChoices(personalities).map(({ id, name: label }) =>
        el("option", { value: id, selected: id === item.personality }, label),
      ),
    );
    paintLines();
  };
  editLines.onclick = async () => {
    const id = personality.value;
    if (id === CUSTOM) {
      await writeLines(item, personalities);
    } else if (isPreset(id)) {
      await editPreset(id, personalities);
    } else {
      await viewLines(item, id, personalities);
    }
    refreshChoices();
  };
  personality.onchange = async () => {
    await setPersonality(item, personality.value);
    paintLines();
    if (personality.value === CUSTOM) {
      await writeLines(item, personalities);
      refreshChoices();
    }
  };
  refreshChoices();

  const silent = toggle(
    "Doesn't talk",
    !!store.settings.mascot_silent?.[item.id],
    (on) => {
      const all = { ...(store.settings.mascot_silent || {}) };
      if (on) {
        all[item.id] = true;
      } else {
        delete all[item.id];
      }
      store.settings.mascot_silent = all;
      call("update_settings", { changes: { mascot_silent: all } });
    },
    "No bubble or voice. The others talk instead.",
  );

  const viewOnly = toggle(
    "View only",
    item.view_only,
    (on) => {
      item.view_only = on;
      call("set_mascot_view_only", { id: item.id, viewOnly: on });
    },
    "Clicks go through it.",
  );

  let changePicture = null;
  let remove = null;
  if (!item.built_in) {
    changePicture = el("button", { class: "btn secondary small" }, "Change picture…");
    changePicture.onclick = async () => {
      const path = await pickFile({ title: "Choose a mascot image", filters: MASCOT_IMAGE_FILTERS });
      if (path) {
        await call("change_mascot_image", { id: item.id, path });
        pictureChanged[item.id] = Date.now();
        hooks.pictureChanged();
      }
    };
    remove = el("button", { class: "btn danger small" });
    confirmButton(remove, "Remove", async () => {
      await call("remove_mascot", { id: item.id });
      hooks.removed();
    });
  }

  return el(
    "div",
    { class: "balloon-controls mascot-controls" },
    el("div", { class: "field-label" }, "Name"),
    name,
    el("div", { class: "field" }, el("span", {}, "Size"), el("div", { class: "row" }, size, sizeLabel)),
    el("div", { class: "field" }, el("span", {}, "Personality"), personality),
    el("div", { class: "row" }, editLines),
    folders().length ? el("div", { class: "field" }, el("span", {}, "Folder"), folderPicker(item)) : null,
    el("div", { class: "field-label" }, "Talking"),
    silent,
    el("div", { class: "field-label" }, "On the desktop"),
    viewOnly,
    el("div", { class: "row mascot-extra" }, changePicture, remove),
  );
}

const ALL_LINE_FIELDS = [...LINE_FIELDS, ...LIST_FIELDS];
const PRESET = "preset-";

const asList = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const rowsFor = (count) => Math.min(8, Math.max(2, count + 1));
const presets = () => store.settings.mascot_presets || {};
const isPreset = (id) => id.startsWith(PRESET);

function personalityChoices(personalities) {
  return [
    ...personalities,
    ...Object.entries(presets()).map(([id, preset]) => ({ id, name: preset.name })),
    { id: CUSTOM, name: t("Custom") },
  ];
}

function linesEditor(defaults, values) {
  const inputs = {};
  const fit = (input) => (input.rows = rowsFor(input.value.split("\n").filter(Boolean).length));
  const fields = ALL_LINE_FIELDS.map(([key, label, hint]) => {
    const input = el("textarea", { placeholder: asList(defaults[key]).join("\n") });
    input.value = asList(values[key]).join("\n");
    input.oninput = () => fit(input);
    fit(input);
    inputs[key] = input;
    return el(
      "label",
      { class: "line-field" },
      el("span", {}, label),
      input,
      hint && el("span", { class: "small-text muted" }, hint),
    );
  });
  const fill = (lines) => {
    for (const [key] of ALL_LINE_FIELDS) {
      inputs[key].value = asList(lines[key]).join("\n");
      fit(inputs[key]);
    }
  };
  const read = () => {
    const lines = {};
    for (const [key] of ALL_LINE_FIELDS) {
      lines[key] = inputs[key].value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    }
    return lines;
  };
  return { fields, fill, read };
}

function startFrom(personalities, editor) {
  const picker = el(
    "select",
    {},
    el("option", { value: "" }, t("Copy the lines of…")),
    ...personalityChoices(personalities)
      .filter(({ id }) => id !== CUSTOM)
      .map(({ id, name }) => el("option", { value: id }, name)),
  );
  picker.onchange = async () => {
    if (picker.value) {
      editor.fill(await call("personality_lines", { personality: picker.value }));
      picker.value = "";
    }
  };
  return el("div", { class: "row lines-tools" }, picker);
}

async function askPresetName(fallback = "") {
  const input = el("input", { type: "text", maxlength: 40, style: { width: "100%", boxSizing: "border-box" } });
  input.value = fallback;
  const answer = await openDialog({
    title: "Name this preset",
    body: el(
      "div",
      { class: "line-fields" },
      el("p", { class: "muted small-text" }, "It shows up in the Personality list of every mascot."),
      input,
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Save", value: "save" },
    ],
    onOpen: (finish) => {
      input.select();
      input.addEventListener("keydown", (event) => event.key === "Enter" && finish("save"));
    },
  });
  const name = input.value.trim();
  return answer === "save" && name ? name : null;
}

async function savePresets(all) {
  store.settings.mascot_presets = all;
  await call("update_settings", { changes: { mascot_presets: all } });
}

async function setPersonality(item, personality) {
  item.personality = personality;
  await call("set_mascot_personality", { id: item.id, personality });
}

async function writeLines(item, personalities, start = null) {
  const defaults = await call("personality_lines", { personality: "cheerful" });
  const editor = linesEditor(defaults, start || item.custom || {});

  const answer = await openDialog({
    title: t("{name}'s lines", { name: t(item.name) }),
    wide: true,
    body: el(
      "div",
      { class: "line-fields" },
      el("p", { class: "muted small-text" }, "One line per row: with several, one is picked at random. Leave a box empty to keep the lines shown in grey."),
      startFrom(personalities, editor),
      ...editor.fields,
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Save as a preset…", kind: "secondary", value: "preset" },
      { label: "Save", value: "save" },
    ],
  });
  if (!answer) {
    return false;
  }
  const lines = editor.read();
  if (answer === "preset") {
    const name = await askPresetName();
    if (!name) {
      return false;
    }
    const id = `${PRESET}${Date.now().toString(36)}`;
    await savePresets({ ...presets(), [id]: { name, lines } });
    await setPersonality(item, id);
    toast(t("Preset “{name}” saved", { name }));
    return true;
  }
  await call("set_mascot_custom_lines", { id: item.id, lines });
  item.custom = lines;
  return true;
}

async function editPreset(id, personalities) {
  const preset = presets()[id];
  if (!preset) {
    return false;
  }
  const defaults = await call("personality_lines", { personality: "cheerful" });
  const editor = linesEditor(defaults, preset.lines || {});
  const name = el("input", { type: "text", maxlength: 40 });
  name.value = preset.name;

  const answer = await openDialog({
    title: t("Preset “{name}”", { name: preset.name }),
    wide: true,
    body: el(
      "div",
      { class: "line-fields" },
      el("label", { class: "line-field" }, el("span", {}, "Name"), name),
      el("p", { class: "muted small-text" }, "Every mascot with this preset uses these lines. One line per row: with several, one is picked at random."),
      startFrom(personalities, editor),
      ...editor.fields,
    ),
    actions: [
      { label: "Delete preset", kind: "danger", value: "delete" },
      { label: "Cancel", kind: "secondary", value: null },
      { label: "Save", value: "save" },
    ],
  });
  const all = { ...presets() };
  if (answer === "delete") {
    delete all[id];
    const chosen = { ...(store.settings.mascot_personalities || {}) };
    for (const [mascot, personality] of Object.entries(chosen)) {
      if (personality === id) {
        chosen[mascot] = "cheerful";
      }
    }
    store.settings.mascot_personalities = chosen;
    store.settings.mascot_presets = all;
    await call("update_settings", { changes: { mascot_presets: all, mascot_personalities: chosen } });
    return true;
  }
  if (answer === "save") {
    all[id] = { name: name.value.trim() || preset.name, lines: editor.read() };
    await savePresets(all);
    return true;
  }
  return false;
}

async function viewLines(item, personality, personalities) {
  const lines = await call("personality_lines", { personality });
  const name = personalities.find(({ id }) => id === personality)?.name || personality;
  const sections = ALL_LINE_FIELDS.map(([key, label]) =>
    el(
      "div",
      { class: "line-view" },
      el("b", {}, label),
      el("ul", {}, ...asList(lines[key]).map((line) => el("li", {}, line))),
    ),
  );
  const answer = await openDialog({
    title: t("{name}'s lines", { name: t(name) }),
    wide: true,
    body: el("div", { class: "line-fields" }, ...sections),
    actions: [
      { label: "Close", kind: "secondary", value: null },
      { label: "Edit a copy…", value: "copy" },
    ],
  });
  if (answer !== "copy") {
    return false;
  }
  const saved = await writeLines(item, personalities, lines);
  if (saved && !isPreset(item.personality)) {
    await setPersonality(item, CUSTOM);
  }
  return saved;
}

const fileName = (path) => path.split(/[\\/]/).pop();

const mascotVolume = (id) => store.settings.mascot_voice_volumes?.[id] ?? 100;

let preview = null;
let playing = null;

function idleSound() {
  if (!playing) {
    return;
  }
  const { ui } = playing;
  playing = null;
  if (ui) {
    ui.row.classList.remove("playing");
    ui.bar.style.width = "0%";
  }
}

function playPreview(path, id, ui = null) {
  preview?.pause();
  idleSound();
  const audio = new Audio(fileUrl(path));
  audio.volume = ((store.settings.mascot_voice_volume ?? 80) / 100) * (mascotVolume(id) / 100);
  preview = audio;
  playing = { path, ui, audio };
  if (ui) {
    ui.row.classList.add("playing");
    const tick = () => {
      if (playing?.audio !== audio) {
        return;
      }
      if (audio.paused || audio.ended) {
        idleSound();
        return;
      }
      ui.bar.style.width = `${audio.duration ? (audio.currentTime / audio.duration) * 100 : 0}%`;
      requestAnimationFrame(tick);
    };
    audio.addEventListener("playing", () => requestAnimationFrame(tick), { once: true });
  }
  audio.play().catch(() => idleSound());
}

function stopPreview() {
  preview?.pause();
  idleSound();
}

const clockOf = (seconds) =>
  Number.isFinite(seconds) ? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}` : "";

const momentLabel = (moment) => VOICE_MOMENTS.find(([key]) => key === moment)?.[1] || moment;

function voiceVolume(item) {
  const range = el("input", { type: "range", min: 0, max: 100, step: 5, value: mascotVolume(item.id) });
  const label = el("span", { class: "muted", style: { width: "44px", textAlign: "right" } });
  const show = () => (label.textContent = Number(range.value) ? `${range.value}%` : t("Off"));
  range.oninput = show;
  range.onchange = async () => {
    const volumes = { ...(store.settings.mascot_voice_volumes || {}), [item.id]: Number(range.value) };
    store.settings.mascot_voice_volumes = volumes;
    await call("update_settings", { changes: { mascot_voice_volumes: volumes } });
  };
  show();
  return el(
    "div",
    { class: "field" },
    el("span", {}, "This mascot's volume"),
    el("div", { class: "row" }, range, label),
  );
}

const SPRITE_EFFECTS = [
  ["dissolve", "Dissolve"],
  ["bounce", "Bounce"],
  ["pop", "Pop"],
  ["none", "None"],
];

function spriteEffect(item, replay) {
  const current = store.settings.mascot_sprite_effects?.[item.id] || "dissolve";
  const select = el(
    "select",
    {},
    ...SPRITE_EFFECTS.map(([value, label]) => el("option", { value, selected: value === current }, t(label))),
  );
  select.onchange = async () => {
    await call("set_mascot_sprite_effect", { id: item.id, effect: select.value });
    store.settings.mascot_sprite_effects = { ...(store.settings.mascot_sprite_effects || {}), [item.id]: select.value };
    replay();
  };
  const again = el("button", { class: "btn secondary small", title: "Replay", "aria-label": "Replay" }, "▶");
  again.onclick = replay;
  return el("div", { class: "field" }, el("span", {}, "Picture change"), el("div", { class: "row" }, again, select));
}

function previewPanel(item, playLine) {
  const next = {};
  let auto = null;
  const all = el("button", { class: "btn small preview-all" });
  const paintAll = () => {
    all.textContent = t(auto ? "Stop" : "Play them all");
    all.classList.toggle("secondary", !!auto);
  };
  const stopAuto = () => {
    auto = null;
    paintAll();
  };

  const rows = VOICE_MOMENTS.map(([moment, label]) => {
    const count = el("span", { class: "muted small-text preview-count" });
    const said = el("div", { class: "preview-said", hidden: true });
    const play = el("button", { class: "preview-play", title: "Play the next line", "aria-label": "Play the next line" });
    const row = el(
      "div",
      { class: "preview-row" },
      play,
      el("div", { class: "preview-main" }, el("b", {}, label), said),
      count,
    );
    const run = async (quiet) => {
      play.disabled = true;
      try {
        const line = await (quiet ? invoke : call)("preview_mascot_line", { id: item.id, event: moment, index: next[moment] || 0 });
        next[moment] = line.index + 1;
        count.textContent = `${line.index + 1}/${line.count}`;
        said.textContent = line.text;
        said.hidden = false;
        rows.forEach((entry) => entry.row.classList.toggle("on", entry.row === row));
        playLine(line);
        return line;
      } finally {
        play.disabled = false;
      }
    };
    play.onclick = () => {
      stopAuto();
      run(false).catch(() => {});
    };
    return { row, run };
  });

  all.onclick = async () => {
    if (auto) {
      stopAuto();
      return;
    }
    const mine = {};
    auto = mine;
    paintAll();
    for (const entry of rows) {
      if (auto !== mine || !all.isConnected) {
        return;
      }
      const line = await entry.run(true).catch(() => null);
      if (line) {
        entry.row.scrollIntoView({ block: "nearest", behavior: "smooth" });
        await new Promise((done) => setTimeout(done, 4200));
      }
    }
    if (auto === mine) {
      stopAuto();
    }
  };
  paintAll();

  return el(
    "div",
    { class: "line-fields" },
    el(
      "p",
      { class: "muted small-text" },
      "Each click shows the next line with its bubble, picture and voice, so you can check them one by one.",
    ),
    el("div", { class: "row" }, all),
    el("div", { class: "preview-rows" }, ...rows.map((entry) => entry.row)),
  );
}

function soundRow(path, number, item, onPlay) {
  const play = el("button", { class: "sound-play", title: "Play", "aria-label": "Play" });
  const bar = el("i");
  const time = el("span", { class: "sound-time" });
  const name = el("span", { class: "sound-name" });
  name.textContent = fileName(path);
  name.title = fileName(path);
  const remove = el("button", { class: "media-remove", title: "Remove", "aria-label": "Remove" }, "✕");
  const row = el(
    "div",
    { class: "sound-row" },
    el("span", { class: "media-number" }, String(number)),
    play,
    el("div", { class: "sound-info" }, name, el("div", { class: "sound-bar" }, bar)),
    time,
    remove,
  );
  const probe = new Audio();
  probe.preload = "metadata";
  probe.onloadedmetadata = () => (time.textContent = clockOf(probe.duration));
  probe.src = fileUrl(path);
  play.onclick = () => {
    if (playing?.path === path && preview && !preview.paused) {
      stopPreview();
      return;
    }
    playPreview(path, item.id, { row, bar });
    onPlay();
  };
  return { row, remove };
}

function voicesPanel(item, studio) {
  const body = el("div", { class: "line-fields voices-panel" });
  const volume = voiceVolume(item);
  const effect = spriteEffect(item, studio.replay);
  let thumbs = [];

  const paintPinned = () => {
    const path = studio.pinned()?.path || "";
    thumbs.forEach((node) => node.classList.toggle("on", node.dataset.path === path));
  };
  studio.onPinned(paintPinned);

  const render = async () => {
    const { voices, sprites } = await studio.reload();
    const muted = store.settings.mascot_muted_moments?.[item.id] || [];
    thumbs = [];
    const cards = VOICE_MOMENTS.map(([moment, label]) => {
      const talks = el("input", { type: "checkbox", checked: !muted.includes(moment) });
      const card = el("section", { class: `voice-moment ${talks.checked ? "" : "off"}` });
      talks.onchange = () => {
        const all = { ...(store.settings.mascot_muted_moments || {}) };
        const list = (all[item.id] || []).filter((m) => m !== moment);
        if (!talks.checked) {
          list.push(moment);
        }
        if (list.length) {
          all[item.id] = list;
        } else {
          delete all[item.id];
        }
        store.settings.mascot_muted_moments = all;
        card.classList.toggle("off", !talks.checked);
        call("update_settings", { changes: { mascot_muted_moments: all } });
      };

      const pictures = sprites?.[moment] || [];
      const grid = el(
        "div",
        { class: "sprite-grid" },
        ...pictures.map((path, index) => {
          const open = el(
            "button",
            { class: "sprite-open", title: fileName(path), "aria-label": fileName(path) },
            el("img", { src: fileUrl(path), alt: "", draggable: "false", loading: "lazy" }),
          );
          open.onclick = () => studio.pin({ path, moment, index });
          const remove = el("button", { class: "media-remove", title: "Remove", "aria-label": "Remove" }, "✕");
          remove.onclick = async () => {
            await call("remove_mascot_voice", { path });
            render();
          };
          const tile = el(
            "div",
            { class: "sprite-tile", "data-path": path },
            open,
            el("span", { class: "media-number" }, String(index + 1)),
            remove,
          );
          thumbs.push(tile);
          return tile;
        }),
      );
      const addPicture = el("button", { class: "sprite-add", title: "Add a picture…", "aria-label": "Add a picture…" }, "+");
      addPicture.onclick = async () => {
        const path = await pickFile({ title: "Choose a picture", filters: MASCOT_IMAGE_FILTERS });
        if (path) {
          const done = await call("add_mascot_sprite", { id: item.id, event: moment, path });
          if (done !== undefined) {
            render();
          }
        }
      };
      grid.append(addPicture);

      const sounds = (voices[moment] || []).map((path, index) => {
        const { row, remove } = soundRow(path, index + 1, item, () => {
          if (pictures.length) {
            const at = index % pictures.length;
            studio.pin({ path: pictures[at], moment, index: at });
          }
        });
        remove.onclick = async () => {
          if (playing?.path === path) {
            stopPreview();
          }
          await call("remove_mascot_voice", { path });
          render();
        };
        return row;
      });
      const addSound = el("button", { class: "sound-add" }, "Add a sound…");
      addSound.onclick = async () => {
        const path = await pickFile({ title: "Choose a sound", filters: AUDIO_FILTERS });
        if (path) {
          await call("add_mascot_voice", { id: item.id, event: moment, path });
          render();
        }
      };

      card.append(
        el(
          "label",
          { class: "voice-talks", title: "Untick so this mascot stays quiet here. The others talk instead." },
          talks,
          el("b", {}, label),
        ),
        el("div", { class: "media-label" }, "Pictures"),
        grid,
        el("div", { class: "media-label" }, "Sounds"),
        el(
          "div",
          { class: "sound-list" },
          ...sounds,
          sounds.length ? null : el("span", { class: "small-text muted" }, "No sound: it only shows the text."),
          addSound,
        ),
      );
      return card;
    });
    body.replaceChildren(
      el(
        "p",
        { class: "muted small-text" },
        "Sounds and pictures go with the lines in order: the 1st with the 1st line, and so on. Click a picture to see it big.",
      ),
      el("div", { class: "voice-settings" }, volume, effect),
      ...cards,
    );
    paintPinned();
  };

  render();
  return body;
}

const BALLOON_ANIM_NAMES = [
  ["pop", "Pop"],
  ["fade", "Fade"],
  ["bounce", "Bounce"],
  ["slide", "Slide"],
  ["zoom", "Zoom"],
  ["drop", "Drop"],
  ["jelly", "Jelly"],
  ["flip", "Flip"],
  ["type", "Letter by letter"],
];

const BALLOON_IDLE_NAMES = [
  ["none", "Still"],
  ["float", "Float"],
  ["pulse", "Pulse"],
  ["sway", "Sway"],
];

const BALLOON_SHAPE_NAMES = [
  ["bubble", "Bubble"],
  ["pill", "Pill"],
  ["thought", "Thought"],
  ["sticker", "Sticker"],
];

const BALLOON_FONT_NAMES = [
  ["app", "App font"],
  ["rounded", "Rounded"],
  ["serif", "Serif"],
  ["mono", "Monospace"],
  ["hand", "Handwritten"],
];

function hexOf(color) {
  const ctx = document.createElement("canvas").getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillStyle = color.trim() || "#000000";
  const value = ctx.fillStyle;
  if (value.startsWith("#")) {
    return value;
  }
  const [r, g, b] = value.match(/\d+/g).map(Number);
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

function themeColor(name) {
  return hexOf(getComputedStyle(document.documentElement).getPropertyValue(name));
}

function sameStyle(a, b, keys = Object.keys(BALLOON_DEFAULT)) {
  return keys.every((key) => JSON.stringify(a[key] ?? null) === JSON.stringify(b[key] ?? null));
}

const LOOK_KEYS = Object.keys(BALLOON_DEFAULT).filter((key) => !["pos", "size", "anim", "idle", "shape"].includes(key));

function pictureBox(img, stage) {
  const box = img.getBoundingClientRect();
  const frame = stage.getBoundingClientRect();
  const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : box.width / box.height;
  let width = box.width;
  let height = box.height;
  if (width / height > ratio) {
    width = height * ratio;
  } else {
    height = width / ratio;
  }
  return {
    left: box.left - frame.left + (box.width - width) / 2,
    top: box.top - frame.top + (box.height - height) / 2,
    width,
    height,
  };
}

function visibleArea(src) {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onerror = () => resolve(null);
    image.onload = () => {
      try {
        const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.imageSmoothingEnabled = false;
        context.drawImage(image, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        let left = width;
        let top = height;
        let right = -1;
        let bottom = -1;
        for (let y = 0; y < height; y++) {
          const row = y * width * 4;
          for (let x = 0; x < width; x++) {
            if (pixels[row + x * 4 + 3] > 8) {
              if (x < left) left = x;
              if (x > right) right = x;
              if (y < top) top = y;
              bottom = y;
            }
          }
        }
        resolve(right < 0 ? null : [left / width, top / height, (right - left + 1) / width, (bottom - top + 1) / height]);
      } catch {
        resolve(null);
      }
    };
    image.src = src;
  });
}

function draggableBubble(bubble, picture, stage, getPos, setPos) {
  const guide = el("div", { class: "studio-guide", hidden: true });
  stage.append(guide);
  const round = (n) => Math.round(n * 1000) / 1000;

  const place = () => {
    const pic = pictureBox(picture, stage);
    const w = bubble.offsetWidth;
    const h = bubble.offsetHeight;
    const pos = getPos();
    let x;
    let y;
    let toRight;
    if (pos) {
      const at = pic.left + pos[0] * pic.width;
      toRight = pos.length > 2 ? pos[2] > 0 : pos[0] < 0.5;
      x = pos.length > 2 ? (toRight ? at - w : at) : at - w / 2;
      y = pic.top + pos[1] * pic.height - h / 2;
    } else {
      x = pic.left - w + pic.width / 6;
      toRight = x >= 0;
      if (!toRight) {
        x = pic.left + pic.width - pic.width / 6;
      }
      y = pic.top + pic.height / 10;
    }
    x = Math.max(0, Math.min(x, stage.clientWidth - w));
    y = Math.max(0, Math.min(y, stage.clientHeight - h));
    bubble.style.left = `${x}px`;
    bubble.style.top = `${y}px`;
    pointBalloon(bubble, toRight ? "right" : "left", pos);
    guide.style.left = `${pic.left + pic.width / 2}px`;
    guide.style.top = `${pic.top}px`;
    guide.style.height = `${pic.height}px`;
  };

  bubble.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    bubble.setPointerCapture(event.pointerId);
    bubble.classList.add("dragging");
    const startX = event.clientX - bubble.offsetLeft;
    const startY = event.clientY - bubble.offsetTop;
    const move = (e) => {
      const pic = pictureBox(picture, stage);
      const w = bubble.offsetWidth;
      const h = bubble.offsetHeight;
      const x = Math.max(0, Math.min(e.clientX - startX, stage.clientWidth - w));
      const y = Math.max(0, Math.min(e.clientY - startY, stage.clientHeight - h));
      const cx = (x + w / 2 - pic.left) / pic.width;
      const cy = round((y + h / 2 - pic.top) / pic.height);
      const middle = Math.abs(cx - 0.5) < 0.12;
      guide.hidden = !middle;
      if (middle) {
        setPos([Math.abs(cx - 0.5) < 0.04 ? 0.5 : round(cx), cy]);
      } else {
        const before = cx < 0.5;
        const edge = (x + (before ? w : 0) - pic.left) / pic.width;
        setPos([round(edge), cy, before ? 1 : -1]);
      }
      place();
    };
    const up = () => {
      guide.hidden = true;
      bubble.classList.remove("dragging");
      bubble.removeEventListener("pointermove", move);
      bubble.removeEventListener("pointerup", up);
      bubble.removeEventListener("pointercancel", up);
    };
    bubble.addEventListener("pointermove", move);
    bubble.addEventListener("pointerup", up);
    bubble.addEventListener("pointercancel", up);
  });

  picture.addEventListener("load", place);
  new ResizeObserver(place).observe(bubble);
  return place;
}

const BUBBLE_SPOTS = [
  ["left", "Left", [0.17, 0.16, 1]],
  ["above", "Above", [0.5, -0.06]],
  ["right", "Right", [0.83, 0.16, -1]],
  ["over", "On it", [0.5, 0.42]],
  ["below", "Below", [0.5, 1.08]],
];

const samePos = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((n, i) => Math.abs(n - b[i]) < 0.005);

function spotIcon(pos) {
  const [x, y, side] = pos;
  const left = 9 + x * 12 + (side ? -side * 6 : 0);
  const top = 4 + Math.min(1.1, Math.max(-0.1, y)) * 22;
  return el(
    "span",
    { class: "spot-icon", "aria-hidden": "true" },
    el("span", { class: "spot-figure" }),
    el("span", { class: "spot-bubble", style: { left: `${left}px`, top: `${top}px` } }),
  );
}

const SHAPE_ICONS = {
  bubble: [["path", { d: "M5 5h14a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-8l-5 4v-4H5a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z" }]],
  pill: [["rect", { x: 2, y: 6, width: 20, height: 11, rx: 5.5 }]],
  thought: [
    ["ellipse", { cx: 13, cy: 9.5, rx: 9, ry: 6.5 }],
    ["circle", { cx: 6, cy: 18.5, r: 2 }],
    ["circle", { cx: 2.8, cy: 21.6, r: 1.1 }],
  ],
  sticker: [
    ["rect", { x: 5, y: 7, width: 17, height: 13, rx: 2.5, class: "fill" }],
    ["rect", { x: 2, y: 4, width: 17, height: 13, rx: 2.5 }],
  ],
};

function shapeIcon(shape) {
  const box = svg("svg", { viewBox: "0 0 24 24", class: "shape-icon", "aria-hidden": "true" });
  for (const [tag, attrs] of SHAPE_ICONS[shape]) {
    box.append(svg(tag, attrs));
  }
  return box;
}

function bubblePanel({ bubble, words, sampleText, getDraft, setDraft, reset, placeBubble, onMoved }) {
  const controls = el("div", { class: "balloon-controls" });
  const replay = () => playBalloon(bubble, words, sampleText, getDraft());
  const update = (changes) => setDraft({ ...getDraft(), ...changes });

  const spots = el("div", { class: "bubble-spots" });
  const autoPlace = el("button", { class: "btn secondary small" }, "Put it back automatically");
  const paintSpots = () => {
    const pos = getDraft().pos;
    autoPlace.disabled = !pos;
    for (const button of spots.children) {
      button.classList.toggle("on", samePos(pos, BUBBLE_SPOTS.find(([key]) => key === button.dataset.spot)[2]));
    }
  };
  spots.replaceChildren(
    ...BUBBLE_SPOTS.map(([key, label, pos]) => {
      const button = el("button", { class: "bubble-spot", "data-spot": key }, spotIcon(pos), el("span", {}, label));
      button.onclick = () => {
        update({ pos: [...pos] });
        paintSpots();
        placeBubble();
        replay();
      };
      return button;
    }),
  );
  onMoved(paintSpots);
  autoPlace.onclick = () => {
    update({ pos: null });
    paintSpots();
    placeBubble();
  };

  const resetButton = el("button", { class: "btn secondary small" }, "Reset");
  resetButton.onclick = reset;

  const colorInput = (key, label, fallback) => {
    const input = el("input", { type: "color", value: getDraft()[key] || themeColor(fallback) });
    input.oninput = () => update({ [key]: input.value });
    return el("label", {}, input, label);
  };

  const range = (key, label, min, max, unit = "px") => {
    const input = el("input", { type: "range", min, max, step: 1, value: getDraft()[key] });
    const shown = el("span", { class: "muted" });
    const show = () => (shown.textContent = `${input.value}${unit}`);
    input.oninput = () => {
      show();
      update({ [key]: Number(input.value) });
    };
    show();
    return el("div", { class: "field" }, el("span", {}, label), el("div", { class: "row" }, input, shown));
  };

  const pickList = (names, value, onPick) => {
    const select = el(
      "select",
      {},
      ...names.map(([key, label]) => el("option", { value: key, selected: key === value }, t(label))),
    );
    select.onchange = () => onPick(select.value);
    return select;
  };

  const render = () => {
    const draft = getDraft();
    const shapes = el(
      "div",
      { class: "bubble-shapes" },
      ...BALLOON_SHAPE_NAMES.map(([key, label]) => {
        const button = el(
          "button",
          { class: `bubble-shape ${(draft.shape || "bubble") === key ? "on" : ""}` },
          shapeIcon(key),
          el("span", {}, label),
        );
        button.onclick = () => {
          update({ shape: key });
          replay();
          render();
        };
        return button;
      }),
    );

    const presetList = el(
      "div",
      { class: "balloon-presets" },
      ...BALLOON_PRESETS.map(([name, preset]) => {
        const style = { ...BALLOON_DEFAULT, ...preset };
        const sample = el("span", { class: "balloon" }, el("span", { class: "balloon-text" }, "Aa"));
        applyBalloon(sample, { ...style, tail: false, shadow: false, size: 12 });
        const button = el(
          "button",
          { class: `balloon-preset ${sameStyle(style, draft, LOOK_KEYS) ? "on" : ""}`, title: name },
          sample,
          el("span", { class: "small-text" }, name),
        );
        button.onclick = () => {
          const current = getDraft();
          setDraft({
            ...style,
            shape: preset.shape || current.shape,
            size: current.size,
            pos: current.pos,
            anim: current.anim,
            idle: current.idle,
          });
          replay();
          render();
        };
        return button;
      }),
    );

    const anim = pickList(BALLOON_ANIM_NAMES, draft.anim, (value) => {
      update({ anim: value });
      replay();
    });
    const again = el("button", { class: "btn secondary small", title: "Replay", "aria-label": "Replay" }, "▶");
    again.onclick = replay;
    const idle = pickList(BALLOON_IDLE_NAMES, draft.idle || "none", (value) => {
      update({ idle: value });
      replay();
    });

    controls.replaceChildren(
      el("div", { class: "hint-text" }, "Drag the bubble anywhere, even over the mascot. Drop it in the middle to center it."),
      el("div", { class: "field-label" }, "Where"),
      spots,
      el("div", { class: "row" }, autoPlace, resetButton),
      el("div", { class: "field-label" }, "Shape"),
      shapes,
      el("div", { class: "field-label" }, "Style"),
      presetList,
      el(
        "div",
        { class: "custom-colors" },
        colorInput("bg", "Background", "--surface"),
        colorInput("border", "Border", "--accent"),
        colorInput("text", "Text", "--text"),
      ),
      range("width", "Border width", 0, 6),
      range("radius", "Roundness", 0, 30),
      range("size", "Text size", 11, 20),
      el("div", { class: "field" }, el("span", {}, "Font"), pickList(BALLOON_FONT_NAMES, draft.font, (value) => update({ font: value }))),
      el("div", { class: "field-label" }, "Animation"),
      el("div", { class: "field" }, el("span", {}, "When it shows up"), el("div", { class: "row" }, again, anim)),
      el("div", { class: "field" }, el("span", {}, "While it's shown"), idle),
      el("div", { class: "field-label" }, "Details"),
      toggle("Tail", draft.tail, (on) => update({ tail: on }), "Points at the mascot."),
      toggle("Shadow", draft.shadow, (on) => update({ shadow: on })),
      toggle("Bold text", draft.bold, (on) => update({ bold: on })),
    );
    paintSpots();
  };
  render();
  return controls;
}

async function shareMascot(item) {
  const name = t(item.name);
  const path = await pickSaveFile({
    title: "Share this mascot",
    defaultPath: `${name}.${PACK_EXTENSION}`,
    filters: PACK_FILTERS,
  });
  if (path) {
    await call("export_mascot", { id: item.id, path });
    toast(t("Saved. Send this file so others can add {name}.", { name }));
  }
}

async function addMascot() {
  const paths = await pickFiles({ title: "Choose mascot images", filters: MASCOT_FILTERS });
  if (!paths.length) {
    return;
  }
  const single = paths.length === 1;
  const added = [];
  let failed = 0;
  for (const path of paths) {
    try {
      added.push(await (single ? call : invoke)("add_mascot", { path, shown: single }));
    } catch {
      failed += 1;
    }
  }
  if (openFolder && added.length) {
    await moveTo(added, openFolder);
  }
  if (!single) {
    toast(
      failed
        ? t("{added} mascots added, {failed} couldn't be read.", { added: added.length, failed })
        : t("{added} mascots added. Click one to put it on your desktop.", { added: added.length }),
    );
  }
  load();
}

register({ id: "mascots", build, show: () => load({ fresh: true }) });
