const SELECTOR = 'input[type="range"]';

let queued = false;

function fill(input) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const part = Math.min(1, Math.max(0, (Number(input.value) - min) / (max - min || 1)));
  input.style.setProperty("--fill", `${(part * 100).toFixed(2)}%`);
}

function fillAll() {
  queued = false;
  for (const input of document.querySelectorAll(SELECTOR)) {
    fill(input);
  }
}

function soon() {
  if (!queued) {
    queued = true;
    requestAnimationFrame(fillAll);
  }
}

const onEdit = (event) => event.target.matches?.(SELECTOR) && fill(event.target);
document.addEventListener("input", onEdit, true);
document.addEventListener("change", onEdit, true);
new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true });
soon();
