"use client";

import { useState, type ReactNode } from "react";

/** Small, safe markdown: no HTML passthrough, links limited to http(s). */
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]{1,400}`|\*\*[^*\n]{1,400}\*\*|\*[^*\s][^*\n]{0,300}\*|\[[^[\]\n]{1,300}\]\(https?:\/\/[^\s()]{1,2000}\)|https?:\/\/[^\s<>()"']{1,2000})/g).map((t, i) => {
    if (/^`.+`$/.test(t)) return <code key={i}>{t.slice(1, -1)}</code>;
    if (/^\*\*.+\*\*$/.test(t)) return <strong key={i}>{t.slice(2, -2)}</strong>;
    if (/^\*[^*\s].*\*$/.test(t)) return <em key={i}>{t.slice(1, -1)}</em>;
    const link = t.match(/^\[([^\]]+)\]\((.+)\)$/);
    if (link || /^https?:\/\//.test(t)) return <a key={i} href={link ? link[2] : t} target="_blank" rel="noopener noreferrer">{link ? link[1] : t}</a>;
    return t;
  });
}

function Code({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="wk-code">
      <button type="button" className="wk-text-btn" onClick={() => void navigator.clipboard.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>
        {copied ? "Copied" : "Copy"}
      </button>
      <pre>{code}</pre>
    </div>
  );
}

export function Prose({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length;) {
    const take = (re: RegExp) => { const b: string[] = []; while (i < lines.length && re.test(lines[i])) b.push(lines[i++].replace(re, "")); return b; };
    const line = lines[i], k = out.length;
    if (line.trim().startsWith("```")) {
      const buf: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith("```"); i++) buf.push(lines[i]);
      i++;
      out.push(<Code key={k} code={buf.join("\n")} />);
    } else if (/^#{1,6}\s/.test(line)) { out.push(<h3 key={k}>{inline(line.replace(/^#+\s*/, ""))}</h3>); i++; }
    else if (/^\s*[-*]\s+/.test(line)) out.push(<ul key={k}>{take(/^\s*[-*]\s+/).map((t, j) => <li key={j}>{inline(t)}</li>)}</ul>);
    else if (/^\s*\d+[.)]\s+/.test(line)) out.push(<ol key={k}>{take(/^\s*\d+[.)]\s+/).map((t, j) => <li key={j}>{inline(t)}</li>)}</ol>);
    else if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const cells = rows.filter((r) => !/^[\s|:-]+$/.test(r)).map((r) => r.trim().slice(1, -1).split("|"));
      out.push(<div key={k} className="wk-table"><table><tbody>{cells.map((r, a) => <tr key={a}>{r.map((c, b) => (a ? <td key={b}>{inline(c.trim())}</td> : <th key={b}>{inline(c.trim())}</th>))}</tr>)}</tbody></table></div>);
    } else if (!line.trim()) i++;
    else {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*[-*]\s+|\s*\d+[.)]\s+|\s*\|.*\|\s*$)/.test(lines[i])) buf.push(lines[i++]);
      if (!buf.length) buf.push(lines[i++]);
      out.push(<p key={k}>{inline(buf.join("\n"))}</p>);
    }
  }
  return <div className="wk-prose">{out}</div>;
}
