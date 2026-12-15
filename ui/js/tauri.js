const tauri = window.__TAURI__;

export const invoke = tauri.core.invoke;
export const listen = tauri.event.listen;
export const currentWindow = () => tauri.window.getCurrentWindow();
export const listenHere = (event, handler) =>
  tauri.webviewWindow.getCurrentWebviewWindow().listen(event, handler);

export function fileUrl(path) {
  return path ? tauri.core.convertFileSrc(path) : "";
}

export function pickFile({ title, filters, defaultPath } = {}) {
  return tauri.dialog.open({ title, filters, defaultPath, multiple: false, directory: false });
}

export async function pickFiles({ title, filters, defaultPath } = {}) {
  const picked = await tauri.dialog.open({ title, filters, defaultPath, multiple: true, directory: false });
  return Array.isArray(picked) ? picked : picked ? [picked] : [];
}

export function pickFolder({ title, defaultPath } = {}) {
  return tauri.dialog.open({ title, defaultPath, directory: true, multiple: false });
}

export function pickSaveFile({ title, filters, defaultPath } = {}) {
  return tauri.dialog.save({ title, filters, defaultPath });
}
