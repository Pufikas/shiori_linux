import { $, el, html, template } from "../dom.js";
import { formatPlaytime, lastPlayed } from "../format.js";
import { register, show } from "../router.js";
import { store, subscribe } from "../store.js";
import { call, confirmButton, nameMatches, openDialog, segmented, setCover, toast } from "../ui.js";
import { collectionById, collectionList, pickGames } from "../components/collections.js";
import { t } from "../i18n.js";
import { invoke } from "../tauri.js";

const TEMPLATE = await template("lists");

const AUTO = [
  ["playing", "Currently Reading"],
  ["finished", "Completed"],
  ["stalled", "On Hold"],
  ["dropped", "Dropped"],
  ["planned", "Plan to Read"],
];

const STATUS_NAMES = {
  playing: "Reading",
  finished: "Finished",
  stalled: "Stalled",
  dropped: "Dropped",
  planned: "Plan to read",
};

const VNDB_SKIP = [1, 2, 3, 4, 6];
const VNDB_STALE_MS = 10 * 60 * 1000;
const LAYOUT_KEY = "lists-layout";

const STARTERS = [
  ["Plan to Read", "VNs you want to read next."],
  ["Favorites", "The VNs you love the most."],
  ["Hidden Gems", "Great VNs not enough people talk about."],
  ["All-Time Favorites", "Your top of the top."],
  ["Personal Recommendations", "What you'd recommend to a friend."],
];

const SORTS = {
  manual: null,
  most: (a, b) => b.playtime - a.playtime,
  recent: (a, b) => b.last_played - a.last_played,
  az: (a, b) => a.name.localeCompare(b.name),
  release: (a, b) => (b.released || "").localeCompare(a.released || ""),
};

const SORT_LABELS = [
  ["manual", "Your order"],
  ["most", "Most read"],
  ["recent", "Recent"],
  ["az", "A–Z"],
  ["release", "Release date"],
];

let root;
let games = [];
let open = null;
let sort = "manual";
let layout = localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid";
let dragged = "";
let draggedList = "";
let vndb = { at: 0, labels: [], covers: new Map(), token: "" };

const part = (id) => $(`[data-id="${id}"]`, root);

const ownCopy = (game) => game.has_path || !game.vndb_id;

function unique(list) {
  const installed = new Set(list.filter((game) => game.has_path && game.vndb_id).map((game) => game.vndb_id));
  const best = new Map();
  for (const game of list) {
    if (ownCopy(game) || installed.has(game.vndb_id)) {
      continue;
    }
    const kept = best.get(game.vndb_id);
    if (!kept || game.playtime > kept.playtime) {
      best.set(game.vndb_id, game);
    }
  }
  return list.filter((game) => ownCopy(game) || best.get(game.vndb_id) === game);
}

function membersOf(collection) {
  const order = Array.isArray(collection.order) ? collection.order : [];
  const rank = (game) => {
    const index = order.indexOf(game.key);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return unique(games.filter((game) => (game.collections || []).includes(collection.id))).sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
  );
}

function statusMembers(status) {
  return unique(games.filter((game) => game.status === status)).sort(SORTS.most);
}

function statsOf(list) {
  const finished = list.filter((game) => game.status === "finished").length;
  return {
    count: list.length,
    time: list.reduce((sum, game) => sum + game.playtime, 0),
    finished,
    percent: list.length ? Math.round((finished / list.length) * 100) : 0,
  };
}

const countText = (n) => (n === 1 ? t("1 VN") : t("{n} VNs", { n }));

function coverBox(game, extra = "") {
  const box = el("div", { class: `cover ${extra}` });
  setCover(box, { path: game?.cover || "", nsfw: game?.nsfw, label: game?.name || "" });
  return box;
}

function chosenCover(list, coverKey) {
  return (coverKey && games.find((game) => game.key === coverKey)) || list[0] || null;
}

function artwork(list, coverKey) {
  const chosen = coverKey ? games.find((game) => game.key === coverKey) : null;
  if (chosen) {
    return el("div", { class: "list-art single" }, coverBox(chosen));
  }
  if (!list.length) {
    return el("div", { class: "list-art empty" }, el("span", {}, "+"));
  }
  const slots = [0, 1, 2, 3].map((index) => (list[index] ? coverBox(list[index]) : el("div", { class: "cover list-slot" })));
  return el("div", { class: "list-art mosaic n4" }, ...slots);
}

function progress(stats) {
  return el(
    "div",
    { class: "list-progress" },
    el("div", { class: "list-progress-bar" }, el("i", { style: { width: `${stats.percent}%` } })),
    el("span", {}, t("{done}/{total} finished", { done: stats.finished, total: stats.count })),
  );
}

function summary(stats) {
  return [countText(stats.count), stats.time ? formatPlaytime(stats.time) : ""].filter(Boolean).join("  ·  ");
}

function vndbStrip(vns) {
  const shown = vns.slice(0, 3);
  const slots = shown.length
    ? shown.map((vn) => {
        const box = el("div", { class: "cover" });
        setCover(box, { url: vn.thumb_url || vn.image_url, nsfw: vn.nsfw, label: vn.title });
        return box;
      })
    : [el("div", { class: "cover list-slot" })];
  return el("div", { class: `list-strip n${shown.length || 1}` }, ...slots);
}

function card({ name, count, art, badge, onOpen }) {
  const node = el(
    "div",
    { class: "list-card compact", role: "button", tabindex: "0" },
    art,
    el(
      "div",
      { class: "list-card-body" },
      el("div", { class: "list-card-name" }, el("b", {}, name)),
      el("span", { class: "muted small-text" }, countText(count)),
    ),
    badge,
  );
  node.onclick = onOpen;
  node.onkeydown = (event) => event.key === "Enter" && onOpen();
  return node;
}

function listCard(collection, reorder) {
  const list = membersOf(collection);
  const stats = statsOf(list);
  const node = el(
    "div",
    { class: "list-card", role: "button", tabindex: "0", draggable: reorder ? "true" : "false" },
    el(
      "div",
      { class: "list-card-art" },
      artwork(list, collection.cover),
      el(
        "div",
        { class: "list-card-name" },
        el("b", {}, collection.name),
        collection.public ? el("span", { class: "list-public" }, "Public") : null,
      ),
    ),
    el(
      "div",
      { class: "list-card-body" },
      el("span", { class: "muted small-text" }, summary(stats)),
      collection.description ? el("p", { class: "list-card-desc muted small-text" }, collection.description) : null,
      stats.count ? progress(stats) : null,
    ),
  );
  const openIt = () => openList({ list: collection.id });
  node.onclick = openIt;
  node.onkeydown = (event) => event.key === "Enter" && openIt();
  if (reorder) {
    sortableList(node, collection);
  }
  return node;
}

function sortableList(node, collection) {
  const ids = () => collectionList().map((item) => item.id);
  const clear = () => root.querySelectorAll(".list-card.drop-before, .list-card.drop-after").forEach((other) => other.classList.remove("drop-before", "drop-after"));
  node.ondragstart = (event) => {
    draggedList = collection.id;
    node.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
  };
  node.ondragend = () => {
    draggedList = "";
    node.classList.remove("dragging");
    clear();
  };
  node.ondragover = (event) => {
    if (!draggedList || draggedList === collection.id) {
      return;
    }
    event.preventDefault();
    const after = ids().indexOf(draggedList) < ids().indexOf(collection.id);
    node.classList.toggle("drop-after", after);
    node.classList.toggle("drop-before", !after);
  };
  node.ondragleave = () => node.classList.remove("drop-before", "drop-after");
  node.ondrop = async (event) => {
    event.preventDefault();
    clear();
    const moving = draggedList;
    if (!moving || moving === collection.id) {
      return;
    }
    await call("move_collection", { id: moving, to: ids().indexOf(collection.id) }).catch(() => {});
  };
}

function statusTile(status, name) {
  const list = statusMembers(status);
  const node = el(
    "button",
    { class: `status-tile st-${status}` },
    el("b", {}, String(list.length)),
    el("span", {}, t(name)),
    el("div", { class: "status-tile-covers" }, ...list.slice(0, 3).map((game) => coverBox(game))),
  );
  node.onclick = () => openList({ status });
  return node;
}

async function createList(name = "", description = "") {
  const id = await editDialog({ name, description, cover: "" }, true);
  if (id) {
    openList({ list: id });
  }
}

async function editDialog(collection, creating = false) {
  const name = el("input", { type: "text", maxlength: 40, placeholder: "Name", value: collection.name || "" });
  const description = el("textarea", { maxlength: 300, rows: 3, placeholder: "What is this list about?" });
  description.value = collection.description || "";
  const members = creating ? [] : membersOf(collection);
  const cover = el(
    "select",
    {},
    el("option", { value: "" }, "Automatic (first covers)"),
    ...members.map((game) => el("option", { value: game.key }, game.name)),
  );
  cover.value = collection.cover || "";
  const shared = el("input", { type: "checkbox" });
  shared.checked = !!collection.public;
  const field = (label, input) => el("label", { class: "list-field" }, el("span", {}, label), input);
  const answer = await openDialog({
    title: creating ? "New list" : "Edit list",
    body: el(
      "div",
      { class: "list-form" },
      field("Name", name),
      field("Description", description),
      creating ? null : field("Cover", cover),
      el(
        "label",
        { class: "list-share" },
        shared,
        el("span", {}, el("b", {}, "Show on my public profile"), el("small", { class: "muted" }, "Only when your profile is public. VNs hidden from your profile stay hidden.")),
      ),
    ),
    actions: [
      { label: "Cancel", kind: "secondary", value: null },
      { label: creating ? "Create" : "Save", value: "save" },
    ],
    onOpen: () => {
      name.focus();
      name.select();
    },
  });
  if (answer !== "save" || !name.value.trim()) {
    return null;
  }
  try {
    return await call("save_collection", {
      id: creating ? null : collection.id,
      name: name.value.trim(),
      description: description.value,
      cover: creating ? "" : cover.value,
      public: shared.checked,
    });
  } catch {
    return null;
  }
}

function renderMine() {
  const lists = collectionList();
  const text = part("find").value.trim().toLowerCase();
  const shown = lists.filter((collection) => !text || collection.name.toLowerCase().includes(text));
  const reorder = !text && lists.length > 1;
  part("order-hint").textContent = reorder ? t("Drag the lists to change their order.") : "";
  if (!lists.length) {
    const add = el("button", { class: "list-new" }, el("span", {}, "+"), el("b", {}, "New list"));
    add.onclick = () => createList();
    part("mine").replaceChildren(add);
    return;
  }
  if (!shown.length) {
    part("mine").replaceChildren(el("div", { class: "muted small-text" }, t("Nothing matches.")));
    return;
  }
  part("mine").replaceChildren(...shown.map((collection) => listCard(collection, reorder)));
}

function renderOverview() {
  const lists = collectionList();
  renderMine();

  const taken = new Set(lists.map((collection) => collection.name.toLowerCase()));
  const starters = lists.length > 1 ? [] : STARTERS.filter(([name]) => !taken.has(t(name).toLowerCase()) && !taken.has(name.toLowerCase()));
  part("suggest-box").hidden = !starters.length;
  part("suggest").replaceChildren(
    ...starters.map(([name, description]) => {
      const chip = el("button", { class: "chip list-starter" }, `+ ${t(name)}`);
      chip.title = t(description);
      chip.onclick = async () => {
        const id = await call("save_collection", { name: t(name), description: t(description) }).catch(() => null);
        if (id) {
          toast(t("{name} was created.", { name: t(name) }));
        }
      };
      return chip;
    }),
  );

  part("auto").replaceChildren(...AUTO.map(([status, name]) => statusTile(status, name)));
  renderVndb();
}

function renderVndb() {
  const shown = vndb.token === (store.settings.vndb_token || "").trim() ? vndb.labels : [];
  part("vndb-box").hidden = !shown.length;
  part("vndb").replaceChildren(
    ...shown.map((label) =>
      card({
        name: label.id < 10 ? t(label.label) : label.label,
        count: label.count,
        art: vndbStrip(vndb.covers.get(label.id) || []),
        badge: visibility(label),
        onOpen: () => show("vndb-lists", { label: label.id, from: "lists" }),
      }),
    ),
  );
}

function visibility(label) {
  const button = el(
    "button",
    {
      class: `list-public list-vis${label.shared ? " on" : ""}`,
      title: label.shared ? t("Shown on your public profile. Click to make it private.") : t("Only you can see this list. Click to show it on your public profile."),
      "aria-label": label.shared ? t("Public") : t("Private"),
    },
    label.shared ? "🌐" : "🔒",
  );
  button.onclick = async (event) => {
    event.stopPropagation();
    button.disabled = true;
    const name = label.id < 10 ? t(label.label) : label.label;
    try {
      await call("share_vndb_list", { label: label.id, name: label.label, public: !label.shared });
      label.shared = !label.shared;
      toast(label.shared ? t("{name} is now on your public profile.", { name }) : t("{name} is private again.", { name }));
    } catch {}
    renderVndb();
  };
  return button;
}

async function loadVndb() {
  const token = (store.settings.vndb_token || "").trim();
  if (!token) {
    vndb = { at: 0, labels: [], covers: new Map(), token: "" };
    return;
  }
  if (vndb.token === token && Date.now() - vndb.at < VNDB_STALE_MS) {
    return;
  }
  try {
    const result = await invoke("get_vndb_labels");
    const labels = (result.labels || []).filter(
      (label) => !VNDB_SKIP.includes(label.id) && (label.count > 0 || label.id === 5),
    );
    vndb = { at: Date.now(), labels, covers: new Map(), token };
    if (!open) {
      renderVndb();
    }
    await Promise.all(
      labels
        .filter((label) => label.count > 0)
        .slice(0, 8)
        .map(async (label) => {
          const { vns } = await invoke("get_vndb_list", { label: label.id });
          vndb.covers.set(label.id, vns);
        })
        .map((job) => job.catch(() => {})),
    );
    if (!open) {
      renderVndb();
    }
  } catch {
    vndb = { at: Date.now(), labels: [], covers: new Map(), token };
  }
}

function current() {
  if (open?.list) {
    const collection = collectionById(open.list);
    return collection ? { kind: "list", collection, name: collection.name, members: membersOf(collection) } : null;
  }
  if (open?.status) {
    const auto = AUTO.find(([status]) => status === open.status);
    return auto ? { kind: "status", name: t(auto[1]), members: statusMembers(open.status) } : null;
  }
  return null;
}

function stat(value, label) {
  return el("div", {}, el("b", {}, value), el("span", {}, label));
}

function renderHero(view) {
  const stats = statsOf(view.members);
  const actions = [];
  if (view.kind === "list") {
    const add = el("button", { class: "btn" }, "Add VNs");
    add.onclick = () => pickGames(view.collection, games);
    const edit = el("button", { class: "btn secondary" }, "Edit");
    edit.onclick = () => editDialog(view.collection);
    const remove = el("button", { class: "btn secondary danger" });
    confirmButton(remove, "Delete list", async () => {
      await call("delete_collection", { id: view.collection.id });
      toast(t("{name} was deleted. The games are still in your library.", { name: view.collection.name }));
      showOverview();
    });
    actions.push(add, edit, remove);
  } else {
    const library = el("button", { class: "btn secondary" }, "Open in Library");
    library.onclick = () => show("library");
    actions.push(library);
  }

  const backdrop = el("div", { class: "list-hero-bg" });
  const first = chosenCover(view.members, view.collection?.cover);
  if (first?.cover && !(first.nsfw && !store.settings.allow_nsfw_covers)) {
    backdrop.append(coverBox(first));
  }
  const kicker = view.kind === "list" ? (view.collection.public ? "Public" : "Private") : "By status";

  part("hero").replaceChildren(
    backdrop,
    artwork(view.members, view.collection?.cover),
    el(
      "div",
      { class: "list-hero-body" },
      el("span", { class: "list-hero-kicker" }, kicker),
      el("h2", {}, view.name),
      view.collection?.description ? el("p", { class: "list-hero-desc" }, view.collection.description) : null,
      el(
        "div",
        { class: "list-hero-stats" },
        stat(String(stats.count), "VNs"),
        stat(formatPlaytime(stats.time), "Time read"),
        view.kind === "list" ? stat(`${stats.percent}%`, "Finished") : null,
      ),
      view.kind === "list" && stats.count ? progress(stats) : null,
      el("div", { class: "row list-hero-actions" }, ...actions),
    ),
  );
}

function renderSort(view) {
  const options = SORT_LABELS.filter(([value]) => value !== "manual" || view.kind === "list");
  if (!options.some(([value]) => value === sort)) {
    sort = options[0][0];
  }
  part("sort").replaceChildren(
    ...options.map(([value, label]) => {
      const button = el("button", { class: sort === value ? "on" : "" }, label);
      button.onclick = () => {
        sort = value;
        renderDetail();
      };
      return button;
    }),
  );
}

async function saveOrder(collection, keys) {
  collection.order = keys;
  renderDetail();
  await call("set_collection_order", { id: collection.id, keys }).catch(() => {});
}

function sortable(node, game, view) {
  node.ondragstart = (event) => {
    dragged = game.key;
    node.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
  };
  node.ondragend = () => {
    dragged = "";
    node.classList.remove("dragging");
    root.querySelectorAll(".drop-before").forEach((other) => other.classList.remove("drop-before"));
  };
  node.ondragover = (event) => {
    if (dragged && dragged !== game.key) {
      event.preventDefault();
      node.classList.add("drop-before");
    }
  };
  node.ondragleave = () => node.classList.remove("drop-before");
  node.ondrop = (event) => {
    event.preventDefault();
    node.classList.remove("drop-before");
    if (!dragged || dragged === game.key) {
      return;
    }
    const keys = view.members.map((member) => member.key).filter((key) => key !== dragged);
    keys.splice(keys.indexOf(game.key), 0, dragged);
    saveOrder(view.collection, keys);
  };
}

function removeButton(game, view, cls) {
  const remove = el("button", { class: cls, title: "Remove from this list", "aria-label": "Remove from this list" }, "✕");
  remove.onclick = async (event) => {
    event.stopPropagation();
    await call("set_game_collections", {
      key: game.key,
      ids: (game.collections || []).filter((id) => id !== view.collection.id),
    });
  };
  return remove;
}

function opener(node, game) {
  node.onclick = () => show("game", { key: game.key });
  node.onkeydown = (event) => event.key === "Enter" && show("game", { key: game.key });
}

function tile(game, view, reorder, rank) {
  const node = el(
    "div",
    { class: "lib-tile list-tile", role: "button", tabindex: "0", draggable: reorder ? "true" : "false" },
    el("div", { class: "tile-cover" }, coverBox(game), rank ? el("span", { class: "list-rank" }, String(rank)) : null),
    el("div", { class: "name" }, game.name),
    el("div", { class: "muted small-text" }, t("{time} read", { time: formatPlaytime(game.playtime) })),
  );
  opener(node, game);
  if (view.kind === "list") {
    $(".tile-cover", node).append(removeButton(game, view, "list-remove"));
  }
  if (reorder) {
    sortable(node, game, view);
  }
  return node;
}

function lineHead() {
  return el(
    "div",
    { class: "lib-line head list-line" },
    el("span"),
    el("span"),
    el("span", {}, "Title"),
    el("span", {}, "Status"),
    el("span", {}, "Read"),
    el("span", {}, "Last played"),
    el("span"),
  );
}

function line(game, view, reorder, rank) {
  const node = el(
    "div",
    { class: "lib-line list-line", role: "button", tabindex: "0", draggable: reorder ? "true" : "false" },
    el("span", { class: "list-line-rank" }, rank ? String(rank) : ""),
    coverBox(game),
    el("div", { class: "name" }, game.name),
    el("span", {}, game.status ? el("span", { class: `status ${game.status}` }, STATUS_NAMES[game.status] || game.status) : ""),
    el("span", { class: "muted" }, formatPlaytime(game.playtime)),
    el("span", { class: "muted" }, game.last_played > 0 ? lastPlayed(game.last_played) : "—"),
    el("span", {}, view.kind === "list" ? removeButton(game, view, "btn secondary small list-line-remove") : ""),
  );
  opener(node, game);
  if (reorder) {
    sortable(node, game, view);
  }
  return node;
}

function renderDetail() {
  const view = current();
  if (!view) {
    if (!open?.list) {
      showOverview();
    }
    return;
  }
  renderHero(view);
  renderSort(view);
  segmented(part("layout"), layout, (value) => {
    layout = value;
    localStorage.setItem(LAYOUT_KEY, value);
    renderDetail();
  });

  const filter = part("filter").value.trim().toLowerCase();
  const status = part("status").value;
  part("status").hidden = view.kind === "status";
  const shown = view.members
    .filter((game) => !filter || nameMatches(game, filter))
    .filter((game) => view.kind === "status" || !status || game.status === status);
  if (SORTS[sort]) {
    shown.sort(SORTS[sort]);
  }
  const reorder = view.kind === "list" && sort === "manual" && !filter && !status && shown.length > 1;
  const ranked = view.kind === "list" && sort === "manual" && !filter && !status;
  part("hint").textContent = reorder ? t("Drag the covers to change the order.") : "";

  if (!shown.length) {
    part("vns").className = "lists-vns";
    part("vns").replaceChildren(
      el(
        "div",
        { class: "card lib-empty" },
        view.members.length ? t("Nothing matches.") : view.kind === "list" ? t("This list is empty. Use “Add VNs” to fill it.") : t("Nothing here yet."),
      ),
    );
    return;
  }
  const rank = (index) => (ranked ? index + 1 : 0);
  if (layout === "list") {
    part("vns").className = "lists-vns lib-list view-compact";
    part("vns").replaceChildren(lineHead(), ...shown.map((game, index) => line(game, view, reorder, rank(index))));
    return;
  }
  part("vns").className = "lists-vns lib-list view-grid";
  part("vns").replaceChildren(...shown.map((game, index) => tile(game, view, reorder, rank(index))));
}

function render() {
  if (open) {
    renderDetail();
  } else {
    renderOverview();
  }
}

function showOverview() {
  open = null;
  part("overview").hidden = false;
  part("detail").hidden = true;
  renderOverview();
}

function openList(params) {
  open = params;
  sort = params.list ? "manual" : "most";
  part("filter").value = "";
  part("status").value = "";
  part("overview").hidden = true;
  part("detail").hidden = false;
  $("#content").scrollTop = 0;
  renderDetail();
}

async function load() {
  games = await call("get_library");
  render();
  loadVndb();
}

function build(container) {
  root = container;
  root.append(html(TEMPLATE));
  part("new").onclick = () => createList();
  part("find").oninput = renderMine;
  part("back").onclick = showOverview;
  part("filter").oninput = renderDetail;
  part("status").onchange = renderDetail;
  subscribe("library", () => root.classList.contains("active") && load());
  subscribe("settings", () => root.classList.contains("active") && render());
}

async function showLists(params = {}) {
  if (params.list || params.status) {
    open = params;
  } else {
    open = null;
  }
  await load();
  if (open) {
    openList(open);
  } else {
    showOverview();
  }
}

register({
  id: "lists",
  build,
  show: showLists,
  onKey: (event) => event.key === "Escape" && open && showOverview(),
});
