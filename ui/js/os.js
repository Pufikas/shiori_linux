import { call } from "./ui.js";

export const platform = await call("platform");
export const isLinux = platform === "linux";
document.documentElement.dataset.os = platform;