import type { Transaction } from '../../database/schema.ts';
import type { Announcement, Period } from './model.ts';
import { byOrder, catalog, dated, phase } from './service.ts';

export async function announce(tx: Transaction, now: number) {
  return (await tx.list<Announcement>('announcements'))
    .filter(note => !note.draft && (dated(note.publishAt) ?? 0) <= now)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (dated(b.publishAt) ?? 0) - (dated(a.publishAt) ?? 0));
}
export async function publicCatalog(tx: Transaction, period: Period, now: number) {
  const data = await catalog(tx);
  const categories = data.categories.filter(row => row.status === 'visible');
  const nominations = data.nominations.filter(row => row.status === 'visible' && categories.some(category => category.id === row.categoryId));
  return {
    categories,
    nominations: nominations.map(nomination => ({
      ...nomination, phase: phase(period, now, nomination),
      deadline: Math.min(dated(period.endsAt) ?? Infinity, dated(nomination.endsAt) ?? Infinity) === Infinity
        ? null : Math.min(dated(period.endsAt) ?? Infinity, dated(nomination.endsAt) ?? Infinity),
      members: data.members.filter(row => row.nominationId === nomination.id && row.status === 'visible').sort(byOrder)
        .flatMap(row => {
          const nominee = data.nominees.find(candidate => candidate.id === row.nomineeId);
          return nominee ? [{ id: row.id, nominee: { ...nominee, image: row.image || nominee.image } }] : [];
        }),
    })),
  };
}
