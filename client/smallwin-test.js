const { app, BrowserWindow } = require("electron");
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 380, height: 350, frame: false, thickFrame: false, transparent: true, show: false, resizable: false, alwaysOnTop: true, skipTaskbar: false, hasShadow: false, backgroundColor: "#00000000", title: "SmallWinProbe" });
  w.setMinimumSize(1, 1);
  w.setAlwaysOnTop(true, "screen-saver");
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  w.setIgnoreMouseEvents(true, { forward: true });
  w.showInactive();
  w.setSize(380, 38, false);
  console.log("PROBE", JSON.stringify({ bounds: w.getBounds(), content: w.getContentBounds() }));
  setTimeout(() => app.quit(), 25000);
});
