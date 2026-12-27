import { api } from "../../scripts/api.js";
import { app } from "../../scripts/app.js";

// Opens the Director app in its own tab; reuses the tab when it is already open.
const URL_PATH = "/amiaomiao_h3/director/app/";
const open = () => window.open(new URL(api.apiURL(URL_PATH), location.origin).href, "ximiao-h3-director");

app.registerExtension({
  name: "ximiao.H3.DirectorLauncher",
  commands: [{ id: "ximiao.h3.openDirector", label: "打开阿喵喵导演台", icon: "pi pi-video", function: open }],
  menuCommands: [{ path: ["阿喵喵 H3"], commands: ["ximiao.h3.openDirector"] }],
  actionBarButtons: [{ icon: "pi pi-video", label: "阿喵喵导演台", tooltip: "打开阿喵喵导演台（新标签页）", onClick: open }],
});
