import { Fragment, memo, type ReactNode } from "react";
import { parseInline, parseMarkdown, type BlockNode, type InlineNode } from "./markdown";

export interface CitationBadgeTarget {
  label: string;
}

interface MarkdownContentProps {
  text: string;
  streaming?: boolean;
  inline?: boolean;
  citations?: CitationBadgeTarget[];
  onOpenCitation?: (index: number, trigger: HTMLButtonElement) => void;
}

function Cursor() {
  return <span className="streaming-cursor" aria-hidden="true" />;
}

function renderInline(
  nodes: InlineNode[],
  streaming: boolean,
  citations?: CitationBadgeTarget[],
  onOpenCitation?: (index: number, trigger: HTMLButtonElement) => void,
  prefix = "i",
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${prefix}-${index}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.value}</Fragment>;
      case "break":
        return <br key={key} />;
      case "strong":
        return (
          <strong key={key} className="font-semibold text-navy">
            {renderInline(node.children, streaming, citations, onOpenCitation, `${key}-b`)}
          </strong>
        );
      case "em":
        return (
          <em key={key} className="italic">
            {renderInline(node.children, streaming, citations, onOpenCitation, `${key}-e`)}
          </em>
        );
      case "code":
        return (
          <code
            key={key}
            className="rounded bg-hover px-1.5 py-0.5 font-mono text-[0.88em] text-navy-light"
          >
            {node.value}
          </code>
        );
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent-strong underline decoration-accent/60 underline-offset-2 hover:decoration-accent-strong"
          >
            {renderInline(node.children, streaming, citations, onOpenCitation, `${key}-a`)}
          </a>
        );
      case "citation": {
        const citationIndex = node.index - 1;
        const citation = !streaming && citations ? citations[citationIndex] : undefined;
        if (!citation || !onOpenCitation) return <Fragment key={key}>{node.raw}</Fragment>;
        return (
          <button
            type="button"
            key={key}
            onClick={(event) => onOpenCitation(citationIndex, event.currentTarget)}
            aria-label={`Trích dẫn ${citationIndex + 1} – ${citation.label}`}
            className="mx-1 inline-block text-sm font-semibold text-accent-strong underline focus-visible:outline-2 focus-visible:outline-accent-strong"
          >
            {node.raw}
          </button>
        );
      }
    }
  });
}

function renderBlocks(
  blocks: BlockNode[],
  streaming: boolean,
  citations?: CitationBadgeTarget[],
  onOpenCitation?: (index: number, trigger: HTMLButtonElement) => void,
  prefix = "b",
): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${prefix}-${index}`;
    const tail = streaming && index === blocks.length - 1;
    switch (block.type) {
      case "heading": {
        const cls =
          block.level <= 2
            ? "text-[17px] font-semibold leading-snug text-navy"
            : "text-[15.5px] font-semibold leading-snug text-navy";
        const content = (
          <>
            {renderInline(block.children, streaming, citations, onOpenCitation, `${key}-h`)}
            {tail && <Cursor />}
          </>
        );
        return block.level <= 2 ? (
          <h3 key={key} className={cls}>
            {content}
          </h3>
        ) : (
          <h4 key={key} className={cls}>
            {content}
          </h4>
        );
      }
      case "paragraph":
        return (
          <p key={key}>
            {renderInline(block.children, streaming, citations, onOpenCitation, `${key}-p`)}
            {tail && <Cursor />}
          </p>
        );
      case "list": {
        const items = block.items.map((item, itemIdx) => (
          <li key={`${key}-li-${itemIdx}`} className="leading-[1.7]">
            {renderInline(item, streaming, citations, onOpenCitation, `${key}-li-${itemIdx}`)}
            {tail && itemIdx === block.items.length - 1 && <Cursor />}
          </li>
        ));
        return block.ordered ? (
          <ol key={key} start={block.start} className="list-decimal space-y-1.5 pl-5">
            {items}
          </ol>
        ) : (
          <ul key={key} className="list-disc space-y-1.5 pl-5">
            {items}
          </ul>
        );
      }
      case "blockquote":
        return (
          <blockquote
            key={key}
            className="space-y-2 border-l-2 border-accent pl-3.5 text-navy-light"
          >
            {renderBlocks(block.blocks, tail, citations, onOpenCitation, `${key}-q`)}
          </blockquote>
        );
      case "table":
        return (
          <div key={key} className="overflow-x-auto rounded-lg border border-line">
            <table className="min-w-full border-collapse text-left text-[14.5px]">
              <thead>
                <tr>
                  {block.headers.map((header, hi) => (
                    <th key={`${key}-th-${hi}`} className="px-3 py-2 font-semibold text-navy">
                      {renderInline(header, streaming, citations, onOpenCitation, `${key}-th-${hi}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {block.rows.map((row, ri) => (
                  <tr key={`${key}-tr-${ri}`}>
                    {row.map((cell, ci) => (
                      <td key={`${key}-td-${ri}-${ci}`} className="px-3 py-2 align-top">
                        {renderInline(cell, streaming, citations, onOpenCitation, `${key}-td-${ri}-${ci}`)}
                        {tail && ri === block.rows.length - 1 && ci === row.length - 1 && <Cursor />}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "code":
        return (
          <pre
            key={key}
            className="overflow-x-auto rounded-lg border border-line bg-hover px-3.5 py-2.5 font-mono text-[13.5px] leading-relaxed text-navy"
          >
            <code>
              {block.value}
              {tail && <Cursor />}
            </code>
          </pre>
        );
    }
  });
}

function MarkdownContent({
  text,
  streaming = false,
  inline = false,
  citations,
  onOpenCitation,
}: MarkdownContentProps) {
  if (!text) {
    if (!streaming) return null;
    return inline ? <Cursor /> : <p><Cursor /></p>;
  }
  if (inline) {
    return (
      <>
        {renderInline(parseInline(text, streaming), streaming, citations, onOpenCitation)}
        {streaming && <Cursor />}
      </>
    );
  }
  const blocks = parseMarkdown(text, streaming);
  return <>{renderBlocks(blocks, streaming, citations, onOpenCitation)}</>;
}

export default memo(MarkdownContent);
