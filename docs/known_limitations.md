# Known Limitations

## Browser-Only Processing

PDF generation, scan parsing, image cropping, and upload orchestration run in the browser. Large PDFs or weak devices can still be slow despite validation and bounded concurrency.

## Blank Answer Detection

- The ink threshold in `js/blank_detector.js` (0.5 mm²) was checked on 2026-12-26 with real ScanSnap scans: 17 pages, 1,700 cells, pen in black-and-white mode and pencil in grayscale. Blank cells measured 0–0.42 mm² and written answers 3.31 mm² or more; no written answer was judged blank. Two blank cells whose printed number was underlined (0.54 and 1.00 mm²) stay in normal scoring.
- Pages made from photos were not checked. Shadows or blur can change the ink values.
- When one corner marker is missing and its position is inferred, blank detection is skipped and every cell on that page stays in normal scoring.
- With another scanner or setting, check again: set `localStorage.ciqUploadDebug = '1'` and read `loadAnswers:blankCells` in the console (ink per cell, mm²).
- A written answer judged blank can only be rescued in the 「空欄」 page (`blank.html`, admins only). Once sent to scoring it cannot be turned back into a blank; score it as wrong instead. A blank judged written just stays in normal scoring.
- Answers imported before this feature have no blank flags. Import the PDF again to add them.
- Sort blanks after all answers are imported if possible. Blanks added later appear in the 「空欄」 page as unchecked; sending more answers reopens the 「空欄」 card for scorers who had finished it.
- Importing again does not change results that are already final.

## Scan Page Reading

- A page is saved only when at least three corner markers and the 受付番号 are read clearly (blank leading digits count as 0). Other pages are skipped and listed by page number.
- If a participant fills in a wrong but valid number, the page is saved under that number. The handwritten number is not read.

## Visual Verification

Automated tests cover logic, not full visual layout. Important UI changes still require manual inspection across desktop and mobile widths.

## Supabase Environment

Local development requires valid Supabase configuration. Static pages can load without a server, but OAuth and some browser APIs work better through `python3 -m http.server`.

## Email

Email delivery depends on Supabase Edge Functions and SES configuration. Browser code should not assume mail delivery succeeds; user-facing flows should remain clear when email fails.

## Security Testing

The repository has focused unit tests, but full RLS and Edge Function regression coverage is not complete yet. Security-sensitive changes require manual review of migrations, grants, policies, and client access paths.

## Free Plan Project Pausing

The Supabase Free plan pauses a project after 7 days with no requests, and restoring it is a manual
dashboard action that takes minutes. Entry and event periods generate enough traffic on their own, so
the risk is the off-season: the project pauses unnoticed and is still down on event day. A Cloudflare
Workers cron in `cloudflare/keepalive/` pings a public view twice a day to prevent this. Verify it
returns 200 before an event rather than trusting it silently.

## Home Screen App (standalone) — not offered

A web app manifest and `apple-mobile-web-app-capable` were tried (PR #140) and removed again: signing in with
Google from a standalone iPhone app was expected to fail (the OAuth redirect leaves the app scope and the
standalone app keeps its own storage). Pages keep only `theme-color` and an `apple-touch-icon`, so a saved
bookmark gets the logo and the browser bar matches the page. Adding to the home screen opens the page in the
normal browser. Revisit only with a real-device check of the Google login.
