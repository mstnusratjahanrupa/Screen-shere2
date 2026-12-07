import { i as registerSW, n as App, o as require_client, r as require_jsx_runtime, s as require_react, t as ErrorBoundary } from "./src-iGQoLzGz.js";
// src/DisplayApp.tsx
var import_react = require_react();
var import_client = require_client();
var import_jsx_runtime = require_jsx_runtime();
function DisplayApp() {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(App, {});
}
// src/display-main.tsx
registerSW({ immediate: true });
(0, import_client.createRoot)(document.getElementById("root")).render(/* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_react.StrictMode, { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ErrorBoundary, { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(DisplayApp, {}) }) }));
