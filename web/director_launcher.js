import { app } from "../../scripts/app.js";

// Opens the Director app in its own tab; reuses the tab when it is already open.
const URL_PATH = "/amiaomiao_h3/director/app/";
const open = () => window.open(new URL(URL_PATH, location.origin).href, "ximiao-h3-director");

app.registerExtension({
  name: "ximiao.H3.DirectorLauncher",
  commands: [{ id: "ximiao.h3.openDirector", label: "打开 H3 导演台", icon: "pi pi-video", function: open }],
  menuCommands: [{ path: ["阿喵喵 H3"], commands: ["ximiao.h3.openDirector"] }],
  actionBarButtons: [{ icon: "pi pi-video", label: "H3 导演台", tooltip: "在新标签页打开 Ximiao H3 导演台", onClick: open }],
});
