import { useMemo } from "react";

type BlockKind = "header" | "title" | "section" | "heading" | "clause" | "point" | "paragraph" | "literal";
type SourceBlock = { kind: BlockKind; start: number; end: number };

const nationalHeader = /^(?:CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM|Độc lập\s*[-–]\s*Tự do\s*[-–]\s*Hạnh phúc)$/iu;
const documentTitle = /^(?:BỘ LUẬT|LUẬT|NGHỊ ĐỊNH|NGHỊ QUYẾT|THÔNG TƯ(?: LIÊN TỊCH)?|QUYẾT ĐỊNH|PHÁP LỆNH|VĂN BẢN HỢP NHẤT)$/u;
const sectionHeading = /^(?:(?:Phần|Chương|Mục|Tiểu mục)\s+(?:\d+|[IVXLCDM]+)|Phụ lục(?:\s+(?:\d+|[IVXLCDM]+))?)(?=[.:]|$)/iu;
const articleHeading = /^Điều\s+\d+\p{L}?(?=[.:]|$)/iu;
const introductoryParagraph = /^(?:Căn cứ|Theo đề nghị|Xét đề nghị|Chính phủ ban hành|Quốc hội ban hành|Bộ trưởng .+ ban hành)\s/u;

function sourceBlocks(text: string): SourceBlock[] {
  const blocks: SourceBlock[] = [];
  let current: SourceBlock | undefined;
  let offset = 0;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    const lineStart = offset + rawLine.indexOf(line);
    offset += rawLine.length + 1;
    if (!line) {
      current = undefined;
      continue;
    }

    const headingPrefix = /^#{1,6}[ \t]+/.exec(line)?.[0] ?? "";
    const content = line.slice(headingPrefix.length);
    const previous = blocks[blocks.length - 1];
    let kind: BlockKind = "paragraph";
    if (nationalHeader.test(content)) kind = "header";
    else if (documentTitle.test(content)) kind = "title";
    else if (
      sectionHeading.test(content) ||
      (previous?.kind === "section" && !headingPrefix && /\p{Lu}/u.test(content) && content === content.toUpperCase())
    ) kind = "section";
    else if (headingPrefix || articleHeading.test(content)) kind = "heading";
    else if (/^\d+\.[ \t]+/.test(content)) kind = "clause";
    else if (/^[a-zđ]\)[ \t]+/iu.test(content)) kind = "point";
    else if (/^(?:\||<\/?(?:table|thead|tbody|tfoot|tr|th|td)\b)/i.test(content)) kind = "literal";

    // Join PDF wraps only within the same block and keep offsets in the original text.
    const end = lineStart + line.length;
    if (current && (
      (current.kind === "literal" && kind === "literal") ||
      (kind === "paragraph" && !introductoryParagraph.test(content) && (
        current.kind === "paragraph" || current.kind === "clause" || current.kind === "point" ||
        current.kind === "title" || (current.kind === "heading" && /^(?:\p{Ll}|\d+[ \t]+\p{Ll})/u.test(content))
      ))
    )) {
      current.end = end;
    } else {
      current = { kind, start: lineStart + headingPrefix.length, end };
      blocks.push(current);
    }
  }
  return blocks;
}

const blockClass: Record<BlockKind, string> = {
  header: "my-1 text-center font-bold",
  title: "my-5 text-center text-xl font-bold",
  section: "mb-2 mt-4 text-center text-lg font-bold",
  heading: "mb-2 mt-4 text-lg font-bold",
  clause: "mb-2 ms-3",
  point: "mb-2 ms-7",
  paragraph: "mb-3",
  literal: "my-3 whitespace-pre-wrap text-sm",
};

export default function CitationDocument({ text, start, end }: { text: string; start: number; end: number }) {
  const blocks = useMemo(() => sourceBlocks(text), [text]);
  return (
    <article
      aria-label="Văn bản nguồn"
      className="mx-auto max-w-[46rem] rounded-sm border border-stone-200 bg-white px-4 py-6 text-[17px] leading-[1.55] text-stone-900 shadow-sm [overflow-wrap:anywhere] sm:px-6 lg:px-7"
      style={{ fontFamily: '"Times New Roman", Times, serif' }}
    >
      {blocks.map((block) => {
        const Tag = block.kind === "title" || block.kind === "section" ? "h3" : block.kind === "heading" ? "h4" : "p";
        const highlightStart = Math.max(start, block.start);
        const highlightEnd = Math.min(end, block.end);
        const slice = (from: number, to: number) => {
          const value = text.slice(from, to);
          return block.kind === "literal" ? value : value.replace(/[ \t]*\r?\n[ \t]*/g, " ");
        };
        return (
          <Tag key={block.start} className={blockClass[block.kind]}>
            {start >= 0 && highlightStart < highlightEnd ? (
              <>
                {slice(block.start, highlightStart)}
                <mark className="rounded-sm bg-amber-200 text-stone-900 [box-decoration-break:clone]">
                  {slice(highlightStart, highlightEnd)}
                </mark>
                {slice(highlightEnd, block.end)}
              </>
            ) : slice(block.start, block.end)}
          </Tag>
        );
      })}
    </article>
  );
}
