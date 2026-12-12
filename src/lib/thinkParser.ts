/**
 * Chunk-safe parser for <think>...</think> tags split across SSE deltas.
 */
export function createThinkParser() {
  let inThink = false;
  let pending = "";

  const OPEN = "<think>";
  const CLOSE = "</think>";

  const partialSuffixLen = (buf: string, tag: string) => {
    const max = Math.min(buf.length, tag.length - 1);
    for (let len = max; len >= 1; len--) {
      if (buf.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  };

  return {
    push(chunk: string): { content: string; reasoning: string } {
      let content = "";
      let reasoning = "";
      let buf = pending + chunk;
      pending = "";

      while (buf.length > 0) {
        if (!inThink) {
          const idx = buf.indexOf(OPEN);
          if (idx >= 0) {
            content += buf.slice(0, idx);
            buf = buf.slice(idx + OPEN.length);
            inThink = true;
          } else {
            const keep = partialSuffixLen(buf, OPEN);
            content += buf.slice(0, buf.length - keep);
            pending = buf.slice(buf.length - keep);
            break;
          }
        } else {
          const idx = buf.indexOf(CLOSE);
          if (idx >= 0) {
            reasoning += buf.slice(0, idx);
            buf = buf.slice(idx + CLOSE.length);
            inThink = false;
          } else {
            const keep = partialSuffixLen(buf, CLOSE);
            reasoning += buf.slice(0, buf.length - keep);
            pending = buf.slice(buf.length - keep);
            break;
          }
        }
      }
      return { content, reasoning };
    },
    flush(): { content: string; reasoning: string } {
      const rem = pending;
      pending = "";
      return inThink ? { content: "", reasoning: rem } : { content: rem, reasoning: "" };
    },
  };
}
