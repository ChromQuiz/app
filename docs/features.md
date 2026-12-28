# Features

A detailed, checkable inventory of every feature (conditions, expected behavior, and open questions) is in [feature_inventory.md](feature_inventory.md). This file is the short overview.

## Administration

- Project creation and settings.
- Entry period and disclosure period controls.
- Participant list management, including staff correction of entry name / affiliation / grade / message with the original input and change history kept (admin entry list → edit button).
- Waitlist promotion handling.
- Terms and participant email notification settings.
- Project reset.
- Project deletion (owner/admin only; removes database rows and Storage files).

## Participant Flow

- Email-verified entry.
- Public entry list.
- Entry edit, cancellation, late notice, and score disclosure.
- Event-day check-in by scanning a two-dimensional code.

## Answer Workflow

- Answer sheet PDF generation.
- Scanned PDF upload.
- ArUco-based alignment and entry-number reading.
- Blank-cell detection (`js/blank_detector.js`).
- Private answer page and answer cell storage.
- Model answer setup.

## Judging

- Per-question scorer assignment.
- Independent scoring votes.
- Blank answers: cells judged blank at import are skipped in normal scoring and count as wrong for now. An admin sorts them per question in `blank.html`: real blanks are finalized as wrong, and written ones are sent to the 「空欄」 card after the last question, scored by the usual number of scorers (splits go to 要確認).
- Conflict detection and admin resolution.
- Final results, ranking (score, then first-half score — the first half of the questions, rounded down — then streak tie-breaks), CSV output, and graded PDF output.
- Answers are scored before check-in too (entries that are registered or late); only checked-in entries are ranked, exported or disclosed, so someone checked in after scoring keeps their confirmed score.

## Names

- エントリーネーム is a public nickname used only on the public entry list (`entry_list.html`). It is collected at entry and is editable from `my.html` and admin.
- Check-in, judging, conflict, scan lists, and 成績照会 identify contestants by 受付番号 (plus 所属・学年 for 成績照会). Real names are RSA-encrypted PII and are decrypted only in the admin browser with the project key (analytics, result CSV with separate 姓/名 columns, 参加者名簿CSV).
- Entry forms state that real names are used on the day and in the record book; there is no per-person opt-in.

## External Services

- Supabase Database/Auth/Storage/Realtime/Edge Functions.
- Brevo-first email delivery through Edge Functions, with SES fallback support.
- Owners/admins can email the 成績照会 notice to checked-in participants from the results tab (manual only; `send-email` type `disclosure_notices`).
