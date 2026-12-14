import { useEffect, useState } from 'react';
import type { Block, Page, Theme } from '../../backend/src/model.ts';
import type { Me, PublicResults, PublicSite } from '../../backend/src/types.ts';
import { api, date, message, safeUrl } from './client.ts';
import { Arrow, Notes, Ranking, Rich, Star, Timer, Video, useClock } from './ui.tsx';

export function Hero({ theme, site }: { theme: Theme; site: PublicSite }) {
  const end = site.period.endsAt ? Date.parse(site.period.endsAt) : null;
  const now = useClock(site.serverNow, !!end && site.status !== 'ended');
  const split = theme.heroTitle.includes('\n');
  return <section className="hero">
    {theme.banner && <img className="hero-art" alt="" src={theme.banner} fetchPriority="high" />}
    <div className="wrap hero-inner">
      <div className="hero-copy">
        {theme.heroLabel && <p className="eyebrow hero-label"><Star /> {theme.heroLabel}</p>}
        <h1 className="hero-title">{split ? theme.heroTitle.split('\n').map((line, i) => <span key={i} className={i === 1 ? 'accent' : ''}>{line}</span>) : theme.heroTitle}</h1>
        <p className="hero-subtitle">{theme.heroSubtitle}</p>
        {theme.button.url && <a className="button primary hero-button" href={safeUrl(theme.button.url)}>{theme.button.title} <Arrow diagonal /></a>}
      </div>
      <div className="hero-side"><Timer deadline={end} now={now} status={site.status} /></div>
    </div>
  </section>;
}
export function Categories({ site, limit }: { site: PublicSite; limit?: number }) {
  const categories = site.categories.slice(0, limit ?? site.categories.length);
  if (!categories.length) return <p className="muted">Категории пока не опубликованы.</p>;
  return <div className="category-grid">{categories.map(category => <a className="category-card" key={category.id} href={`/nominations#${category.id}`}>
    {category.image && <img src={category.image} alt="" loading="lazy" />}
    <div className="category-content">
      <span className="category-index">Номинаций: {site.nominations.filter(n => n.categoryId === category.id).length}</span>
      <h3>{category.title}</h3>
      <p>{category.description}</p>
    </div>
    <span className="category-arrow"><Arrow diagonal /></span>
  </a>)}</div>;
}

export function Home({ site }: { site: PublicSite }) {
  return <>
    <Hero theme={site.theme} site={site} />
    <ScheduledFeature theme={site.theme} serverNow={site.serverNow} />
    {site.theme.topics && <div className="award-band" aria-hidden="true"><div>{Array.from({ length: 5 }, (_, i) => <span key={i}>{site.theme.topics.split('·').map((topic, j) => <span key={j}>{topic.trim()} <Star /></span>)}</span>)}</div></div>}
    <div className="wrap home-content">
      <Notes notes={site.announcements.filter(n => n.placement === 'global')} />
      <section id="categories">
        <div className="section-lead"><div>{site.theme.categoriesLabel && <div className="eyebrow"><Star /> {site.theme.categoriesLabel}</div>}<h2>{site.theme.categoriesTitle}</h2></div>{site.theme.categoryButton && <a className="button ghost" href="/nominations">{site.theme.categoryButton} <Arrow diagonal /></a>}</div>
        <Categories site={site} />
      </section>
      <Blocks page={site.pages.find(item => item.id === 'home')} site={site} />
    </div>
  </>;
}

function ScheduledFeature({ theme, serverNow }: { theme: Theme; serverNow: number }) {
  const end = theme.featureEndsAt ? Date.parse(theme.featureEndsAt) : null;
  const now = useClock(serverNow, theme.featureEnabled);
  const startsAt = theme.featureStartsAt ? Date.parse(theme.featureStartsAt) : null;
  if (!theme.featureEnabled || !theme.featureUrl || (startsAt !== null && now < startsAt) || (end !== null && now >= end)) return null;
  const src = safeUrl(theme.featureUrl);
  if (!src) return null;
  let streamUrl = src;
  if (theme.featureType === 'stream') {
    try { const url = new URL(src); url.searchParams.set('autoplay', '1'); url.searchParams.set('mute', '1'); streamUrl = url.href; }
    catch { return null; }
  }
  return <section className="wrap scheduled-feature" aria-label={theme.featureTitle || 'Эфир на главной'}>
    {theme.featureTitle && <h2>{theme.featureTitle}</h2>}
    {theme.featureType === 'gif' ? <img src={src} alt={theme.featureTitle} loading="eager" />
      : theme.featureType === 'video' ? <video src={src} poster={safeUrl(theme.featurePoster)} autoPlay muted controls playsInline loop={theme.featureLoop} />
        : <iframe src={streamUrl} title={theme.featureTitle || 'Эфир'} loading="eager" allow="autoplay; encrypted-media; picture-in-picture; web-share" allowFullScreen sandbox="allow-scripts allow-same-origin allow-presentation" />}
  </section>;
}

export function Nominations({ site }: { site: PublicSite }) {
  return <main className="wrap page">
    {site.theme.categoriesLabel && <div className="eyebrow"><Star /> {site.theme.categoriesLabel}</div>}<h1>{site.theme.categoriesTitle}</h1>
    <Categories site={site} />
    {site.categories.map(category => <section key={category.id} id={category.id} className="listing">
      <h2>{category.title}</h2><Rich text={category.description} />
      <Notes notes={site.announcements.filter(n => n.placement === 'category' && n.targetId === category.id)} />
      <NominationLinks site={site} target={category.id} />
    </section>)}
  </main>;
}
function NominationLinks({ site, target }: { site: PublicSite; target?: string }) {
  const items = site.nominations.filter(n => !target || n.categoryId === target);
  return items.length ? <div className="link-grid">{items.map(n => <a className="nomination-link panel" key={n.id} href={`/nominations/${n.id}`}>
    {n.image && <img src={n.image} alt="" loading="lazy" />}
    <span>{n.title}</span><Arrow diagonal />
  </a>)}</div> : <p className="muted">Номинаций пока нет.</p>;
}

type Nomination = PublicSite['nominations'][number];
type Ballot = { memberIds: string[]; revision: number };
export function NominationPage({ site, n, me }: { site: PublicSite; n: Nomination; me: Me | undefined }) {
  const profile = me?.profile;
  const now = useClock(site.serverNow, !!n.deadline && n.phase !== 'ended');
  const status = n.deadline && now >= n.deadline ? 'ended' : n.phase;
  const [vote, setVote] = useState<Ballot>();
  const [selection, setSelection] = useState<string[]>([]);
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!profile) return;
    let active = true;
    api<Ballot>(`/api/vote/${n.id}`).then(result => {
      if (!active) return;
      setVote(result);
      setSelection(result.memberIds.filter(id => n.members.some(member => member.id === id)));
    }).catch(error => { if (active) setFeedback(message(error)); });
    return () => { active = false; };
  }, [profile?.user.id, n.id]);
  const enabled = !!profile && !!vote && status === 'open' && (!vote.revision || !vote.memberIds.length || n.canChange);
  const changed = !!vote && (selection.length !== vote.memberIds.length || selection.some(id => !vote.memberIds.includes(id)));
  async function submit() {
    if (!profile || !vote || !enabled) return;
    setSaving(true);
    setFeedback('');
    try {
      const result = await api<Ballot>(`/api/vote/${n.id}`, 'PUT', { memberIds: selection, revision: vote.revision }, profile.csrf);
      setVote(result);
      setSelection(result.memberIds);
      setFeedback(result.memberIds.length ? 'Выбор сохранён.' : 'Голос отозван.');
    } catch (error) { setFeedback(message(error)); }
    finally { setSaving(false); }
  }
  return <main className="wrap page">
    <a className="back" href={`/nominations#${n.categoryId}`}>← Все номинации</a>
    {n.image && <img className="nomination-banner" src={n.image} alt="" />}
    <div className="page-heading"><div><h1>{n.title}</h1><Rich text={n.description} /></div><Timer deadline={n.deadline} now={now} status={status} /></div>
    <Notes notes={site.announcements.filter(note => note.placement === 'nomination' && note.targetId === n.id)} />
    {n.rules && <details className="panel"><summary>Правила номинации</summary><Rich text={n.rules} /></details>}
    <div className="section-lead">
      <div><h2>{site.theme.nomineesHeading}</h2><p className="muted">Голосов в номинации — до {n.limit}. {n.canChange ? 'Выбор можно изменить.' : 'После сохранения выбор фиксируется.'}</p></div>
    </div>
    <MemberCards site={site} members={n.members} enabled={enabled && !saving} selection={selection} saved={vote?.memberIds ?? []} toggle={id => setSelection(current => current.includes(id) ? current.filter(value => value !== id) : current.length < n.limit ? [...current, id] : n.limit === 1 ? [id] : current)} />
    {!profile && status === 'open' && <a className="button primary" href={`/login?from=/nominations/${n.id}`}>Войти, чтобы проголосовать <Arrow /></a>}
    {enabled && <button className="button primary" type="button" disabled={saving || !changed} onClick={submit}>{saving ? 'Сохраняем…' : site.theme.voteButton} <Arrow /></button>}
    {vote && vote.memberIds.some(id => !n.members.some(member => member.id === id)) && <p className="muted">Один или несколько выбранных участников больше не отображаются.</p>}
    {feedback && <p role="status">{feedback}</p>}
  </main>;
}

function MemberCards({ site, members, enabled, selection = [], saved = [], toggle }: {
  site: PublicSite; members: Nomination['members']; enabled?: boolean; selection?: string[]; saved?: string[]; toggle?: (id: string) => void;
}) {
  if (!members.length) return <p className="panel muted">Кандидаты пока не опубликованы.</p>;
  return <div className="member-grid">{members.map(({ id, nominee }) => <article className={`member panel ${selection.includes(id) ? 'selected' : ''}`} key={id}>
    {nominee.image ? <img className="portrait" src={nominee.image} alt={nominee.title} loading="lazy" /> : <div className="portrait placeholder"><Star /></div>}
    <h3>{nominee.title}</h3><Rich text={nominee.description} />
    {nominee.socials.length > 0 && <div className="socials">{nominee.socials.map(link => <a key={link.url} href={safeUrl(link.url)} rel="noreferrer" target="_blank">{link.title} <Arrow diagonal /></a>)}</div>}
    {nominee.video && <Video url={nominee.video} title="" />}
    <Notes notes={site.announcements.filter(note => note.placement === 'nominee' && note.targetId === nominee.id)} />
    {enabled && <label className="choose"><input type="checkbox" checked={selection.includes(id)} onChange={() => toggle?.(id)} /> {saved.includes(id) ? 'Ваш голос' : 'Выбрать'}</label>}
    {!enabled && saved.includes(id) && <span className="muted">Ваш голос</span>}
  </article>)}</div>;
}
export function ResultsPage({ embedded = false, refreshKey }: { embedded?: boolean; refreshKey: string }) {
  const [data, setData] = useState<PublicResults>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<PublicResults>('/api/results').then(result => { if (active) { setData(result); setError(''); } }).catch(cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [refreshKey]);
  const content = <>
    {!embedded && <><div className="eyebrow"><Star /> Итоговый отчёт</div><h1>Итоги премии</h1></>}
    {error ? <p role="alert">{error}</p> : !data ? <p className="muted">Загружаем итоги…</p> : data.published ? <>
      <p className="muted">Опубликовано {date(data.publishedAt)}</p>
      <Notes notes={data.announcements} /><Ranking results={data.results} />
    </> : <p className="panel">{data.status === 'ended' ? 'Голосование завершено. Итоговый отчёт готовится к публикации.' : 'Итоги станут доступны после завершения голосования.'}</p>}
  </>;
  return embedded ? <section>{content}</section> : <main className="wrap page">{content}</main>;
}
export function Blocks({ page, site, preview = false }: { page?: Page; site: PublicSite; preview?: boolean }) {
  const now = useClock(site.serverNow, !!page?.blocks.some(block => block.type === 'timer'));
  function render(block: Block) {
    if (block.type === 'heading') return <h2>{block.title}</h2>;
    if (block.type === 'text') return <Rich text={block.body} />;
    if (block.type === 'image') return block.image && <img className="block-image" src={block.image} alt={block.title} loading="lazy" />;
    if (block.type === 'video') return <Video url={block.url} title={block.title} />;
    if (block.type === 'button') return <a className="button primary" href={safeUrl(block.url)}>{block.title || 'Подробнее'} <Arrow /></a>;
    if (block.type === 'timer') return <Timer deadline={site.period.endsAt ? Date.parse(site.period.endsAt) : null} now={now} status={site.status} label={block.title || undefined} />;
    if (block.type === 'banner' || block.type === 'announcement') return <aside className="note">
      {block.image && <img src={block.image} alt="" loading="lazy" />}<h3>{block.title}</h3><Rich text={block.body} />
    </aside>;
    if (block.type === 'nominations') return <NominationLinks site={site} target={block.targetId} />;
    if (block.type === 'nominees') return <MemberCards site={site} members={site.nominations.find(n => n.id === block.targetId)?.members ?? []} />;
    if (block.type === 'divider') return <hr />;
    return <ResultsPage embedded refreshKey={`${site.status}:${site.resultsPublished}`} />;
  }
  return <div className="blocks">{page?.blocks.filter(block => preview || !block.hidden).map(block => <div key={block.id} className={block.hidden ? 'preview-hidden' : ''}>{render(block)}</div>)}</div>;
}
