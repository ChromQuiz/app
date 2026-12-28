/**
 * CIQ Supabase API adapter.
 */

// 別解は text[] で保存する。CSV や手入力からは「/」区切りの文字列で来るため、
// 配列・文字列のどちらで渡されても空要素を落とした配列に揃える。
const ALT_ANSWER_SEPARATOR = '/';

function normalizeAltAnswers(value) {
    const list = Array.isArray(value)
        ? value
        : String(value || '').split(ALT_ANSWER_SEPARATOR);
    return list
        .map(item => String(item || '').trim())
        .filter(Boolean);
}

// 1回に最大1000件という、サーバーの上限をこえる表を、全部そろえて取る。
// pageQuery(from, to) は、from〜to 行目(両端を含む)を返す問い合わせ。1000件に満たないページが来たら終わり。
const SELECT_PAGE_SIZE = 1000;
async function selectAllRows(pageQuery) {
    const rows = [];
    for (let from = 0; ; from += SELECT_PAGE_SIZE) {
        const { data, error } = await pageQuery(from, from + SELECT_PAGE_SIZE - 1);
        if (error) throw error;
        const page = data || [];
        rows.push(...page);
        if (page.length < SELECT_PAGE_SIZE) return rows;
    }
}

function mapReviewRow(row) {
    const q = Number(row.question_number);
    const entryNumber = Number(row.entry_number);
    return {
        q,
        entryId: row.entry_id,
        entryNumber,
        displayName: `No.${String(entryNumber).padStart(3, '0')}`,
        affiliation: row.affiliation || '',
        grade: row.grade || '',
        storagePath: row.storage_path || '',
        cellRegion: row.cell_region || null,
        cellRegions: {},
        pageWidth: Number(row.page_width || 0) || null,
        cellStatus: row.cell_status || null,
        cellPath: row.cell_path || null,
        cellGenerationVersion: row.cell_generation_version || null,
        modelAnswer: row.model_answer || '',
        modelAltAnswers: normalizeAltAnswers(row.model_alt_answers),
        votes: Array.isArray(row.votes) ? row.votes : [],
        finalResult: row.final_result || null,
        decidedKind: row.decided_kind || null,
    };
}

const CIQSupabaseAPI = {
    _cache: new Map(),
    _imageCache: new Map(),
    _imageBitmapCache: new Map(),
    _cropUrlCache: new Map(),
    _cropPromiseCache: new Map(),
    _cropWorker: null,
    _cropWorkerAvailable: null,
    _cropWorkerRequests: new Map(),
    _cropWorkerRequestId: 0,
    _imageCacheLimit: 80,
    _imageBitmapCacheLimit: 50,
    _cropUrlCacheLimit: 400,
    _imagePerfStats: {
        cropUrlHits: 0,
        cropPromiseHits: 0,
        cropMisses: 0,
        cropErrors: 0,
        cropWorkerSuccesses: 0,
        cropWorkerFallbacks: 0,
        cropMainThreadCrops: 0,
        workerFetchMs: 0,
        workerDecodeMs: 0,
        workerEncodeMs: 0,
        workerPageCacheHits: 0,
    },
    _answerCellUrlLookupEnabled: true,
    _answerCellVersion: 'answer-cell-v1',
    // 解答欄の画像づくりは、サーバーが進める。この画面は、サーバーに「続きをお願い」と頼むだけ。
    // 管理者でない人の画面では、一度断られたら、それ以降は頼まない。
    _serverCellDenied: false,
    _serverCellRuns: new Map(),
    _answerPagesCacheMs: 15000,
    _signedUrlCacheMs: 5 * 60 * 1000,

    getCachedValue(key) {
        const cached = this._cache.get(key);
        if (!cached) return null;
        if (cached.expiresAt <= Date.now()) {
            this._cache.delete(key);
            return null;
        }
        return cached.value;
    },

    setCachedValue(key, value, ttlMs) {
        this._cache.set(key, {
            value,
            expiresAt: Date.now() + Math.max(0, ttlMs),
        });
        return value;
    },

    invalidateProjectAnswerCache(projectId) {
        const prefix = `${projectId}:`;
        Array.from(this._cache.keys()).forEach(key => {
            if (String(key).startsWith(prefix)) this._cache.delete(key);
        });
    },

    clearCropUrlCache() {
        this._cropUrlCache.forEach((url) => {
            if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url);
        });
        this._cropUrlCache.clear();
        this._cropPromiseCache.clear();
    },

    releaseImageCaches() {
        this.clearCropUrlCache();
        this._imageBitmapCache.forEach((bitmapPromise) => {
            Promise.resolve(bitmapPromise).then(bitmap => bitmap?.close?.()).catch(() => {});
        });
        this._imageBitmapCache.clear();
        this._imageCache.clear();
    },

    getImagePerfStats() {
        return {
            ...this._imagePerfStats,
            cropUrlCacheSize: this._cropUrlCache.size,
            cropPromiseCacheSize: this._cropPromiseCache.size,
            pageImageCacheSize: this._imageCache.size,
            pageBitmapCacheSize: this._imageBitmapCache.size,
        };
    },

    takeImagePerfStats(previous = null) {
        const current = this.getImagePerfStats();
        if (!previous) return current;
        return {
            cropUrlHits: current.cropUrlHits - (previous.cropUrlHits || 0),
            cropPromiseHits: current.cropPromiseHits - (previous.cropPromiseHits || 0),
            cropMisses: current.cropMisses - (previous.cropMisses || 0),
            cropErrors: current.cropErrors - (previous.cropErrors || 0),
            cropWorkerSuccesses: current.cropWorkerSuccesses - (previous.cropWorkerSuccesses || 0),
            cropWorkerFallbacks: current.cropWorkerFallbacks - (previous.cropWorkerFallbacks || 0),
            cropMainThreadCrops: current.cropMainThreadCrops - (previous.cropMainThreadCrops || 0),
            workerFetchMs: current.workerFetchMs - (previous.workerFetchMs || 0),
            workerDecodeMs: current.workerDecodeMs - (previous.workerDecodeMs || 0),
            workerEncodeMs: current.workerEncodeMs - (previous.workerEncodeMs || 0),
            workerPageCacheHits: current.workerPageCacheHits - (previous.workerPageCacheHits || 0),
            cropUrlCacheSize: current.cropUrlCacheSize,
            cropPromiseCacheSize: current.cropPromiseCacheSize,
            pageImageCacheSize: current.pageImageCacheSize,
            pageBitmapCacheSize: current.pageBitmapCacheSize,
        };
    },

    getCropWorker() {
        if (this._cropWorkerAvailable === false) return null;
        if (this._cropWorker) return this._cropWorker;
        if (!window.Worker || !window.OffscreenCanvas || !window.OffscreenCanvas.prototype?.convertToBlob || !window.createImageBitmap) {
            this._cropWorkerAvailable = false;
            return null;
        }
        try {
            const worker = new Worker('js/image_crop_worker.js?v=2');
            worker.addEventListener('message', (event) => {
                const { id, ok, blob, error, timings } = event.data || {};
                const request = this._cropWorkerRequests.get(id);
                if (!request) return;
                if (timings) {
                    // ワーカー側の合計値（累計）。差分は takeImagePerfStats が取る
                    this._imagePerfStats.workerFetchMs = Math.round(timings.fetchMs);
                    this._imagePerfStats.workerDecodeMs = Math.round(timings.decodeMs);
                    this._imagePerfStats.workerEncodeMs = Math.round(timings.encodeMs);
                    this._imagePerfStats.workerPageCacheHits = timings.pageCacheHits;
                }
                this._cropWorkerRequests.delete(id);
                if (ok && blob) {
                    request.resolve(blob);
                } else {
                    request.reject(new Error(error || 'Image crop worker failed'));
                }
            });
            worker.addEventListener('error', () => {
                this._cropWorkerAvailable = false;
                this._cropWorkerRequests.forEach(request => request.reject(new Error('Image crop worker failed')));
                this._cropWorkerRequests.clear();
                this._cropWorker?.terminate?.();
                this._cropWorker = null;
            });
            this._cropWorker = worker;
            this._cropWorkerAvailable = true;
            return worker;
        } catch (_) {
            this._cropWorkerAvailable = false;
            return null;
        }
    },

    cropImageRegionBlobInWorker(imageUrl, region, sourceWidth, quality) {
        const worker = this.getCropWorker();
        if (!worker) return null;
        const id = ++this._cropWorkerRequestId;
        const promise = new Promise((resolve, reject) => {
            this._cropWorkerRequests.set(id, { resolve, reject });
            worker.postMessage({
                id,
                payload: { imageUrl, region, sourceWidth, quality },
            });
        });
        return promise;
    },

    getConfigStatus() {
        const cfg = window.CIQ_SUPABASE_CONFIG;
        if (!cfg) return { ok: false, reason: 'missing-config' };
        if (!cfg.url || String(cfg.url).includes('YOUR_PROJECT_REF')) {
            return { ok: false, reason: 'missing-url' };
        }
        if (!cfg.publishableKey || String(cfg.publishableKey).includes('YOUR_SUPABASE_PUBLISHABLE_KEY')) {
            return { ok: false, reason: 'missing-key' };
        }
        if (!window.supabase?.createClient) {
            return { ok: false, reason: 'missing-sdk' };
        }
        if (!window.CIQSupabase?.getClient) {
            return { ok: false, reason: 'missing-client' };
        }
        return { ok: true, reason: '' };
    },

    getConfigErrorMessage() {
        const status = this.getConfigStatus();
        if (status.ok) return '';
        if (status.reason === 'missing-sdk') {
            return 'Supabase SDKを読み込めませんでした。ネットワーク接続を確認して、https://chromquiz.github.io/app/ から開き直してください。';
        }
        if (status.reason === 'missing-client') {
            return 'Supabaseクライアントを読み込めませんでした。ページを再読み込みしてください。';
        }
        return 'Supabase設定が見つかりません。js/supabase_config.js を確認してください。';
    },

    isEnabled() {
        return this.getConfigStatus().ok;
    },

    client() {
        if (!this.isEnabled()) {
            throw new Error(this.getConfigErrorMessage() || 'サーバーの設定が見つかりません。');
        }
        return window.CIQSupabase.getClient();
    },

    async getSession() {
        const { data, error } = await this.client().auth.getSession();
        if (error) throw error;
        return data.session;
    },

    onAuthStateChange(callback) {
        return this.client().auth.onAuthStateChange((_event, session) => callback(session));
    },

    // returnPage: Google から戻ったあとに開くページ。既定はログイン画面(/app/)。
    // 招待リンク(join.html)のように、戻り先で続きの処理があるページだけを許可する。
    async signInWithGoogle(returnPage = '') {
        const RETURN_PAGES = ['join.html'];
        let redirectTo;
        if (location.protocol !== 'file:') {
            const redirectUrl = new URL('/app/', location.origin);
            redirectTo = RETURN_PAGES.includes(returnPage)
                ? new URL(returnPage, redirectUrl).href
                : redirectUrl.href;
        }
        // ログアウトしても Google 側のログイン状態は残る。毎回アカウントを選ばせないと、
        // 前に使ったアカウントに自動で入ってしまう（複数のアカウントを使い分ける運営・採点者のため）。
        const { error } = await this.client().auth.signInWithOAuth({
            provider: 'google',
            options: {
                ...(redirectTo ? { redirectTo } : {}),
                queryParams: { prompt: 'select_account' },
            },
        });
        if (error) throw error;
    },

    async signOut() {
        const { error } = await this.client().auth.signOut();
        if (error) throw error;
    },

    // 通信そのものに失敗したとき、ブラウザ由来の英語(Failed to fetch 等)を画面に出さない。
    async fetchFunction(url, init) {
        try {
            return await fetch(url, init);
        } catch (cause) {
            console.error(cause);
            const error = new Error('サーバーに接続できませんでした。通信状況を確認して、もう一度お試しください。');
            error.status = 0;
            throw error;
        }
    },

    async invokePublicFunction(name, payload) {
        const cfg = window.CIQ_SUPABASE_CONFIG;
        const res = await this.fetchFunction(`${cfg.url.replace(/\/$/, '')}/functions/v1/${name}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                apikey: cfg.publishableKey,
                authorization: `Bearer ${cfg.publishableKey}`,
            },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const error = new Error(data?.error || '処理できませんでした。時間をおいてもう一度お試しください。');
            error.status = res.status;
            error.functionName = name;
            if (data?.code) error.code = data.code;
            throw error;
        }
        return data;
    },

    async invokeAuthedFunction(name, payload) {
        const cfg = window.CIQ_SUPABASE_CONFIG;
        const session = await this.getSession();
        if (!session?.access_token) throw new Error('Googleログインが必要です。');
        const res = await this.fetchFunction(`${cfg.url.replace(/\/$/, '')}/functions/v1/${name}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                apikey: cfg.publishableKey,
                authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const error = new Error(data?.error || '処理できませんでした。時間をおいてもう一度お試しください。');
            error.status = res.status;
            error.functionName = name;
            if (data?.code) error.code = data.code;
            throw error;
        }
        return data;
    },

    async getPublicSettings(projectId) {
        const { data, error } = await this.client()
            .from('public_project_settings')
            .select('project_id, project_name, rsa_public_key, entry_open, period_start, period_end, max_entries, disclosure_enabled, disclosure_period_start, disclosure_period_end, terms, notify_entry_edit, notify_entry_cancel, notify_late_notice')
            .eq('project_id', projectId)
            .maybeSingle();

        if (error) throw error;
        if (!data) return null;

        return {
            projectName: data.project_name,
            publicKey: data.rsa_public_key,
            entryOpen: data.entry_open,
            periodStart: data.period_start,
            periodEnd: data.period_end,
            maxEntries: data.max_entries || 0,
            disclosureOpen: data.disclosure_enabled,
            disclosurePeriodStart: data.disclosure_period_start,
            disclosurePeriodEnd: data.disclosure_period_end,
            terms: data.terms,
            notifyEntryEdit: data.notify_entry_edit !== false,
            notifyEntryCancel: data.notify_entry_cancel !== false,
            notifyLateNotice: data.notify_late_notice !== false,
        };
    },

    mapPublicEntry(row) {
        return {
            // entry UUID は公開しない(V7: 受付二次元コード偽造の材料になるため列権限で非公開)
            entryNumber: row.entry_number,
            entryName: row.entry_name,
            affiliation: row.affiliation,
            grade: row.grade,
            message: row.message,
            isChubu: row.is_chubu,
            status: row.status,
            checkedIn: row.checked_in,
            // 氏名・フリガナの再入力の状態('waiting' / 'done' / null)。氏名そのものは公開用の一覧にない
            namesReentry: row.names_reentry ?? null,
            timestamp: row.created_at ? new Date(row.created_at).getTime() : 0,
        };
    },

    async getPublicEntries(projectId) {
        const { data, error } = await this.client()
            .from('public_entry_list')
            .select('entry_number, entry_name, affiliation, grade, message, is_chubu, status, checked_in, names_reentry, created_at')
            .eq('project_id', projectId)
            .order('created_at', { ascending: true })
            .order('entry_number', { ascending: true });

        if (error) throw error;

        const entries = {};
        for (const row of data || []) {
            entries[row.entry_number] = this.mapPublicEntry(row);
        }
        return entries;
    },

    subscribePublicEntries(projectId, callback, onError = null) {
        const client = this.client();
        let active = true;

        this.getPublicEntries(projectId).then((entries) => {
            if (active) callback(entries);
        }).catch((error) => {
            console.error('Supabase public entry list load error:', error);
            if (active && onError) onError(error);
        });

        const channel = client
            .channel(`public-entry-list:${projectId}`)
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'public_entry_list',
                    filter: `project_id=eq.${projectId}`,
                },
                async () => {
                    try {
                        const entries = await this.getPublicEntries(projectId);
                        if (active) callback(entries);
                    } catch (error) {
                        console.error('Supabase public entry list refresh error:', error);
                        if (active && onError) onError(error);
                    }
                }
            )
            .subscribe();

        return {
            stop() {
                active = false;
                client.removeChannel(channel);
            },
        };
    },

    async createEntry(payload) {
        const data = await this.invokePublicFunction('create-entry', payload);
        if (!data?.ok) throw new Error(data?.error || 'エントリーできませんでした。時間をおいてもう一度お試しください。');
        return data.entry;
    },

    async adminCreateEntry(payload) {
        let data;
        try {
            data = await this.invokeAuthedFunction('admin-create-entry', payload);
        } catch (error) {
            const message = String(error.message || '');
            if (error.status !== 401 && !message.includes('Googleログイン')) throw error;
            data = await this.invokePublicFunction('create-entry', payload);
        }
        if (!data?.ok) throw new Error(data?.error || 'エントリーできませんでした。時間をおいてもう一度お試しください。');
        return data.entry;
    },

    async getAdminEntryQrSvg(projectId, entryId) {
        const data = await this.invokeAuthedFunction('admin-entry-qr', { projectId, entryId });
        if (!data?.ok || !data.svg) throw new Error(data?.error || '二次元コードを生成できませんでした。');
        return data.svg;
    },

    async cancelEntry(payload) {
        const normalizedPayload = payload?.token
            ? { ...payload, token: String(payload.token) }
            : payload;
        const data = await this.invokePublicFunction('cancel-entry', normalizedPayload);
        if (!data?.ok) throw new Error(data?.error || 'キャンセルできませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    async discloseResult(payload) {
        const normalizedPayload = payload?.token
            ? { ...payload, token: String(payload.token) }
            : payload;
        const data = await this.invokePublicFunction('disclose-result', normalizedPayload);
        if (!data?.ok) throw new Error(data?.error || '成績を取得できませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    async editEntry(payload) {
        const data = await this.invokePublicFunction('edit-entry', payload);
        if (!data?.ok) throw new Error(data?.error || 'エントリー内容を更新できませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    // 参加者: 氏名・カナの入れ直し(大会の鍵を作り直した大会)
    async reenterEntryNames(payload) {
        const data = await this.invokePublicFunction('reenter-entry-names', payload);
        if (!data?.ok) throw new Error(data?.error || '氏名を保存できませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    async markLate(payload) {
        const data = await this.invokePublicFunction('mark-late', payload);
        if (!data?.ok) throw new Error(data?.error || '遅刻の連絡を送信できませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    // マイエントリー(my.html): 認証 + サマリー + 二次元コード + セッショントークン
    async myEntry(payload) {
        const data = await this.invokePublicFunction('my-entry', payload);
        if (!data?.ok) throw new Error(data?.error || 'エントリー情報を取得できませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    async getCheckInStats(projectId) {
        const data = await this.invokeAuthedFunction('check-in', {
            action: 'stats',
            projectId,
        });
        if (!data?.ok) throw new Error(data?.error || '受付の人数を取得できませんでした。');
        return data.stats;
    },

    // 二次元コード(署名付きトークン)で受付する。素の entry UUID はサーバ側で拒否される(V7)。
    async checkInEntry(projectId, qr) {
        const data = await this.invokeAuthedFunction('check-in', {
            action: 'check',
            projectId,
            qr,
        });
        if (!data?.ok) throw new Error(data?.error || '受付できませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    // 受付番号で照会する(状態は変えない)。二次元コードが読めないときの運用フォールバックの第一段階で、
    // 運営が氏名・所属を目視確認するために使う。運営専用ページからのみ呼ぶ(サーバ側も owner/admin 限定)。
    async lookupEntryByNumber(projectId, entryNumber) {
        const data = await this.invokeAuthedFunction('check-in', {
            action: 'lookup',
            projectId,
            entryNumber,
        });
        if (!data?.ok) throw new Error(data?.error || '照会できませんでした。時間をおいてもう一度お試しください。');
        return data.entry;
    },

    // 手入力での受付確定。lookupEntryByNumber で得た id を必ず添える(照会を経ない確定を防ぐ)。
    async checkInEntryManually(projectId, entryNumber, confirmedEntryId) {
        const data = await this.invokeAuthedFunction('check-in', {
            action: 'check_manual',
            projectId,
            entryNumber,
            confirmedEntryId,
        });
        if (!data?.ok) throw new Error(data?.error || '受付できませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    // 受付の取り消し。誤受付を当日中に戻すための運営操作で、サーバ側で監査ログに残る。
    async undoCheckIn(projectId, entryNumber, confirmedEntryId) {
        const data = await this.invokeAuthedFunction('check-in', {
            action: 'undo',
            projectId,
            entryNumber,
            confirmedEntryId,
        });
        if (!data?.ok) throw new Error(data?.error || '受付を取り消せませんでした。時間をおいてもう一度お試しください。');
        return data;
    },

    // ---- 採点者招待リンク(AB-1) ----

    // 招待リンクを発行する。平文トークンはこの応答でのみ返る(DBには保存されない)。
    async createScorerInvite(projectId, maxUses) {
        const data = await this.invokeAuthedFunction('create-scorer-invite', { projectId, maxUses });
        if (!data?.ok || !data.invite?.token) throw new Error(data?.error || '招待リンクを発行できませんでした。');
        return data.invite;
    },

    // 招待リンクを引き換えて採点者として参加する。
    async redeemScorerInvite(token) {
        const data = await this.invokeAuthedFunction('redeem-scorer-invite', { token });
        if (!data?.ok) throw new Error(data?.error || '参加できませんでした。新しい招待リンクをもらうか、時間をおいてもう一度お試しください。');
        return data;
    },

    // 招待一覧(token_hash は列権限で除外されているため取得できない)。
    async listScorerInvites(projectId) {
        const { data, error } = await this.client()
            .from('project_invites')
            .select('id, max_uses, use_count, expires_at, revoked_at, created_at')
            .eq('project_id', projectId)
            .order('created_at', { ascending: false });
        if (error) throw error;
        return data || [];
    },

    async revokeScorerInvite(inviteId) {
        const { data, error } = await this.client()
            .rpc('revoke_scorer_invite', { p_invite_id: inviteId })
            .single();
        if (error) throw error;
        return data;
    },

    async storeProjectPrivateKey(projectId, privateKeyJwk) {
        const data = await this.invokeAuthedFunction('project-key', {
            action: 'store',
            projectId,
            privateKeyJwk,
        });
        if (!data?.ok) throw new Error(data?.error || '大会の鍵を保存できませんでした。');
        return data;
    },

    // 運営: 行ごとの鍵の番号と、氏名・カナの入れ直しが要るか(所有者・管理者だけ)
    async listEntryPiiStates(projectId) {
        const { data, error } = await this.client()
            .rpc('list_entry_pii_states', { p_project_id: projectId });
        if (error) throw error;
        return data || [];
    },

    // 運営: サーバーの送信記録(メッセージIDとエントリーの結びつき)。宛先は持っていない
    async listEmailEventsForAdmin(projectId) {
        const { data, error } = await this.client()
            .from('email_events')
            .select('provider_message_id, entry_id, template, created_at')
            .eq('project_id', projectId)
            .not('entry_id', 'is', null)
            .order('created_at', { ascending: true })
            .range(0, 9999);
        if (error) throw error;
        return data || [];
    },

    // 運営: 送信記録から拾ったメールアドレスを、照合してから暗号化した値で戻す
    async restoreEntryEmails(projectId, publicKeyN, items) {
        const data = await this.invokeAuthedFunction('restore-entry-emails', { projectId, publicKeyN, items });
        if (!data?.ok) throw new Error(data?.error || 'メールアドレスを戻せませんでした。');
        return data;
    },

    async rotateProjectKey(projectId, publicKeyJwk, privateKeyJwk) {
        const data = await this.invokeAuthedFunction('project-key', {
            action: 'rotate',
            projectId,
            publicKeyJwk,
            privateKeyJwk,
        });
        if (!data?.ok) throw new Error(data?.error || '大会の鍵を作り直せませんでした。');
        return data;
    },

    async fetchProjectPrivateKey(projectId) {
        const data = await this.invokeAuthedFunction('project-key', {
            action: 'fetch',
            projectId,
        });
        if (!data?.ok || !data.privateKeyJwk) throw new Error(data?.error || '大会の鍵を取得できませんでした。');
        return data.privateKeyJwk;
    },

    // この Google アカウントが、大会を作れるか(サーバーの許可の一覧で判定する。画面の表示を決めるためだけに使う。作成そのものは、サーバーが改めて断る)
    async canCreateProject() {
        const { data, error } = await this.client().rpc('can_create_project');
        if (error) throw error;
        return data === true;
    },

    async createProjectWithOwner(payload) {
        const { data, error } = await this.client()
            .rpc('create_project_with_owner', {
                p_project_id: payload.projectId,
                p_name: payload.name,
                p_rsa_public_key: payload.publicKey,
                p_rsa_private_key_encrypted: payload.encryptedPrivateKey,
                p_owner_display_name: payload.ownerDisplayName,
            })
            .single();
        if (error) {
            if (error.code === '23505') throw new Error(`大会 "${payload.projectId}" は既に存在します。別の回数を指定してください。`);
            if (String(error.message || '').includes('作成できません')) throw new Error('このアカウントでは大会を作成できません。');
            throw error;
        }
        return data;
    },


    async listMyProjects() {
        // 管理者は大会の全メンバーの行を読める。自分の行だけに絞らないと、別の人の役割が先頭に来ることがある。
        const session = await this.getSession();
        const userId = session?.user?.id;
        if (!userId) return [];
        const { data, error } = await this.client()
            .from('projects')
            .select(`
                id,
                name,
                updated_at,
                project_members!project_members_project_id_fkey!inner(role, display_name, status)
            `)
            .eq('project_members.status', 'active')
            .eq('project_members.user_id', userId)
            .order('updated_at', { ascending: false });
        if (error) throw error;
        return (data || []).map((project) => ({
            id: project.id,
            name: project.name,
            updatedAt: project.updated_at,
            role: project.project_members?.[0]?.role || '',
            displayName: project.project_members?.[0]?.display_name || '',
        }));
    },

    async listProjectMembers(projectId) {
        const { data, error } = await this.client()
            .from('project_members')
            .select('id, user_id, invited_email, role, display_name, status, created_at')
            .eq('project_id', projectId)
            .order('status', { ascending: true })
            .order('created_at', { ascending: true });
        if (error) throw error;
        return data || [];
    },

    async updateProjectMemberRole(memberId, role) {
        const { data, error } = await this.client()
            .rpc('update_project_member_role', {
                p_member_id: memberId,
                p_role: role,
            })
            .single();
        if (error) throw error;
        return data;
    },

    async removeProjectMember(memberId) {
        const { data, error } = await this.client()
            .rpc('remove_project_member', { p_member_id: memberId })
            .single();
        if (error) throw error;
        return data;
    },

    async restoreProjectMember(memberId) {
        const { data, error } = await this.client()
            .rpc('restore_project_member', { p_member_id: memberId })
            .single();
        if (error) throw error;
        return data;
    },

    async getProject(projectId) {
        const { data, error } = await this.client()
            .from('projects')
            .select('*')
            .eq('id', projectId)
            .single();
        if (error) throw error;
        return data;
    },

    async updateProject(projectId, patch) {
        const { data, error } = await this.client()
            .from('projects')
            .update(patch)
            .eq('id', projectId)
            .select('*')
            .single();
        if (error) throw error;
        return data;
    },

    async listEntriesForAdmin(projectId) {
        const { data, error } = await this.client()
            .rpc('list_entries_for_admin', { p_project_id: projectId });
        if (error) throw error;
        return data || [];
    },

    // 運営がエントリーの公開項目（エントリーネーム・所属・学年・意気込み）を直す。元の入力は変更履歴に残る(DB のトリガー)
    async adminUpdateEntryProfile(entryId, profile) {
        const { data, error } = await this.client()
            .rpc('admin_update_entry_profile', {
                p_entry_id: entryId,
                p_entry_name: profile.entryName ?? null,
                p_affiliation: profile.affiliation ?? null,
                p_grade: profile.grade ?? null,
                p_message: profile.message ?? null,
            })
            .single();
        if (error) throw error;
        return data;
    },

    // 大会の全員分の変更履歴を、古い順に。運営の修正の有無と、元の入力を出すのに使う(読めるのは管理者だけ)
    async listEntryProfileHistory(projectId) {
        return selectAllRows((from, to) => this.client()
            .from('entry_profile_history')
            .select('id, entry_id, field, old_value, new_value, actor_kind, actor_member_id, created_at')
            .eq('project_id', projectId)
            .order('id', { ascending: true })
            .range(from, to));
    },

    // 送信待ちの繰り上げ通知を、サーバーに送らせる（宛先の復号もサーバー側）
    // 運営: 送れなかった繰り上げ通知を「送信待ち」に戻す(送るのは processPromotionNotices)
    async retryPromotionNotices(projectId) {
        const { data, error } = await this.client()
            .rpc('retry_promotion_notices', { p_project_id: projectId });
        if (error) throw error;
        return Number(data) || 0;
    },

    // 運営: 氏名の入れ直しのお願いのメール。dryRun なら人数だけ。afterEntryNumber より後ろの受付番号だけを送る
    async sendNameReentryRequests(projectId, { dryRun = false, afterEntryNumber = null } = {}) {
        return this.invokeAuthedFunction('send-email', {
            type: 'name_reentry_requests',
            projectId,
            data: { dryRun, ...(afterEntryNumber === null ? {} : { afterEntryNumber }) },
        });
    },

    // 運営: 成績照会のお知らせのメール。dryRun なら、送れるかどうか(ready)と人数だけ。afterEntryNumber より後ろの受付番号だけを送る
    async sendDisclosureNotices(projectId, { dryRun = false, afterEntryNumber = null } = {}) {
        return this.invokeAuthedFunction('send-email', {
            type: 'disclosure_notices',
            projectId,
            data: { dryRun, ...(afterEntryNumber === null ? {} : { afterEntryNumber }) },
        });
    },

    async processPromotionNotices(projectId) {
        return this.invokeAuthedFunction('send-email', { type: 'process_promotions', projectId });
    },

    async listModelAnswers(projectId) {
        const { data, error } = await this.client()
            .from('model_answers')
            .select('question_number, answer, alt_answers')
            .eq('project_id', projectId)
            .order('question_number', { ascending: true });
        if (error) throw error;
        return (data || []).map(row => ({
            question_number: row.question_number,
            answer: row.answer || '',
            altAnswers: normalizeAltAnswers(row.alt_answers),
        }));
    },

    async saveModelAnswers(projectId, answers) {
        const client = this.client();

        // 呼び出し側は文字列でも { answer, altAnswers } でも渡せる。
        const rows = (answers || [])
            .map((entry, index) => {
                const source = (entry && typeof entry === 'object') ? entry : { answer: entry };
                return {
                    project_id: projectId,
                    question_number: index + 1,
                    answer: String(source.answer || '').trim(),
                    alt_answers: normalizeAltAnswers(source.altAnswers),
                };
            })
            // 主答えが空の問題は行ごと持たない(別解だけの行は意味を持たない)
            .filter(row => row.answer);

        // 先に書き込み、あとで不要な行を消す。先に全件を消すと、書き込みが失敗したときに模範解答がすべて失われる。
        let saved = [];
        if (rows.length > 0) {
            const { data, error } = await client
                .from('model_answers')
                .upsert(rows, { onConflict: 'project_id,question_number' })
                .select('question_number, answer, alt_answers');
            if (error) throw error;
            saved = data || [];
        }

        let cleanup = client.from('model_answers').delete().eq('project_id', projectId);
        if (rows.length > 0) {
            cleanup = cleanup.not('question_number', 'in', `(${rows.map(row => row.question_number).join(',')})`);
        }
        const { error: deleteError } = await cleanup;
        if (deleteError) throw deleteError;
        return saved;
    },

    dataUrlToBlob(dataUrl) {
        const [meta, data] = String(dataUrl).split(',');
        const mime = meta.match(/data:(.*?);base64/)?.[1] || 'application/octet-stream';
        const binary = atob(data || '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Blob([bytes], { type: mime });
    },

    toUploadBlob(source, fallbackType = 'image/webp') {
        if (source instanceof Blob) return source;
        if (typeof source === 'string' && source.startsWith('data:')) return this.dataUrlToBlob(source);
        throw new Error('Invalid upload image data');
    },

    createEmptyCellGeneration(status = 'not_started') {
        return {
            version: this._answerCellVersion,
            status,
            startedAt: null,
            generatedAt: null,
            failedAt: null,
            questions: {},
        };
    },

    normalizeCellsForSave(cells, pageWidth, cellGeneration = null, blankCells = null) {
        return {
            regions: cells || {},
            pageWidth: pageWidth || null,
            // 空欄と判定した解答欄(js/blank_detector.js)。判定していない用紙は null = 空欄なしとして扱う
            blankCells: blankCells || null,
            cellGeneration: cellGeneration || this.createEmptyCellGeneration('not_started'),
        };
    },

    normalizeAnswerCellGeneration(cells) {
        const generation = cells?.cellGeneration || {};
        return {
            ...this.createEmptyCellGeneration(generation.status || 'not_started'),
            ...generation,
            questions: {
                ...(generation.questions || {}),
            },
        };
    },

    getAnswerCellPath(projectId, entryNumber, questionNumber) {
        return `${projectId}/${entryNumber}/q${questionNumber}.webp`;
    },

    getCellStatus(cells, questionNumber) {
        const generation = this.normalizeAnswerCellGeneration(cells);
        if (generation.version !== this._answerCellVersion) return null;
        return generation.questions?.[`q${questionNumber}`] === 'ready' ? 'ready' : null;
    },

    buildCellGenerationPatch(questionStatuses, totalQuestions = 0, base = {}) {
        const questions = { ...(base.questions || {}), ...(questionStatuses || {}) };
        const keys = Object.keys(questions);
        const readyCount = keys.filter(key => questions[key] === 'ready').length;
        const failedCount = keys.filter(key => questions[key] === 'failed').length;
        const now = new Date().toISOString();
        let status = 'not_started';
        if (totalQuestions && readyCount >= totalQuestions) status = 'complete';
        else if (keys.length && failedCount === keys.length) status = 'failed';
        else if (readyCount || failedCount) status = 'partial';
        return {
            version: this._answerCellVersion,
            status,
            startedAt: base.startedAt || null,
            generatedAt: status === 'complete' ? now : null,
            failedAt: status === 'failed' ? now : null,
            questions,
        };
    },


    async uploadAnswerPage(projectId, entryNumber, pageImage, cells, pageWidth, knownEntry = null) {
        const entry = knownEntry?.id ? knownEntry : await this.findEntryByNumber(projectId, entryNumber);
        if (!entry) throw new Error(`受付番号 ${entryNumber} の参加者が見つかりません。`);

        const pagePath = `${projectId}/${entryNumber}/page.webp`;
        await this.uploadAnswerPageImage(projectId, entryNumber, pageImage);

        const { data, error } = await this.client()
            .from('answer_pages')
            .upsert({
                project_id: projectId,
                entry_id: entry.id,
                storage_path: pagePath,
                cells: this.normalizeCellsForSave(cells, pageWidth),
            }, { onConflict: 'project_id,entry_id' })
            .select('id, project_id, entry_id, storage_path, cells, uploaded_at')
            .single();
        if (error) throw error;
        this.invalidateProjectAnswerCache(projectId);
        return data;
    },

    async uploadAnswerPageImage(projectId, entryNumber, pageImage) {
        const pagePath = `${projectId}/${entryNumber}/page.webp`;
        const pageBlob = this.toUploadBlob(pageImage, 'image/webp');
        const { error } = await this.client()
            .storage
            .from('answer-pages')
            .upload(pagePath, pageBlob, {
                contentType: pageBlob.type || 'image/webp',
                upsert: true,
            });
        if (error) throw error;
        return pagePath;
    },

    // 共有時の画像(全大会で共通の1枚)。公開ページの og:image がこの URL を指す。
    getSiteCardImageUrl() {
        return this.client().storage.from('site-card').getPublicUrl('card.jpg').data.publicUrl;
    },

    async uploadSiteCardImage(blob) {
        const { error } = await this.client()
            .storage
            .from('site-card')
            .upload('card.jpg', blob, {
                contentType: 'image/jpeg',
                cacheControl: '300',
                upsert: true,
            });
        if (error) throw error;
    },

    // 大会のアイコン(タブのファビコン)。参加者向けページは js/project_icon.js が読む。
    getProjectIconUrl(projectId) {
        return this.client().storage.from('project-icon').getPublicUrl(`${projectId}/icon.png`).data.publicUrl;
    },

    async uploadProjectIcon(projectId, blob) {
        const { error } = await this.client()
            .storage
            .from('project-icon')
            .upload(`${projectId}/icon.png`, blob, {
                contentType: 'image/png',
                cacheControl: '300',
                upsert: true,
            });
        if (error) throw error;
    },

    async deleteProjectIcon(projectId) {
        const { error } = await this.client().storage.from('project-icon').remove([`${projectId}/icon.png`]);
        if (error) throw error;
    },

    async upsertAnswerPages(projectId, records) {
        const rows = (records || [])
            .filter(record => record?.entryId && record?.storagePath)
            .map(record => ({
                project_id: projectId,
                entry_id: record.entryId,
                storage_path: record.storagePath,
                cells: this.normalizeCellsForSave(record.cells, record.pageWidth, record.cellGeneration, record.blankCells),
            }));
        if (!rows.length) return [];

        const results = [];
        for (let i = 0; i < rows.length; i += 100) {
            const { data, error } = await this.client()
                .from('answer_pages')
                .upsert(rows.slice(i, i + 100), { onConflict: 'project_id,entry_id' })
                .select('id, project_id, entry_id, storage_path, cells, uploaded_at');
            if (error) throw error;
            results.push(...(data || []));
        }
        this.invalidateProjectAnswerCache(projectId);
        return results;
    },

    async deleteAnswerPageStoragePaths(paths) {
        const uniquePaths = Array.from(new Set((paths || []).filter(Boolean)));
        if (!uniquePaths.length) return;
        const { error } = await this.client().storage.from('answer-pages').remove(uniquePaths);
        if (error) throw error;
    },

    async uploadAnswerCell(projectId, entryNumber, questionNumber, cellDataUrl, invalidateCache = true) {
        const blob = this.dataUrlToBlob(cellDataUrl);
        return this.uploadAnswerCellBlob(projectId, entryNumber, questionNumber, blob, invalidateCache);
    },

    async uploadAnswerCellBlob(projectId, entryNumber, questionNumber, blob, invalidateCache = true) {
        const path = this.getAnswerCellPath(projectId, entryNumber, questionNumber);
        const { error } = await this.client()
            .storage
            .from('answer-cells')
            .upload(path, blob, {
                contentType: blob.type || 'image/webp',
                upsert: true,
            });
        if (error) throw error;
        if (invalidateCache) this.invalidateProjectAnswerCache(projectId);
        return path;
    },

    // 画像が見つからなかった問題を、「作り直す」に戻す。記録の書き換えは、DB の1回の操作で行う
    // (ブラウザが、記録を読んで書き戻すと、サーバーの途中経過を上書きするため)。管理者でなければ、何も起きない。
    async markAnswerCellFailed(projectId, entryId, questionNumber) {
        if (this._serverCellDenied) return;
        try {
            const { error } = await this.client().rpc('mark_answer_cell_missing', {
                p_project_id: projectId,
                p_entry_id: entryId,
                p_question_number: questionNumber,
            });
            if (error) throw error;
        } catch (error) {
            console.warn('Answer cell failure mark skipped:', error);
        }
    },

    async findEntryByNumber(projectId, entryNumber) {
        const { data, error } = await this.client()
            .from('entries')
            .select('id, entry_number, affiliation, grade, status, checked_in')
            .eq('project_id', projectId)
            .eq('entry_number', entryNumber)
            .single();
        if (error) {
            if (error.code === 'PGRST116') {
                console.warn('[CIQ upload debug] findEntryByNumber:notFound', { projectId, entryNumber });
                return null;
            }
            console.warn('[CIQ upload debug] findEntryByNumber:error', {
                projectId,
                entryNumber,
                code: error.code || null,
                message: error.message || String(error),
            });
            throw error;
        }
        return data;
    },

    async listAnswerPages(projectId) {
        const cacheKey = `${projectId}:answer-pages`;
        const cached = this.getCachedValue(cacheKey);
        if (cached) return cached;

        const { data, error } = await this.client()
            .from('answer_pages')
            .select(`
                id,
                entry_id,
                storage_path,
                cells,
                uploaded_at,
                entries!inner(entry_number, affiliation, grade)
            `)
            .eq('project_id', projectId);
        if (error) throw error;
        const pages = (data || []).sort((a, b) => Number(a.entries?.entry_number || 0) - Number(b.entries?.entry_number || 0));
        return this.setCachedValue(cacheKey, pages, this._answerPagesCacheMs);
    },

    async getAnswerPageByEntryNumber(projectId, entryNumber) {
        const entry = await this.findEntryByNumber(projectId, entryNumber);
        if (!entry) return null;
        const { data, error } = await this.client()
            .from('answer_pages')
            .select('id, storage_path, cells, uploaded_at')
            .eq('project_id', projectId)
            .eq('entry_id', entry.id)
            .single();
        if (error) {
            if (error.code === 'PGRST116') return null;
            throw error;
        }
        return { ...data, entry };
    },

    async getAnswerPageUrl(storagePath, expiresIn = 3600) {
        const { data, error } = await this.client()
            .storage
            .from('answer-pages')
            .createSignedUrl(storagePath, expiresIn);
        if (error) throw error;
        return data.signedUrl;
    },

    async getAnswerPageUrls(projectId, requests, expiresIn = 3600) {
        const normalized = (requests || [])
            .map((request) => ({
                key: request.key,
                path: request.storagePath,
            }))
            .filter(request => request.key && request.path);
        if (!normalized.length) return {};

        const signedUrls = {};
        const missing = [];
        const ttlMs = Math.min(this._signedUrlCacheMs, Math.max(0, expiresIn * 1000 - 60000));
        for (const request of normalized) {
            const cacheKey = `${projectId}:answer-page-url:${request.path}`;
            const cachedUrl = this.getCachedValue(cacheKey);
            if (cachedUrl) {
                signedUrls[request.key] = cachedUrl;
            } else {
                missing.push({ ...request, cacheKey });
            }
        }
        if (!missing.length) return signedUrls;

        const { data, error } = await this.client()
            .storage
            .from('answer-pages')
            .createSignedUrls(missing.map(request => request.path), expiresIn);
        if (error) throw error;

        (data || []).forEach((item, index) => {
            const request = missing[index];
            if (!request) return;
            if (item?.error) return;
            const signedUrl = item?.signedUrl || item?.signed_url || '';
            signedUrls[request.key] = signedUrl;
            if (signedUrl && ttlMs > 0) this.setCachedValue(request.cacheKey, signedUrl, ttlMs);
        });

        return signedUrls;
    },

    async getAnswerCellUrl(projectId, entryNumber, questionNumber, expiresIn = 3600) {
        const path = `${projectId}/${entryNumber}/q${questionNumber}.webp`;
        const { data, error } = await this.client()
            .storage
            .from('answer-cells')
            .createSignedUrl(path, expiresIn);
        if (error) throw error;
        return data.signedUrl;
    },

    async getAnswerCellUrls(projectId, requests, expiresIn = 3600) {
        if (!this._answerCellUrlLookupEnabled) return {};
        const normalized = (requests || [])
            .map((request) => ({
                key: request.key,
                path: request.cellPath || this.getAnswerCellPath(projectId, request.entryNumber, request.questionNumber),
            }))
            .filter(request => request.key && request.path);
        if (!normalized.length) return {};

        const signedUrls = {};
        const missing = [];
        const ttlMs = Math.min(this._signedUrlCacheMs, Math.max(0, expiresIn * 1000 - 60000));
        for (const request of normalized) {
            const cacheKey = `${projectId}:answer-cell-url:${request.path}`;
            const cachedUrl = this.getCachedValue(cacheKey);
            if (cachedUrl) {
                signedUrls[request.key] = cachedUrl;
            } else {
                missing.push({ ...request, cacheKey });
            }
        }
        if (!missing.length) return signedUrls;

        const { data, error } = await this.client()
            .storage
            .from('answer-cells')
            .createSignedUrls(missing.map(request => request.path), expiresIn);
        if (error) throw error;

        (data || []).forEach((item, index) => {
            const request = missing[index];
            if (!request) return;
            if (item?.error) return;
            const signedUrl = item?.signedUrl || item?.signed_url || '';
            signedUrls[request.key] = signedUrl;
            if (signedUrl && ttlMs > 0) this.setCachedValue(request.cacheKey, signedUrl, ttlMs);
        });

        return signedUrls;
    },

    async deleteAnswerPage(projectId, entryNumber) {
        const page = await this.getAnswerPageByEntryNumber(projectId, entryNumber);
        if (!page) return;
        this.invalidateProjectAnswerCache(projectId);
        const cellPaths = Object.keys(page.cells?.regions || {}).map(key => {
            const q = String(key).replace(/^q/, '');
            return `${projectId}/${entryNumber}/q${q}.webp`;
        });
        await this.client().storage.from('answer-pages').remove([page.storage_path]);
        if (cellPaths.length) await this.client().storage.from('answer-cells').remove(cellPaths);
        const { error } = await this.client()
            .from('answer_pages')
            .delete()
            .eq('id', page.id);
        if (error) throw error;
    },

    async getQuestionAnswerCards(projectId, questionNumber) {
        try {
            const { data, error } = await this.client()
                .rpc('list_question_answer_cards', {
                    p_project_id: projectId,
                    p_question_number: questionNumber,
                });
            if (error) throw error;
            return (data || [])
                .map((row) => {
                    const entryNumber = Number(row.entry_number);
                    return {
                        entryId: row.entry_id,
                        entryNumber,
                        displayName: `No.${String(entryNumber).padStart(3, '0')}`,
                        affiliation: row.affiliation || '',
                        grade: row.grade || '',
                        pageUrl: null,
                        cellUrl: null,
                        storagePath: row.storage_path || null,
                        pageWidth: Number(row.page_width || 0) || null,
                        cellRegion: row.cell_region || null,
                        cellStatus: row.cell_status || null,
                        cellPath: row.cell_path || null,
                        cellGenerationVersion: row.cell_generation_version || null,
                        isBlank: row.is_blank === true,
                        blankSent: row.blank_sent === true,
                    };
                })
                .filter(card => card.entryId && card.entryNumber);
        } catch (error) {
            console.warn('Question answer card RPC unavailable; falling back to answer_pages list.', error);
        }

        const pages = await this.listAnswerPages(projectId);
        const cards = pages.map((page) => {
            const entry = page.entries || {};
            const entryNumber = Number(entry.entry_number);
            const cellRegion = page.cells?.regions?.[`q${questionNumber}`] || null;
            const cellStatus = this.getCellStatus(page.cells, questionNumber);
            return {
                entryId: page.entry_id,
                entryNumber,
                displayName: `No.${String(entryNumber).padStart(3, '0')}`,
                affiliation: entry.affiliation || '',
                grade: entry.grade || '',
                pageUrl: null,
                cellUrl: null,
                storagePath: page.storage_path || null,
                pageWidth: Number(page.cells?.pageWidth || 0) || null,
                cellRegion,
                cellStatus,
                cellPath: cellStatus === 'ready' ? this.getAnswerCellPath(projectId, entryNumber, questionNumber) : null,
                cellGenerationVersion: page.cells?.cellGeneration?.version || null,
                isBlank: (page.cells?.blankCells?.questions || []).includes(`q${questionNumber}`),
            };
        });
        return cards.filter(card => card.entryId && card.entryNumber).sort((a, b) => a.entryNumber - b.entryNumber);
    },

    loadCachedImage(imageUrl) {
        const cached = this._imageCache.get(imageUrl);
        if (cached) return cached;

        const promise = new Promise((resolve, reject) => {
            const image = new Image();
            image.crossOrigin = 'anonymous';
            image.decoding = 'async';
            image.onload = () => resolve(image);
            image.onerror = () => {
                this._imageCache.delete(imageUrl);
                reject(new Error('Image load failed'));
            };
            image.src = imageUrl;
        });

        this._imageCache.set(imageUrl, promise);
        while (this._imageCache.size > this._imageCacheLimit) {
            const oldestKey = this._imageCache.keys().next().value;
            this._imageCache.delete(oldestKey);
        }
        return promise;
    },

    loadCachedImageBitmap(imageUrl) {
        if (!window.createImageBitmap || !window.fetch) return null;
        const cached = this._imageBitmapCache.get(imageUrl);
        if (cached) return cached;

        const promise = fetch(imageUrl, { credentials: 'omit' })
            .then((response) => {
                if (!response.ok) throw new Error('Image fetch failed');
                return response.blob();
            })
            .then(blob => createImageBitmap(blob))
            .catch((error) => {
                this._imageBitmapCache.delete(imageUrl);
                throw error;
            });

        this._imageBitmapCache.set(imageUrl, promise);
        while (this._imageBitmapCache.size > this._imageBitmapCacheLimit) {
            const oldestKey = this._imageBitmapCache.keys().next().value;
            const oldest = this._imageBitmapCache.get(oldestKey);
            this._imageBitmapCache.delete(oldestKey);
            Promise.resolve(oldest).then(bitmap => bitmap?.close?.()).catch(() => {});
        }
        return promise;
    },

    canvasToObjectUrl(canvas, type = 'image/webp', quality = 0.64) {
        return new Promise((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (!blob) {
                    reject(new Error('Image encode failed'));
                    return;
                }
                resolve(URL.createObjectURL(blob));
            }, type, quality);
        });
    },

    canvasToBlob(canvas, type = 'image/webp', quality = 0.64) {
        const encode = (mime, q) => new Promise((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (!blob) {
                    reject(new Error('Image encode failed'));
                    return;
                }
                resolve(blob);
            }, mime, q);
        });
        // Safari は WebP を書き出せず PNG になる。PNG は数倍重いので JPEG で書き直す
        return encode(type, quality).then((blob) => (
            blob.type === type || type !== 'image/webp'
                ? blob
                : encode('image/jpeg', Math.min(0.9, quality + 0.25))
        ));
    },

    async cropImageRegionBlobOnMainThread(imageUrl, region, sourceWidth, quality = 0.64) {
        let image = null;
        try {
            image = await (this.loadCachedImageBitmap(imageUrl) || Promise.reject(new Error('ImageBitmap unavailable')));
        } catch (_) {
            image = await this.loadCachedImage(imageUrl);
        }
        const imageWidth = image.naturalWidth || image.width;
        const imageHeight = image.naturalHeight || image.height;
        const scale = sourceWidth ? imageWidth / sourceWidth : 1;
        const x = Math.max(0, Math.round(Number(region.x || 0) * scale));
        const y = Math.max(0, Math.round(Number(region.y || 0) * scale));
        const w = Math.max(1, Math.round(Number(region.w || 1) * scale));
        const h = Math.max(1, Math.round(Number(region.h || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(w, Math.max(1, imageWidth - x));
        canvas.height = Math.min(h, Math.max(1, imageHeight - y));
        canvas.getContext('2d').drawImage(image, x, y, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
        const blob = await this.canvasToBlob(canvas, 'image/webp', quality);
        canvas.width = 0;
        canvas.height = 0;
        return blob;
    },

    async cropImageRegionOnMainThread(imageUrl, region, sourceWidth, quality = 0.64) {
        const blob = await this.cropImageRegionBlobOnMainThread(imageUrl, region, sourceWidth, quality);
        return URL.createObjectURL(blob);
    },

    async cropImageRegionBlob(imageUrl, region, sourceWidth, quality = 0.64) {
        if (!imageUrl || !region) throw new Error('Missing image region');
        const workerCrop = this.cropImageRegionBlobInWorker(imageUrl, region, sourceWidth, quality);
        if (workerCrop) {
            try {
                const blob = await workerCrop;
                this._imagePerfStats.cropWorkerSuccesses++;
                return blob;
            } catch (_) {
                this._imagePerfStats.cropWorkerFallbacks++;
                // Fall back to the main thread below.
            }
        } else {
            this._imagePerfStats.cropWorkerFallbacks++;
        }
        this._imagePerfStats.cropMainThreadCrops++;
        return this.cropImageRegionBlobOnMainThread(imageUrl, region, sourceWidth, quality);
    },

    rememberCropUrl(cropKey, objectUrl) {
        this._cropUrlCache.set(cropKey, objectUrl);
        while (this._cropUrlCache.size > this._cropUrlCacheLimit) {
            const oldestKey = this._cropUrlCache.keys().next().value;
            const oldestUrl = this._cropUrlCache.get(oldestKey);
            this._cropUrlCache.delete(oldestKey);
            if (typeof oldestUrl === 'string' && oldestUrl.startsWith('blob:')) URL.revokeObjectURL(oldestUrl);
        }
        return objectUrl;
    },

    cropImageRegion(imageUrl, region, sourceWidth, quality = 0.64) {
        if (!imageUrl || !region) return Promise.reject(new Error('Missing image region'));
        const cropKey = [
            imageUrl,
            Number(region.x || 0),
            Number(region.y || 0),
            Number(region.w || 1),
            Number(region.h || 1),
            Number(sourceWidth || 0),
            quality,
        ].join(':');
        const cachedUrl = this._cropUrlCache.get(cropKey);
        if (cachedUrl) {
            this._imagePerfStats.cropUrlHits++;
            return Promise.resolve(cachedUrl);
        }
        const pending = this._cropPromiseCache.get(cropKey);
        if (pending) {
            this._imagePerfStats.cropPromiseHits++;
            return pending;
        }
        this._imagePerfStats.cropMisses++;

        const promise = new Promise(async (resolve, reject) => {
            try {
                let objectUrl = null;
                const blob = await this.cropImageRegionBlob(imageUrl, region, sourceWidth, quality);
                objectUrl = URL.createObjectURL(blob);
                resolve(this.rememberCropUrl(cropKey, objectUrl));
            } catch (error) {
                this._imagePerfStats.cropErrors++;
                reject(error);
            }
        });
        this._cropPromiseCache.set(cropKey, promise);
        promise.finally(() => this._cropPromiseCache.delete(cropKey));
        return promise;
    },

    // サーバー(Edge Function)に、解答欄画像の作成を進めてもらう。画面を閉じても、定期実行が続きを進める。
    //
    // サーバーも、ほかの管理者の画面も、同じ DB の待ち行列から用紙を取る。同時に動く数の全体の上限は、DB が持つ。
    // この画面は、lanes 本の流れで、サーバーを呼び続ける。呼ぶたびの返事は、3通り:
    //   - pages > 0  : 用紙を作った。すぐ、次を呼ぶ。
    //   - busy       : 取れる用紙がない(上限で混んでいる、または、ほかが作成中)。少し待って、やり直す。
    //   - それ以外    : 全部できた。この流れは、終わる。
    // 画面が裏に回っている間は、止める(定期実行が続けるので、止めてよい)。
    // 同じ大会は、同時に1組だけ動かす(画面の中で、重ねて呼ばない)。
    requestServerCellGeneration(projectId, { lanes = 8, onProgress } = {}) {
        if (!projectId) return Promise.resolve({ ok: false, pages: 0, error: new Error('Missing project') });
        if (this._serverCellDenied) return Promise.resolve({ ok: false, pages: 0, denied: true, error: new Error('forbidden') });
        const running = this._serverCellRuns.get(projectId);
        if (running) return running;

        const BUSY_WAIT_MS = 3000;
        const ERROR_WAIT_MS = 2000;
        const MAX_CONSECUTIVE_ERRORS = 3;
        let stop = false;
        let pages = 0;
        let failure = null;       // 流れが、続けて失敗して、あきらめたときだけ入る
        let transientErrors = 0;  // 一時的な失敗の数(そのあと、持ち直したものも含む。診断用)
        let denied = false;
        const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const waitUntilVisible = async () => {
            while (!stop && typeof document !== 'undefined' && document.hidden) await sleep(1000);
        };
        const loop = async () => {
            let errors = 0;
            while (!stop) {
                await waitUntilVisible();
                if (stop) return;
                let result;
                try {
                    result = await this.invokeAuthedFunction('generate-answer-cells', { projectId });
                    errors = 0;
                } catch (error) {
                    if (Number(error?.status || error?.statusCode) === 403) {
                        denied = true;
                        stop = true;
                        return;
                    }
                    errors += 1;
                    transientErrors += 1;
                    console.warn('Answer cell generation call failed:', error?.status || '', error?.message || error);
                    if (errors >= MAX_CONSECUTIVE_ERRORS) {
                        // 続けて失敗した。これは、持ち直さなかったので、失敗として知らせる
                        failure = failure || error;
                        stop = true;
                        return;
                    }
                    await sleep(ERROR_WAIT_MS * errors);
                    continue;
                }
                pages += Number(result?.pages || 0);
                if (typeof onProgress === 'function') onProgress(result);
                if (result?.pages) continue;
                if (result?.busy) {
                    await sleep(BUSY_WAIT_MS + Math.floor(Math.random() * 1000));
                    continue;
                }
                return;   // 全部できた
            }
        };
        const run = Promise.all(Array.from({ length: lanes }, loop)).then(() => {
            this.invalidateProjectAnswerCache(projectId);
            if (denied) this._serverCellDenied = true;
            return { ok: !failure && !denied, pages, denied, error: failure, transientErrors };
        }).finally(() => {
            this._serverCellRuns.delete(projectId);
        });
        this._serverCellRuns.set(projectId, run);
        return run;
    },

    // 解答欄の画像がまだ無いカードを見たとき、サーバーに、続きをお願いする(画面で作ることはしない)。
    // 画像のあるカードだけなら、何もしない。続けて呼びすぎないよう、同じ大会は 15秒に1回まで。
    // 管理者でなければ、一度断られて、それ以降は何もしない。
    enqueueAnswerCellGeneration(projectId, pages) {
        if (!projectId || this._serverCellDenied) return;
        const missing = (pages || []).some(page => (page.cellStatus ?? page.cell_status) !== 'ready');
        if (!missing) return;
        const now = Date.now();
        this._serverCellNudgedAt ||= {};
        if (now - (this._serverCellNudgedAt[projectId] || 0) < 15000) return;
        this._serverCellNudgedAt[projectId] = now;
        this.requestServerCellGeneration(projectId).catch(() => {});
    },

    // 解答欄の画像の進み具合(管理者のみ)。作成済みの枚数 / 全部の枚数、作成中の用紙の数。
    async getAnswerCellProgress(projectId) {
        const { data, error } = await this.client()
            .rpc('answer_cell_progress', { p_project_id: projectId })
            .single();
        if (error) throw error;
        return {
            totalPages: Number(data?.total_pages || 0),
            completePages: Number(data?.complete_pages || 0),
            totalCells: Number(data?.total_cells || 0),
            readyCells: Number(data?.ready_cells || 0),
            pendingPages: Number(data?.pending_pages || 0),
            inFlightPages: Number(data?.in_flight_pages || 0),
        };
    },

    // 戻り値は { answer, altAnswers }。該当行が無ければ両方とも空。
    async getModelAnswer(projectId, questionNumber) {
        const { data, error } = await this.client()
            .from('model_answers')
            .select('answer, alt_answers')
            .eq('project_id', projectId)
            .eq('question_number', questionNumber)
            .single();
        if (error) {
            if (error.code === 'PGRST116') return { answer: '', altAnswers: [] };
            throw error;
        }
        return {
            answer: data?.answer || '',
            altAnswers: normalizeAltAnswers(data?.alt_answers),
        };
    },

    async joinQuestionScorer(projectId, questionNumber) {
        const { data, error } = await this.client()
            .rpc('join_question_scorer', {
                p_project_id: projectId,
                p_question_number: questionNumber,
            })
            .single();
        if (error) {
            if (error.message?.includes('Question is full')) throw new Error('この問題は採点者が満員です。');
            throw error;
        }
        return data;
    },

    async setScoreVote(projectId, questionNumber, entryId, result) {
        const { data, error } = await this.client()
            .rpc('set_score_vote', {
                p_project_id: projectId,
                p_question_number: questionNumber,
                p_entry_id: entryId,
                p_result: result,
            })
            .single();
        if (error) throw error;
        return data;
    },

    async completeQuestionScoring(projectId, questionNumber) {
        const { data, error } = await this.client()
            .rpc('complete_question_scoring', {
                p_project_id: projectId,
                p_question_number: questionNumber,
            })
            .single();
        if (error) throw error;
        return data;
    },

    // 空欄と判定された答案の、元の問題ごとの件数と、自分が判定した件数。空欄のない問題は入らない
    async listBlankSummary(projectId) {
        const { data, error } = await this.client()
            .rpc('list_blank_summary', { p_project_id: projectId });
        if (error) throw error;
        return (data || []).map(row => ({
            questionNumber: Number(row.question_number),
            blankCount: Number(row.blank_count),
            myVoted: Number(row.my_voted),
        }));
    },

    // 空欄のうち、自分がまだ判定していないものに、まとめて不正解を付ける(すでに付けた判定は変わらない)
    // 「空欄」のページの一覧。isBlank は、未確認なら null、空欄なら true、採点に送ったものは false(管理者のみ)
    async listBlankReviews(projectId) {
        const rows = await selectAllRows((from, to) => this.client()
            .rpc('list_blank_reviews', { p_project_id: projectId })
            .range(from, to));
        return rows.map(row => ({ ...mapReviewRow(row), isBlank: row.is_blank ?? null }));
    },

    // 1つの問題の空欄を見分けた結果を保存する。書いてあるものは「空欄」のカードへ送り、空欄は × で確定する(管理者のみ)
    async reviewBlanks(projectId, questionNumber, writtenEntryIds, blankEntryIds) {
        const { data, error } = await this.client()
            .rpc('review_blanks', {
                p_project_id: projectId,
                p_question_number: questionNumber,
                p_written_entry_ids: writtenEntryIds,
                p_blank_entry_ids: blankEntryIds,
            });
        if (error) throw error;
        const row = data?.[0] || {};
        return { sentCount: Number(row.sent_count || 0), blankCount: Number(row.blank_count || 0) };
    },

    async listQuestionScorers(projectId) {
        const { data, error } = await this.client()
            .from('question_scorers')
            .select('question_number, scorer_member_id, completed_at')
            .eq('project_id', projectId);
        if (error) throw error;
        return data || [];
    },

    // 採点の枠を解放する(まだ完了していない枠だけ。その人のその問題での判定も消える)
    async releaseQuestionScorer(projectId, questionNumber, scorerMemberId) {
        const { data, error } = await this.client()
            .rpc('release_question_scorer', {
                p_project_id: projectId,
                p_question_number: questionNumber,
                p_scorer_member_id: scorerMemberId,
            })
            .single();
        if (error) throw error;
        return data;
    },

    async getCurrentProjectMember(projectId) {
        const session = await this.getSession();
        const userId = session?.user?.id || '';
        if (!userId) return null;
        const members = await this.listProjectMembers(projectId);
        return (members || []).find(member => member.user_id === userId) || null;
    },

    async getNextScoringQuestion(projectId, options = {}) {
        const project = options.totalQuestions && options.requiredScorers
            ? null
            : await this.getProject(projectId).catch(() => null);
        const totalQuestions = Math.max(1, Number(options.totalQuestions || project?.question_count || 100));
        const requiredScorers = Math.max(1, Number(options.requiredScorers || project?.required_scorers || 3));
        const excludeQuestionNumber = Number(options.excludeQuestionNumber || 0);
        const currentMemberId = options.currentMemberId
            || (await this.getCurrentProjectMember(projectId).catch(() => null))?.id
            || '';
        const [rows, blanks] = await Promise.all([
            this.listQuestionScorers(projectId),
            this.listBlankSummary(projectId).catch(() => []),
        ]);
        // 「空欄」のページから送られた答案があれば、最後の問題の後に「空欄」のカード(問題数 + 1 番の枠)がある
        const lastSlot = totalQuestions + (blanks.length ? 1 : 0);

        let mineQ = 0;
        let availableQ = 0;
        for (let q = 1; q <= lastSlot; q++) {
            if (q === excludeQuestionNumber) continue;
            const qRows = rows.filter(row => Number(row.question_number) === q);
            const scorerIds = qRows.map(row => row.scorer_member_id);
            const completedIds = qRows.filter(row => row.completed_at).map(row => row.scorer_member_id);
            const isMine = Boolean(currentMemberId && scorerIds.includes(currentMemberId));
            const myDone = Boolean(isMine && completedIds.includes(currentMemberId));
            const allDone = scorerIds.length >= requiredScorers && completedIds.length >= requiredScorers;
            const isFullForMe = scorerIds.length >= requiredScorers && !isMine;

            if (isMine && !myDone && !allDone && !mineQ) mineQ = q;
            if (!allDone && !isFullForMe && !(isMine && myDone) && !availableQ) availableQ = q;
        }

        const questionNumber = mineQ || availableQ || 0;
        return {
            questionNumber,
            isBlankSlot: questionNumber > totalQuestions,
            reason: mineQ ? 'mine' : questionNumber ? 'available' : 'none',
            currentMemberId,
        };
    },

    // 判定と確定結果は、大会全体で1万件を超える(100問 × 100人超)。サーバーは1回に最大1000件しか返さないので、
    // 1000件ずつ取り直して、全部そろえる(1回で取ると、後ろの問題が黙って欠ける)。
    async listScoreVotes(projectId) {
        return selectAllRows((from, to) => this.client()
            .from('score_votes')
            .select('question_number, entry_id, scorer_member_id, result')
            .eq('project_id', projectId)
            .order('question_number').order('entry_id').order('scorer_member_id')
            .range(from, to));
    },

    async listFinalResults(projectId) {
        return selectAllRows((from, to) => this.client()
            .from('final_results')
            .select('question_number, entry_id, result, decided_by, decided_at')
            .eq('project_id', projectId)
            .order('question_number').order('entry_id')
            .range(from, to));
    },

    async listScoreConflicts(projectId) {
        const { data, error } = await this.client()
            .rpc('list_score_conflicts', {
                p_project_id: projectId,
            });
        if (error) throw error;
        return (data || []).map(mapReviewRow);
    },

    // 1つの問題の、確認済みの全員の答案を、最終結果と各採点者の判定つきで返す(管理者のみ)
    async listQuestionReview(projectId, questionNumber) {
        const { data, error } = await this.client()
            .rpc('list_question_review', {
                p_project_id: projectId,
                p_question_number: questionNumber,
            });
        if (error) throw error;
        return (data || []).map(mapReviewRow);
    },

    // 問題ごとの「確定しているか」。結果タブ・アナリティクス・出力・成績照会の公開は、すべてこの定義を使う(管理者のみ)
    async listQuestionConfirmation(projectId) {
        const { data, error } = await this.client()
            .rpc('list_question_confirmation', { p_project_id: projectId });
        if (error) throw error;
        return (data || []).map(row => ({
            questionNumber: Number(row.question_number),
            requiredScorers: Number(row.required_scorers),
            joinedScorers: Number(row.joined_scorers),
            completedScorers: Number(row.completed_scorers),
            unresolvedConflicts: Number(row.unresolved_conflicts),
            unresolvedBlanks: Number(row.unresolved_blanks || 0),
            confirmed: row.confirmed === true,
        }));
    },

    // 問題ごとの、確定で正解になった(当日受付済みの)人の受付番号。100行ほどを1回で返す(管理者のみ)。
    // 確定結果の全件(1万件超)を取り直すより、はるかに速い。
    async listCorrectEntries(projectId) {
        const { data, error } = await this.client()
            .rpc('list_correct_entries', { p_project_id: projectId });
        if (error) throw error;
        return (data || []).map(row => ({
            questionNumber: Number(row.question_number),
            entryNumbers: (row.entry_numbers || []).map(Number),
        }));
    },

    // 管理者が、判定が一致していた答案を覆したもの(要確認の先頭に並べる)
    async listAdminOverrides(projectId) {
        const { data, error } = await this.client()
            .rpc('list_admin_overrides', {
                p_project_id: projectId,
            });
        if (error) throw error;
        return (data || []).map(mapReviewRow);
    },

    async listQuestionScoreVotes(projectId, questionNumber) {
        const { data, error } = await this.client()
            .from('score_votes')
            .select('entry_id, scorer_member_id, result')
            .eq('project_id', projectId)
            .eq('question_number', questionNumber);
        if (error) throw error;
        return data || [];
    },

    async listMyQuestionScoreVotes(projectId, questionNumber, scorerMemberId) {
        const { data, error } = await this.client()
            .from('score_votes')
            .select('entry_id, result')
            .eq('project_id', projectId)
            .eq('question_number', questionNumber)
            .eq('scorer_member_id', scorerMemberId);
        if (error) throw error;
        return data || [];
    },

    async resolveScoreConflict(projectId, questionNumber, entryId, result) {
        const { data, error } = await this.client()
            .rpc('resolve_score_conflict', {
                p_project_id: projectId,
                p_question_number: questionNumber,
                p_entry_id: entryId,
                p_result: result,
            })
            .single();
        if (error) throw error;
        return data;
    },

    // 答案と採点を消す(エントリーと模範解答は残す)。保存済みの用紙画像も消す。
    async clearAnswersAndScoring(projectId) {
        const pages = await this.listAnswerPages(projectId).catch(() => []);
        this.invalidateProjectAnswerCache(projectId);
        await Promise.all((pages || []).map(page => {
            const entryNumber = Number(page.entries?.entry_number || 0);
            return entryNumber ? this.deleteAnswerPage(projectId, entryNumber) : Promise.resolve();
        }));
        const { data, error } = await this.client()
            .rpc('clear_answers_and_scoring', { p_project_id: projectId })
            .single();
        if (error) throw error;
        return data;
    },

    async resetProjectData(projectId) {
        const pages = await this.listAnswerPages(projectId).catch(() => []);
        this.invalidateProjectAnswerCache(projectId);
        await Promise.all((pages || []).map(page => {
            const entryNumber = Number(page.entries?.entry_number || 0);
            return entryNumber ? this.deleteAnswerPage(projectId, entryNumber) : Promise.resolve();
        }));

        const { data, error } = await this.client()
            .rpc('reset_project_data', { p_project_id: projectId })
            .single();
        if (error) throw error;
        return data;
    },

    // 大会そのものを消す(取り消せない)。権限の確認と Storage・データベースの削除は、サーバー(delete-project)が行う。
    async deleteProject(projectId) {
        this.invalidateProjectAnswerCache(projectId);
        const data = await this.invokeAuthedFunction('delete-project', { projectId, confirmProjectId: projectId });
        if (!data?.ok) throw new Error(data?.error || '大会を削除できませんでした。');
        return data;
    },
};

window.CIQSupabaseAPI = CIQSupabaseAPI;
window.addEventListener('pagehide', (event) => {
    if (!event.persisted) CIQSupabaseAPI.releaseImageCaches();
}, { once: true });
