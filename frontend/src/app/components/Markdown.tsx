// Dependency-free, XSS-safe markdown renderer for chat bubbles (AI/operator
// text only — user input is rendered as plain text, it doesn't need formatting).
// No dangerouslySetInnerHTML anywhere: everything goes through React elements.
//
// Supports: **bold**, *italic*, `code`, "-"/"*" bullet lists, "1." numbered
// lists, and line breaks. Anything else (headings, tables, links) is left as
// plain text — the chat prompts only ever ask the model for bold/lists.

import type { CSSProperties } from "react";

const listItemStyle: CSSProperties = { margin: "2px 0" };
const codeStyle: CSSProperties = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: "0.92em",
  background: "rgba(0,0,0,0.06)",
  padding: "1px 5px",
  borderRadius: "4px",
};

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const re = /(\*\*(.+?)\*\*|`(.+?)`|\*(.+?)\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;

  while ((match = re.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[2] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-${i++}`}>{match[2]}</strong>);
    } else if (match[3] !== undefined) {
      nodes.push(<code key={`${keyPrefix}-${i++}`} style={codeStyle}>{match[3]}</code>);
    } else if (match[4] !== undefined) {
      nodes.push(<em key={`${keyPrefix}-${i++}`}>{match[4]}</em>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function Markdown({ text }: { text: string }): React.ReactElement {
  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];

  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);

    if (bullet) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*[-*]\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      blocks.push(
        <ul key={`ul-${key++}`} style={{ margin: "6px 0", paddingLeft: "20px" }}>
          {items.map((it, idx) => (
            <li key={idx} style={listItemStyle}>{renderInline(it, `ul-${key}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (numbered) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      blocks.push(
        <ol key={`ol-${key++}`} style={{ margin: "6px 0", paddingLeft: "20px" }}>
          {items.map((it, idx) => (
            <li key={idx} style={listItemStyle}>{renderInline(it, `ol-${key}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    if (line.trim() === "") {
      i++;
      continue;
    }

    blocks.push(
      <p key={`p-${key++}`} style={{ margin: "4px 0", lineHeight: 1.5 }}>
        {renderInline(line, `p-${key}`)}
      </p>,
    );
    i++;
  }

  return <>{blocks}</>;
}
