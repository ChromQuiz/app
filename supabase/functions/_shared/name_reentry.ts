// 氏名・カナの入れ直し(大会の鍵を作り直した大会)。my-entry と reenter-entry-names で同じ判定を使う。
// DB の reenter_entry_names と同じ条件: キャンセル済みは対象外。入れ直しが要る行はいつでも、
// 入れ直し済みの行は、キャンセル待ちの繰り上げを止める日時まで書き直せる。

export type NameReentryEntry = {
  status?: string | null;
  pii_key_version?: number | null;
  pii_names_missing?: boolean | null;
  pii_reentered_at?: string | null;
};

export type NameReentryProject = {
  pii_key_version?: number | null;
  waitlist_promotion_period_end?: string | null;
};

export type NameReentryState = {
  required: boolean;
  available: boolean;
  done: boolean;
  deadline: string | null;
};

export function nameReentryState(
  entry: NameReentryEntry,
  project: NameReentryProject,
  now: Date = new Date(),
): NameReentryState {
  const deadline = project.waitlist_promotion_period_end || null;
  const canceled = entry.status === 'canceled';
  const required = !canceled && (
    entry.pii_names_missing === true
    || Number(entry.pii_key_version ?? 0) < Number(project.pii_key_version ?? 1)
  );
  const done = !canceled && !required && Boolean(entry.pii_reentered_at);
  const beforeDeadline = !deadline || now.getTime() < new Date(deadline).getTime();
  return {
    required,
    available: required || (done && beforeDeadline),
    done,
    deadline,
  };
}
