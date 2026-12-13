import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { marked } from 'marked';
import type { Token, Tokens } from 'marked';
import type { Announcement, Result, Theme } from '../../backend/src/model.ts';
import { safeUrl } from './client.ts';

export const Arrow = ({ diagonal = false }: { diagonal?: boolean }) => <span className={`arrow ${diagonal ? 'diagonal' : ''}`} aria-hidden="true" />;
export const Star = () => <span aria-hidden="true">✦</span>;
export function Discord() {
  return <svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20" aria-hidden="true"><path d="M19.7 5.2a18.7 18.7 0 0 0-4.6-1.4l-.6 1.2a17.3 17.3 0 0 0-5 0l-.6-1.2a18.6 18.6 0 0 0-4.6 1.4C1.4 9.5.6 13.6 1 17.7a18.7 18.7 0 0 0 5.6 2.8l1.2-2a11 11 0 0 1-1.8-.9l.4-.3a13.4 13.4 0 0 0 11.2 0l.5.3-1.9.9 1.2 2a18.7 18.7 0 0 0 5.6-2.8c.5-4.8-.9-8.8-3.3-12.5ZM8.6 15.1c-1 0-1.8-1-1.8-2.1s.8-2.1 1.8-2.1 1.8.9 1.8 2.1-.8 2.1-1.8 2.1Zm6.8 0c-1 0-1.8-1-1.8-2.1s.8-2.1 1.8-2.1 1.8.9 1.8 2.1-.8 2.1-1.8 2.1Z" /></svg>;
}
export function themeStyle(theme: Theme): CSSProperties {
  return {
    '--base': theme.base, '--surface': theme.surface, '--text': theme.foreground, '--accent': theme.accent,
    '--heading': theme.font === 'Unbounded' ? '"Unbounded Variable", sans-serif' : theme.font === 'Manrope' ? '"Manrope Variable", sans-serif' : 'system-ui',
    backgroundImage: theme.background ? `url(${JSON.stringify(theme.background)})` : undefined,
  } as CSSProperties;
}
export function Rich({ text }: { text: string }) {
  function tokens(items: Token[]): ReactNode[] {
    return items.map((item, i) => {
      if (item.type === 'html') return null;
      if (item.type === 'paragraph') return <p key={i}>{tokens((item as Tokens.Paragraph).tokens)}</p>;
      if (item.type === 'strong') return <strong key={i}>{tokens((item as Tokens.Strong).tokens)}</strong>;
      if (item.type === 'em') return <em key={i}>{tokens((item as Tokens.Em).tokens)}</em>;
      if (item.type === 'link') {
        const link = item as Tokens.Link;
        const href = safeUrl(link.href);
        return href ? <a key={i} href={href} rel="noreferrer">{tokens(link.tokens)}</a> : <span key={i}>{link.text}</span>;
      }
      if (item.type === 'image') {
        const image = item as Tokens.Image;
        const src = safeUrl(image.href);
        return src ? <img key={i} loading="lazy" src={src} alt={image.text} /> : null;
      }
      if (item.type === 'heading') return <h3 key={i}>{tokens((item as Tokens.Heading).tokens)}</h3>;
      if (item.type === 'list') {
        const list = item as Tokens.List;
        const Tag = list.ordered ? 'ol' : 'ul';
        return <Tag key={i}>{list.items.map((row, j) => <li key={j}>{tokens(row.tokens)}</li>)}</Tag>;
      }
      if (item.type === 'br') return <br key={i} />;
      if (item.type === 'codespan' || item.type === 'code') return <code key={i}>{(item as Tokens.Code).text}</code>;
      if (item.type === 'text') {
        const t = item as Tokens.Text;
        return t.tokens ? <span key={i}>{tokens(t.tokens)}</span> : t.text;
      }
      if (item.type === 'blockquote') return <blockquote key={i}>{tokens((item as Tokens.Blockquote).tokens)}</blockquote>;
      return null;
    });
  }
  return <div className="rich">{tokens(marked.lexer(text, { breaks: true }))}</div>;
}

export function Notes({ notes }: { notes: Announcement[] }) {
  if (!notes.length) return null;
  return <div className="notes">{notes.map(note => <aside key={note.id} className={`note ${note.kind}`} style={{ borderColor: note.color }}>
    <div className="eyebrow">{note.pinned ? 'Закреплено · ' : ''}{note.kind === 'warning' ? 'Важно' : 'От администрации'}</div>
    <h3>{note.title}</h3>
    <Rich text={note.body} />
    {note.image && <img src={note.image} alt="" loading="lazy" />}
  </aside>)}</div>;
}
export function useClock(serverNow: number, active = true) {
  const delta = useRef({ server: serverNow, start: performance.now() });
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    delta.current = { server: serverNow, start: performance.now() };
    setNow(serverNow);
    if (!active) return;
    const id = window.setInterval(() => setNow(delta.current.server + performance.now() - delta.current.start), 1000);
    return () => clearInterval(id);
  }, [serverNow, active]);
  return now;
}
export function Timer({ deadline, now, status, label }: { deadline: number | null; now: number; status: string; label?: string }) {
  const left = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0;
  const values = [Math.floor(left / 86400), Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60];
  return <div className="timer">
    <div className="timer-label"><span className={`dot ${status === 'open' ? 'live' : ''}`} />{label ?? (status === 'ended' || (deadline && now >= deadline) ? 'Голосование завершено' : status === 'paused' ? 'Голосование на паузе' : deadline ? 'До конца голосования' : 'Даты голосования скоро')}</div>
    {status !== 'ended' && <div className="digits">{values.map((value, i) => <div key={i}><strong>{deadline ? String(value).padStart(2, '0') : '– –'}</strong><small>{['дни', 'часы', 'мин', 'сек'][i]}</small></div>)}</div>}
  </div>;
}
export function Ranking({ results }: { results: Result[] }) {
  return <div className="results-grid">{results.map(n => <article className="panel" key={n.nominationId}>
    <h2>{n.title}</h2><p className="muted">{n.total} голосов</p>
    {n.entries.length ? <ol className="ranking">{n.entries.map(row => <li className={row.place === 1 ? 'winner' : ''} key={row.memberId}>
      <span>{row.place || '—'}</span><strong>{row.nominee}</strong><span>{row.count} · {row.percent}%</span>
    </li>)}</ol> : <p className="muted">Участников нет.</p>}
  </article>)}</div>;
}
export function Video({ url, title }: { url: string; title: string }) {
  const href = safeUrl(url);
  if (!href || !href.startsWith('https://')) return null;
  const parsed = new URL(href);
  const clip = parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1) : ['www.youtube.com', 'youtube.com'].includes(parsed.hostname) ? parsed.searchParams.get('v') : null;
  if (clip && /^[\w-]{11}$/.test(clip)) return <iframe className="video" title={title || 'Видео'} loading="lazy" src={`https://www.youtube-nocookie.com/embed/${clip}`} allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />;
  return <a className="button ghost" href={href} target="_blank" rel="noreferrer">{title || 'Смотреть видео'} <Arrow diagonal /></a>;
}
