import { useState } from 'react';
import { api, message, safeUrl } from './client.ts';
import { Arrow } from './ui.tsx';

export type RecordValue = { id: string; [key: string]: unknown };
export type Choice = [value: string, label: string];
export type Field = { key: string; label: string; type?: 'textarea' | 'number' | 'date' | 'toggle' | 'color' | 'image' | 'audio' | 'links'; choices?: Choice[]; min?: number; max?: number; hint?: string };
export const newId = () => crypto.randomUUID();
export function localDate(value: unknown) {
  if (typeof value !== 'string' || !value) return '';
  const time = new Date(value);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function move<T>(rows: T[], from: number, to: number) {
  const values = [...rows];
  const [picked] = values.splice(from, 1);
  values.splice(to, 0, picked);
  return values;
}
export async function upload(file: File, csrf: string) {
  if (file.size > 12_000_000) throw new Error('Исходник должен быть меньше 12 МБ');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  let ratio = Math.min(1, 1500 / Math.max(bitmap.width, bitmap.height));
  let blob: Blob | null = null;
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Не удалось обработать изображение');
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.84 - 0.07 * attempt));
      if (blob?.type === 'image/webp' && blob.size <= 285_000) break;
      ratio *= 0.8;
    }
  } finally { bitmap.close(); }
  if (!blob || blob.size > 285_000 || blob.type !== 'image/webp') throw new Error('Не удалось подготовить WebP до 285 КБ');
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  return api<{ url: string }>('/api/admin/media', 'POST', { name: file.name.slice(0, 120), content }, csrf);
}
async function uploadAudio(file: File, csrf: string) {
  if (file.type !== 'audio/mpeg' && !file.name.toLowerCase().endsWith('.mp3')) throw new Error('Выберите файл MP3');
  if (file.size > 2_000_000) throw new Error('MP3 должен быть меньше 2 МБ');
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file);
  });
  return api<{ url: string }>('/api/admin/media', 'POST', { name: file.name.slice(0, 120), content }, csrf);
}
function FileField({ label, value, set, csrf, hint }: { label: string; value: string; set: (value: string) => void; csrf: string; hint?: string }) {
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const preview = safeUrl(value);
  return <div className="form-field">
    <label>{label}<input type="text" value={value} onChange={event => set(event.target.value)} placeholder="Ссылка на изображение" /></label>
    {hint && <p>{hint}</p>}
    {preview && <img className="field-image-preview" src={preview} alt={`Предпросмотр: ${label}`} />}
    <input aria-label={`Загрузить: ${label}`} type="file" accept="image/*" disabled={loading} onChange={async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      setLoading(true);
      setNotice('Загрузка…');
      try { set((await upload(file, csrf)).url); setNotice('Файл загружен'); }
      catch (error) { setNotice(message(error)); }
      finally { setLoading(false); }
    }} />
    {notice && <small role="status">{notice}</small>}
  </div>;
}
function AudioField({ label, value, set, csrf }: { label: string; value: string; set: (value: string) => void; csrf: string }) {
  const [notice, setNotice] = useState(''); const [loading, setLoading] = useState(false);
  return <div className="form-field"><label>{label}<input type="text" value={value} onChange={event => set(event.target.value)} placeholder="Загрузите MP3 или вставьте HTTPS-ссылку" /></label>
    <input aria-label={`Загрузить MP3: ${label}`} type="file" accept="audio/mpeg,.mp3" disabled={loading} onChange={async event => { const file=event.target.files?.[0]; if(!file)return; setLoading(true); setNotice('Загрузка…'); try { set((await uploadAudio(file,csrf)).url); setNotice('MP3 загружен'); } catch(error) { setNotice(message(error)); } finally { setLoading(false); } }} />
    {value && <audio className="audio-preview" controls preload="none" src={value} />}
    {value && <button className="button ghost audio-clear" type="button" onClick={() => { set(''); setNotice('Аудио убрано из настройки. Опубликуйте оформление, чтобы убрать его с сайта.'); }}>Удалить аудио</button>}
    {notice && <small role="status">{notice}</small>}</div>;
}
export function Fields({ fields, value, change, csrf }: { fields: Field[]; value: Record<string, unknown>; change: (key: string, value: unknown) => void; csrf: string }) {
  return <div className="fields">{fields.map(field => {
    const current = value[field.key];
    const str = typeof current === 'string' ? current : '';
    const set = (next: unknown) => change(field.key, next);
    if (field.type === 'image') return <FileField key={field.key} label={field.label} value={str} set={set} csrf={csrf} hint={field.hint} />;
    if (field.type === 'audio') return <AudioField key={field.key} label={field.label} value={str} set={set} csrf={csrf} />;
    if (field.type === 'links') {
      const links = Array.isArray(current) ? current as { title: string; url: string }[] : [];
      function update(index: number, key: 'title' | 'url', text: string) {
        set(links.map((item, i) => i === index ? { ...item, [key]: text } : item));
      }
      return <fieldset className="form-field wide" key={field.key}><legend>{field.label}</legend>
        {links.map((item, index) => <div className="inline-fields" key={index}>
          <input aria-label="Подпись ссылки" placeholder="Подпись" value={item.title} onChange={event => update(index, 'title', event.target.value)} />
          <input aria-label="Адрес ссылки" placeholder="https://…" value={item.url} onChange={event => update(index, 'url', event.target.value)} />
          <button type="button" className="button ghost" aria-label="Удалить ссылку" onClick={() => set(links.filter((_, i) => i !== index))}>×</button>
        </div>)}
        <button type="button" className="button ghost" disabled={links.length >= 12} onClick={() => set([...links, { title: '', url: '' }])}>Добавить ссылку</button>
      </fieldset>;
    }
    const label = field.label;
    if (field.type === 'toggle') return <label className="form-field toggle" key={field.key}><input type="checkbox" checked={!!current} onChange={event => set(event.target.checked)} />{label}</label>;
    return <label className={`form-field ${field.type === 'textarea' ? 'wide' : ''}`} key={field.key}>{label}
      {field.choices ? <select aria-label={label} value={str} onChange={event => set(event.target.value)}>{field.choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        : field.type === 'textarea' ? <textarea value={str} onChange={event => set(event.target.value)} rows={4} />
        : field.type === 'date' ? <input type="datetime-local" value={localDate(current)} onChange={event => set(event.target.value ? new Date(event.target.value).toISOString() : null)} />
        : field.type === 'number' ? <input type="number" min={field.min} max={field.max} value={typeof current === 'number' ? current : 0} onChange={event => set(Number(event.target.value))} />
        : <input type={field.type === 'color' ? 'color' : 'text'} value={str} onChange={event => set(event.target.value)} />}
      {field.hint && <small>{field.hint}</small>}
    </label>;
  })}</div>;
}

export function Sortable<T extends { id: string }>({ items, display, select, reorder, selected }: {
  items: T[]; display: (value: T) => string; select: (value: T) => void; reorder?: (values: T[]) => void; selected?: string;
}) {
  const [drag, setDrag] = useState<number>();
  return <ul className="sort-list">{items.map((row, i) => <li key={row.id}
    draggable={!!reorder} onDragStart={event => { if (!reorder) return; event.dataTransfer.setData('text/plain', row.id); setDrag(i); }}
    onDragEnd={() => setDrag(undefined)} onDragOver={event => { if (reorder) event.preventDefault(); }}
    onDrop={event => { event.preventDefault(); if (drag !== undefined && drag !== i) reorder?.(move(items, drag, i)); setDrag(undefined); }}>
    {reorder && <span className="drag-icon" aria-hidden="true">⠿</span>}
    <button type="button" className={selected === row.id ? 'chosen' : ''} onClick={() => select(row)}>{display(row)}</button>
    {reorder && <div className="sort-buttons"><button type="button" aria-label="Поднять" disabled={i === 0} onClick={() => reorder(move(items, i, i - 1))}>↑</button><button type="button" aria-label="Опустить" disabled={i === items.length - 1} onClick={() => reorder(move(items, i, i + 1))}>↓</button></div>}
    {!reorder && <Arrow />}
  </li>)}</ul>;
}
