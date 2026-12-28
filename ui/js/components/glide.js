const LINES = ".game-tabs, .tabs";
const SELECTOR = `${LINES}, .seg:not(.sort-bar), .settings-tabs`;

const hosts = new Set();
const bars = new WeakMap();
const sizes = new ResizeObserver((entries) => {
  for (const entry of entries) {
    place(entry.target);
  }
});

function attach(host) {
  if (hosts.has(host) || !host.querySelector(":scope > button")) {
    return;
  }
  let bar = bars.get(host);
  if (!bar) {
    bar = document.createElement("i");
    bar.className = `glide-bar ${host.matches(LINES) ? "glide-line" : "glide-pill"}`;
    bar.setAttribute("aria-hidden", "true");
    bars.set(host, bar);
  }
  hosts.add(host);
  host.classList.add("glide");
  sizes.observe(host);
  place(host);
}

function place(host) {
  const bar = bars.get(host);
  if (!bar) {
    return;
  }
  if (bar.parentElement !== host) {
    host.append(bar);
  }
  const on = host.querySelector(":scope > button.on:not([hidden])");
  if (!on || !on.offsetWidth) {
    bar.classList.remove("shown", "ready");
    return;
  }
  const line = bar.classList.contains("glide-line");
  bar.style.width = `${on.offsetWidth}px`;
  bar.style.height = line ? "" : `${on.offsetHeight}px`;
  bar.style.transform = `translate(${on.offsetLeft}px, ${line ? 0 : on.offsetTop}px)`;
  if (!bar.classList.contains("shown")) {
    bar.classList.add("shown");
    void getComputedStyle(bar).transform;
    bar.classList.add("ready");
  }
}

function scan(node, found) {
  if (node.nodeType !== 1 || node.classList.contains("glide-bar")) {
    return;
  }
  if (node.matches(SELECTOR)) {
    found.add(node);
  }
  for (const inner of node.querySelectorAll(SELECTOR)) {
    found.add(inner);
  }
}

const watcher = new MutationObserver((records) => {
  const dirty = new Set();
  const found = new Set();
  let removed = false;
  for (const record of records) {
    const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
    if (!target || target.classList.contains("glide-bar")) {
      continue;
    }
    const host = target.closest(SELECTOR);
    if (host && hosts.has(host)) {
      dirty.add(host);
    }
    for (const node of record.addedNodes) {
      scan(node, found);
    }
    removed ||= record.removedNodes.length > 0;
  }
  if (removed) {
    for (const host of hosts) {
      if (!host.isConnected) {
        sizes.unobserve(host);
        hosts.delete(host);
      }
    }
  }
  for (const host of found) {
    if (host.isConnected) {
      attach(host);
    }
  }
  for (const host of dirty) {
    place(host);
  }
});

watcher.observe(document.body, {
  subtree: true,
  childList: true,
  attributes: true,
  attributeFilter: ["class", "hidden"],
});

for (const host of document.querySelectorAll(SELECTOR)) {
  attach(host);
}
