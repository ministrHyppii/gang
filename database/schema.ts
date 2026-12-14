export const tables = [
  'users', 'roles', 'user_roles', 'categories', 'nominations', 'nominees',
  'nomination_members', 'votes', 'sessions', 'announcements', 'pages',
  'page_blocks', 'media', 'settings', 'theme_settings', 'voting_periods',
  'results', 'audit_logs', 'content_versions', 'vote_events', 'tallies',
  'rate_limits', 'suggestions', 'suggestion_messages',
] as const;
export type Table = typeof tables[number];
export type Row = { id: string; scope: string };
export interface Transaction {
  get<T extends Row>(table: Table, id: string): Promise<T | undefined>;
  list<T extends Row>(table: Table, scope?: string): Promise<T[]>;
  put<T extends Row>(table: Table, value: T): Promise<void>;
  remove(table: Table, id: string): Promise<void>;
}
export interface Store {
  run<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
}

export const backupTables = tables.filter(table => table !== 'rate_limits' && table !== 'sessions');
export const importMarker = 'cloudflare_restore_in_progress';
