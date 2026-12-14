import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Me, PublicSite } from '../../backend/src/types.ts';
import { api, message, safeUrl } from './client.ts';
import { Blocks, Home, NominationPage, Nominations, ResultsPage } from './public.tsx';
import { Arrow, Discord, Notes, Star, themeStyle } from './ui.tsx';
import '@fontsource-variable/manrope';
import '@fontsource-variable/unbounded';
import './style.css';

const Admin = lazy(() => import('./admin.tsx'));
type Widget = { render: (node: HTMLElement, options: { sitekey: string; action: string; callback: (token: string) => void; 'expired-callback': () => void; 'error-callback': () => void }) => string; remove: (id: string) => void; reset: (id: string) => void };
declare global { interface Window { turnstile?: Widget; } }
function Login({ me }: { me?: Me }) {
  const returnTo = new URLSearchParams(location.search).get('from') || '/';
  const [captcha, setCaptcha] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const captchaContainer = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  useEffect(() => {
    if (!me?.captchaSiteKey || !captchaContainer.current) return;
    let active = true;
    const init = () => {
      if (active && captchaContainer.current && window.turnstile) widgetId.current = window.turnstile.render(captchaContainer.current, { sitekey: me.captchaSiteKey, action: 'discord_login', callback: setCaptcha, 'expired-callback': () => setCaptcha(''), 'error-callback': () => { setCaptcha(''); setError('Turnstile не загрузился. Повторите проверку.'); } });
    };
    if (window.turnstile) init();
    else {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.onload = init;
      script.onerror = () => { if (active) setError('Turnstile недоступен. Обновите страницу.'); };
      document.head.append(script);
      return () => { active = false; script.remove(); if (widgetId.current !== null) window.turnstile?.remove(widgetId.current); widgetId.current = null; };
    }
    return () => { active = false; if (widgetId.current !== null) window.turnstile?.remove(widgetId.current); widgetId.current = null; };
  }, [me?.captchaSiteKey]);
  async function login() {
    setBusy(true);
    setError('');
    try {
      const result = await api<{ url: string }>('/api/auth/start', 'POST', { captcha, returnTo: /^\/(?!\/)[a-zA-Z0-9/_-]*$/.test(returnTo) ? returnTo : '/' });
      location.assign(result.url);
    } catch (cause) {
      setError(message(cause));
      if (widgetId.current !== null) window.turnstile?.reset(widgetId.current);
      setCaptcha('');
      setBusy(false);
    }
  }
  return <main className="wrap page"><section className="panel login-card">
    <div className="eyebrow"><Star /> Личный кабинет</div><h1>Вход</h1>
    <p>Подключи Discord, чтобы голосовать и сохранять свой выбор.</p>
    {me?.profile ? <a className="button primary" href="/profile">Открыть профиль <Arrow /></a> : <>
      {me?.captchaSiteKey && <div ref={captchaContainer} />}
      <button className="button discord" disabled={busy || !me?.loginAvailable || (!!me?.captchaSiteKey && !captcha)} onClick={login}><Discord /> Войти через Discord</button>
      {me && !me.loginAvailable && <p className="muted">Вход пока не настроен.</p>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section></main>;
}
function Profile({ me, refresh }: { me?: Me; refresh: () => void }) {
  const [error, setError] = useState('');
  const profile = me?.profile;
  if (!profile) return <Login me={me} />;
  return <main className="wrap page"><section className="panel login-card">
    <h1>Профиль</h1>
    {profile.user.avatar && <img className="avatar" src={profile.user.avatar} alt="" />}
    <h2>{profile.user.name}</h2><p className="muted">Discord ID · {profile.user.id}</p>
    <div className="actions">{['moderator', 'admin', 'owner'].includes(profile.role) && <a className="button primary" href="/admin">Управление <Arrow /></a>}
      <button className="button ghost" onClick={async () => {
        try { await api('/api/auth/logout', 'POST', undefined, profile.csrf); refresh(); }
        catch (cause) { setError(message(cause)); }
      }}>Выйти</button></div>
    {error && <p role="alert">{error}</p>}
  </section></main>;
}

type SuggestionRow = { id: string; title: string; kind: string; details: string; status: string; closed: boolean; createdAt: number; updatedAt: number };
type SuggestionMessage = { id: string; role: string; body: string; at: number };
function SuggestionsPage({ me }: { me?: Me }) {
  const [rows, setRows] = useState<SuggestionRow[]>([]);
  const [selected, setSelected] = useState<SuggestionRow>();
  const [messages, setMessages] = useState<SuggestionMessage[]>([]);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('nomination');
  const [details, setDetails] = useState('');
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const profile = me?.profile;
  const refresh = async () => { if (!profile) return; try { const data = await api<SuggestionRow[]>('/api/suggestions'); setRows(data); if (selected) setSelected(data.find(row => row.id === selected.id)); } catch (e) { setError(message(e)); } };
  useEffect(() => { void refresh(); }, [profile?.user.id]);
  useEffect(() => { if (!profile || !selected) return; api<SuggestionMessage[]>(`/api/suggestions/${selected.id}/messages`).then(setMessages).catch(e => setError(message(e))); }, [profile?.user.id, selected?.id]);
  if (!profile) return <main className="wrap page"><h1>Предложения</h1><p>Войдите через Discord, чтобы отправить идею и следить за её статусом.</p><a className="button discord" href="/login?from=/suggestions">Войти через Discord</a></main>;
  return <main className="wrap page"><div className="eyebrow"><Star /> Связь с администрацией</div><h1>Предложения</h1><p className="muted">Предлагайте номинации, участников и улучшения. Обсуждение увидят вы и администрация.</p>
    <div className="admin-columns"><section className="panel"><h2>Новое предложение</h2><p className="muted">Пишите по теме, не отправляйте личные данные или ссылки на подозрительные файлы. Администрация ответит в чате.</p><p className="muted">Можно отправить до 10 предложений в час. У каждой идеи будет свой статус и чат с администрацией.</p><form onSubmit={async event => { event.preventDefault(); setBusy(true); try { const row = await api<SuggestionRow>('/api/suggestions', 'POST', { title, kind, details }, profile.csrf); setRows([row, ...rows]); setSelected(row); setTitle(''); setDetails(''); setError('Предложение отправлено'); } catch (e) { setError(message(e)); } finally { setBusy(false); } }}><label className="form-field">Тип<select value={kind} onChange={event => setKind(event.target.value)}><option value="nomination">Номинация</option><option value="participant">Участник</option><option value="other">Другая идея</option></select></label><label className="form-field">Краткое название<input value={title} onChange={event => setTitle(event.target.value)} minLength={3} maxLength={120} required /></label><label className="form-field">Подробности<textarea value={details} onChange={event => setDetails(event.target.value)} minLength={10} maxLength={4000} required /></label><button className="button primary" disabled={busy}>Отправить</button></form>
      <h2>Мои предложения</h2>{rows.map(row => <button className={`suggestion-item ${selected?.id === row.id ? 'chosen' : ''}`} key={row.id} onClick={() => setSelected(row)}><strong>{row.title}</strong><span>{row.status}{row.closed ? ' · обсуждение закрыто' : ''}</span></button>)}</section>
      <section className="panel"><h2>{selected?.title ?? 'Чат с администрацией'}</h2>{selected ? <><p className="status-message">Статус: {selected.status}{selected.closed ? ' · закрыто' : ''}</p><div className="suggestion-chat">{messages.map(row => <p key={row.id}><strong>{row.role === 'user' ? 'Вы' : 'Администрация'}</strong><br />{row.body}</p>)}</div>{!selected.closed && <form onSubmit={async event => { event.preventDefault(); try { await api(`/api/suggestions/${selected.id}/messages`, 'POST', { body: reply }, profile.csrf); setReply(''); setMessages(await api(`/api/suggestions/${selected.id}/messages`)); } catch (e) { setError(message(e)); } }}><label className="form-field">Сообщение<textarea value={reply} onChange={event => setReply(event.target.value)} required maxLength={3000} /></label><button className="button primary">Отправить</button></form>}</> : <p className="muted">Отправьте идею или выберите предложение из списка.</p>}</section></div>{error && <p role="status">{error}</p>}</main>;
}

function SiteAudio({ theme }: { theme?: PublicSite['theme'] }) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem('gang-sounds-enabled') === 'true');
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('gang-sounds-volume') ?? 0.35));
  const [musicVolume, setMusicVolume] = useState(() => Number(localStorage.getItem('gang-music-volume') ?? 0.35));
  const [userStyle, setUserStyle] = useState(() => localStorage.getItem('gang-sounds-style') ?? 'default');
  const [musicBlocked, setMusicBlocked] = useState(false);
  const musicRef = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const sync = () => { setEnabled(localStorage.getItem('gang-sounds-enabled') === 'true'); setVolume(Number(localStorage.getItem('gang-sounds-volume') ?? .35)); setMusicVolume(Number(localStorage.getItem('gang-music-volume') ?? .35)); setUserStyle(localStorage.getItem('gang-sounds-style') ?? 'default'); };
    window.addEventListener('gang-settings-updated', sync);
    return () => window.removeEventListener('gang-settings-updated', sync);
  }, []);
  useEffect(() => {
    const player = musicRef.current;
    if (!player || !theme?.audioUrl) { setMusicBlocked(false); return; }
    void player.play().then(() => setMusicBlocked(false)).catch(() => setMusicBlocked(true));
  }, [theme?.audioUrl, theme?.audioLoop]);
  useEffect(() => { if (musicRef.current) musicRef.current.volume = Math.min(1, Math.max(0, musicVolume)); }, [musicVolume, theme?.audioUrl]);
  useEffect(() => {
    const play = async (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!enabled || !target?.closest('button, .button')) return;
      const style = userStyle === 'default' ? theme?.buttonSound ?? 'switch' : userStyle;
      if (theme?.buttonSoundUrl) { const audio = new Audio(theme.buttonSoundUrl); audio.volume = volume; void audio.play(); return; }
      const AudioContextType = window.AudioContext;
      if (!AudioContextType) return;
      const context = new AudioContextType();
      if (context.state === 'suspended') await context.resume();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const frequency = style === 'soft' ? 520 : style === 'pop' ? 760 : 420;
      oscillator.type = style === 'switch' ? 'square' : 'sine';
      oscillator.frequency.setValueAtTime(frequency, context.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(frequency * 0.72, context.currentTime + 0.045);
      gain.gain.setValueAtTime(Math.max(.01, volume * .07), context.currentTime);
      gain.gain.exponentialRampToValueAtTime(.001, context.currentTime + .055);
      oscillator.connect(gain); gain.connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime + .06);
      window.setTimeout(() => void context.close(), 150);
    };
    document.addEventListener('click', play);
    return () => document.removeEventListener('click', play);
  }, [enabled, volume, theme?.buttonSound, theme?.buttonSoundUrl, userStyle]);
  return <div className="site-audio wrap">
    {theme?.audioUrl && <div className="radio-player"><span><Star /> {theme.audioTitle || 'Радио'}</span><audio ref={musicRef} controls autoPlay preload="auto" loop={theme.audioLoop} src={theme.audioUrl}>Ваш браузер не поддерживает аудио.</audio>
      {musicBlocked && <button className="button ghost" type="button" onClick={() => { const player=musicRef.current; if(player) void player.play().then(()=>setMusicBlocked(false)).catch(()=>setMusicBlocked(true)); }}>Нажмите, чтобы включить музыку</button>}
      {musicBlocked && <small className="music-hint">Браузер заблокировал автоматический запуск со звуком. Это ограничение браузера; после нажатия плеер сможет запускаться автоматически при следующих посещениях.</small>}
    </div>}
  </div>;
}

function SettingsPage() {
  const [enabled,setEnabled]=useState(()=>localStorage.getItem('gang-sounds-enabled')==='true');
  const [volume,setVolume]=useState(()=>Number(localStorage.getItem('gang-sounds-volume')??.35));
  const [musicVolume,setMusicVolume]=useState(()=>Number(localStorage.getItem('gang-music-volume')??.35));
  const [style,setStyle]=useState(()=>localStorage.getItem('gang-sounds-style')??'default');
  const update=()=>window.dispatchEvent(new Event('gang-settings-updated'));
  return <main className="wrap page"><div className="eyebrow"><SettingsIcon /> Настройки пользователя</div><h1>Звуки</h1><section className="panel settings-panel"><label className="form-field toggle"><input type="checkbox" checked={enabled} onChange={e=>{setEnabled(e.target.checked);localStorage.setItem('gang-sounds-enabled',String(e.target.checked));update();}} /> Включить звуки кнопок</label><label className="form-field">Звук<select value={style} onChange={e=>{setStyle(e.target.value);localStorage.setItem('gang-sounds-style',e.target.value);update();}}><option value="default">Как выбрал администратор</option><option value="switch">Переключатель</option><option value="soft">Мягкий щелчок</option><option value="pop">Короткий сигнал</option></select></label><label className="form-field">Громкость звуков кнопок <input type="range" min="0" max="1" step=".05" value={volume} onChange={e=>{setVolume(Number(e.target.value));localStorage.setItem('gang-sounds-volume',e.target.value);update();}} /></label><label className="form-field">Громкость фоновой музыки <input type="range" min="0" max="1" step=".05" value={musicVolume} onChange={e=>{setMusicVolume(Number(e.target.value));localStorage.setItem('gang-music-volume',e.target.value);update();}} /></label><p className="muted">Настройки сохраняются в этом браузере. Звуки кнопок выключены по умолчанию.</p></section></main>;
}
function SettingsIcon() { return <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.6 2.8-.2-.1a1.7 1.7 0 0 0-1.8.2l-.2.2h-3.2l-.1-.2a1.7 1.7 0 0 0-1.5-.9h-.3l-1.6-2.8.1-.2a1.7 1.7 0 0 0-.1-1.8l-.1-.2v-3.2l.2-.1a1.7 1.7 0 0 0 .9-1.5v-.3l2.8-1.6.2.1a1.7 1.7 0 0 0 1.8-.1l.2-.1h3.2l.1.2a1.7 1.7 0 0 0 1.5.9h.3l1.6 2.8-.1.2a1.7 1.7 0 0 0 .1 1.8l.1.2v3.2l-.2.1a1.7 1.7 0 0 0-.9 1.5Z" transform="translate(-1 -1) scale(.92)"/></svg>; }

function App() {
  const [url, setUrl] = useState(location.pathname + location.search + location.hash);
  const path = url.split(/[?#]/)[0].replace(/\/$/, '') || '/';
  const [site, setSite] = useState<PublicSite>();
  const [siteError, setSiteError] = useState('');
  const [me, setMe] = useState<Me>();
  const [authError, setAuthError] = useState('');
  const [reload, setReload] = useState(0);
  const [menu, setMenu] = useState(false);
  const updateSite = () => api<PublicSite>('/api/site').then(data => { setSite(data); setSiteError(''); }).catch(error => setSiteError(message(error)));
  useEffect(() => {
    function pop() { setUrl(location.pathname + location.search + location.hash); }
    function click(event: MouseEvent) {
      const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href]');
      if (!anchor || anchor.target || anchor.download || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const next = new URL(anchor.href);
      if (next.origin !== location.origin || next.pathname.startsWith('/api/')) return;
      event.preventDefault();
      history.pushState(null, '', next.href); pop();
    }
    window.addEventListener('popstate', pop);
    document.addEventListener('click', click);
    return () => { window.removeEventListener('popstate', pop); document.removeEventListener('click', click); };
  }, []);
  useEffect(() => {
    setMenu(false);
    if (location.hash) requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView());
    else window.scrollTo(0, 0);
  }, [url, !!site]);
  useEffect(() => { void updateSite(); }, [path]);
  useEffect(() => { api<Me>('/api/me').then(data => { setMe(data); setAuthError(''); }).catch(error => setAuthError(message(error))); }, [reload]);
  useEffect(() => {
    if (!site || site.status === 'ended') return;
    const epochs = [site.period.startsAt, site.period.endsAt, ...site.nominations.flatMap(n => [n.startsAt, n.endsAt])]
      .filter((value): value is string => !!value).map(value => Date.parse(value)).filter(value => value > site.serverNow);
    if (!epochs.length) return;
    const timer = setTimeout(updateSite, Math.min(2_000_000_000, Math.min(...epochs) - site.serverNow + 1000));
    return () => clearTimeout(timer);
  }, [site]);
  useEffect(() => {
    if (!site) return;
    document.title = site.theme.name;
    document.querySelector('meta[name=description]')?.setAttribute('content', site.theme.siteDescription);
    const existing = document.querySelector<HTMLLinkElement>('link[rel=icon]');
    if (site.theme.favicon) {
      const icon = existing ?? document.createElement('link');
      icon.rel = 'icon';
      icon.href = site.theme.favicon;
      if (!existing) document.head.append(icon);
    } else existing?.remove();
  }, [site?.theme]);
  const theme = site?.theme;
  const isAdmin = path === '/admin' || path.startsWith('/admin/');
  const editor = me?.profile && ['moderator', 'admin1', 'admin2', 'admin', 'admin3', 'admin4', 'admin5', 'owner'].includes(me.profile.role);
  const page = site?.pages.find(item => `/p/${item.id}` === path);
  const nomination = site?.nominations.find(item => `/nominations/${item.id}` === path);
  const nav = theme?.nav ?? [{ title: 'Главная', url: '/' }, { title: 'Номинации', url: '/nominations' }, { title: 'Правила', url: '/p/rules' }, { title: 'Итоги', url: '/results' }];
  const generalNotes = path !== '/' && !isAdmin ? site?.announcements.filter(note => note.placement === 'global') ?? [] : [];
  return <div className="app" style={theme ? themeStyle(theme) : undefined}>
    <header className="top"><div className="wrap header-inner">
      <a className="brand" href="/" aria-label={theme?.name ?? 'Gang Award'}>{theme?.logo ? <img src={theme.logo} alt={theme.name} /> : <><Star /><span>{theme?.name ?? 'Gang Award'}</span></>}</a>
      <button type="button" className="menu-toggle button ghost" aria-expanded={menu} onClick={() => setMenu(!menu)}>Меню</button>
      <nav className={menu ? 'nav opened' : 'nav'} aria-label="Основное меню">{nav.map(link => <a key={link.url + link.title} className={path === link.url || link.url === '/nominations' && path.startsWith('/nominations/') ? 'active' : ''} href={safeUrl(link.url)}>{link.title}</a>)}</nav>
      <div className="header-actions">{me?.profile && <a className="suggestions-link" href="/suggestions">Предложения</a>}<a className="settings-link" href="/settings" aria-label="Настройки пользователя" title="Настройки пользователя"><SettingsIcon /></a>
        <a className="button discord header-login" href={me?.profile ? '/profile' : path === '/login' ? '/login' : `/login?from=${path}`}><Discord /><span className="header-full">{me?.profile ? me.profile.user.name : 'Войти через Discord'}</span><span className="header-short">{me?.profile ? 'Профиль' : 'Войти'}</span></a></div>
    </div></header>
    {generalNotes.length > 0 && <div className="wrap"><Notes notes={generalNotes} /></div>}
    {isAdmin ? editor && me?.profile ? <Suspense fallback={<main className="wrap page">Загрузка панели…</main>}><Admin profile={me.profile} site={site} updateSite={updateSite} /></Suspense>
      : <main className="wrap page"><h1>Управление</h1><p>{authError || (!me ? 'Проверяем доступ…' : me.profile ? 'Для этого раздела нужны права модератора или администратора.' : 'Войдите через Discord для доступа к панели.')}</p>{me && !me.profile && <a className="button discord" href="/login?from=/admin"><Discord /> Войти через Discord</a>}</main>
      : path === '/login' ? <Login key={url} me={me} />
      : path === '/profile' ? <Profile me={me} refresh={() => setReload(value => value + 1)} />
      : path === '/settings' ? <SettingsPage />
      : path === '/suggestions' ? <SuggestionsPage me={me} />
      : siteError ? <main className="wrap page"><h1>Сайт временно недоступен</h1><p>{siteError}</p><button className="button ghost" onClick={updateSite}>Повторить</button></main>
      : !site ? <main className="wrap page"><p className="muted">Загружаем премию…</p></main>
      : path === '/' ? <main><Home site={site} /></main>
      : path === '/nominations' ? <Nominations site={site} />
      : nomination ? <NominationPage key={nomination.id} site={site} n={nomination} me={me} />
      : path === '/results' ? <ResultsPage refreshKey={`${site.status}:${site.resultsPublished}`} />
      : page ? <main className="wrap page"><h1>{page.title}</h1><Blocks page={page} site={site} /></main>
      : <main className="wrap page"><h1>Страница не найдена</h1><a className="button ghost" href="/">Вернуться на главную <Arrow /></a></main>}
    <SiteAudio theme={theme} />
    <footer><div className="wrap footer-inner"><a className="brand" href="/"><Star /> {theme?.name ?? 'Gang Award'}</a><div><p>{theme?.footer}</p>{theme?.contact && <p>{theme.contact}</p>}</div><div className="socials">{theme?.socials.map(link => <a href={safeUrl(link.url)} key={link.url}>{link.title} <Arrow diagonal /></a>)}</div></div></footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
