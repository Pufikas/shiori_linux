import { el } from "../dom.js";
import { t } from "../i18n.js";
import { store, subscribe, update } from "../store.js";
import { invoke, listen } from "../tauri.js";
import { call, openDialog, toast } from "../ui.js";
import { qrSvg } from "./qr.js";

listen("remote", (event) => update("remote", event.payload));

export function loadRemote() {
  return invoke("remote_status")
    .then((state) => update("remote", state))
    .catch(() => {});
}

function steps() {
  return el(
    "ol",
    { class: "remote-steps" },
    el("li", {}, "Connect your phone to the same Wi-Fi as this PC."),
    el("li", {}, "Scan the code with your phone's camera."),
    el("li", {}, "Tap to click. Hold for a right click. Swipe down to go back, up to go forward."),
  );
}

export async function openRemote() {
  let state;
  try {
    state = await call("remote_start");
  } catch {
    return;
  }
  update("remote", state);

  let pick = 0;
  const code = el("div", { class: "remote-qr" });
  const link = el("code", { class: "remote-link" });
  const copy = el("button", { class: "btn secondary small" }, "Copy link");
  const other = el("button", { class: "link small-text remote-other" }, "Doesn't open? Try another address");
  const renew = el(
    "button",
    { class: "link small-text remote-other", title: "Phones on the old link will need to scan the code again." },
    "New link",
  );
  const status = el("div", { class: "remote-status" }, el("i"), el("span"));
  const warn = el(
    "div",
    { class: "remote-warn" },
    el("strong", {}, "Windows is blocking your phone"),
    el(
      "p",
      {},
      "This network is set to Public, so Windows blocks your phone. Make it Private, then reload the page on your phone.",
    ),
    el(
      "button",
      { class: "btn secondary small", onclick: () => call("remote_network_settings").catch(() => {}) },
      "Open network settings",
    ),
  );

  const urls = () => store.remote?.urls || [];
  const paint = () => {
    const list = urls();
    const url = list.length ? list[pick % list.length] : "";
    code.replaceChildren(url ? qrSvg(url) : el("p", { class: "muted small-text" }, "No Wi-Fi network found on this PC."));
    link.textContent = url;
    copy.hidden = !url;
    other.hidden = list.length < 2;
  };
  const showStatus = () => {
    const phones = store.remote?.phones || 0;
    status.classList.toggle("on", phones > 0);
    status.lastChild.textContent = phones ? t("Your phone is connected") : t("Waiting for your phone…");
    warn.hidden = !store.remote?.public || phones > 0;
  };

  copy.onclick = async () => {
    await navigator.clipboard.writeText(link.textContent);
    toast("Link copied");
  };
  other.onclick = () => {
    pick++;
    paint();
  };
  renew.onclick = async () => {
    update("remote", await call("remote_new_link"));
    toast("Scan the code with your phone's camera.");
  };

  paint();
  showStatus();
  const stop = subscribe("remote", () => {
    showStatus();
    if (!store.remote?.running) {
      return;
    }
    paint();
  });
  const poll = setInterval(loadRemote, 2500);

  const body = el(
    "div",
    { class: "remote" },
    el("div", { class: "remote-code" }, code),
    el(
      "div",
      { class: "remote-side" },
      el("p", { class: "muted remote-intro" }, "Read in bed or on the couch: your phone shows the VN and controls it."),
      steps(),
      status,
      warn,
      el("div", { class: "remote-link-row" }, link, copy),
      el("div", { class: "remote-more" }, other, renew),
      el("p", { class: "muted small-text remote-note" }, "If Windows asks, let Shiori use private networks so your phone can reach it."),
    ),
  );

  const answer = await openDialog({
    title: "Read on your phone",
    body,
    width: 680,
    closeOnBackdrop: true,
    actions: [
      { label: "Turn off", kind: "secondary", value: "stop" },
      { label: "Done", value: null },
    ],
  });
  stop();
  clearInterval(poll);
  if (answer === "stop") {
    await call("remote_stop");
    update("remote", { running: false });
  }
}
