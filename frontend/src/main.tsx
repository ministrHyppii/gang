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
  const editor = me?.profile && ['moderator', 'admin', 'owner'].includes(me.profile.role);
  const page = site?.pages.find(item => `/p/${item.id}` === path);
  const nomination = site?.nominations.find(item => `/nominations/${item.id}` === path);
  const nav = theme?.nav ?? [{ title: 'Главная', url: '/' }, { title: 'Номинации', url: '/nominations' }, { title: 'Правила', url: '/p/rules' }, { title: 'Итоги', url: '/results' }];
  const generalNotes = path !== '/' && !isAdmin ? site?.announcements.filter(note => note.placement === 'global') ?? [] : [];
  return <div className="app" style={theme ? themeStyle(theme) : undefined}>
    <header className="top"><div className="wrap header-inner">
      <a className="brand" href="/" aria-label={theme?.name ?? 'Gang Award'}>{theme?.logo ? <img src={theme.logo} alt={theme.name} /> : <><Star /><span>{theme?.name ?? 'Gang Award'}</span></>}</a>
      <button type="button" className="menu-toggle button ghost" aria-expanded={menu} onClick={() => setMenu(!menu)}>Меню</button>
      <nav className={menu ? 'nav opened' : 'nav'} aria-label="Основное меню">{nav.map(link => <a key={link.url + link.title} className={path === link.url || link.url === '/nominations' && path.startsWith('/nominations/') ? 'active' : ''} href={safeUrl(link.url)}>{link.title}</a>)}</nav>
      <a className="button discord header-login" href={me?.profile ? '/profile' : path === '/login' ? '/login' : `/login?from=${path}`}><Discord /><span className="header-full">{me?.profile ? me.profile.user.name : 'Войти через Discord'}</span><span className="header-short">{me?.profile ? 'Профиль' : 'Войти'}</span></a>
    </div></header>
    {generalNotes.length > 0 && <div className="wrap"><Notes notes={generalNotes} /></div>}
    {isAdmin ? editor && me?.profile ? <Suspense fallback={<main className="wrap page">Загрузка панели…</main>}><Admin profile={me.profile} site={site} updateSite={updateSite} /></Suspense>
      : <main className="wrap page"><h1>Управление</h1><p>{authError || (!me ? 'Проверяем доступ…' : me.profile ? 'Для этого раздела нужны права модератора или администратора.' : 'Войдите через Discord для доступа к панели.')}</p>{me && !me.profile && <a className="button discord" href="/login?from=/admin"><Discord /> Войти через Discord</a>}</main>
      : path === '/login' ? <Login key={url} me={me} />
      : path === '/profile' ? <Profile me={me} refresh={() => setReload(value => value + 1)} />
      : siteError ? <main className="wrap page"><h1>Сайт временно недоступен</h1><p>{siteError}</p><button className="button ghost" onClick={updateSite}>Повторить</button></main>
      : !site ? <main className="wrap page"><p className="muted">Загружаем премию…</p></main>
      : path === '/' ? <main><Home site={site} /></main>
      : path === '/nominations' ? <Nominations site={site} />
      : nomination ? <NominationPage key={nomination.id} site={site} n={nomination} me={me} />
      : path === '/results' ? <ResultsPage refreshKey={`${site.status}:${site.resultsPublished}`} />
      : page ? <main className="wrap page"><h1>{page.title}</h1><Blocks page={page} site={site} /></main>
      : <main className="wrap page"><h1>Страница не найдена</h1><a className="button ghost" href="/">Вернуться на главную <Arrow /></a></main>}
    <footer><div className="wrap footer-inner"><a className="brand" href="/"><Star /> {theme?.name ?? 'Gang Award'}</a><div><p>{theme?.footer}</p>{theme?.contact && <p>{theme.contact}</p>}</div><div className="socials">{theme?.socials.map(link => <a href={safeUrl(link.url)} key={link.url}>{link.title} <Arrow diagonal /></a>)}</div></div></footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
