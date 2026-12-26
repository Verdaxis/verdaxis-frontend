import React from 'react';

// A small text renderer for model replies. All content remains React text,
// including HTML and link destinations. Dollar signs are always currency.
function emphasis(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*)/g).map((part, index) =>
    index % 2 ? <strong key={index}>{part.slice(2, -2)}</strong> : part);
}

function cells(line: string) {
  // Blank columns are significant. Dropping one would move a price under
  // the wrong heading.
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
}

const item = /^\s*(?:[-*]|(\d{1,6})\.)\s+(\S.*)$/;
function block(text: string, key: number) {
  const lines = text.split('\n');
  if (lines.length > 1 && lines[0].includes('|')) {
    const [headers, separator, ...rows] = lines.map(cells);
    if (headers.length > 1 && separator.length === headers.length
      && separator.every(cell => /^:?-{3,}:?$/.test(cell))
      && rows.every(row => row.length === headers.length)) {
      return (
        <div key={key} tabIndex={0} className="max-w-full overflow-x-auto focus-visible:outline">
          <table className="w-full text-left text-sm tabular-nums">
            <thead><tr>
              {headers.map((cell, i) => <th scope="col" key={i} className="border-b p-1">{emphasis(cell)}</th>)}
            </tr></thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>{row.map((cell, j) => <td className="p-1" key={j}>{emphasis(cell)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
  }
  const items = lines.map(line => line.match(item));
  if (items.length > 1 && items.every(match => match && Boolean(match[1]) === Boolean(items[0]?.[1]))) {
    const ordered = Boolean(items[0]?.[1]);
    const List = ordered ? 'ol' : 'ul';
    return (
      <List key={key} className={ordered ? 'list-decimal ps-5' : 'list-disc ps-5'}>
        {items.map((match, i) => match && (
          <li key={i} value={ordered ? Number(match[1]) : undefined}>{emphasis(match[2])}</li>
        ))}
      </List>
    );
  }
  return <p key={key} className="whitespace-pre-wrap">{emphasis(text)}</p>;
}

export default function MarkdownRenderer({ content }: { content: string }) {
  const paragraphs = content.trim().replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/);
  return <>{paragraphs.map(block)}</>;
}
