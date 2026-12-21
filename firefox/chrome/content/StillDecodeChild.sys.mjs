// Runs in an empty page in a sandboxed content process: a pack's picture or
// sound file goes in, plain pixels or samples come out (StillPacks.sys.mjs,
// safePicture and safeSound). A picture inside an <img> runs no script and
// loads nothing.
export class StillDecodeChild extends JSWindowActorChild {
  async receiveMessage({ name, data }) {
    if (name === "Still:Picture") return this.picture(data);
    if (name === "Still:Sound") return this.sound(data);
    return null;
  }
  /** size: drawn whole into a square of that many pixels. edge: at most that long. */
  async picture({ bytes, type, size, edge }) {
    const win = this.contentWindow;
    const url = win.URL.createObjectURL(new win.Blob([Cu.cloneInto(bytes, win)], Cu.cloneInto({ type }, win)));
    try {
      const image = new win.Image();
      image.src = url;
      await image.decode();
      const wide = image.naturalWidth || 1, tall = image.naturalHeight || 1;
      const scale = size ? size / Math.max(wide, tall) : Math.min(1, edge / Math.max(wide, tall));
      const w = Math.max(1, Math.round(wide * scale)), h = Math.max(1, Math.round(tall * scale));
      const canvas = this.document.createElement("canvas");
      canvas.width = size || w;
      canvas.height = size || h;
      const context = canvas.getContext("2d");
      context.drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      return { width: canvas.width, height: canvas.height, pixels: Cu.cloneInto(pixels, globalThis) };
    } finally { win.URL.revokeObjectURL(url); }
  }
  async sound({ bytes, rate }) {
    const win = this.contentWindow;
    const context = new win.OfflineAudioContext(1, 1, rate);
    const buffer = await context.decodeAudioData(Cu.cloneInto(bytes.slice().buffer, win));
    const channels = [];
    for (let i = 0; i < Math.min(2, buffer.numberOfChannels); i++) channels.push(Cu.cloneInto(buffer.getChannelData(i), globalThis));
    return { channels };
  }
}
