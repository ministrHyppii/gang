import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Announcement, Block, Category, Member, Nomination, Nominee, Page, Period, Theme } from '../../backend/src/model.ts';
import type { Document, Version } from '../../backend/src/service.ts';
import type { AdminStats, Me, PublicSite } from '../../backend/src/types.ts';
import { api, date, message } from './client.ts';
import { Fields, Sortable, newId } from './admin-fields.tsx';
import type { Choice, Field, RecordValue } from './admin-fields.tsx';
import { Blocks, Home } from './public.tsx';
import { Arrow, Ranking, Star, Timer, themeStyle, useClock } from './ui.tsx';

type Profile = NonNullable<Me['profile']>;
type Data = { categories: Category[]; nominations: Nomination[]; nominees: Nominee[]; members: Member[]; announcements: Announcement[]; pages: Document<Page>[]; theme: Document<Theme> };
type Collection = 'categories' | 'nominations' | 'nominees' | 'members' | 'announcements';
type Tab = 'stats' | 'period' | 'site' | 'theme' | 'pages' | 'users' | Collection;
const labels: Record<Tab, string> = { stats: 'Сводка и голоса', period: 'Сроки и публикация', categories: 'Категории', nominations: 'Номинации', nominees: 'Участники', members: 'Состав номинаций', announcements: 'Объявления', pages: 'Страницы', theme: 'Оформление и тексты', users: 'Пользователи', site: 'Доступ и обновление' };
const phaseLabels = { pending: 'Ожидание', open: 'Голосование открыто', paused: 'Пауза', ended: 'Завершено' };
const statusChoices: Choice[] = [['visible', 'Видимый'], ['hidden', 'Скрытый'], ['archived', 'Архив']];
const periodChoices: Choice[] = [['scheduled', 'По расписанию'], ['paused', 'На паузе'], ['ended', 'Завершить досрочно']];
const blocks: Choice[] = [['heading', 'Заголовок'], ['text', 'Текст'], ['image', 'Изображение'], ['video', 'Видео'], ['button', 'Кнопка'], ['timer', 'Таймер'], ['banner', 'Баннер'], ['nominations', 'Список номинаций'], ['nominees', 'Карточки участников'], ['announcement', 'Объявление'], ['divider', 'Разделитель'], ['results', 'Итоговые результаты']];
const blockLabels = Object.fromEntries(blocks);
const isoFields: Field[] = [{ key: 'startsAt', label: 'Начало (местное время)', type: 'date' }, { key: 'endsAt', label: 'Окончание (местное время)', type: 'date' }];
const fieldsBase: Field[] = [{ key: 'title', label: 'Название' }, { key: 'description', label: 'Описание', type: 'textarea' }, { key: 'image', label: 'Обложка', type: 'image' }];
const orderField: Field = { key: 'order', label: 'Порядок', type: 'number', min: 0, max: 9999 };
const listChoices = (rows: { id: string; title: string }[]): Choice[] => rows.map(row => [row.id, row.title]);
const memberStatus: Choice[] = [...statusChoices, ['disqualified', 'Дисквалифицирован']];
const table = (collection: Collection) => collection === 'members' ? 'nomination_members' : collection;
function recordFields(collection: Collection, data: Data, current: RecordValue): Field[] {
  const status: Field = { key: 'status', label: 'Видимость', choices: statusChoices };
  if (collection === 'categories') return [...fieldsBase, status, orderField];
  if (collection === 'nominations') return [
    { key: 'categoryId', label: 'Категория', choices: listChoices(data.categories) }, ...fieldsBase, { key: 'rules', label: 'Правила', type: 'textarea' },
    ...isoFields,
    { key: 'limit', label: 'Количество разрешённых голосов', type: 'number', min: 1, max: 20 },
    { key: 'canChange', label: 'Разрешить изменение голоса', type: 'toggle' },
    { key: 'voting', label: 'Голосование', choices: [['scheduled', 'По расписанию'], ['closed', 'Закрыто']] }, status, orderField,
  ];
  if (collection === 'nominees') return [...fieldsBase.slice(0, 2), { key: 'image', label: 'Фото участника или банды', type: 'image' }, { key: 'socials', label: 'Социальные сети', type: 'links' }, { key: 'video', label: 'Ссылка на видео или клип' }];
  if (collection === 'members') return [
    { key: 'nominationId', label: 'Номинация', choices: listChoices(data.nominations) },
    { key: 'nomineeId', label: 'Участник или банда', choices: listChoices(data.nominees) },
    { key: 'image', label: 'Фото для этой номинации', type: 'image', hint: 'Оставьте поле пустым, чтобы использовать фото из карточки участника.' },
    { key: 'status', label: 'Статус', choices: memberStatus }, orderField,
  ];
  const placement = current.placement;
  const targets = placement === 'category' ? data.categories : placement === 'nomination' ? data.nominations : placement === 'nominee' ? data.nominees : [];
  return [
    { key: 'title', label: 'Заголовок' }, { key: 'body', label: 'Текст (Markdown)', type: 'textarea' }, { key: 'image', label: 'Изображение', type: 'image' },
    { key: 'placement', label: 'Место публикации', choices: [['global', 'Весь сайт'], ['category', 'В категории'], ['nomination', 'В номинации'], ['nominee', 'У участника'], ['results', 'В итоговом отчёте']] },
    ...(targets.length ? [{ key: 'targetId', label: 'Привязка', choices: [['', 'Выберите запись'] as Choice, ...listChoices(targets)] }] : []),
    { key: 'publishAt', label: 'Дата публикации (пусто — сразу)', type: 'date' },
    { key: 'color', label: 'Цвет', type: 'color' },
    { key: 'kind', label: 'Тип', choices: [['info', 'Информация'], ['warning', 'Предупреждение'], ['banner', 'Баннер']] },
    { key: 'pinned', label: 'Закрепить', type: 'toggle' }, { key: 'draft', label: 'Черновик', type: 'toggle' },
  ];
}
function blank(collection: Collection, data: Data): RecordValue {
  const id = newId();
  const base = { id, title: '', description: '', image: '' };
  const ordered = { order: data[collection].length, status: 'visible' };
  if (collection === 'categories') return { ...base, ...ordered };
  if (collection === 'nominations') return { ...base, ...ordered, categoryId: data.categories[0]?.id ?? '', rules: '', startsAt: null, endsAt: null, limit: 1, canChange: false, voting: 'scheduled' };
  if (collection === 'nominees') return { ...base, socials: [], video: '' };
  if (collection === 'members') return { id, ...ordered, image: '', nominationId: data.nominations[0]?.id ?? '', nomineeId: data.nominees[0]?.id ?? '' };
  return { id, title: '', body: '', image: '', placement: 'global', targetId: '', publishAt: null, color: '#eaff55', kind: 'info', pinned: false, draft: true };
}

export default function Admin({ profile, site, updateSite }: { profile: Profile; site?: PublicSite; updateSite: () => void }) {
  const elevated = profile.role !== 'moderator';
  const [tab, setTab] = useState<Tab>(elevated ? 'stats' : 'announcements');
  const [data, setData] = useState<Data>();
  const [report, setReport] = useState<AdminStats>();
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const csrf = profile.csrf;
  const reload = useCallback(async () => {
    try { setData(await api<Data>('/api/admin/catalog')); }
    catch (error) { setNotice(message(error)); }
  }, []);
  const refreshStats = useCallback(async () => {
    if (!elevated) return;
    setLoading(true);
    try { setReport(await api<AdminStats>('/api/admin/stats')); }
    catch (error) { setNotice(message(error)); }
    finally { setLoading(false); }
  }, [elevated]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => { if (['stats', 'period', 'site'].includes(tab)) void refreshStats(); }, [tab, refreshStats]);
  useEffect(() => {
    if (tab !== 'stats' || !report?.site.pollSeconds) return;
    const interval = setInterval(() => { if (document.visibilityState === 'visible') void refreshStats(); }, report.site.pollSeconds * 1000);
    return () => clearInterval(interval);
  }, [tab, report?.site.pollSeconds, refreshStats]);
  const save = async (target: string, verb: string, body: unknown) => {
    const result = await api('/api/admin/' + target, verb, body, csrf);
    setNotice('Сохранено');
    updateSite();
    return result;
  };
  const collection = (['categories', 'nominations', 'nominees', 'members', 'announcements'] as Collection[]).find(item => item === tab);
  return <main className="wrap page admin">
    <div className="eyebrow"><Star /> {profile.role === 'owner' ? 'Владелец' : profile.role === 'admin' ? 'Администратор' : 'Модератор'}</div><h1>Управление премией</h1>
    <nav className="admin-tabs" aria-label="Разделы управления">
      {(Object.keys(labels) as Tab[]).filter(key => key === 'users' ? profile.role === 'owner' : elevated || key === 'announcements' || key === 'nominees').map(key => <button key={key} type="button" className={key === tab ? 'chosen' : ''} onClick={() => { setTab(key); setNotice(''); }}>{labels[key]}</button>)}
    </nav>
    {notice && <p className="status-message" role="status">{notice}</p>}
    {tab === 'stats' && <Dashboard report={report} loading={loading} refresh={refreshStats} />}
    {tab === 'period' && report && <PeriodForm key={JSON.stringify(report.period)} report={report} csrf={csrf} save={save} refresh={refreshStats} error={setNotice} />}
    {tab === 'site' && report && <SiteForm key={JSON.stringify(report.site)} report={report} csrf={csrf} save={save} refresh={refreshStats} error={setNotice} />}
    {tab === 'users' && <Users csrf={csrf} notice={setNotice} />}
    {collection && data && <CollectionEditor key={collection} collection={collection} data={data} csrf={csrf} elevated={elevated} save={save} reload={reload} notice={setNotice} />}
    {tab === 'theme' && data && <DocumentEditor kind="theme" data={data} site={site} csrf={csrf} save={save} reload={reload} notice={setNotice} />}
    {tab === 'pages' && data && <DocumentEditor kind="page" data={data} site={site} csrf={csrf} save={save} reload={reload} notice={setNotice} />}
  </main>;
}

type Save = (target: string, verb: string, body: unknown) => Promise<unknown>;
function CollectionEditor({ collection, data, csrf, elevated, save, reload, notice }: { collection: Collection; data: Data; csrf: string; elevated: boolean; save: Save; reload: () => Promise<void>; notice: (message: string) => void }) {
  const [value, setValue] = useState<RecordValue>();
  const [saving, setSaving] = useState(false);
  const rows = data[collection] as unknown as RecordValue[];
  const display = (row: RecordValue) => collection === 'members'
    ? `${data.nominees.find(item => item.id === row.nomineeId)?.title ?? row.nomineeId} · ${data.nominations.find(item => item.id === row.nominationId)?.title ?? row.nominationId}${row.status !== 'visible' ? ' · ' + (memberStatus.find(([id]) => id === row.status)?.[1] ?? '') : ''}`
    : String(row.title) + (row.status && row.status !== 'visible' ? ' · ' + (statusChoices.find(([id]) => id === row.status)?.[1] ?? '') : '');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!value) return;
    const current = value;
    setSaving(true);
    const target = 'records/' + table(collection);
    try {
      let result: unknown;
      try { result = await save(target, 'PUT', { value: current, confirmed: false }); }
      catch (error) {
        if (!/подтвердите/i.test(message(error))) throw error;
        if (!window.confirm(message(error) + '. Продолжить?')) return;
        result = await save(target, 'PUT', { value: current, confirmed: true });
      }
      setValue(result as RecordValue);
      await reload();
    } catch (error) { notice(message(error)); }
    finally { setSaving(false); }
  }
  return <div className="admin-columns"><aside className="panel">
    <h2>{labels[collection]}</h2>
    {(elevated || collection === 'announcements') && <button className="button ghost" type="button" onClick={() => setValue(blank(collection, data))}>Создать <span>+</span></button>}
    {rows.length ? <Sortable items={rows} display={display} select={setValue} selected={value?.id} reorder={elevated && ['categories', 'nominations', 'members'].includes(collection) ? async items => {
      try { await save('records/order', 'PUT', { table: table(collection), ids: items.map(row => row.id) }); await reload(); }
      catch (error) { notice(message(error)); }
    } : undefined} /> : <p className="muted">Записей пока нет.</p>}
  </aside><section className="panel">
    {value ? <form onSubmit={submit}>
      <h2>{value.title ? String(value.title) : collection === 'members' ? 'Запись участия' : 'Новая запись'}</h2>
      <Fields key={value.id} fields={recordFields(collection, data, value)} csrf={csrf} value={value} change={(key, next) => setValue(current =>
        current?.id === value.id ? { ...current, ...(key === 'placement' ? { targetId: '' } : {}), [key]: next } : current,
      )} />
      <button className="button primary" disabled={saving}>Сохранить <Arrow /></button>
    </form> : <p className="muted">Выберите запись для редактирования.</p>}
  </section></div>;
}

function Dashboard({ report, loading, refresh }: { report?: AdminStats; loading: boolean; refresh: () => void }) {
  const now = useClock(report?.serverNow ?? 0, !!report?.period.endsAt && report.status !== 'ended');
  if (!report) return <p className="muted">{loading ? 'Загружаем статистику…' : 'Статистика пока недоступна.'}</p>;
  const chartMax = Math.max(1, ...report.activity.map(([, count]) => count));
  const stats = [['Пользователи', report.counts.users], ['Голоса', report.counts.votes], ['Голосовавшие', report.counts.voters], ['Номинации', report.counts.nominations], ['Категории', report.counts.categories]];
  return <>
    <div className="actions"><button type="button" className="button primary" onClick={refresh} disabled={loading}>{loading ? 'Обновление…' : 'Обновить статистику'}</button><a className="button ghost" href="/api/admin/results.csv">Экспорт CSV <Arrow diagonal /></a></div>
    <div className="metrics">{stats.map(([label, count]) => <div key={label} className="panel"><span className="muted">{label}</span><strong>{count}</strong></div>)}</div>
    <div className="results-grid">
      <section className="panel"><h2>{phaseLabels[report.status]}</h2><Timer now={now} deadline={report.period.endsAt ? Date.parse(report.period.endsAt) : null} status={report.status} /><p className="muted">API и база данных отвечают. Срез от {date(report.serverNow)}.</p></section>
      <section className="panel"><h2>Динамика голосования</h2>{report.activity.length ? <div className="chart" role="img" aria-label="Изменения голосов по часовым интервалам">{report.activity.map(([time, count]) => <span key={time} style={{ height: `${count / chartMax * 100}%` }} title={`${date(time)} · ${count}`} />)}</div> : <p className="muted">Событий пока нет.</p>}</section>
    </div>
    <h2>Результаты по номинациям</h2><Ranking results={report.results} />
    <div className="results-grid"><section className="panel"><h2>Последние действия</h2>
      {!report.audit.length && <p className="muted">Журнал пока пуст.</p>}
      <ul className="activity">{report.audit.map(row => <li key={row.id}><details><summary>{date(row.at)} · {row.action}</summary><p>{row.by} · {row.target}</p>{row.before !== undefined && <pre>{JSON.stringify(row.before, null, 2)}</pre>}{row.after !== undefined && <pre>{JSON.stringify(row.after, null, 2)}</pre>}</details></li>)}</ul>
    </section><section className="panel"><h2>История голосования</h2>
      <p className="muted">{report.suspicious.length ? `Частые изменения за последнюю минуту: ${report.suspicious.map(row => `${row.userId} (${row.count})`).join(', ')}` : 'Частых изменений за последнюю минуту нет.'}</p>
      <ul className="activity">{report.events.map(event => <li key={event.id}><details><summary>{date(event.at)} · {event.scope}</summary><p>Discord ID {event.userId}. Изменение #{event.revision}.</p><p>{event.from.join(', ') || 'Нет'} → {event.to.join(', ') || 'Нет'}</p></details></li>)}</ul>
    </section></div>
  </>;
}

function PeriodForm({ report, csrf, save, refresh, error }: { report: AdminStats; csrf: string; save: Save; refresh: () => void; error: (value: string) => void }) {
  const [value, setValue] = useState<Period>(report.period);
  return <section className="panel"><h2>Общее голосование</h2><p>{phaseLabels[report.status]}</p>
    {report.status === 'ended' ? <>
      {report.publishedAt ? <p>Итоги опубликованы {date(report.publishedAt)}.</p> : <button className="button primary" onClick={async () => {
        if (!window.confirm('Опубликовать зафиксированные итоги?')) return;
        try { await save('results/publish', 'POST', {}); refresh(); } catch (cause) { error(message(cause)); }
      }}>Опубликовать итоги</button>}
    </> : <form onSubmit={async event => {
      event.preventDefault();
      if (value.status === 'ended' && !window.confirm('Завершить голосование и зафиксировать итоговый снимок? Действие необратимо.')) return;
      try { await save('period', 'PUT', value); refresh(); } catch (cause) { error(message(cause)); }
    }}>
      <Fields fields={[...isoFields, { key: 'status', label: 'Управление', choices: periodChoices }, { key: 'publication', label: 'Публикация результатов', choices: [['auto', 'Автоматически'], ['manual', 'Вручную']] }]} value={value} csrf={csrf} change={(key, input) => setValue({ ...value, [key]: input })} />
      <button className="button primary">Сохранить сроки</button>
    </form>}
  </section>;
}
function SiteForm({ report, csrf, save, refresh, error }: { report: AdminStats; csrf: string; save: Save; refresh: () => void; error: (value: string) => void }) {
  const [value, setValue] = useState(report.site);
  return <form className="panel" onSubmit={async event => {
    event.preventDefault();
    try { await save('site', 'PUT', value); refresh(); } catch (cause) { error(message(cause)); }
  }}>
    <h2>Публичный доступ и статистика</h2>
    <Fields fields={[{ key: 'disabled', label: 'Приостановить публичный API', type: 'toggle' }, { key: 'pollSeconds', label: 'Обновление сводки в секундах (0 или 60–3600)', type: 'number', min: 0, max: 3600 }]} value={value} csrf={csrf} change={(key, input) => setValue({ ...value, [key]: input })} />
    <button className="button primary">Сохранить параметры</button>
  </form>;
}
function Users({ csrf, notice }: { csrf: string; notice: (value: string) => void }) {
  type UserRow = { user: { id: string; name: string }; role: string };
  const [users, setUsers] = useState<UserRow[]>([]);
  useEffect(() => { api<UserRow[]>('/api/admin/users').then(setUsers).catch(cause => notice(message(cause))); }, [notice]);
  const names: Record<string, string> = { user: 'Пользователь', moderator: 'Модератор', admin: 'Администратор', owner: 'Владелец' };
  return <section className="panel"><h2>Роли пользователей</h2>
    {users.map(row => <div className="user-row" key={row.user.id}><span>{row.user.name} · {row.user.id}</span>
      <select aria-label={`Роль ${row.user.name}`} disabled={row.role === 'owner'} value={row.role} onChange={async event => {
        const role = event.target.value;
        if (!window.confirm(`Назначить роль «${names[role]}» пользователю ${row.user.name}?`)) return;
        try {
          await api('/api/admin/role', 'PUT', { id: row.user.id, role }, csrf);
          setUsers(users.map(item => item.user.id === row.user.id ? { ...item, role } : item));
          notice('Роль сохранена');
        } catch (error) { notice(message(error)); }
      }}>{Object.entries(names).filter(([role]) => role !== 'owner' || row.role === 'owner').map(([role, name]) => <option value={role} key={role}>{name}</option>)}</select>
    </div>)}
  </section>;
}

const themeFields: Field[] = [
  { key: 'name', label: 'Название премии' }, { key: 'logo', label: 'Логотип', type: 'image' },
  { key: 'favicon', label: 'Favicon', type: 'image' }, { key: 'banner', label: 'Главный баннер', type: 'image' },
  { key: 'background', label: 'Фон сайта', type: 'image' }, { key: 'base', label: 'Цвет фона', type: 'color' },
  { key: 'surface', label: 'Цвет панелей', type: 'color' }, { key: 'foreground', label: 'Цвет текста', type: 'color' },
  { key: 'accent', label: 'Акцент', type: 'color' }, { key: 'font', label: 'Шрифт заголовков', choices: [['Unbounded', 'Unbounded'], ['Manrope', 'Manrope'], ['system-ui', 'Системный']] },
  { key: 'heroTitle', label: 'Главный заголовок', type: 'textarea' }, { key: 'heroSubtitle', label: 'Подзаголовок', type: 'textarea' },
  { key: 'heroLabel', label: 'Надпись над главным заголовком' }, { key: 'topics', label: 'Темы на ленте (через ·)' },
  { key: 'categoriesLabel', label: 'Надпись над категориями' }, { key: 'categoriesTitle', label: 'Заголовок категорий' },
  { key: 'categoryButton', label: 'Кнопка перехода к номинациям' },
  { key: 'nomineesHeading', label: 'Заголовок над карточками в номинации' },
  { key: 'voteButton', label: 'Надпись на кнопке голосования' },
  { key: 'siteDescription', label: 'Краткое описание сайта', type: 'textarea' },
  { key: 'footer', label: 'Подвал сайта', type: 'textarea' }, { key: 'contact', label: 'Контакты' },
  { key: 'nav', label: 'Пункты навигации', type: 'links' }, { key: 'socials', label: 'Социальные сети', type: 'links' },
];
function blockFields(block: Block, data: Data): Field[] {
  const title: Field = { key: 'title', label: 'Заголовок или подпись' };
  const body: Field = { key: 'body', label: 'Текст (Markdown)', type: 'textarea' };
  const image: Field = { key: 'image', label: 'Изображение', type: 'image' };
  const url: Field = { key: 'url', label: 'Ссылка' };
  const options: Record<Block['type'], Field[]> = {
    heading: [title], text: [body], image: [title, image], video: [title, url], button: [title, url], timer: [title],
    banner: [title, body, image], announcement: [title, body, image], divider: [], results: [],
    nominations: [{ key: 'targetId', label: 'Категория', choices: [['', 'Все категории'], ...listChoices(data.categories)] }],
    nominees: [{ key: 'targetId', label: 'Номинация', choices: [['', 'Выберите номинацию'], ...listChoices(data.nominations)] }],
  };
  return [{ key: 'type', label: 'Блок', choices: blocks }, ...options[block.type], { key: 'hidden', label: 'Скрыть на публичной странице', type: 'toggle' }];
}
function DocumentEditor({ kind, data, site, csrf, save, reload, notice }: { kind: 'theme' | 'page'; data: Data; site?: PublicSite; csrf: string; save: Save; reload: () => Promise<void>; notice: (message: string) => void }) {
  const [doc, setDoc] = useState<Document<Page | Theme> | undefined>(kind === 'theme' ? data.theme : data.pages.find(item => item.id === 'home'));
  const [activeBlock, setActiveBlock] = useState('');
  const [versionList, setVersionList] = useState<Version[]>([]);
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [preview, setPreview] = useState(false);
  const theme = kind === 'theme' ? doc?.draft as Theme : data.theme.published ?? data.theme.draft;
  const page = kind === 'page' ? doc?.draft as Page : undefined;
  const currentBlock = page?.blocks.find(block => block.id === activeBlock);
  const previewSite: PublicSite = site ?? {
    theme, pages: [], announcements: [], categories: data.categories, nominations: [], resultsPublished: false,
    serverNow: Date.now(), period: { id: 'main', scope: '', startsAt: null, endsAt: null, status: 'scheduled', publication: 'auto' }, status: 'pending',
  };
  function choose(value: Document<Page | Theme>) { setDoc(value); setActiveBlock(''); setShowHistory(false); }
  function changePage(next: Page) { setDoc(current => current && ({ ...current, draft: next })); }
  function editField(key: string, value: unknown) {
    setDoc(current => current && ({ ...current, draft: { ...current.draft, [key]: value } }));
  }
  async function submit(action: 'draft' | 'publish') {
    if (!doc) return;
    if (action === 'publish' && !window.confirm('Опубликовать эти изменения на сайте?')) return;
    setBusy(true);
    try {
      const result = await save(kind, 'PUT', { value: doc.draft, revision: doc.revision, action });
      setDoc(result as Document<Page | Theme>);
      await reload();
      if (showHistory) await history(doc.id);
    } catch (error) { notice(message(error)); }
    finally { setBusy(false); }
  }
  async function history(id: string) {
    try {
      setVersionList(await api<Version[]>(`/api/admin/history?scope=${kind}:${id}`));
      setShowHistory(true);
    } catch (error) { notice(message(error)); }
  }
  return <div className={kind === 'page' ? 'admin-columns' : ''}>
    {kind === 'page' && <aside className="panel"><h2>Страницы</h2>
      <button className="button ghost" type="button" onClick={() => {
        const id = window.prompt('Адрес страницы после /p/ (латиница, цифры и дефис)');
        if (!id) return;
        if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id) || data.pages.some(item => item.id === id)) { notice('Адрес недопустим или уже занят'); return; }
        choose({ id, scope: '', revision: 0, published: null, draft: { id, title: '', blocks: [] } });
      }}>Создать страницу +</button>
      <Sortable items={data.pages} display={item => item.draft.title + (item.published ? '' : ' · Черновик')} select={choose} selected={doc?.id} />
    </aside>}
    {doc && <section className="panel editor"><h2>{kind === 'theme' ? 'Оформление сайта' : doc.id === 'home' ? 'Главная страница' : `Страница /p/${doc.id}`}</h2>
      <div className="actions">
        <button type="button" className="button ghost" onClick={() => setPreview(!preview)}>{preview ? 'Редактировать' : 'Предпросмотр'}</button>
        <button type="button" className="button ghost" onClick={() => showHistory ? setShowHistory(false) : void history(doc.id)}>История</button>
      </div>
      {preview ? <div className="theme-preview app" style={themeStyle(theme)} onClick={event => {
        if ((event.target as Element).closest('a')) event.preventDefault();
      }}>
        {kind === 'theme' ? <>
          <div className="preview-nav">{theme.logo ? <img src={theme.logo} alt={theme.name} /> : <strong>{theme.name}</strong>}{theme.nav.map(link => <span key={link.title + link.url}>{link.title}</span>)}</div>
          <Home site={{ ...previewSite, theme }} />
          <footer className="preview-nav"><p>{theme.footer}</p><p>{theme.contact}</p>{theme.socials.map(link => <span key={link.url}>{link.title}</span>)}</footer>
        </> : <><h2>{page?.title}</h2><Blocks page={page} site={previewSite} preview /></>}
      </div> : kind === 'theme' ? <>
        <Fields csrf={csrf} fields={themeFields} value={theme} change={editField} />
        <Fields csrf={csrf} fields={[{ key: 'title', label: 'Надпись на главной кнопке' }, { key: 'url', label: 'Ссылка главной кнопки' }]}
          value={theme.button} change={(key, value) => editField('button', { ...theme.button, [key]: value })} />
      </> : page && <>
        <Fields fields={[{ key: 'title', label: 'Заголовок страницы' }]} value={page} change={editField} csrf={csrf} />
        <h3>Блоки страницы</h3>
        <button type="button" className="button ghost" onClick={() => {
          const block: Block = { id: newId(), type: 'heading', title: '', body: '', image: '', url: '', targetId: '', hidden: false };
          changePage({ ...page, blocks: [...page.blocks, block] }); setActiveBlock(block.id);
        }}>Добавить блок +</button>
        <Sortable items={page.blocks} display={block => `${blockLabels[block.type]}${block.title ? ' · ' + block.title : ''}${block.hidden ? ' · Скрыт' : ''}`} select={block => setActiveBlock(block.id)} selected={activeBlock} reorder={items => changePage({ ...page, blocks: items })} />
        {currentBlock && <section className="block-editor"><Fields csrf={csrf} fields={blockFields(currentBlock, data)} value={currentBlock} change={(key, value) => changePage({
          ...page, blocks: page.blocks.map(block => block.id === currentBlock.id ? { ...block, [key]: value } : block),
        })} />
          <button type="button" className="button ghost" onClick={() => { changePage({ ...page, blocks: page.blocks.filter(block => block.id !== currentBlock.id) }); setActiveBlock(''); }}>Убрать блок</button>
        </section>}
      </>}
      <div className="actions">
        <button type="button" className="button ghost" disabled={busy} onClick={() => submit('draft')}>Сохранить черновик</button>
        <button type="button" className="button primary" disabled={busy} onClick={() => submit('publish')}>Опубликовать <Arrow /></button>
      </div>
      {showHistory && <section><h3>История версий</h3>{!versionList.length && <p className="muted">Сохранённых версий пока нет.</p>}
        <ul className="activity">{versionList.map(item => <li key={item.id}>
          <div className="user-row"><span>{date(item.at)} · {item.action === 'publish' ? 'Публикация' : 'Черновик'}</span><button type="button" disabled={busy} className="button ghost" onClick={async () => {
            if (!window.confirm('Восстановить эту версию в черновик?')) return;
            try {
              setDoc(await save('history/restore', 'POST', { id: item.id, revision: doc.revision }) as Document<Page | Theme>);
              await reload(); await history(doc.id);
            } catch (error) { notice(message(error)); }
          }}>Восстановить</button></div>
        </li>)}</ul>
      </section>}
    </section>}
  </div>;
}
