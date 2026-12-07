import { a as Capacitor, i as registerSW, n as App, o as require_client, r as require_jsx_runtime, s as require_react, t as ErrorBoundary } from "./src-BHtI6dK3.js";
// src/main.tsx
var import_react = require_react();
var import_client = require_client();
var import_jsx_runtime = require_jsx_runtime();
if (Capacitor.isNativePlatform()) {
	if (typeof navigator !== "undefined" && "serviceWorker" in navigator) navigator.serviceWorker.getRegistrations().then(async (regs) => {
		const hadController = Boolean(navigator.serviceWorker.controller);
		await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
		if (typeof caches !== "undefined") {
			const keys = await caches.keys().catch(() => []);
			await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
		}
		if ((regs.length > 0 || hadController) && !sessionStorage.getItem("chatmeet_sw_purged")) {
			sessionStorage.setItem("chatmeet_sw_purged", "1");
			window.location.reload();
		}
	}).catch(() => {});
} else registerSW({ immediate: true });
(0, import_client.createRoot)(document.getElementById("root")).render(/* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_react.StrictMode, { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ErrorBoundary, { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(App, {}) }) }));
