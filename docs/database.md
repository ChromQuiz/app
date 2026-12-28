# Database

Supabase migrations in `supabase/migrations/` are the source of truth for schema, grants, policies, and RPC functions.

## Core Areas

- `projects`: project settings, counts, entry/disclosure periods, and public flags.
- `project_members`: owner/admin/scorer membership and status.
- `entries`: participant records. Sensitive fields are restricted and encrypted.
- `public_entry_list`: sanitized public list used by `entry_list.html`.
- `entry_profile_history`: append-only log of changes to the four public entry fields (`entry_name`, `affiliation`, `grade`, `message`). An `after update` trigger on `entries` writes one row per changed field (old value, new value, `actor_kind` = staff / participant / system, staff member id). Nobody can update or delete rows (guard trigger + no write grants, service_role included); rows go away only when the entry or project is deleted (cascade). Readable by project owners/admins only. The participant's original input is the oldest row's `old_value` for that field. Migration `202612030001_entry_profile_history.sql`.
- `admin_update_entry_profile(entry_id, entry_name, affiliation, grade, message)`: the only way staff change those fields (owner/admin, same length limits as `ENTRY_LIMITS`, grade must be a form option). The same migration removes `authenticated`'s direct `update` on `entries` and the `entries_update_admin` policy; all entry writes now go through security-definer RPCs or Edge Functions.
- `answer_pages`: uploaded scanned pages and answer-cell region metadata.
- Storage buckets `answer-pages` and `answer-cells`: private answer images.
- Storage bucket `site-card`: the one public image (`card.jpg`) used as `og:image` on public pages. Readable by anyone; only active owners/admins of any project can overwrite it (no delete). Migration `202611060001_site_card_image.sql`.
- Storage bucket `project-icon`: public per-project tab icon (`<project_id>/icon.png`, PNG, 1 MB). Only that project's active owners/admins can write or delete it. Participant pages (`entry`, `entry_list`, `my`, `terms`) swap the favicon via `js/project_icon.js` (loaded without `defer`; the icon is also kept in localStorage so Safari shows it before `load` on later visits). Migration `202611060002_project_icon.sql`.
- scoring tables: question scorers, score votes, final results, and conflict resolution.
- blank answers (migration `202612260001_blank_answers.sql`): the browser stores the cells it judged blank in `answer_pages.cells.blankCells` (`{ version, questions: ["q3", …] }`); a page without it has no blanks. Blank cells are left out of normal scoring and scored together in one extra slot, `question_scorers.question_number = question_count + 1`, with the same required number of scorers. Votes and final results are still stored under the original question number. `scoring_slot()` decides which slot a cell belongs to; `list_blank_summary` and `set_blank_votes_wrong` serve the blank screen; `question_confirmation_rows` keeps a question unconfirmed while it has unresolved blanks. `question_count` cannot change while the extra slot has scorers.
- blank sorting (migration `202612260002_blank_reviews.sql`): `blank_reviews` keeps the admin decision per cell (`is_blank` true = finalized as wrong, false = sent to scoring). Written only by `review_blanks`. The slot `question_count + 1` holds only sent cells (`sent_blank_rows`); `set_blank_votes_wrong` was removed. A trigger clears decisions when a re-imported cell is no longer blank.
- completing a question (migration `202612270001_require_all_votes_to_complete.sql`): `complete_question_scoring` refuses while the caller has no vote on a non-blank answer that the scoring page shows.

## Change Rules

- Any schema, grant, RLS, RPC, or Storage policy change must be added as a new migration.
- Keep migrations ordered and descriptive.
- Do not change existing migrations casually after they have been applied.
- Preserve RLS and column restrictions for participant PII and answer images.

## Verification

When changing database access, verify:

- anonymous public pages can only read intended public data
- scorers cannot read sensitive participant fields
- only owner/admin can upload, replace, delete, or reset answer data
- project deletion runs only through the `delete-project` Edge Function; `delete_project_data` is granted to `service_role` only, and child tables cascade from `projects`
- participant flows work through Edge Functions, not direct privileged table access
