// Raw mouse movement for games (README, "Raw mouse for games"): the browser's
// side. Tells the library in front of libwayland (raw-mouse/raw-mouse.c) when
// a page that locks the pointer asked for movement without acceleration.
// Pages can only say yes or no; a page that is not on screen is not heard.

let library = null;

/** Opens the library. False when Still was started without it. */
export function rawMouseReady() {
  if (library) return true;
  try {
    const path = Services.env.get("STILL_RAW_MOUSE");
    if (!path.startsWith("/")) return false;
    const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
    const file = ctypes.open(path);
    const call = (name, result, ...args) => file.declare(`still_raw_mouse_${name}`, ctypes.default_abi, result, ...args);
    if (!call("ready", ctypes.int)()) { file.close(); return false; }
    library = {
      next: call("next", ctypes.void_t, ctypes.int, ctypes.double),
      now: call("now", ctypes.int, ctypes.int, ctypes.double),
      scale: call("scale", ctypes.void_t, ctypes.double)
    };
    return true;
  } catch (error) {
    console.error("Raw mouse for games is off", error);
    return false;
  }
}

// What Firefox multiplies every movement by (nsWindow::FractionalScaleFactor).
const scaleOf = (win) => win.docShell.QueryInterface(Ci.nsIBaseWindow).devicePixelsPerDesktopPixel;

// A window can move to a screen with another scale while the pointer is locked.
const watched = new WeakSet();
function watch(win) {
  if (watched.has(win)) return;
  watched.add(win);
  const next = () => {
    if (win.closed) return;
    library.scale(scaleOf(win));
    win.matchMedia(`(resolution: ${win.devicePixelRatio}dppx)`).addEventListener("change", next, { once: true });
  };
  next();
}

export class StillMouseParent extends JSWindowActorParent {
  receiveMessage(message) {
    const top = this.browsingContext?.top;
    const win = this.browsingContext?.topChromeWindow;
    if (!library || !win || !top.isActive) return false;
    const raw = message.data?.raw === true;
    if (raw) watch(win);
    if (message.name === "Still:MouseNext") { library.next(raw ? 1 : 0, scaleOf(win)); return true; }
    if (message.name === "Still:MouseNow") return Boolean(library.now(raw ? 1 : 0, scaleOf(win)));
    return false;
  }
}
