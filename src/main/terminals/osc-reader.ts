/** BEL or ST's ESC; CAN and SUB break a sequence off. */
// eslint-disable-next-line no-control-regex
const END = /[\x07\x1b\x18\x1a]/g;

/** The longest sequence read: what grows past it is dropped. */
const MAX_LENGTH = 4096;

/** How much of the end of `text` may be the beginning of `start`. */
function startedAtEnd(text: string, start: string): string {
  for (let length = Math.min(start.length - 1, text.length); length > 0; length -= 1) {
    if (text.endsWith(start.slice(0, length))) {
      return start.slice(0, length);
    }
  }
  return "";
}

/** Reads the bodies of the OSC sequences numbered `code` out of one process's output, chunk by chunk,
 *  which can cut one anywhere. */
export function createOscReader(code: number): (chunk: string) => string[] {
  const opening = `\x1b]${code};`;
  let held = "";
  return (chunk) => {
    const text = held + chunk;
    held = "";
    const bodies: string[] = [];
    let start = text.indexOf(opening);
    while (start !== -1) {
      END.lastIndex = start + opening.length;
      const end = END.exec(text);
      if (!end) {
        held = text.length - start <= MAX_LENGTH ? text.slice(start) : "";
        return bodies;
      }
      if (end[0] !== "\x18" && end[0] !== "\x1a" && end.index - start <= MAX_LENGTH) {
        bodies.push(text.slice(start + opening.length, end.index));
      }
      start = text.indexOf(opening, end.index);
    }
    held = startedAtEnd(text, opening);
    return bodies;
  };
}
