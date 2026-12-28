import { handleOptions, jsonResponse, serverErrorResponse, withCors } from '../_shared/http.ts';
import { createServiceClient } from '../_shared/supabase.ts';
import { emailProviderName, sendProviderEmail } from '../_shared/email_provider.ts';
import { hmacHex, safeEqual, signingSecret, SigningConfigError } from '../_shared/signing.ts';
import { logServiceEvent } from '../_shared/audit.ts';
import { getBearerToken, requireAdminMember } from '../_shared/project_key.ts';
import { processPromotionNotices } from '../_shared/promotion_notice.ts';
import { formatReentryDeadline, NAME_REENTRY_TEMPLATE, NameReentryKeyError, processNameReentryRequests } from '../_shared/name_reentry_mail.ts';
import { DISCLOSURE_NOTICE_TEMPLATE, DisclosureNoticeKeyError, DisclosureNoticeNotReadyError, processDisclosureNotices } from '../_shared/disclosure_notice_mail.ts';
import { clientIp, clientIpHash, enforceIpRateLimit, enforceProjectDailyEmailCap, RateLimitError } from '../_shared/rate_limit.ts';
import { emailHashFromNormalized, issueEmailVerifiedToken, verifyEmailVerifiedToken } from '../_shared/email_verify.ts';
import { ParticipantHashConfigError, pepperHash } from '../_shared/participant_hash.ts';
import { TurnstileConfigError, TurnstileError, verifyTurnstile } from '../_shared/turnstile.ts';
import { isValidEmailAddress } from '../_shared/email_address.ts';

type EmailTemplate = {
  subject: string;
  html: string;
  text: string;
};

const encoder = new TextEncoder();

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function sha256Hex(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function projectName(data: Record<string, unknown>) {
  return String(data.projectName || 'CIQ');
}

async function signedQrUrl(value: string) {
  if (!value) return '';
  const signature = await hmacHex(signingSecret(), value);
  const baseUrl = Deno.env.get('SUPABASE_URL') || '';
  if (!baseUrl) return '';
  const url = new URL('/functions/v1/checkin-qr', baseUrl);
  url.searchParams.set('d', value);
  url.searchParams.set('s', signature);
  return url.href;
}

/* ------------------------------------------------------------
 * HTMLメール — 飾らない文章を主役にする。
 * 大会名、白いカード（短い文、受付番号などの行、必要なら二次元コード・ボタン）、フッターだけで構成する。
 * 見出しや「確認／注意」のラベル付きの囲みは使わない。枠で囲うのは認証コードだけ。
 * メールクライアント互換のため table + inline CSS のみを使用する。
 * ------------------------------------------------------------ */
const MAIL_FONT = "-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,'Hiragino Kaku Gothic ProN','Hiragino Sans',Meiryo,sans-serif";
const MAIL_MONO = "'SF Mono','SFMono-Regular',Menlo,Consolas,'Courier New',monospace";
const MAIL = {
  canvas: '#f2f2f7',
  surface: '#ffffff',
  surface2: '#f8f8fb',
  text: '#111113',
  sub: '#5f6067',
  muted: '#8a8b93',
  border: '#d9d9df',
  borderStrong: '#c7c7cf',
  line: '#e3e3e8',
  accent: '#111113',
  accentInk: '#ffffff',
};

const MAIL_CSS = `
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    html, body { margin: 0 !important; padding: 0 !important; background: ${MAIL.canvas} !important; }
    @media screen and (max-width: 560px) {
      .ciq-mail-canvas { padding: 24px 12px !important; }
      .ciq-mail-card { padding: 24px 20px !important; }
    }
    @media (prefers-color-scheme: dark) {
      html, body, .ciq-mail-canvas { background: #1c1c1e !important; }
      .ciq-mail-card { background: #2c2c2e !important; border-color: #48484a !important; }
      .ciq-mail-text, .ciq-mail-title, .ciq-mail-value {
        color: #f5f5f7 !important;
        -webkit-text-fill-color: #f5f5f7 !important;
      }
      .ciq-mail-sub, .ciq-mail-note, .ciq-mail-footer {
        color: #aeaeb2 !important;
        -webkit-text-fill-color: #aeaeb2 !important;
      }
      .ciq-mail-line { border-color: #48484a !important; }
      .ciq-mail-code-box { background: #242426 !important; border-color: #5a5a5f !important; }
      .ciq-mail-button-primary { background: #f5f5f7 !important; }
      .ciq-mail-button-primary a {
        color: #111113 !important;
        -webkit-text-fill-color: #111113 !important;
      }
      .ciq-mail-button-secondary { border-color: #5a5a5f !important; }
      .ciq-mail-button-secondary a {
        color: #f5f5f7 !important;
        -webkit-text-fill-color: #f5f5f7 !important;
      }
    }
  </style>`;

function mailShell(name: string, body: string) {
  return `
  ${MAIL_CSS}
  <table class="ciq-mail-canvas" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:${MAIL.canvas};padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:520px;margin:0 auto;">
          <tr>
            <td class="ciq-mail-title" align="center" style="font-family:${MAIL_FONT};color:${MAIL.text};font-size:32px;line-height:1.15;font-weight:800;letter-spacing:-0.035em;padding:4px 0 22px;">${escapeHtml(name)}</td>
          </tr>
          <tr>
            <td class="ciq-mail-card ciq-mail-text" align="left" style="background:${MAIL.surface};border:1px solid ${MAIL.border};border-radius:26px;padding:28px 22px;font-family:${MAIL_FONT};color:${MAIL.text};font-size:15px;line-height:1.8;text-align:left;">${body}</td>
          </tr>
          <tr>
            <td class="ciq-mail-footer" align="center" style="font-family:${MAIL_FONT};color:${MAIL.muted};font-size:12px;line-height:1.7;padding:22px 8px 0;">このメールは自動送信されています。<br>Powered by CIQ</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
  `;
}

function mailText(text: string, extraStyle = '') {
  return `<p class="ciq-mail-text" style="margin:0 0 12px;font-family:${MAIL_FONT};color:${MAIL.text};text-align:left;${extraStyle}">${escapeHtml(text)}</p>`;
}

function mailNote(text: string) {
  return `<p class="ciq-mail-note" style="margin:0 0 20px;font-family:${MAIL_FONT};color:${MAIL.sub};font-size:13px;line-height:1.8;text-align:left;">${escapeHtml(text)}</p>`;
}

// 受付番号・パスワードなど。ラベル左・値右の行。値は等幅。
function mailRows(rows: Array<[string, string]>) {
  const tableRows = rows.map(([label, value]) => `
    <tr>
      <td class="ciq-mail-sub ciq-mail-line" style="padding:13px 0;font-family:${MAIL_FONT};font-size:13px;color:${MAIL.sub};border-bottom:1px solid ${MAIL.line};">${escapeHtml(label)}</td>
      <td class="ciq-mail-value ciq-mail-line" align="right" style="padding:13px 0;font-family:${MAIL_MONO};font-size:16px;font-weight:500;letter-spacing:.03em;color:${MAIL.text};border-bottom:1px solid ${MAIL.line};">${escapeHtml(value)}</td>
    </tr>
  `).join('');
  return `
  <table class="ciq-mail-line" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:2px 0 20px;border-top:1px solid ${MAIL.line};">
    ${tableRows}
  </table>
  `;
}

// 認証コードだけは、ひと目で読み取り・入力できるよう、枠で大きく見せる。
function mailCode(code: string) {
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px;">
    <tr>
      <td class="ciq-mail-code-box ciq-mail-line" align="center" style="border:1px solid ${MAIL.border};border-radius:14px;padding:20px;background:${MAIL.surface2};">
        <div class="ciq-mail-value" style="font-family:${MAIL_MONO};color:${MAIL.text};font-size:34px;font-weight:600;letter-spacing:.12em;line-height:1.2;">${escapeHtml(code)}</div>
      </td>
    </tr>
  </table>
  `;
}

// 二次元コードは枠で囲まず、カードの上にそのまま置く。
function mailQr(qrImageUrl: string) {
  if (!qrImageUrl) return '';
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;">
    <tr>
      <td align="center">
        <img src="${escapeHtml(qrImageUrl)}" alt="受付用二次元コード" width="176" height="176" style="display:block;margin:0 auto;border:0;">
        <div class="ciq-mail-text" style="font-family:${MAIL_FONT};color:${MAIL.text};font-size:13px;font-weight:700;margin-top:10px;">受付用二次元コード</div>
      </td>
    </tr>
  </table>
  `;
}

// 同じ幅のボタンを横に並べる。片方しかないときは、その1つだけを幅いっぱいに出す。
function mailButtons(primaryLabel: string, primaryHref: string, secondaryLabel = '', secondaryHref = '') {
  if (!primaryHref && !secondaryHref) return '';
  const cellWidth = primaryHref && secondaryHref ? '50%' : '100%';
  const primary = primaryHref ? `
    <td class="ciq-mail-button-primary" width="${cellWidth}" align="center" style="background:${MAIL.accent};border-radius:999px;">
      <a href="${escapeHtml(primaryHref)}" style="display:block;color:${MAIL.accentInk};text-decoration:none;font-family:${MAIL_FONT};font-size:14px;font-weight:700;padding:13px 8px;border-radius:999px;">${escapeHtml(primaryLabel)}</a>
    </td>` : '';
  const secondary = secondaryHref ? `
    <td class="ciq-mail-button-secondary" width="${cellWidth}" align="center" style="border:1px solid ${MAIL.borderStrong};border-radius:999px;">
      <a href="${escapeHtml(secondaryHref)}" style="display:block;color:${MAIL.text};text-decoration:none;font-family:${MAIL_FONT};font-size:14px;font-weight:700;padding:12px 8px;border-radius:999px;">${escapeHtml(secondaryLabel)}</a>
    </td>` : '';
  const gap = primaryHref && secondaryHref ? '<td width="12" style="width:12px;font-size:0;line-height:0;">&nbsp;</td>' : '';
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;margin:0 0 16px;">
    <tr>${primary}${gap}${secondary}</tr>
  </table>
  `;
}

function entryConfirmation(data: Record<string, unknown>): EmailTemplate {
  const name = projectName(data);
  const entryNumber = String(data.entryNumber || '');
  const waitlist = data.status === 'waitlist';
  const password = String(data.password || '');
  const myUrl = String(data.myUrl || '');
  const entryListUrl = String(data.entryListUrl || '');
  const qrImageUrl = String(data.qrImageUrl || '');
  const person = `${data.familyName || ''} ${data.firstName || ''}`.trim();
  const lead = waitlist ? 'キャンセル待ちとして受け付けました。' : 'エントリーを受け付けました。';
  const body = `
    ${person ? mailText(`${person} 様`, 'margin-bottom:4px;') : ''}
    ${mailText(lead, 'margin-bottom:16px;')}
    ${mailRows([['受付番号', entryNumber], ['パスワード', password]]).replace('margin:2px 0 20px', 'margin:2px 0 6px')}
    ${mailNote('パスワードは、マイエントリーでの確認・変更やキャンセルに使います。')}
    ${mailQr(qrImageUrl)}
    ${mailButtons('マイエントリー', myUrl, 'エントリーリスト', entryListUrl)}
    ${mailNote('マイエントリーでは、エントリー内容の確認・変更、遅刻の連絡、二次元コードの再表示ができます。')}
  `;
  return {
    subject: `【${name}】エントリー完了（No.${entryNumber}）`,
    html: mailShell(name, body),
    text: [
      person ? `${person} 様` : '',
      `${name} のエントリーを${waitlist ? 'キャンセル待ちとして' : ''}受け付けました。`,
      `受付番号：${entryNumber}`,
      `パスワード：${password}`,
      'パスワードは、マイエントリーでの確認・変更やキャンセルに使います。',
      'マイエントリーでは、エントリー内容の確認・変更、遅刻の連絡、二次元コードの再表示ができます。',
      // テキスト版には画像がないため、二次元コードの在りかを書く
      '二次元コードはマイエントリーからも再表示できます。',
      myUrl ? `マイエントリー：${myUrl}` : '',
      entryListUrl ? `エントリーリスト：${entryListUrl}` : '',
    ].filter(Boolean).join('\n'),
  };
}

// 編集・キャンセル・遅刻・繰り上げの通知。宛名は置かず、一文と受付番号だけにする。
function simpleNotice(args: {
  data: Record<string, unknown>;
  subjectLabel: string;
  message: string;
  withMyCta: boolean;
}): EmailTemplate {
  const name = projectName(args.data);
  const entryNumber = String(args.data.entryNumber || '');
  const myUrl = args.withMyCta ? String(args.data.myUrl || '') : '';
  return {
    subject: `【${name}】${args.subjectLabel}（No.${entryNumber}）`,
    html: mailShell(name, `
      ${mailText(args.message, 'margin-bottom:16px;')}
      ${mailRows([['受付番号', entryNumber]]).replace('margin:2px 0 20px', `margin:2px 0 ${myUrl ? '20px' : '0'}`)}
      ${mailButtons('マイエントリー', myUrl)}
    `),
    text: [
      `${name} — ${args.message}`,
      `受付番号：${entryNumber}`,
      myUrl ? `マイエントリー：${myUrl}` : '',
    ].filter(Boolean).join('\n'),
  };
}

function cancellation(data: Record<string, unknown>): EmailTemplate {
  // キャンセル後に呼び戻す行動はないため、ボタンは置かない
  return simpleNotice({
    data,
    subjectLabel: 'エントリーキャンセル完了',
    message: 'エントリーをキャンセルしました。',
    withMyCta: false,
  });
}

function entryEdited(data: Record<string, unknown>): EmailTemplate {
  return simpleNotice({
    data,
    subjectLabel: 'エントリー編集完了',
    message: 'エントリー内容の変更を受け付けました。',
    withMyCta: true,
  });
}

function lateNotice(data: Record<string, unknown>): EmailTemplate {
  return simpleNotice({
    data,
    subjectLabel: '遅刻連絡完了',
    message: '遅刻の連絡を受け付けました。',
    withMyCta: true,
  });
}

function waitlistPromoted(data: Record<string, unknown>): EmailTemplate {
  return simpleNotice({
    data,
    subjectLabel: 'キャンセル待ち繰り上げのお知らせ',
    message: 'キャンセル待ちから繰り上がりました。',
    withMyCta: true,
  });
}

// 氏名・フリガナの入れ直しのお願い(大会の鍵を作り直した大会)。氏名が読めないので、宛名は置かない。
// 受付番号は件名だけに入れる(本文は、お詫びとお願いと期限に絞る)。
function nameReentryRequest(data: Record<string, unknown>): EmailTemplate {
  const name = projectName(data);
  const entryNumber = String(data.entryNumber || '');
  const deadline = String(data.deadline || '');
  const myUrl = String(data.myUrl || '');
  const apology = 'システムの不具合により、エントリーの際にご入力いただいた氏名とフリガナのデータが失われました。ご迷惑をおかけし、誠に申し訳ありません。';
  const request = `お手数ですが、${deadline ? `${deadline}までに、` : ''}マイエントリーから氏名とフリガナを改めてご入力ください。ログインすると入力欄が表示されます。`;
  const notes = [
    '・エントリーは引き続き有効です。受付番号、受付用二次元コード、エントリーネーム、所属、学年は変わりません。',
    '・氏名とフリガナは公開されません。',
    '・個人情報が外部に漏れたものではありません。',
  ];
  return {
    subject: `【${name}】氏名とフリガナの再入力のお願い（No.${entryNumber}）`,
    html: mailShell(name, `
      ${mailText(apology)}
      ${mailText(request, myUrl ? 'margin-bottom:20px;' : '')}
      ${mailButtons('マイエントリー', myUrl)}
      ${notes.map((text) => mailNote(text).replace('margin:0 0 20px', 'margin:0 0 6px')).join('')}
      ${mailText(`${name} 実行委員会`, 'margin:18px 0 0;')}
    `),
    text: [
      apology,
      request,
      myUrl ? `マイエントリー：${myUrl}` : '',
      notes.join('\n'),
      `${name} 実行委員会`,
    ].filter(Boolean).join('\n\n'),
  };
}

// 成績照会のお知らせ。見るかどうかは本人の自由なので、お願いや期限の注意の形にしない。
// 点数と順位は載せない(マイエントリーにログインして見る)。期間の終了が未設定なら、照会期間の行は出さない。
function disclosureNotice(data: Record<string, unknown>): EmailTemplate {
  const name = projectName(data);
  const entryNumber = String(data.entryNumber || '');
  const deadline = String(data.deadline || '');
  const myUrl = String(data.myUrl || '');
  const thanks = `${name}にご参加いただき、ありがとうございました。`;
  const message = '成績照会を開始しました。点数と順位を、マイエントリーからご覧いただけます。';
  const rows: Array<[string, string]> = [['受付番号', entryNumber]];
  if (deadline) rows.push(['照会期間', `${deadline}まで`]);
  return {
    subject: `【${name}】成績照会のお知らせ（No.${entryNumber}）`,
    html: mailShell(name, `
      ${mailText(thanks)}
      ${mailText(message, 'margin-bottom:16px;')}
      ${mailRows(rows)}
      ${mailButtons('マイエントリー', myUrl)}
    `),
    text: [
      thanks,
      message,
      ...rows.map(([label, value]) => `${label}：${value}`),
      myUrl ? `マイエントリー：${myUrl}` : '',
    ].filter(Boolean).join('\n'),
  };
}

function verificationEmail(projectNameValue: string, code: string, purpose = 'entry'): EmailTemplate {
  const reset = purpose === 'password_reset';
  const lead = reset ? 'パスワードの再発行のため、以下のコードを入力してください。' : 'エントリーフォームに以下のコードを入力してください。';
  return {
    subject: `【${projectNameValue}】認証コード`,
    html: mailShell(projectNameValue, `
      ${mailText(lead, 'margin-bottom:12px;')}
      ${mailCode(code)}
      ${mailNote('このコードは10分間有効です。届かない場合は迷惑メールフォルダも確認してください。心当たりがない場合は、このメールを破棄してください。').replace('margin:0 0 20px', 'margin:0')}
    `),
    text: [
      lead,
      // iPhone のコード候補が読み取る行なので、半角のコロンのままにする(動作確認済み)
      `認証コード: ${code}`,
      'このコードは10分間有効です。心当たりがない場合は、このメールを破棄してください。',
    ].join('\n'),
  };
}

function passwordReissued(data: Record<string, unknown>): EmailTemplate {
  const name = projectName(data);
  const entryNumber = String(data.entryNumber || '');
  const password = String(data.password || '');
  const myUrl = String(data.myUrl || '');
  return {
    subject: `【${name}】パスワードを再発行しました（No.${entryNumber}）`,
    html: mailShell(name, `
      ${mailText('パスワードを再発行しました。以前のパスワードは使えません。', 'margin-bottom:16px;')}
      ${mailRows([['受付番号', entryNumber], ['新しいパスワード', password]]).replace('margin:2px 0 20px', 'margin:2px 0 6px')}
      ${mailNote('心当たりがない場合は、運営へご連絡ください。')}
      ${mailButtons('マイエントリー', myUrl)}
    `),
    text: [
      `${name} のパスワードを再発行しました。以前のパスワードは使えません。`,
      `受付番号：${entryNumber}`,
      `新しいパスワード：${password}`,
      '心当たりがない場合は、運営へご連絡ください。',
      myUrl ? `マイエントリー：${myUrl}` : '',
    ].filter(Boolean).join('\n'),
  };
}

const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
function generatePassword(length = 8) {
  const out: string[] = [];
  const limit = 256 - (256 % PASSWORD_CHARS.length); // 偏りが出ないよう、端の値は捨てる
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < limit && out.length < length) out.push(PASSWORD_CHARS[b % PASSWORD_CHARS.length]);
    }
  }
  return out.join('');
}

const templates: Record<string, (data: Record<string, unknown>) => EmailTemplate> = {
  entry_confirmation: entryConfirmation,
  entry_edited: entryEdited,
  entry_cancelled: cancellation,
  late_notice: lateNotice,
  waitlist_promoted: waitlistPromoted,
};

async function enforceRateLimit(supabase: ReturnType<typeof createServiceClient>, recipientHash: string, template: string) {
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { count, error } = await supabase
    .from('email_events')
    .select('id', { count: 'exact', head: true })
    .eq('recipient_hash', recipientHash)
    .eq('template', template)
    .gte('created_at', since);
  if (error) throw error;
  const limit = template === 'send_verification' ? 5 : 10;
  if ((count || 0) >= limit) throw new Error('Too many email requests. Please wait.');
}

async function getProjectForMail(supabase: ReturnType<typeof createServiceClient>, projectId: string) {
  const { data, error } = await supabase
    .from('projects')
    .select('id, name, entry_open, period_start, period_end, notify_entry_edit, notify_entry_cancel, notify_late_notice')
    .eq('id', projectId)
    .single();
  if (error || !data) throw new Error('Project not found');
  return data;
}

function isNotificationEnabled(project: Record<string, unknown>, template: string) {
  if (template === 'entry_edited') return project.notify_entry_edit !== false;
  if (template === 'entry_cancelled') return project.notify_entry_cancel !== false;
  if (template === 'late_notice') return project.notify_late_notice !== false;
  return true;
}

function assertEntryOpen(project: { entry_open: boolean; period_start: string | null; period_end: string | null }) {
  const now = Date.now();
  if (!project.entry_open) throw new Error('Entry is closed');
  if (project.period_start && new Date(project.period_start).getTime() > now) throw new Error('Entry period has not started');
  if (project.period_end && new Date(project.period_end).getTime() < now) throw new Error('Entry period has ended');
}

async function assertEntryRecipient(
  supabase: ReturnType<typeof createServiceClient>,
  projectId: string,
  entryId: string,
  recipientHash: string,
) {
  if (!entryId) throw new Error('Missing entry verification fields');
  // 宛先所有確認(P2-e5 案B): クライアント供給の hash には依存しない。
  // 送信先メールの sha256(recipientHash) を Edge 内で pepper 化し、DB の email_hash_v2 と直接照合する。
  const recipientHashV2 = await pepperHash(recipientHash);
  const { data, error } = await supabase
    .from('entries')
    .select('id, email_hash_v2, project_id')
    .eq('id', entryId)
    .eq('project_id', projectId)
    .single();
  if (error || !data) throw new Error('Entry not found');
  if (!safeEqual(String(data.email_hash_v2 ?? ''), recipientHashV2)) throw new Error('Recipient mismatch');
}

async function recordAndSend(args: {
  projectId: string | null;
  entryId?: string | null;
  recipientHash: string;
  template: string;
  to: string;
  message: EmailTemplate;
}) {
  const supabase = createServiceClient();
  if (!args.projectId) throw new Error('Project is required');
  await enforceRateLimit(supabase, args.recipientHash, args.template);

  const { data: queued, error: queueError } = await supabase
    .from('email_events')
    .insert({
      project_id: args.projectId,
      entry_id: args.entryId || null,
      recipient_hash: args.recipientHash,
      template: args.template,
      provider: emailProviderName(),
      status: 'queued',
    })
    .select('id')
    .single();

  if (queueError) throw queueError;

  try {
    const providerResult = await sendProviderEmail({
      to: args.to,
      subject: args.message.subject,
      html: args.message.html,
      text: args.message.text,
    });
    await supabase
      .from('email_events')
      .update({
        status: 'sent',
        provider: providerResult.provider,
        provider_message_id: providerResult.providerMessageId,
        sent_at: new Date().toISOString(),
      })
      .eq('id', queued.id);
    return { ok: true, id: queued.id, provider: providerResult.provider, providerMessageId: providerResult.providerMessageId };
  } catch (error) {
    await supabase
      .from('email_events')
      .update({ status: 'failed', error: error instanceof Error ? error.message : String(error) })
      .eq('id', queued.id);
    throw error;
  }
}

// 氏名の入れ直しのお願いのメールを1通送る(管理画面の操作と、決めた時刻の自動送信で同じものを使う)
function nameReentrySender(supabase: ReturnType<typeof createServiceClient>, myUrl: string) {
  return async (item: { projectId: string; projectName: string; entryId: string; entryNumber: number; email: string; deadline: string | null }) => {
    await enforceProjectDailyEmailCap(supabase, item.projectId);
    await recordAndSend({
      projectId: item.projectId,
      entryId: item.entryId,
      recipientHash: await pepperHash(await sha256Hex(item.email)),
      template: NAME_REENTRY_TEMPLATE,
      to: item.email,
      message: nameReentryRequest({
        projectName: item.projectName,
        entryNumber: String(item.entryNumber).padStart(3, '0'),
        deadline: formatReentryDeadline(item.deadline),
        myUrl,
      }),
    });
  };
}

function myEntryUrl(siteUrl: string, projectId: string) {
  return /^https?:\/\//i.test(siteUrl)
    ? new URL(`my.html?pid=${encodeURIComponent(projectId)}`, siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`).href
    : '';
}

// 送信予定(projects.name_reentry_mail_at)を過ぎた大会に送る。1回で送り切れなければ、次の定期実行が続きを送る。
// 送る人がいなくなったら(送れなかった人がいても)予定を消す。送れなかった人には、管理画面のボタンで送り直す。
const SCHEDULED_ROUNDS = 5;
async function runScheduledNameReentryMails(supabase: ReturnType<typeof createServiceClient>, siteUrl: string) {
  const { data: projects, error } = await supabase
    .from('projects')
    .select('id')
    .not('name_reentry_mail_at', 'is', null)
    .lte('name_reentry_mail_at', new Date().toISOString());
  if (error) throw error;
  const summary: Record<string, { sent: number; failed: number; done: boolean }> = {};
  for (const project of projects || []) {
    const projectId = String(project.id);
    const send = nameReentrySender(supabase, myEntryUrl(siteUrl, projectId));
    let sent = 0;
    let failed = 0;
    let after: number | undefined;
    let done = false;
    try {
      for (let round = 0; round < SCHEDULED_ROUNDS; round += 1) {
        const result = await processNameReentryRequests(supabase, { projectId, afterEntryNumber: after, send });
        sent += result.sent;
        failed += result.failed;
        if (result.lastEntryNumber === null || !result.remaining) { done = true; break; }
        after = result.lastEntryNumber;
      }
    } catch (error) {
      console.error(`[name-reentry-mail] scheduled run failed for ${projectId}: ${error instanceof Error ? error.name : 'error'}`);
    }
    // 最後まで送れたときだけ予定を消す。途中で止まったときは、次の定期実行が続きから送る(送った人には二度送らない)
    if (done) await supabase.from('projects').update({ name_reentry_mail_at: null }).eq('id', projectId);
    if (sent || failed) {
      await logServiceEvent(supabase, {
        projectId,
        action: 'name_reentry_requests_sent',
        actorKind: 'system',
        afterData: { sent, failed, scheduled: true },
      });
    }
    summary[projectId] = { sent, failed, done };
  }
  return summary;
}

Deno.serve(withCors(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== 'POST') return jsonResponse({ error: 'この方法ではアクセスできません。' }, 405);

  try {
    const { type, to, data = {}, projectId, entryId } = await req.json();

    if (type === 'process_promotions') {
      // 繰り上げ通知の自動送信。呼べるのは、定期実行・サーバー内の処理（共有の合言葉つき）か、その大会の管理者だけ。
      const supabase = createServiceClient();
      const cronSecret = Deno.env.get('CIQ_CRON_SECRET') || '';
      const given = req.headers.get('x-ciq-cron-secret') || '';
      const isInternal = Boolean(cronSecret) && Boolean(given) && given.length === cronSecret.length && safeEqual(given, cronSecret);
      const scopeProjectId = String(projectId ?? '').trim();
      if (!isInternal) {
        if (!scopeProjectId) return jsonResponse({ error: '大会情報を取得できませんでした。ページを再読み込みして、もう一度お試しください。' }, 400);
        try {
          await requireAdminMember(supabase, scopeProjectId, getBearerToken(req));
        } catch {
          return jsonResponse({ error: 'この操作の権限がありません。' }, 403);
        }
      }
      const siteUrl = (Deno.env.get('CIQ_SITE_URL') || '').trim();
      const projectNames = new Map<string, string>();
      const result = await processPromotionNotices(supabase, {
        projectId: scopeProjectId || undefined,
        send: async (item) => {
          if (!projectNames.has(item.projectId)) {
            const project = await getProjectForMail(supabase, item.projectId);
            projectNames.set(item.projectId, String(project.name || item.projectId));
          }
          const name = projectNames.get(item.projectId) as string;
          const myUrl = /^https?:\/\//i.test(siteUrl)
            ? new URL(`my.html?pid=${encodeURIComponent(item.projectId)}`, siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`).href
            : '';
          await recordAndSend({
            projectId: item.projectId,
            entryId: item.entryId,
            recipientHash: await pepperHash(await sha256Hex(item.email.normalize('NFKC').trim().toLowerCase())),
            template: 'waitlist_promoted',
            to: item.email.normalize('NFKC').trim().toLowerCase(),
            message: waitlistPromoted({
              projectName: name,
              entryNumber: String(item.entryNumber).padStart(3, '0'),
              familyName: item.familyName,
              firstName: item.firstName,
              myUrl,
            }),
          });
        },
      });
      // 定期実行のときだけ: 送信予定の時刻を過ぎた大会に、氏名の入れ直しのお願いのメールを送る
      let scheduled = null;
      if (isInternal) {
        await supabase.from('cron_heartbeats').upsert({ name: 'send-email', last_run_at: new Date().toISOString() });
        scheduled = await runScheduledNameReentryMails(supabase, siteUrl);
      }
      return jsonResponse({ ok: true, ...result, ...(scheduled ? { nameReentry: scheduled } : {}) });
    }

    if (type === 'name_reentry_requests') {
      // 氏名の入れ直しのお願い。呼べるのは、その大会の所有者・管理者だけ。dryRun なら、送る人数だけを返す。
      const supabase = createServiceClient();
      const scopeProjectId = String(projectId ?? '').trim();
      if (!scopeProjectId) return jsonResponse({ error: '大会情報を取得できませんでした。ページを再読み込みして、もう一度お試しください。' }, 400);
      let member;
      try {
        member = await requireAdminMember(supabase, scopeProjectId, getBearerToken(req));
      } catch {
        return jsonResponse({ error: 'この操作の権限がありません。' }, 403);
      }
      const dryRun = data?.dryRun === true;
      const afterRaw = Number(data?.afterEntryNumber);
      const siteUrl = (Deno.env.get('CIQ_SITE_URL') || '').trim();
      const myUrl = myEntryUrl(siteUrl, scopeProjectId);
      try {
        const result = await processNameReentryRequests(supabase, {
          projectId: scopeProjectId,
          dryRun,
          afterEntryNumber: Number.isFinite(afterRaw) ? afterRaw : undefined,
          send: nameReentrySender(supabase, myUrl),
        });
        if (!dryRun && (result.sent || result.failed)) {
          await logServiceEvent(supabase, {
            projectId: scopeProjectId,
            action: 'name_reentry_requests_sent',
            actorKind: 'staff',
            actorUserId: member.user_id,
            actorMemberId: member.id,
            afterData: { sent: result.sent, failed: result.failed },
          });
        }
        return jsonResponse({ ok: true, ...result });
      } catch (error) {
        if (error instanceof NameReentryKeyError) {
          return jsonResponse({ error: '大会の鍵を読めないため、宛先を確かめられません。管理画面を開き直してから、もう一度お試しください。' }, 409);
        }
        throw error;
      }
    }

    if (type === 'disclosure_notices') {
      // 成績照会のお知らせ。呼べるのは、その大会の所有者・管理者だけ。dryRun なら、送れるかどうかと人数だけを返す。
      const supabase = createServiceClient();
      const scopeProjectId = String(projectId ?? '').trim();
      if (!scopeProjectId) return jsonResponse({ error: '大会情報を取得できませんでした。ページを再読み込みして、もう一度お試しください。' }, 400);
      let member;
      try {
        member = await requireAdminMember(supabase, scopeProjectId, getBearerToken(req));
      } catch {
        return jsonResponse({ error: 'この操作の権限がありません。' }, 403);
      }
      const dryRun = data?.dryRun === true;
      const afterRaw = Number(data?.afterEntryNumber);
      const myUrl = myEntryUrl((Deno.env.get('CIQ_SITE_URL') || '').trim(), scopeProjectId);
      try {
        const result = await processDisclosureNotices(supabase, {
          projectId: scopeProjectId,
          dryRun,
          afterEntryNumber: Number.isFinite(afterRaw) ? afterRaw : undefined,
          send: async (item) => {
            await recordAndSend({
              projectId: item.projectId,
              entryId: item.entryId,
              recipientHash: await pepperHash(await sha256Hex(item.email)),
              template: DISCLOSURE_NOTICE_TEMPLATE,
              to: item.email,
              message: disclosureNotice({
                projectName: item.projectName,
                entryNumber: String(item.entryNumber).padStart(3, '0'),
                deadline: formatReentryDeadline(item.deadline),
                myUrl,
              }),
            });
          },
        });
        if (!dryRun && (result.sent || result.failed)) {
          await logServiceEvent(supabase, {
            projectId: scopeProjectId,
            action: 'disclosure_notices_sent',
            actorKind: 'staff',
            actorUserId: member.user_id,
            actorMemberId: member.id,
            afterData: { sent: result.sent, failed: result.failed },
          });
        }
        return jsonResponse({ ok: true, ...result });
      } catch (error) {
        if (error instanceof DisclosureNoticeNotReadyError) {
          return jsonResponse({ error: '全問の採点が完了し、成績照会が「照会中」になると送れます。' }, 409);
        }
        if (error instanceof DisclosureNoticeKeyError) {
          return jsonResponse({ error: '大会の鍵を読めないため、宛先を確かめられません。管理画面を開き直してから、もう一度お試しください。' }, 409);
        }
        throw error;
      }
    }

    if (!type || !to) return jsonResponse({ error: 'メール送信に必要な宛先または種別が不足しています。' }, 400);

    // 画面側(normalizeEmailInput)と同じく NFKC で全角を半角に直してから検証・ハッシュする
    const normalizedEmail = String(to).normalize('NFKC').trim().toLowerCase();
    if (!isValidEmailAddress(normalizedEmail)) {
      return jsonResponse({ error: 'メールアドレスの形式が正しくありません。全角の文字や空白が入っていないか確認してください。' }, 400);
    }
    // 宛先所有確認(assertEntryRecipient)は生の sha256 を入力にする(内部で pepper 化して v2 と照合)。
    const recipientHash = await sha256Hex(normalizedEmail);
    // ログ・レート制限に保存/照合する値は pepper 化する(V3: DB 流出時のメール列挙を防ぐ)。
    // email_events.recipient_hash は既存列のまま HMAC 値を保持する(v2 列は作らない)。
    const recipientLogHash = await pepperHash(recipientHash);

    if (type === 'verify_code') {
      const effectiveProjectId = String(projectId ?? data.projectId ?? '').trim();
      if (!effectiveProjectId) return jsonResponse({ error: '大会情報を取得できませんでした。ページを再読み込みして、もう一度お試しください。' }, 400);
      const code = String(data.code || '').trim();
      const signature = String(data.signature || '');
      const expiresAt = Number(data.expiresAt || 0);
      if (!code || !signature || !expiresAt) return jsonResponse({ error: '認証コードの確認に必要な情報が不足しています。認証コードをもう一度送信してください。' }, 400);
      if (Date.now() > expiresAt) return jsonResponse({ verified: false, error: '認証コードの有効期限が切れました。認証コードをもう一度送信してください。' }, 400);
      const expected = await hmacHex(signingSecret(), `${code}:${normalizedEmail}:${expiresAt}`);
      if (!safeEqual(expected, signature)) return jsonResponse({ verified: false });
      // コード検証成功時のみ、メール認証済みトークンを発行(eh はサーバ側で正規化メールから生成)。
      const { token, expiresAt: tokenExpiresAt } = await issueEmailVerifiedToken(effectiveProjectId, normalizedEmail);
      return jsonResponse({ verified: true, emailVerifiedToken: token, emailVerifiedExpiresAt: tokenExpiresAt });
    }

    if (type === 'send_verification') {
      const effectiveProjectId = projectId || String(data.projectId || '');
      if (!effectiveProjectId) return jsonResponse({ error: '大会情報を取得できませんでした。ページを再読み込みして、もう一度お試しください。' }, 400);
      // CAPTCHA(Turnstile)をコード発行の前提にする。クライアントの成功状態は信用せずサーバ検証する。
      // 検証失敗=403 / secret未設定・CF障害=fail-closed。レート制限より前に実行し、無認証の乱用を入口で止める。
      await verifyTurnstile({
        token: data.turnstileToken,
        action: 'send_verification',
        remoteip: clientIp(req),
      });
      const supabase = createServiceClient();
      await enforceIpRateLimit(supabase, { bucket: 'send_verification', ip: clientIp(req), projectId: effectiveProjectId, message: '認証コードの送信回数が上限に達しました。10分ほど待ってから、もう一度お試しください。' });
      // 日次上限(V2 backstop)は無認証の send_verification のみに適用する。
      // 通知系(確認/キャンセル/管理者トリガ)は宛先所有確認・管理者認証で保護済のため cap を共有させず、
      // send_verification 撃ちで正規メールが枯渇(DoS-starvation)しないようにする。
      await enforceProjectDailyEmailCap(supabase, effectiveProjectId);
      const project = await getProjectForMail(supabase, effectiveProjectId);
      // パスワードの再発行は、エントリー期間が終わっていても使えるようにする。
      const purpose = data.purpose === 'password_reset' ? 'password_reset' : 'entry';
      if (purpose === 'entry') assertEntryOpen(project);

      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
      const expiresAt = Date.now() + 10 * 60 * 1000;
      const signature = await hmacHex(signingSecret(), `${code}:${normalizedEmail}:${expiresAt}`);
      const name = projectName({ ...data, projectName: data.projectName || project.name });
      if (purpose === 'password_reset') {
        // 登録のないアドレスには送らない。ただし応答は同じ形にして、登録の有無を外から調べられないようにする。
        const emailHashV2 = await pepperHash(await emailHashFromNormalized(normalizedEmail));
        const { data: found, error: foundError } = await supabase
          .from('entries')
          .select('id')
          .eq('project_id', effectiveProjectId)
          .eq('email_hash_v2', emailHashV2)
          .limit(1);
        if (foundError) throw foundError;
        if (!found || found.length === 0) {
          return jsonResponse({ success: true, signature, expiresAt });
        }
      }
      const result = await recordAndSend({
        projectId: effectiveProjectId,
        recipientHash: recipientLogHash,
        template: type,
        to: normalizedEmail,
        message: verificationEmail(name, code, purpose),
      });
      return jsonResponse({ success: true, signature, expiresAt, emailEventId: result.id });
    }

    if (type === 'reset_password') {
      // メール認証を済ませた本人にだけ、新しいパスワードを作ってメールで届ける。画面には出さない。
      const effectiveProjectId = String(projectId ?? data.projectId ?? '').trim();
      if (!effectiveProjectId) return jsonResponse({ error: '大会情報を取得できませんでした。ページを再読み込みして、もう一度お試しください。' }, 400);
      const token = String(data.emailVerifiedToken || '');
      const tokenError = 'メール認証を確認できませんでした。もう一度メール認証を行ってください。';
      if (!token) return jsonResponse({ error: tokenError }, 400);
      const ev = await verifyEmailVerifiedToken(token, effectiveProjectId, recipientHash);
      if (!ev.ok) {
        console.error(`[send-email] reset_password verification rejected: ${ev.reason}`);
        return jsonResponse({ error: tokenError }, 401);
      }
      const supabase = createServiceClient();
      await enforceIpRateLimit(supabase, { bucket: 'participant_auth', ip: clientIp(req), projectId: effectiveProjectId, message: '操作の回数が上限に達しました。時間をおいてもう一度お試しください。' });
      const project = await getProjectForMail(supabase, effectiveProjectId);

      const password = generatePassword();
      const passwordHashV2 = await pepperHash(await sha256Hex(password));
      const { data: updated, error: updateError } = await supabase
        .from('entries')
        .update({ disclosure_password_hash_v2: passwordHashV2 })
        .eq('project_id', effectiveProjectId)
        .eq('email_hash_v2', recipientLogHash)
        .select('id, entry_number');
      if (updateError) throw updateError;
      if (!updated || updated.length === 0) {
        return jsonResponse({ error: 'このメールアドレスのエントリーが見つかりません。' }, 404);
      }
      const ipHash = await clientIpHash(req);
      for (const row of updated) {
        await logServiceEvent(supabase, {
          projectId: effectiveProjectId, action: 'entry.password_reset', targetId: String(row.id),
          actorKind: 'participant', actorIpHash: ipHash,
        });
      }
      const entry = updated[0];
      const myUrl = /^https?:\/\//i.test(String(data.myUrl || '')) ? String(data.myUrl) : '';
      await recordAndSend({
        projectId: effectiveProjectId,
        entryId: String(entry.id),
        recipientHash: recipientLogHash,
        template: type,
        to: normalizedEmail,
        message: passwordReissued({ projectName: data.projectName || project.name, entryNumber: entry.entry_number, password, myUrl }),
      });
      return jsonResponse({ success: true });
    }

    const template = templates[type];
    if (!template) return jsonResponse({ error: 'メールの種類が正しくありません。' }, 400);

    const effectiveProjectId = projectId || String(data.projectId || '');
    if (!effectiveProjectId) return jsonResponse({ error: '大会情報を取得できませんでした。ページを再読み込みして、もう一度お試しください。' }, 400);
    const effectiveEntryId = entryId || String(data.entryId || '');
    // 宛先所有確認は送信先メールと DB の email_hash_v2 のみで行う(クライアント供給 hash は使わない)。
    if (!effectiveEntryId) {
      return jsonResponse({ error: 'メール送信に必要なエントリー確認情報が不足しています。ページを再読み込みしてからもう一度お試しください。' }, 400);
    }
    const supabase = createServiceClient();
    const project = await getProjectForMail(supabase, effectiveProjectId);
    await assertEntryRecipient(supabase, effectiveProjectId, effectiveEntryId, recipientHash);
    if (!isNotificationEnabled(project, type)) {
      return jsonResponse({ success: true, skipped: true, reason: 'notification_disabled' });
    }
    if (type === 'entry_confirmation') {
      const qrData = String(data.qrData || effectiveEntryId);
      data.qrImageUrl = await signedQrUrl(qrData);
      const message = template(data);
      const result = await recordAndSend({
        projectId: effectiveProjectId,
        entryId: effectiveEntryId,
        recipientHash: recipientLogHash,
        template: type,
        to: normalizedEmail,
        message,
      });
      return jsonResponse({ success: true, ...result });
    }

    const message = template(data);
    const result = await recordAndSend({
      projectId: effectiveProjectId,
      entryId: effectiveEntryId,
      recipientHash: recipientLogHash,
      template: type,
      to: normalizedEmail,
      message,
    });
    return jsonResponse({ success: true, ...result });
  } catch (error) {
    if (error instanceof SigningConfigError) {
      console.error('[send-email] signing secret is not configured');
      return jsonResponse({ error: 'メールを送信できませんでした。運営にお問い合わせください。' }, 503);
    }
    if (error instanceof RateLimitError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    if (error instanceof TurnstileError) {
      // 内部理由(code)はサーバログのみ。利用者には再試行可能な汎用文言を返す。
      console.error(`[send-email] turnstile rejected: ${error.code}`);
      return jsonResponse({ error: '認証できませんでした。ページを再読み込みして、もう一度お試しください。' }, error.status);
    }
    if (error instanceof TurnstileConfigError) {
      console.error('[send-email] turnstile secret is not configured');
      return jsonResponse({ error: '現在メールを送信できません。時間をおいてもう一度お試しください。' }, error.status);
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('Too many email requests')) {
      return jsonResponse({ error: 'メールの送信回数が上限に達しました。時間をおいてもう一度お試しください。' }, 429);
    }
    // 受付状態は参加者が取れる行動(待つ・運営に確認する)が違うため、汎用 500 に丸めずに伝える。
    if (message.includes('Entry is closed')) {
      return jsonResponse({ error: '現在エントリーを受け付けていません。' }, 409);
    }
    if (message.includes('Entry period has not started')) {
      return jsonResponse({ error: 'エントリーはまだ始まっていません。' }, 409);
    }
    if (message.includes('Entry period has ended')) {
      return jsonResponse({ error: 'エントリーは終了しました。' }, 409);
    }
    if (message.includes('Project not found')) {
      return jsonResponse({ error: '大会が見つかりません。URLを確認してください。' }, 404);
    }
    if (message.includes('Missing entry verification fields')) {
      return jsonResponse({ error: 'メール送信に必要なエントリー確認情報が不足しています。ページを再読み込みしてからもう一度お試しください。' }, 400);
    }
    if (error instanceof ParticipantHashConfigError) {
      console.error('[send-email] participant hash pepper is not configured');
      return jsonResponse({ error: 'メールを送信できませんでした。運営にお問い合わせください。' }, 503);
    }
    // メール会社(Brevo / SES)の失敗。汎用の 500 に丸めず、利用者が取れる行動が分かる応答にする。
    // 失敗の詳細は email_events.error に記録済み(ここでは本文を出さない)。
    if (message.startsWith('Brevo send failed') || message.startsWith('SES send failed')) {
      console.error(`[send-email] provider rejected the message: ${message.slice(0, 120)}`);
      if (/ 400 /.test(message) && /not valid|invalid/i.test(message)) {
        return jsonResponse({ error: 'このメールアドレスには送信できません。メールアドレスを確認してください。' }, 400);
      }
      return jsonResponse({ error: 'メールを送信できませんでした。時間をおいてもう一度お試しください。解決しない場合は運営にお問い合わせください。' }, 502);
    }
    return serverErrorResponse(error, 'send-email');
  }
}));
