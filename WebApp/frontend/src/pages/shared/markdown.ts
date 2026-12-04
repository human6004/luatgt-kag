export type InlineNode =
  | { type: "text"; value: string }
  | { type: "break" }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "code"; value: string }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "citation"; index: number; raw: string };

export type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "list"; ordered: boolean; start: number; items: InlineNode[][] }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "table"; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "code"; lang: string; value: string };

export function safeHref(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

const wordChar = /[\p{L}\p{N}]/u;

function findClosing(text: string, from: number, marker: string): number {
  let pos = from;
  while (pos < text.length) {
    const idx = text.indexOf(marker, pos);
    if (idx < 0) return -1;
    if (text[idx - 1] === "\\") {
      pos = idx + 1;
      continue;
    }
    if (marker === "*" && text[idx + 1] === "*") {
      pos = idx + 2;
      continue;
    }
    if (marker === "_" && (text[idx + 1] === "_" || (text[idx + 1] && wordChar.test(text[idx + 1])))) {
      pos = idx + 1;
      continue;
    }
    if (marker === "__" && text[idx + 2] && wordChar.test(text[idx + 2])) {
      pos = idx + 2;
      continue;
    }
    if (idx > from && !/\s/.test(text[idx - 1])) return idx;
    pos = idx + marker.length;
  }
  return -1;
}

function pushText(out: InlineNode[], value: string) {
  if (!value) return;
  const last = out[out.length - 1];
  if (last?.type === "text") last.value += value;
  else out.push({ type: "text", value });
}

function pushNodes(out: InlineNode[], nodes: InlineNode[]) {
  for (const node of nodes) {
    if (node.type === "text") pushText(out, node.value);
    else out.push(node);
  }
}

export function parseInline(text: string, streaming = false): InlineNode[] {
  const out: InlineNode[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Hard/soft line break preserved inside paragraphs and list items
    if (ch === "\n") {
      out.push({ type: "break" });
      i += 1;
      continue;
    }

    // Backslash escape for Markdown punctuation
    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!|>]/.test(text[i + 1])) {
      pushText(out, text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        out.push({ type: "code", value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      if (streaming && end < 0) {
        const rest = text.slice(i + 1);
        if (rest) out.push({ type: "code", value: rest });
        break;
      }
    }

    // Bold + italic (***)
    if (text.startsWith("***", i) && i + 3 <= text.length) {
      const end = findClosing(text, i + 3, "***");
      if (end > i + 3) {
        out.push({
          type: "strong",
          children: [{ type: "em", children: parseInline(text.slice(i + 3, end), false) }],
        });
        i = end + 3;
        continue;
      }
      if (streaming && end < 0) {
        const rest = text.slice(i + 3);
        if (rest && !/^\s/.test(rest)) {
          out.push({
            type: "strong",
            children: [{ type: "em", children: parseInline(rest, true) }],
          });
          break;
        }
        if (!rest) break;
      }
    }

    // Bold (** or __)
    if (
      (text.startsWith("**", i) && (!text[i + 2] || !/\s/.test(text[i + 2]))) ||
      (text.startsWith("__", i) &&
        !(i > 0 && wordChar.test(text[i - 1])) &&
        (!text[i + 2] || !/\s/.test(text[i + 2])))
    ) {
      const marker = text.slice(i, i + 2);
      const end = findClosing(text, i + 2, marker);
      if (end > i + 2) {
        out.push({ type: "strong", children: parseInline(text.slice(i + 2, end), false) });
        i = end + 2;
        continue;
      }
      if (streaming && end < 0) {
        const rest = text.slice(i + 2);
        if (rest) {
          out.push({ type: "strong", children: parseInline(rest, true) });
        }
        break;
      }
    }

    // Italic (* or _)
    if (
      (ch === "*" && text[i + 1] !== "*" && (!text[i + 1] || !/\s/.test(text[i + 1]))) ||
      (ch === "_" &&
        text[i + 1] !== "_" &&
        !(i > 0 && wordChar.test(text[i - 1])) &&
        (!text[i + 1] || !/\s/.test(text[i + 1])))
    ) {
      const end = findClosing(text, i + 1, ch);
      if (end > i + 1) {
        out.push({ type: "em", children: parseInline(text.slice(i + 1, end), false) });
        i = end + 1;
        continue;
      }
      if (streaming && end < 0 && i === text.length - 1) {
        // Hide bare trailing '*' or '_' until next token arrives.
        break;
      }
      if (streaming && end < 0 && ch === "*" && text.slice(i + 1).length > 0) {
        out.push({ type: "em", children: parseInline(text.slice(i + 1), true) });
        break;
      }
    }

    // Link [label](url) or Citation [1]
    if (ch === "[") {
      // Legal citation [1] (not followed by '(')
      const cite = /^\[(\d+)\](?!\()/.exec(text.slice(i));
      if (cite) {
        out.push({ type: "citation", index: Number(cite[1]), raw: cite[0] });
        i += cite[0].length;
        continue;
      }

      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const href = safeHref(text.slice(closeBracket + 2, closeParen));
          if (href) {
            out.push({ type: "link", href, children: parseInline(label, false) });
          } else {
            pushNodes(out, parseInline(label, false));
          }
          i = closeParen + 1;
          continue;
        }
        if (streaming && closeParen < 0) {
          // Incomplete link target while streaming: show label without raw URL syntax.
          pushNodes(out, parseInline(text.slice(i + 1, closeBracket), false));
          break;
        }
      }
    }

    pushText(out, ch);
    i += 1;
  }

  return out;
}

const tableDivider = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

const unorderedRe = /^\s*[-*+]\s+(.*)$/;
const orderedRe = /^\s*(\d+)\.\s+(.*)$/;
const headingRe = /^(#{1,6})\s+(.*)$/;
const fenceRe = /^\s*```([A-Za-z0-9_-]*)\s*$/;

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index];
  if (!line.trim()) return true;
  if (fenceRe.test(line) || headingRe.test(line) || /^\s*>\s?/.test(line)) return true;
  if (unorderedRe.test(line) || orderedRe.test(line)) return true;
  if (line.includes("|") && index + 1 < lines.length && tableDivider.test(lines[index + 1])) {
    return true;
  }
  return false;
}

export function parseMarkdown(input: string, streaming = false): BlockNode[] {
  const normalized = input.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = fenceRe.exec(line);
    if (fence) {
      const lang = fence[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang, value: codeLines.join("\n") });
      continue;
    }

    // Heading
    const heading = headingRe.exec(line);
    if (heading) {
      const isLast = i === lines.length - 1;
      const level = heading[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        type: "heading",
        level,
        children: parseInline(heading[2].replace(/\s+#+\s*$/, ""), streaming && isLast),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      const isLast = i >= lines.length;
      blocks.push({ type: "blockquote", blocks: parseMarkdown(quoted.join("\n"), streaming && isLast) });
      continue;
    }

    // Pipe table
    if (line.includes("|") && i + 1 < lines.length && tableDivider.test(lines[i + 1])) {
      const headerCells = splitTableRow(line);
      i += 2;
      const bodyRows: InlineNode[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const isLast = i === lines.length - 1;
        const cells = splitTableRow(lines[i]);
        bodyRows.push(cells.map((cell, ci) => parseInline(cell, streaming && isLast && ci === cells.length - 1)));
        i += 1;
      }
      blocks.push({
        type: "table",
        headers: headerCells.map((cell) => parseInline(cell, false)),
        rows: bodyRows,
      });
      continue;
    }

    // Unordered or ordered list
    const uMatch = unorderedRe.exec(line);
    const oMatch = orderedRe.exec(line);
    if (uMatch || oMatch) {
      const ordered = !!oMatch;
      const start = oMatch ? Number(oMatch[1]) : 1;
      const rawItems: string[] = [];
      while (i < lines.length) {
        const cur = ordered ? orderedRe.exec(lines[i]) : unorderedRe.exec(lines[i]);
        if (cur) {
          rawItems.push(ordered ? cur[2] : cur[1]);
          i += 1;
          continue;
        }
        if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && rawItems.length > 0) {
          rawItems[rawItems.length - 1] += "\n" + lines[i].trim();
          i += 1;
          continue;
        }
        break;
      }
      const isLastBlock = i >= lines.length;
      blocks.push({
        type: "list",
        ordered,
        start,
        items: rawItems.map((item, idx) =>
          parseInline(item, streaming && isLastBlock && idx === rawItems.length - 1),
        ),
      });
      continue;
    }

    // Paragraph (consecutive non-block-starter lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const isLastBlock = i >= lines.length;
    blocks.push({
      type: "paragraph",
      children: parseInline(paraLines.join("\n"), streaming && isLastBlock),
    });
  }

  return blocks;
}
