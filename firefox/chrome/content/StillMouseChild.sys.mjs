// Raw mouse movement for games: the page's side (StillMouse.sys.mjs).
//
// element.requestPointerLock({ unadjustedMovement: true }) is the standard way
// to ask for it. Firefox on Linux always refuses that; here it is granted, and
// its promise resolves only once movement is raw. A page that does not ask
// goes through Firefox's own code. If Firefox learns to do it itself one day,
// its own answer is used.

// Whether this Firefox grants it by itself; asked once in every page process.
let native = null;
// Whether a lock of this process was given raw movement.
let wasRaw = false;

export class StillMouseChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type !== "DOMWindowCreated") return;
    const win = this.contentWindow;
    if (!win) return;
    try { this.install(win); } catch (error) { console.error("Raw mouse could not start in this page", error); }
  }

  install(win) {
    // Always the page's own function, called as the page: Firefox still checks
    // for a click, focus and the frame's permissions itself.
    const page = Cu.waiveXrays(win);
    const prototype = page.Element?.prototype;
    const lock = prototype?.requestPointerLock;
    if (typeof lock !== "function") return;
    const actor = this;
    const ask = (element, raw) => {
      const options = new page.Object();
      options.unadjustedMovement = raw;
      return Reflect.apply(lock, element, [options]);
    };

    const probe = async (element) => {
      // Its refusal is not the page's business: the real request follows.
      const handler = actor.docShell.chromeEventHandler;
      const quiet = (event) => { if (event.target === actor.document) event.stopImmediatePropagation(); };
      handler.addEventListener("pointerlockerror", quiet, true);
      try {
        await ask(element, true);
        native = true;
      } catch {
        native = false;
        // The event comes as a task of its own.
        await new Promise((resolve) => win.setTimeout(resolve, 0));
      } finally { handler.removeEventListener("pointerlockerror", quiet, true); }
    };

    const rawLock = async (element) => {
      if (native === null) {
        await probe(element);
        if (native) return;
      }
      if (native) { await ask(element, true); return; }
      actor.sendAsyncMessage("Still:MouseNext", { raw: true });
      try {
        await ask(element, false);
      } catch (error) {
        actor.sendAsyncMessage("Still:MouseNext", { raw: false });
        throw error;
      }
      if (await actor.sendQuery("Still:MouseNow", { raw: true })) { wasRaw = true; return; }
      // Never a yes that is not true: the lock is given back.
      if (actor.document?.pointerLockElement) actor.document.exitPointerLock();
      throw new page.DOMException("Movement without acceleration is not available.", "NotSupportedError");
    };

    const requestPointerLock = function () {
      const options = arguments[0];
      let raw = false;
      if (options && typeof options === "object") raw = Boolean(Cu.waiveXrays(options).unadjustedMovement);
      if (raw) {
        return new page.Promise(Cu.exportFunction((resolve, reject) => {
          rawLock(this).then(() => resolve(), (error) => reject(error));
        }, win));
      }
      // The same lock can go back to the desktop's movement.
      actor.sendAsyncMessage("Still:MouseNext", { raw: false });
      const result = Reflect.apply(lock, this, [...arguments]);
      if (wasRaw) Promise.resolve(result).then(() => actor.sendAsyncMessage("Still:MouseNow", { raw: false }), () => {});
      return result;
    };
    const descriptor = page.Object.getOwnPropertyDescriptor(prototype, "requestPointerLock");
    descriptor.value = Cu.exportFunction(requestPointerLock, win);
    page.Object.defineProperty(prototype, "requestPointerLock", descriptor);
  }
}
