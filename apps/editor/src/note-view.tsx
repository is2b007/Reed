import React from "react";
import { splitNote, type NoteBlock } from "@reed/schema";

/** What a note needs to know about its links: whether they lead somewhere, and how to follow them. */
export interface NoteLinks { exists(target: string): boolean; follow(target: string): void; }

const inlineMarks = /`([^`\n]+)`|(!?)\[\[([^\]\n]+)\]\]|(!?)\[([^\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))*)\)|\*\*(?=\S)([\s\S]+?)\*\*|__(?=\S)([\s\S]+?)__(?![\p{L}\p{N}])|==(?=\S)([\s\S]+?)==|~~(?=\S)([\s\S]+?)~~|\*(?=[^\s*])([^*]+?)\*|(?<![\p{L}\p{N}])_(?=[^\s_])([\s\S]+?)_(?![\p{L}\p{N}])|\\([\\`*_{}[\]()#+.!|~=<>-])|<br\s*\/?>|\r?\n/gu;

function Inline({ text, links }: { text: string; links: NoteLinks }): React.ReactNode {
  const shown: React.ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(inlineMarks)) {
    if (match.index > at) shown.push(text.slice(at, match.index));
    const [whole, code, embed, target, picture, label, , bold, strong, marked, struck, slanted, leaning, escaped] = match;
    const key = match.index;
    const inner = (part: string) => <Inline text={part} links={links} />;
    if (code !== undefined) shown.push(<code key={key}>{code}</code>);
    else if (target !== undefined) {
      const [to = "", ...alias] = target.split(/\\?\|/);
      const name = alias.join("|") || to.replace(/#\^?/g, " › ").replace(/^ › /, "");
      shown.push(embed ? <span key={key} className="note-embed">{to}</span>
        : links.exists(to) ? <button key={key} type="button" className="note-link" title={to} onClick={() => links.follow(to)}>{name}</button>
        : <span key={key} className="note-link missing" title="There is no note with this name yet">{name}</span>);
    }
    else if (label !== undefined) shown.push(picture ? <span key={key} className="note-embed">{label || "Picture"}</span> : <span key={key} className="note-source" title={match[6]}>{inner(label)}</span>);
    else if (bold ?? strong) shown.push(<strong key={key}>{inner(bold ?? strong ?? "")}</strong>);
    else if (marked) shown.push(<mark key={key}>{inner(marked)}</mark>);
    else if (struck) shown.push(<s key={key}>{inner(struck)}</s>);
    else if (slanted ?? leaning) shown.push(<em key={key}>{inner(slanted ?? leaning ?? "")}</em>);
    else if (escaped) shown.push(escaped);
    else if (whole) shown.push(<br key={key} />);
    at = match.index + whole.length;
  }
  if (at < text.length) shown.push(text.slice(at));
  return <>{shown}</>;
}

function Item({ text, links }: { text: string; links: NoteLinks }) {
  const rows: Array<{ depth: number; mark: string; words: string }> = [];
  for (const line of text.split(/\r?\n/)) {
    const [, space = "", mark, words = ""] = /^(\s*)(?:([-*+]|\d+[.)])\s+)?(.*)$/.exec(line) ?? [];
    if (!line.trim()) continue;
    const last = rows.at(-1);
    if (mark || !last) rows.push({ depth: Math.min(5, Math.round(space.replace(/\t/g, "    ").length / 4 + 0.01)), mark: mark && /\d/.test(mark) ? mark : "•", words });
    else last.words += `\n${words}`;
  }
  return <>{rows.map((row, index) => {
    const task = /^\[(.)\]\s+/.exec(row.words);
    return <div className="note-item" key={index} style={{ marginLeft: `${row.depth * 1.3}em` }}><span>{task ? task[1] === " " ? "☐" : "☑" : row.mark}</span><p><Inline text={task ? row.words.slice(task[0].length) : row.words} links={links} /></p></div>;
  })}</>;
}

function cells(row: string): string[] { return row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim()); }

export function NoteBlockView({ block, links }: { block: NoteBlock; links: NoteLinks }): React.ReactNode {
  const { kind, text } = block;
  if (kind === "heading") {
    const level = /#+/.exec(text)?.[0].length ?? 1;
    const Heading = level === 1 ? "h3" : level === 2 ? "h4" : "h5";
    return <Heading><Inline text={text.replace(/^\s*#+\s*/, "").replace(/\s+#+\s*$/, "")} links={links} /></Heading>;
  }
  if (kind === "item") return <Item text={text} links={links} />;
  if (kind === "rule") return <hr />;
  if (kind === "code") return <pre>{text.replace(/^.*\r?\n/, "").replace(/\r?\n?[^\n]*$/, "")}</pre>;
  if (kind === "table") {
    const [head = "", ...rows] = text.split(/\r?\n/);
    return <div className="note-table"><table><thead><tr>{cells(head).map((cell, index) => <th key={index}><Inline text={cell} links={links} /></th>)}</tr></thead><tbody>{rows.filter((row) => !/^[\s|:-]+$/.test(row)).map((row, index) => <tr key={index}>{cells(row).map((cell, column) => <td key={column}><Inline text={cell} links={links} /></td>)}</tr>)}</tbody></table></div>;
  }
  if (kind === "quote") {
    const inside = text.replace(/^ {0,3}> ?/gm, "");
    const callout = /^\[!([\w-]+)[^\]]*\]([+-]?)[ \t]*(.*)(?:\r?\n|$)/.exec(inside);
    const body = <NoteText text={callout ? inside.slice(callout[0].length) : inside} links={links} />;
    if (!callout) return <blockquote>{body}</blockquote>;
    const [, type = "", fold, title] = callout;
    const name = <Inline text={title || type.charAt(0).toUpperCase() + type.slice(1)} links={links} />;
    return fold ? <details className="note-callout" open={fold === "+"}><summary>{name}</summary>{body}</details> : <div className="note-callout"><strong>{name}</strong>{body}</div>;
  }
  if (kind === "properties") return <details className="note-properties"><summary>Properties</summary><pre>{text.replace(/^\uFEFF?---\s*\n|\r?\n---\s*$/g, "")}</pre></details>;
  return text ? <p><Inline text={text} links={links} /></p> : null;
}

/** A whole text to read, without a way to change it. */
export function NoteText({ text, links }: { text: string; links: NoteLinks }) {
  return <>{splitNote(text).map((block, index) => block.text && <div className="note-part" key={index}><NoteBlockView block={block} links={links} /></div>)}</>;
}
