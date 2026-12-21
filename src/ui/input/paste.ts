const START = "\x1b[200~";
const END = "\x1b[201~";
// Even JSON-escaped control characters fit comfortably inside a runtime frame.
const CHUNK = 64 * 1024;

/** Intercept paste frames before terminal-kit turns their contents into keys. */
export function createPasteInput(
  // eslint-disable-next-line no-unused-vars
  keys: (chunk: Buffer) => void,
  // eslint-disable-next-line no-unused-vars
  paste: (text: string) => void,
) {
  let pending = "";
  let pasting = false;
  let streamed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    clearTimeout(timer);
    pending = "";
    pasting = false;
    streamed = false;
  }
  function receive(chunk: Buffer) {
    clearTimeout(timer);
    pending += chunk.toString("utf8");
    while (pending) {
      if (pasting) {
        const end = pending.indexOf(END);
        const length = end === -1 ? pending.length : end + END.length;
        if (length > CHUNK) {
          // Keep possible marker fragments and surrogate pairs together.
          let cut = CHUNK - END.length;
          if (/[\uD800-\uDBFF]/.test(pending[cut - 1]!)) cut--;
          streamed = true;
          paste(pending.slice(0, cut));
          pending = pending.slice(cut);
          continue;
        }
        if (end === -1) {
          // An interrupted transfer must not consume every future keystroke.
          timer = setTimeout(() => {
            const closeFrame = streamed;
            reset();
            if (closeFrame) paste(END);
          }, 10_000);
          return;
        }
        paste(pending.slice(0, length));
        pending = pending.slice(length);
        pasting = false;
        streamed = false;
        continue;
      }
      const start = pending.indexOf(START);
      if (start !== -1) {
        const before = pending.slice(0, start);
        pending = pending.slice(start);
        pasting = true;
        if (before) keys(Buffer.from(before));
        continue;
      }
      let keep = Math.min(START.length - 1, pending.length);
      while (keep && !pending.endsWith(START.slice(0, keep))) keep--;
      const normal = pending.slice(0, pending.length - keep);
      pending = pending.slice(normal.length);
      if (normal) keys(Buffer.from(normal));
      // A standalone Escape must still reach the normal key handler.
      if (pending) timer = setTimeout(() => {
        const raw = pending;
        reset();
        keys(Buffer.from(raw));
      }, 30);
      return;
    }
  }
  return { receive, reset };
}
