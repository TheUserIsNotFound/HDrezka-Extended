// ==UserScript==
// @name         HDrezka Extended
// @namespace    https://github.com/TheUserIsNotFound/HDrezka-Extended
// @version      5.1.7
// @description  HDrezka Extended — дополнение для HDrezka Improvement: встроенный плеер HDrezka Extended с синхронизацией озвучек и серий, фильтр стран (Казахстан, Узбекистан) и просмотренного, рейтинги IMDb и Rotten Tomatoes, улучшенный /continue/ и гибкая настройка интерфейса
// @author       TheUserIsNotFound
// @icon         https://static.hdrezka.ac/templates/hdrezka/images/favicon.ico
// @homepageURL  https://github.com/TheUserIsNotFound/HDrezka-Extended
// @supportURL   https://github.com/TheUserIsNotFound/HDrezka-Extended/issues
// @updateURL    https://github.com/TheUserIsNotFound/HDrezka-Extended/releases/latest/download/HDrezka-Extended.user.js
// @downloadURL  https://github.com/TheUserIsNotFound/HDrezka-Extended/releases/latest/download/HDrezka-Extended.user.js
// @include      /^https?:\/\/([^/]*\.)?(?:hd)?rezka[^/]*\//
// @include      http*://rezkify.com/*
// @include      http*://rezkery.com/*
// @exclude      http*://*.home/*
// @exclude      http*://*.local/*
// @match        *://tapeop.dev/*
// @match        *://www.tapeop.dev/*
// @match        *://stravers.live/*
// @match        *://*.stravers.live/*
// @match        *://obrut.show/*
// @match        *://*.obrut.show/*
// @match        *://kurolesya.link/*
// @match        *://*.kurolesya.link/*
// @match        *://tv-1-kinoserial.net/*
// @match        *://*.tv-1-kinoserial.net/*
// @match        *://datavex.ws/*
// @match        *://*.datavex.ws/*
// @match        *://horsez.org/*
// @match        *://*.horsez.org/*
// @match        *://kodikplayer.com/*
// @match        *://*.kodikplayer.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      rottentomatoes.com
// @connect      www.rottentomatoes.com
// @connect      query.wikidata.org
// @connect      www.wikidata.org
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    const HOST = location.hostname || '';
    const IS_EXT_PLAYER_HOST = /(^|\.)tapeop\.dev$/i.test(HOST);
    const IS_REZKA = !IS_EXT_PLAYER_HOST && (
        /(^|\.)(?:hd)?rezka/i.test(HOST) ||
        /(^|\.)(?:rezkify|rezkery)\.com$/i.test(HOST)
    );
    if (!IS_REZKA && !IS_EXT_PLAYER_HOST) {
        if (window.self === window.top) return;
        const balCtx = detectExtPlayerBalancerContext();
        if (balCtx) initBalancerBridge(balCtx);
        return;
    }

    const EXT_PLAYER_ORIGINS = new Set(['https://tapeop.dev', 'https://www.tapeop.dev']);

    const STORAGE_KEY = 'hdrezka_extended_settings';
    const LEGACY_STORAGE_KEY = 'hdrezka_custom_addon_settings';
    const LOCAL_SYNC_OVERRIDE_KEY = 'hdrezka_extended_use_local';
    const LEGACY_LOCAL_SYNC_KEY = 'hdrezka_custom_addon_use_local';
    const CONTINUE_CACHE_PREFIX = 'hde_continue_cache_v1_';
    const CONTINUE_CACHE_TTL_MS = 3 * 60 * 1000;
    const FAVORITES_CACHE_PREFIX = 'hde_favorites_cache_v1_';
    const FAVORITES_CACHE_TTL_MS = 10 * 60 * 1000;
    const IMDB_CACHE_KEY = 'hde_imdb_cache_v1';
    const LEGACY_IMDB_CACHE_KEY = 'rezka2tapeop-imdb-cache-v1';
    const IMDB_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
    const IMDB_EMPTY_TTL_MS = 6 * 60 * 60 * 1000;
    const R4_IMDB_TTL_MS = 7 * 24 * 60 * 60 * 1000;
    const EXT_PLAYER_MOVIE_KEY = 'hde_ext_player_movie_v1';
    const RT_CACHE_KEY = 'hde_rt_cache_v1';
    const LEGACY_RT_CACHE_KEY = 'rezka2tapeop-rt-cache-v319';
    const WD_CACHE_KEY = 'hde_wd_cache_v1';
    const LEGACY_WD_CACHE_KEY = 'rezka2tapeop-wd-cache-v319';
    const EXT_PLAYER_PROTOCOL_VERSION = '3.5.1'; // версия протокола с плеером — не менять
    const NET_TIMEOUT_MS = 12000;
    const WD_TIMEOUT_MS = 6000;
    const EXT_PLAYER_METADATA_WAIT_MS = 4000;

    const COUNTRY_KZ_RE = /(?<![а-яёіїєґa-z0-9])(?:казахстан[а-яёіїєґ]*|kazakhstan)(?![а-яёіїєґa-z0-9])/i;
    const COUNTRY_UZ_RE = /(?<![а-яёіїєґa-z0-9])(?:узбек[иі]стан[а-яёіїєґ]*|uzbekistan)(?![а-яёіїєґa-z0-9])/i;
    const R4_COUNTRY_HIDE_CLS_RE = /\br4-(?:hide|country|russia)/i;

    const pageWindow = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

    // =========================================================================
    // ОБЩИЕ УТИЛИТЫ
    // =========================================================================
    const gmGet = (k, fb) => { try { return typeof GM_getValue === 'function' ? GM_getValue(k, fb) : fb; } catch { return fb; } };
    const gmSet = (k, v) => { try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch {} };

    function gmGetWithMigration(newKey, legacyKey, fallback) {
        const cur = gmGet(newKey, null);
        if (cur !== null && cur !== undefined) return cur;
        if (legacyKey) {
            const old = gmGet(legacyKey, null);
            if (old !== null && old !== undefined) {
                gmSet(newKey, old);
                return old;
            }
        }
        return fallback;
    }

    function utf8ToBase64(str) {
        try {
            const bytes = new TextEncoder().encode(String(str));
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            return btoa(bin);
        } catch { return ''; }
    }

    function base64ToUtf8(b64) {
        const norm = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
        const bin = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
    }

    const escapeHtml = (s) => String(s || '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    const sanitizeHttpUrl = (url, fb) => (/^https?:\/\//i.test(String(url || '').trim()) ? String(url).trim() : fb);

    const hasScoreValue = (v) => v !== null && v !== undefined && String(v).trim() !== '';

    function setStyleIfChanged(el, prop, value, priority = '') {
        if (!el || !el.style) return;
        if (el.style.getPropertyValue(prop) !== value || el.style.getPropertyPriority(prop) !== priority) {
            el.style.setProperty(prop, value, priority);
        }
    }

    function copyTextToClipboard(text) {
        const val = String(text || '');
        if (!val) return Promise.resolve(false);
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            return navigator.clipboard.writeText(val).then(() => true).catch(() => fallbackCopyText(val));
        }
        return Promise.resolve(fallbackCopyText(val));
    }

    function fallbackCopyText(text) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none;';
            (document.body || document.documentElement).appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return Boolean(ok);
        } catch { return false; }
    }

    // Градиент оценки: красный (#e74536) -> янтарный (#efba29) -> изумрудно-зелёный (#20cf6c)
    function getScoreColor(val, maxVal) {
        const n = parseFloat(String(val ?? '').replace(',', '.'));
        if (isNaN(n) || n < 0) return '';
        const ratio = Math.max(0, Math.min(1, ((n / maxVal) - 0.30) / 0.55));
        let h, s, l;
        if (ratio <= 0.5) {
            const u = ratio / 0.5;
            h = 5 + (42 - 5) * u;
            s = 79 + (86 - 79) * u;
            l = 56 + (55 - 56) * u;
        } else {
            const u = (ratio - 0.5) / 0.5;
            h = 42 + (146 - 42) * u;
            s = 86 + (73 - 86) * u;
            l = 55 + (47 - 55) * u;
        }
        return `hsl(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%)`;
    }

    const isContinuePage = () => /^\/(?:ua\/)?continue(?:\/|$)/i.test(location.pathname);
    const isFavoritesPage = () => /^\/(?:ua\/)?favorites(?:\/|$)/i.test(location.pathname);
    const isSearchPage = () => /^\/(?:ua\/)?search(?:\/|$)/i.test(location.pathname);
    const isWatchPage = () => /\/(films|series|cartoons|animation|show)\/.+\.html/i.test(location.pathname);
    const extractPostIdFromUrl = (url) => (String(url || '').match(/\/(\d+)-[^/?#]+\.html/i) || [])[1] || null;

    if (IS_EXT_PLAYER_HOST) {
        initExtPlayerSide();
        return;
    }

    // =========================================================================
    // 0. НАСТРОЙКИ (GM_getValue + АВТОМИГРАЦИЯ) И СОСТОЯНИЕ REZKA
    // =========================================================================
    const defaultSettings = {
        syncSettingsAcrossMirrors: true,
        groupCustomMenu: true,
        fixedHeader: true, logoLeft: true, popularLinks: true,
        extPlayerEnabled: true, extPlayerDefault: true, extPlayerAutoSaveContinue: true,
        extPlayerSyncTranslator: true, extPlayerFallbackButton: true, extPlayerAutoFallback: false,
        rtRatingsEnabled: true,
        restyleCardRatings: true, continueImdbColumn: true, continueSortEnabled: true,
        restyleFranchiseRatings: true,
        watchLaterEnabled: true, watchHistoryBtnEnabled: true, watchHistoryRecording: true,
        copyTitleLink: true, copyOrigTitle: true, hideSocialBar: true,
        hideActiveTranslator: true, highlightActiveFavs: true, convertDuration: true,
        hideHotSeries: true, stretchContentGrid: true, expandNewestSlider: true,
        continueIndicators: true, continuePosterBadges: true,
        watchedCatalogMode: 'hide', // 'off' | 'dim' | 'hide'
        watchedFilterOnlyFeatured: true,
        hideCountryKazakhstan: true,
        hideCountryUzbekistan: true
    };

    function normalizeSavedSettings(obj) {
        if (!obj || typeof obj !== 'object') return null;
        const copy = { ...obj };
        if (copy.hideSocialBar === undefined && copy.socialBarEnabled !== undefined) {
            copy.hideSocialBar = !Boolean(copy.socialBarEnabled);
        }
        delete copy.socialBarEnabled;
        const legacyPlayerMap = [
            ['tapeopEnabled', 'extPlayerEnabled'],
            ['tapeopDefault', 'extPlayerDefault'],
            ['tapeopAutoSaveContinue', 'extPlayerAutoSaveContinue'],
            ['tapeopSyncTranslator', 'extPlayerSyncTranslator'],
            ['tapeopFallbackButton', 'extPlayerFallbackButton'],
            ['tapeopAutoFallback', 'extPlayerAutoFallback']
        ];
        for (const [oldKey, newKey] of legacyPlayerMap) {
            if (copy[newKey] === undefined && copy[oldKey] !== undefined) {
                copy[newKey] = Boolean(copy[oldKey]);
            }
            delete copy[oldKey];
        }
        if (copy.watchedCatalogMode !== undefined && !['off', 'dim', 'hide'].includes(copy.watchedCatalogMode)) {
            copy.watchedCatalogMode = 'off';
        }
        return copy;
    }

    function readLocalSettings() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
            return raw ? normalizeSavedSettings(JSON.parse(raw)) : null;
        } catch { return null; }
    }

    function loadSettings() {
        let useLocalOnly = false;
        try {
            useLocalOnly = localStorage.getItem(LOCAL_SYNC_OVERRIDE_KEY) === '1' ||
                localStorage.getItem(LEGACY_LOCAL_SYNC_KEY) === '1';
        } catch {}

        if (useLocalOnly) {
            const local = readLocalSettings() || normalizeSavedSettings(gmGetWithMigration(STORAGE_KEY, LEGACY_STORAGE_KEY, null));
            return { ...defaultSettings, ...(local || {}), syncSettingsAcrossMirrors: false };
        }

        let saved = normalizeSavedSettings(gmGetWithMigration(STORAGE_KEY, LEGACY_STORAGE_KEY, null));
        if (!saved) {
            const legacy = readLocalSettings();
            if (legacy) {
                saved = legacy;
                gmSet(STORAGE_KEY, { ...defaultSettings, ...legacy, syncSettingsAcrossMirrors: true });
            }
        }
        return { ...defaultSettings, ...(saved || {}), syncSettingsAcrossMirrors: true };
    }

    function saveSettings(s) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch {}
        if (s.syncSettingsAcrossMirrors) {
            try {
                localStorage.removeItem(LOCAL_SYNC_OVERRIDE_KEY);
                localStorage.removeItem(LEGACY_LOCAL_SYNC_KEY);
            } catch {}
            gmSet(STORAGE_KEY, s);
        } else {
            try { localStorage.setItem(LOCAL_SYNC_OVERRIDE_KEY, '1'); } catch {}
        }
    }

    const settings = loadSettings();
    let isCustomSectionOpen = false;
    let internalMutationDepth = 0;
    let observer = null;
    let bodyClassObserver = null;
    let headerResizeObserver = null;
    let cachedBaseMovie = null;
    let sharedMetadataPromise = null;
    let russiaLabelCleaned = false;
    const checkedBannerNodes = new WeakSet();
    const catalogContainerSigMap = new WeakMap();

    const continueRuntime = { map: null, userId: null, fetching: null, initialized: false };
    const favoritesRuntime = { map: null, userId: null, fetching: null, initialized: false };
    const watchedCatalogRuntime = { tempRevealed: false };
    const countryFilterRuntime = { tempRevealed: false };
    const newestSliderRuntime = { offset: 0, bound: false, resizeObserver: null, lastItemCount: -1 };
    const rtRuntime = { state: 'idle', data: null, attempts: 0, retryTimer: null, originalKpText: null };
    const watchLaterRuntime = { syncFromAutoSave: null, refreshTooltip: null };
    const watchHistoryRuntime = { btn: null, hookInstalled: false };
    const continueSortRuntime = { key: null, dir: null, boundList: null, resortTimer: null };
    const continueImdbRuntime = {
        cache: null,
        dirty: false,
        flushTimer: null,
        inFlight: new Map(),
        retries: new Map(),
        queuedIds: new Set(),
        queue: [],
        activeWorkers: 0,
        backoffUntil: 0,
        backoffTimer: null,
        io: null
    };
    const extPlayerRuntime = {
        installed: false, activeTab: settings.extPlayerDefault ? 'ext' : 'rezka',
        iframeLoaded: false, metadataResolved: false, pendingLoad: false,
        autoFallbackDone: false, iframeOrigin: 'https://tapeop.dev',
        movie: null, playerBox: null, iframe: null, extPlayerItem: null,
        translatorsList: null, lastActiveNativeItem: null, resizeObserver: null,
        progress: {
            playing: false, season: 0, episode: 0, time: 0, duration: 0,
            translation: '', matchedTranslatorId: null, matchedTranslatorLabel: '',
            hasExplicitEpisode: false, hasExplicitTranslation: false
        },
        saveSync: { savedOnce: false, lastSaveTs: 0, lastSeason: null, lastEpisode: null, lastTranslatorId: null, lastTime: 0, debounceTimer: null, inFlight: false }
    };

    function runSafeDomUpdate(fn) {
        internalMutationDepth++;
        try {
            fn();
        } finally {
            if (observer) observer.takeRecords();
            internalMutationDepth = Math.max(0, internalMutationDepth - 1);
        }
    }

    const ROOT_CLASS_MAP = [
        ['groupCustomMenu', 'hde-group-menu'],
        ['fixedHeader', 'hde-fixed-header'],
        ['logoLeft', 'hde-logo-left'],
        ['popularLinks', 'hde-popular-links'],
        ['hideSocialBar', 'hde-hide-social-bar'],
        ['hideActiveTranslator', 'hde-hide-active-translator'],
        ['highlightActiveFavs', 'hde-fav-highlight'],
        ['rtRatingsEnabled', 'hde-rt-enabled'],
        ['restyleCardRatings', 'hde-restyle-ratings'],
        ['continueImdbColumn', 'hde-continue-imdb'],
        ['continueSortEnabled', 'hde-continue-sort'],
        ['restyleFranchiseRatings', 'hde-restyle-franchise-ratings'],
        ['watchLaterEnabled', 'hde-watch-later'],
        ['watchHistoryBtnEnabled', 'hde-watch-history'],
        ['copyTitleLink', 'hde-copy-title-link'],
        ['copyOrigTitle', 'hde-copy-orig-title'],
        ['hideHotSeries', 'hde-hide-hot-series'],
        ['stretchContentGrid', 'hde-stretch-content-grid'],
        ['expandNewestSlider', 'hde-expand-newest-slider']
    ];

    function getEffectiveWatchedCatalogMode() {
        const mode = settings.watchedCatalogMode || 'off';
        if (mode === 'hide' && watchedCatalogRuntime.tempRevealed) return 'dim';
        return mode;
    }

    function getEffectiveCountryFilterMode() {
        if (!settings.hideCountryKazakhstan && !settings.hideCountryUzbekistan) return 'off';
        if (countryFilterRuntime.tempRevealed || document.body?.classList.contains('r4-hide-countries-dim')) return 'dim';
        return 'hide';
    }

    function syncCatalogFilterRootClasses() {
        const root = document.documentElement;
        if (!root) return;
        const allow = !isContinuePage() && !isFavoritesPage();
        const watchedMode = getEffectiveWatchedCatalogMode();
        const countryMode = getEffectiveCountryFilterMode();
        root.classList.toggle('hde-watched-dim', allow && watchedMode === 'dim');
        root.classList.toggle('hde-watched-hide', allow && watchedMode === 'hide');
        root.classList.toggle('hde-country-dim', allow && countryMode === 'dim');
        root.classList.toggle('hde-country-hide', allow && countryMode === 'hide');
    }

    function syncWatchHistoryRootAttr() {
        if (document.documentElement) {
            document.documentElement.dataset.hdeHistoryRecord = settings.watchHistoryRecording ? '1' : '0';
        }
    }

    // Перехват автоматических /ajax/send_save/ от нативного плеера Rezka в контексте страницы
    function installRezkaHistoryInterceptor() {
        if (!isWatchPage() || watchHistoryRuntime.hookInstalled) return;
        if (!document.head && !document.documentElement) return;
        syncWatchHistoryRootAttr();

        const code = `(function(){
            if(window.__hdeHistoryHooked)return;
            window.__hdeHistoryHooked=true;
            var SAVE_RE=/\\/(?:(?:ua|engine)\\/)?ajax\\/send_save(?:\\.php)?(?:\\/|$|\\?)/i;
            function shouldBlock(u){
                if(!u||!SAVE_RE.test(String(u)))return false;
                var r=document.documentElement;
                if(!r)return false;
                if(r.getAttribute("data-hde-manual-save")==="1")return false;
                return r.getAttribute("data-hde-history-record")==="0";
            }
            var origOpen=XMLHttpRequest.prototype.open;
            var origSend=XMLHttpRequest.prototype.send;
            var origAbort=XMLHttpRequest.prototype.abort;
            XMLHttpRequest.prototype.open=function(m,u){
                this._hdeReqUrl=typeof u==="string"?u:String(u||"");
                this._hdeAborted=false;
                return origOpen.apply(this,arguments);
            };
            XMLHttpRequest.prototype.abort=function(){
                this._hdeAborted=true;
                return origAbort.apply(this,arguments);
            };
            XMLHttpRequest.prototype.send=function(){
                if(shouldBlock(this._hdeReqUrl)){
                    var xhr=this,fakeTxt='{"success":true}';
                    try{
                        Object.defineProperty(xhr,"readyState",{configurable:true,get:function(){return 4;}});
                        Object.defineProperty(xhr,"status",{configurable:true,get:function(){return 200;}});
                        Object.defineProperty(xhr,"statusText",{configurable:true,get:function(){return "OK";}});
                        Object.defineProperty(xhr,"responseText",{configurable:true,get:function(){return fakeTxt;}});
                        Object.defineProperty(xhr,"response",{configurable:true,get:function(){return xhr.responseType==="json"?{success:true}:fakeTxt;}});
                        xhr.getResponseHeader=function(k){return /^content-type$/i.test(String(k||""))?"application/json; charset=utf-8":null;};
                        xhr.getAllResponseHeaders=function(){return "content-type: application/json; charset=utf-8\\r\\n";};
                    }catch(e){}
                    setTimeout(function(){
                        if(xhr._hdeAborted)return;
                        try{xhr.dispatchEvent(new Event("readystatechange"));}catch(e){}
                        try{xhr.dispatchEvent(new ProgressEvent("load"));}catch(e){}
                        try{xhr.dispatchEvent(new ProgressEvent("loadend"));}catch(e){}
                    },0);
                    return;
                }
                return origSend.apply(this,arguments);
            };
            if(typeof window.fetch==="function"){
                var origFetch=window.fetch.bind(window);
                window.fetch=function(input,init){
                    var u=(input&&typeof input==="object"&&input.url)?input.url:String(input||"");
                    if(shouldBlock(u)){
                        return Promise.resolve(new Response('{"success":true}',{status:200,headers:{"Content-Type":"application/json"}}));
                    }
                    return origFetch(input,init);
                };
            }
            if(navigator&&typeof navigator.sendBeacon==="function"){
                var origBeacon=navigator.sendBeacon.bind(navigator);
                navigator.sendBeacon=function(u,data){
                    if(shouldBlock(u))return true;
                    return origBeacon(u,data);
                };
            }
        })();`;
        if (injectPageScript(code)) watchHistoryRuntime.hookInstalled = true;
    }

    function applyInitialRootClasses() {
        const root = document.documentElement;
        if (!root) return;
        const notContinue = !isContinuePage();
        for (const [key, cls] of ROOT_CLASS_MAP) root.classList.toggle(cls, settings[key]);
        root.classList.toggle('hde-continue-indicators', settings.continueIndicators && notContinue);
        root.classList.toggle('hde-continue-posters', settings.continuePosterBadges && notContinue);
        syncCatalogFilterRootClasses();
        syncWatchHistoryRootAttr();
    }

    function setRootFeature(key, rootClass, enabled, afterFn) {
        settings[key] = Boolean(enabled);
        saveSettings(settings);
        runSafeDomUpdate(() => {
            const active = (key === 'continueIndicators' || key === 'continuePosterBadges')
                ? settings[key] && !isContinuePage()
                : settings[key];
            document.documentElement.classList.toggle(rootClass, active);
        });
        if (afterFn) afterFn(settings[key]);
    }

    // =========================================================================
    // 1. СТИЛИ (АДАПТИРОВАНЫ ПОД HDREZKA IMPROVEMENT)
    // =========================================================================
    const baseStyle = document.createElement('style');
    baseStyle.id = 'hdrezka-extended-styles';
    baseStyle.textContent = `
        /* Баннеры (включая .r4-russia от HDrezka Improvement) */
        .b-dwnapp, .b-dwnapp.wide, .r4-russia, .hde-hidden-promo-banner { display: none !important; }

        /* Текстовый вид рейтинга IMDb на карточках (совместимо с включением/выключением r4-imdb) */
        .hde-hi-rate-row.hde-wrapped-br { display: block; }
        html:not(.hde-restyle-ratings) .hde-imdb-text { display: none !important; }

        html.hde-restyle-ratings .b-content__inline_item-link:has(.hde-hi-rate-row) > div:not(.hde-hi-rate-row) {
            margin-bottom: 0 !important;
            padding-bottom: 0 !important;
        }

        html.hde-restyle-ratings .hde-hi-rate-row {
            font-size: 0 !important;
            line-height: 1 !important;
            margin-top: 0 !important;
            margin-bottom: 0 !important;
            padding: 0 !important;
            background: transparent !important;
            border: 0 !important;
            box-shadow: none !important;
            display: block !important;
        }

        /* Уважаем тумблер «Рейтинг IMDb» внутри HDrezka Improvement */
        html.hde-restyle-ratings body:not(.r4-imdb) .b-content__inline_item-link > .rating.hde-hi-rate-row {
            display: none !important;
        }

        html.hde-restyle-ratings .hde-hi-rate-row > :not(.hde-imdb-text) {
            display: none !important;
        }

        html.hde-restyle-ratings .hde-hi-rate-row::before,
        html.hde-restyle-ratings .hde-hi-rate-row::after {
            display: none !important;
            content: none !important;
        }

        html.hde-restyle-ratings .hde-imdb-text {
            display: block !important;
            padding: 0 !important;
            margin: 0 !important;
            background: transparent !important;
            border: 0 !important;
            box-shadow: none !important;
            font-family: inherit !important;
            font-size: 13px !important;
            font-weight: 400 !important;
            line-height: 1.25 !important;
            letter-spacing: normal !important;
            white-space: nowrap !important;
        }

        html.hde-restyle-ratings .b-newest_slider .hde-hi-rate-row { margin-top: 0 !important; }
        html.hde-restyle-ratings .b-newest_slider .hde-imdb-text { font-size: 11px !important; }

        /* Столбец рейтинга IMDB и сортировка на странице /continue/ */
        html:not(.hde-continue-imdb) .hde-continue-imdb-col { display: none !important; }
        html.hde-continue-imdb .b-videosaves__list_item > :is(.th, .td).hde-continue-imdb-col {
            text-align: center !important;
            vertical-align: middle !important;
            white-space: nowrap !important;
            width: 82px !important;
            min-width: 72px !important;
            box-sizing: border-box !important;
        }
        html.hde-continue-imdb .b-videosaves__list_item > .th.controls {
            border-top-right-radius: 0 !important;
        }
        html.hde-continue-imdb .b-videosaves__list_item > .th.hde-continue-imdb-col {
            font-weight: bold !important;
        }
        html.hde-continue-imdb .hde-continue-imdb-val {
            display: inline-block !important;
            font-family: inherit !important;
            font-size: inherit !important;
            line-height: inherit !important;
            font-weight: 400 !important;
            letter-spacing: normal !important;
            white-space: nowrap !important;
        }
        html.hde-continue-imdb .hde-continue-imdb-val.is-muted {
            color: #77858c !important;
            opacity: 0.7 !important;
        }

        html.hde-continue-sort .b-videosaves__list_item > .th.hde-sortable-th {
            cursor: pointer !important;
            user-select: none !important;
            transition: color .15s ease, opacity .15s ease !important;
        }
        html.hde-continue-sort .b-videosaves__list_item > .th.hde-sortable-th:hover {
            color: #4dd0e1 !important;
        }
        html.hde-continue-sort body:not(.b-theme__template__night) .b-videosaves__list_item > .th.hde-sortable-th:hover {
            color: #007c91 !important;
        }
        html.hde-continue-sort .b-videosaves__list_item > .th.hde-sortable-th::after {
            content: ' ⇅';
            font-size: 10px;
            opacity: 0.35;
            margin-left: 3px;
            display: inline-block;
            vertical-align: middle;
        }
        html.hde-continue-sort .b-videosaves__list_item > .th.hde-sortable-th:hover::after {
            opacity: 0.75;
        }
        html.hde-continue-sort .b-videosaves__list_item > .th.hde-sortable-th.hde-sort-asc::after {
            content: ' ▲';
            opacity: 1;
            color: #20cf6c;
        }
        html.hde-continue-sort .b-videosaves__list_item > .th.hde-sortable-th.hde-sort-desc::after {
            content: ' ▼';
            opacity: 1;
            color: #20cf6c;
        }

        /* Фильтр просмотренного и стран (Казахстан, Узбекистан) в каталоге */
        html.hde-watched-dim .b-content__inline_item.hde-watched-filtered,
        html.hde-country-dim .b-content__inline_item.hde-country-filtered {
            filter: brightness(30%);
            transition: filter .18s ease;
        }
        html.hde-watched-dim .b-content__inline_item.hde-watched-filtered:hover,
        html.hde-country-dim .b-content__inline_item.hde-country-filtered:hover {
            filter: brightness(88%);
        }
        html.hde-watched-dim .b-content__inline_item.hde-watched-filtered .b-content__inline_item-cover img,
        html.hde-country-dim .b-content__inline_item.hde-country-filtered .b-content__inline_item-cover img {
            filter: grayscale(1) brightness(20%);
            transition: filter .18s ease;
        }
        html.hde-watched-dim .b-content__inline_item.hde-watched-filtered:hover .b-content__inline_item-cover img,
        html.hde-country-dim .b-content__inline_item.hde-country-filtered:hover .b-content__inline_item-cover img {
            filter: grayscale(0.15) brightness(92%);
        }
        html.hde-watched-hide .b-content__inline_item.hde-watched-filtered,
        html.hde-country-hide .b-content__inline_item.hde-country-filtered {
            display: none !important;
        }

        /* Совместная плитка «Скрыто N» (работает и поверх r4-hide-countries-*, и без R4) */
        html:is(.hde-watched-hide, .hde-country-hide) body .r4-hode-countries-couner-item.hde-counter-active {
            display: block !important;
            cursor: pointer !important;
        }
        .hde-hidden-counter-item {
            position: relative;
            text-align: center;
            cursor: pointer;
        }
        .hde-hidden-counter-item > .b-content__inline_item-cover {
            box-sizing: border-box;
            height: 100%;
            background: rgba(255, 255, 255, 0.08);
            border-radius: 4px;
        }
        body:not(.b-theme__template__night) .hde-hidden-counter-item > .b-content__inline_item-cover {
            background: rgba(0, 0, 0, 0.06);
        }
        .hde-hidden-counter-item .r4-hode-countries-couner {
            border: 5px solid red;
            border-radius: 50%;
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            color: white;
            width: 50%;
            min-width: 70px;
            aspect-ratio: 1 / 1;
            opacity: 50%;
        }
        .hde-hidden-counter-item .r4-hode-countries-couner > div {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
        }
        body:not(.b-theme__template__night) .hde-hidden-counter-item .r4-hode-countries-couner > div {
            color: black;
        }
        .hde-hidden-counter-item .r4-hode-countries-couner > div > span {
            display: block;
            font-size: 30px;
            margin: 10px;
        }

        /* Копирование ссылки кликом по заголовку и оригинального названия */
        .b-post__title h1 a.hde-title-copy-link {
            color: inherit !important;
            text-decoration: none !important;
            cursor: pointer !important;
            display: inline !important;
            border: 0 !important;
        }
        .b-post__title h1 a.hde-title-copy-link:hover {
            text-decoration: underline !important;
            text-decoration-thickness: 1px !important;
            text-underline-offset: 4px !important;
        }
        .b-post__origtitle.hde-orig-copyable {
            cursor: pointer !important;
        }
        .b-post__origtitle.hde-orig-copyable:hover {
            text-decoration: underline !important;
            text-decoration-style: dotted !important;
            text-underline-offset: 3px !important;
        }
        .hde-copy-feedback::after {
            content: attr(data-hde-copied);
            display: inline-block;
            margin-left: 10px;
            padding: 2px 8px;
            border-radius: 4px;
            background: #1f5c35;
            color: #e8f5e9;
            font-size: 11px;
            font-weight: 600;
            line-height: 1.4;
            vertical-align: middle;
            text-decoration: none !important;
            letter-spacing: normal;
            white-space: nowrap;
        }
        body.b-theme__template__night .hde-copy-feedback::after {
            background: #143326;
            color: #81c784;
        }

        /* Стилизация рейтинга в списке франшиз */
        html.hde-restyle-franchise-ratings :is(body, body.r4-style, body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post__partcontent .b-post__partcontent_item .td.rating i {
            display: inline-block !important;
            background: transparent !important;
            background-color: transparent !important;
            border: 0 !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            padding: 0 !important;
            width: auto !important;
            min-width: 0 !important;
            height: auto !important;
            font-style: normal !important;
            font-weight: 400 !important;
            font-family: var(--hde-fr-font-family, inherit) !important;
            font-size: var(--hde-fr-font-size, inherit) !important;
            line-height: var(--hde-fr-line-height, inherit) !important;
            color: var(--hde-fr-color, inherit) !important;
            text-shadow: none !important;
        }

        /* Нижняя плашка постера со статусом и значком */
        html:not(.hde-continue-posters) .hde-cat-status-icon { display: none !important; }

        html.hde-continue-posters :is(body, body.r4-style) .b-content__inline_item.hde-status-watched .b-content__inline_item-cover .cat {
            background: #1f5c35 !important;
            background-color: #1f5c35 !important;
            color: #e8f5e9 !important;
        }
        html.hde-continue-posters :is(body, body.r4-style) .b-content__inline_item.hde-status-watching .b-content__inline_item-cover .cat {
            background: #0e5d6b !important;
            background-color: #0e5d6b !important;
            color: #e0f7fa !important;
        }
        html.hde-continue-posters :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-content__inline_item.hde-status-watched .b-content__inline_item-cover .cat {
            background: #143326 !important;
            background-color: #143326 !important;
            color: #81c784 !important;
        }
        html.hde-continue-posters :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-content__inline_item.hde-status-watching .b-content__inline_item-cover .cat {
            background: #11343e !important;
            background-color: #11343e !important;
            color: #4dd0e1 !important;
        }

        html.hde-continue-posters body:not(.r4-style) .b-content__inline_item:is(.hde-status-watched, .hde-status-watching) .b-content__inline_item-cover .cat .entity,
        html.hde-continue-posters body.r4-style .b-content__inline_item:is(.hde-status-watched, .hde-status-watching):not(:hover):not(.active) .b-content__inline_item-cover .cat .entity {
            color: inherit !important;
            display: inline-flex !important;
            align-items: center !important;
            gap: 5px !important;
            vertical-align: middle !important;
        }
        html.hde-continue-posters :is(body, body.r4-style, body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-content__inline_item:is(.hde-status-watched, .hde-status-watching) .b-content__inline_item-cover .cat :not(.icon, .icon *) {
            color: inherit !important;
        }
        html.hde-continue-posters .hde-cat-status-icon + * {
            margin-left: 0 !important;
        }

        html.hde-continue-posters .hde-cat-status-icon {
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            flex-shrink: 0 !important;
            line-height: 0 !important;
            color: inherit !important;
        }
        html.hde-continue-posters .hde-cat-status-icon svg {
            display: block !important;
            width: 13px !important;
            height: 13px !important;
        }
        html.hde-continue-posters .b-newest_slider .hde-cat-status-icon svg {
            width: 11px !important;
            height: 11px !important;
        }

        /* Подсветка названий (Просмотрено / Посмотреть позже / Закладки) */
        html.hde-continue-indicators :is(body, body.r4-style) :is(
            .b-content__inline_item.hde-status-watched .b-content__inline_item-link > a,
            .b-content__inline_item.hde-status-watched .b-content__inline_item-link > a:visited,
            .b-post__title.hde-status-watched h1,
            .b-post .b-post__partcontent_item.hde-status-watched .td.title,
            .b-post .b-post__partcontent_item.hde-status-watched .td.title a,
            #search-results .b-search__section_list li.hde-status-watched .enty,
            .b-seriesupdate__block_list_item.hde-status-watched .b-seriesupdate__block_list_link
        ) { color: #2e7d32 !important; }

        html.hde-continue-indicators :is(body, body.r4-style) :is(
            .b-content__inline_item.hde-status-watching .b-content__inline_item-link > a,
            .b-content__inline_item.hde-status-watching .b-content__inline_item-link > a:visited,
            .b-post__title.hde-status-watching h1,
            .b-post .b-post__partcontent_item.hde-status-watching .td.title,
            .b-post .b-post__partcontent_item.hde-status-watching .td.title a,
            #search-results .b-search__section_list li.hde-status-watching .enty,
            .b-seriesupdate__block_list_item.hde-status-watching .b-seriesupdate__block_list_link
        ) { color: #007c91 !important; }

        html.hde-continue-indicators :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) :is(
            .b-content__inline_item.hde-status-watched .b-content__inline_item-link > a,
            .b-content__inline_item.hde-status-watched .b-content__inline_item-link > a:visited,
            .b-post__title.hde-status-watched h1,
            .b-post .b-post__partcontent_item.hde-status-watched .td.title,
            .b-post .b-post__partcontent_item.hde-status-watched .td.title a,
            #search-results .b-search__section_list li.hde-status-watched .enty,
            .b-seriesupdate__block_list_item.hde-status-watched .b-seriesupdate__block_list_link
        ) { color: #81c784 !important; }

        html.hde-continue-indicators :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) :is(
            .b-content__inline_item.hde-status-watching .b-content__inline_item-link > a,
            .b-content__inline_item.hde-status-watching .b-content__inline_item-link > a:visited,
            .b-post__title.hde-status-watching h1,
            .b-post .b-post__partcontent_item.hde-status-watching .td.title,
            .b-post .b-post__partcontent_item.hde-status-watching .td.title a,
            #search-results .b-search__section_list li.hde-status-watching .enty,
            .b-seriesupdate__block_list_item.hde-status-watching .b-seriesupdate__block_list_link
        ) { color: #4dd0e1 !important; }

        /* Горячие обновления сериалов */
        html.hde-hide-hot-series :is(.b-seriesupdate__wrapper, .hde-hot-series-block, .b-content__inline_sidebar:has(.b-seriesupdate__wrapper, .b-seriesupdate__block)) { display: none !important; }
        html.hde-hide-hot-series :is(.b-content__inline_inner_main, .b-content__inline_inner:has(.b-seriesupdate__wrapper, .hde-hot-series-block)) { padding-right: 0 !important; }

        /* Адаптивная сетка контента */
        html.hde-stretch-content-grid :is(.b-content__inline, .b-content__inline_inner) { width: 100% !important; max-width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; box-sizing: border-box !important; }
        html.hde-stretch-content-grid .b-content__inline_inner { padding-left: 0 !important; padding-right: 0 !important; }
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) .b-content__inline_inner:has(.b-content__inline_sidebar) { display: flex !important; align-items: flex-start !important; gap: 20px !important; }
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) .b-content__inline_inner:has(.b-content__inline_sidebar)::before,
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) .b-content__inline_inner:has(.b-content__inline_sidebar)::after { display: none !important; content: none !important; }
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) .b-content__inline_inner:has(.b-content__inline_sidebar) > .b-content__inline_items { flex: 1 1 0% !important; width: auto !important; }
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) .b-content__inline_sidebar { width: 300px !important; flex: 0 0 300px !important; float: none !important; position: static !important; margin: 0 !important; box-sizing: border-box !important; }
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) body.r4-content-size-mobile .b-content__inline_inner:has(.b-content__inline_sidebar) { flex-direction: column !important; }
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) body.r4-content-size-mobile .b-content__inline_inner:has(.b-content__inline_sidebar) > .b-content__inline_items { width: 100% !important; flex: none !important; }
        html.hde-stretch-content-grid:not(.hde-hide-hot-series) body.r4-content-size-mobile .b-content__inline_sidebar { width: 100% !important; flex: none !important; }
        html.hde-stretch-content-grid .b-content__inline_items {
            display: grid !important; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)) !important;
            column-gap: 16px !important; row-gap: 20px !important; justify-content: stretch !important; align-items: stretch !important;
            float: none !important; flex: 1 1 auto !important; min-width: 0 !important; width: 100% !important; max-width: 100% !important;
            margin: 0 !important; padding: 0 !important; box-sizing: border-box !important;
        }
        html.hde-stretch-content-grid .b-content__inline_items::before,
        html.hde-stretch-content-grid .b-content__inline_items::after { display: none !important; content: none !important; }
        html.hde-stretch-content-grid .b-content__inline_items > .b-content__inline_item { width: auto !important; min-width: 0 !important; max-width: none !important; margin: 0 !important; padding: 0 !important; float: none !important; box-sizing: border-box !important; }
        html.hde-stretch-content-grid .b-content__inline_items > .b-content__inline_item.r4-hode-countries-couner-item { width: 100% !important; height: auto !important; aspect-ratio: 166 / 250; }
        html.hde-stretch-content-grid .b-content__inline_items > .b-content__inline_item :is(.b-content__inline_item-cover, .b-content__inline_item-link) { width: 100% !important; box-sizing: border-box !important; }
        html.hde-stretch-content-grid .b-content__inline_items > .b-content__inline_item .b-content__inline_item-cover > a { display: block !important; }
        html.hde-stretch-content-grid .b-content__inline_items > .b-content__inline_item .b-content__inline_item-cover img { width: 100% !important; height: auto !important; aspect-ratio: 166 / 250; object-fit: cover; display: block !important; }
        html.hde-stretch-content-grid .b-content__inline_items > :is(.b-navigation, .b-content__inline_more) { grid-column: 1 / -1 !important; width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; box-sizing: border-box !important; }
        html.hde-stretch-content-grid .b-content__inline_items > :is(.clear, br) { display: none !important; }

        /* Расширение слайдера новинок строго в край сетки HDrezka Improvement */
        html.hde-expand-newest-slider body .b-newest_slider_wrapper { width: 100% !important; min-width: 0 !important; max-width: none !important; padding-left: 0 !important; padding-right: 0 !important; box-sizing: border-box !important; }
        html.hde-expand-newest-slider body .b-newest_slider { width: var(--hde-slider-wrap-w, 100%) !important; max-width: 100% !important; margin-left: auto !important; margin-right: auto !important; position: relative !important; box-sizing: border-box !important; }
        html.hde-expand-newest-slider .b-newest_slider__title { width: auto !important; padding-left: 30px !important; padding-right: 30px !important; box-sizing: border-box !important; }
        html.hde-expand-newest-slider .b-newest_slider__wrapper { width: 100% !important; max-width: 100% !important; padding: 0 30px !important; margin: 0 !important; box-sizing: border-box !important; }
        html.hde-expand-newest-slider .b-newest_slider__inner { width: 100% !important; max-width: 100% !important; margin: 0 !important; overflow: hidden !important; box-sizing: border-box !important; }
        html.hde-expand-newest-slider #newest-slider-content.b-newest_slider__list {
            display: flex !important; flex-wrap: nowrap !important; align-items: flex-start !important; gap: 12px !important;
            width: max-content !important; left: 0 !important; margin-left: 0 !important;
            transition: transform .32s ease !important; will-change: transform;
        }
        html.hde-expand-newest-slider #newest-slider-content .b-content__inline_item {
            flex: 0 0 var(--hde-slider-item-w, 108px) !important; width: var(--hde-slider-item-w, 108px) !important;
            min-width: var(--hde-slider-item-w, 108px) !important; max-width: var(--hde-slider-item-w, 108px) !important;
            margin: 0 !important; float: none !important; box-sizing: border-box !important;
        }
        html.hde-expand-newest-slider #newest-slider-content :is(.b-content__inline_item-cover, .b-content__inline_item-link) { width: 100% !important; box-sizing: border-box !important; }
        html.hde-expand-newest-slider #newest-slider-content .b-content__inline_item-cover img { width: 100% !important; height: auto !important; aspect-ratio: 92 / 140; object-fit: cover; display: block !important; }
        html.hde-expand-newest-slider #newest-slider-content .b-content__inline_item-link { white-space: normal !important; }
        html.hde-expand-newest-slider .b-newest_slider .cntrl.prev { left: 0 !important; }
        html.hde-expand-newest-slider .b-newest_slider .cntrl.next { right: 0 !important; }

        /* Панель под плеером и скрытие текущей озвучки */
        html.hde-hide-social-bar .b-post__social_holder_wrapper { display: none !important; }
        html.hde-hide-social-bar .b-post .b-post__rating_table { margin-top: 15px !important; }
        html.hde-hide-active-translator body.r4-translators-hide-enabled:not(.r4-show-translators) .b-translators__block:not(.r4-show-translators) .b-translators__list:not(.r4-show-translators):has(.r4-toggle-translators-button) .b-translator__item.active { display: none !important; }
        html.hde-hide-active-translator body.r4-translators-hide-enabled:not(.r4-show-translators) .b-translators__block:not(.r4-show-translators) .b-translators__list:not(.r4-show-translators):has(.r4-toggle-translators-button)::after { content: ''; display: table; clear: both; }
        html.hde-hide-active-translator body.r4-translators-hide-enabled:not(.r4-show-translators) .b-translators__block:not(.r4-show-translators) .b-translators__list:not(.r4-show-translators):has(.r4-toggle-translators-button) .r4-toggle-translators-button { margin-top: 3px !important; margin-left: 0 !important; }

        /* Единая фиксированная шапка, перенос логотипа и совместимость с full-page плеером и mobile 580px */
        #hde-header-fixed { display: contents; }
        #hde-header-spacer { display: none; width: 100%; height: 0; pointer-events: none; }
        html.hde-fixed-header body.fixed-header { padding-top: 0 !important; }
        html.hde-fixed-header #hde-header-fixed { position: fixed !important; top: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; z-index: 99999 !important; display: flex !important; flex-direction: column !important; overflow: visible !important; background: #09161c; }
        html.hde-fixed-header body.r4-player-full-page #hde-header-fixed { display: none !important; }
        html.hde-fixed-header #hde-header-fixed :is(#top-head, #top-nav) { position: relative !important; top: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; margin: 0 !important; transform: none !important; overflow: visible !important; }
        html.hde-fixed-header #hde-header-fixed #top-head { z-index: 2 !important; }
        html.hde-fixed-header #hde-header-fixed #top-nav { z-index: 1 !important; }
        html.hde-fixed-header #top-nav-wrapper { display: none !important; height: 0 !important; }
        html.hde-fixed-header #hde-header-spacer { display: block !important; }
        html.hde-fixed-header :is(.b-player, #hde-player-box, #hd-comments-list) { scroll-margin-top: calc(var(--hde-header-h, 80px) + 8px); }

        html.hde-logo-left :is(.b-tophead__subscribe-dropdown, .b-tophead__holiday_icon) { display: none !important; }
        html.hde-logo-left #top-head .b-tophead-left { float: left !important; display: flex !important; align-items: center !important; gap: 12px !important; height: 40px !important; }
        html.hde-logo-left #top-head .b-tophead__logo { position: static !important; left: auto !important; top: auto !important; margin: 0 !important; float: none !important; display: inline-flex !important; align-items: center !important; transform-origin: left center !important; }
        html.hde-logo-left body.r4-content-size-mobile #top-head .b-tophead__logo { scale: 0.75 !important; }
        html.hde-popular-links body.r4-content-size-mobile .hde-tophead-popular { display: none !important; }

        /* Кнопка настроек на месте темы (скрываем нативный свитчер только если меню Improvement загружено) */
        #top-head:has(.r4-settings.hde-moved-settings) .b-theme__switcher { display: none !important; }
        #top-head .r4-settings.hde-moved-settings { float: right !important; position: relative !important; margin-left: 12px !important; }
        #top-head .r4-settings.hde-moved-settings > ul { left: auto !important; right: 0 !important; }

        .r4-settings > ul {
            width: 365px !important; max-width: calc(100vw - 24px) !important;
            max-height: calc(100vh - 68px) !important; max-height: calc(100dvh - 68px) !important;
            overflow-y: auto !important; overflow-x: hidden !important; overscroll-behavior: contain !important;
            box-sizing: border-box !important; padding-bottom: 5px !important; z-index: 9 !important;
            scrollbar-width: thin !important; scrollbar-color: rgba(145,165,178,.5) transparent !important;
        }
        .r4-settings > ul::-webkit-scrollbar { width: 6px !important; }
        .r4-settings > ul::-webkit-scrollbar-track { background: transparent !important; }
        .r4-settings > ul::-webkit-scrollbar-thumb { background: rgba(145,165,178,.45) !important; border-radius: 3px !important; }
        .r4-settings > ul::-webkit-scrollbar-thumb:hover { background: rgba(145,165,178,.72) !important; }
        body.b-theme__template__night .r4-settings > ul { scrollbar-color: rgba(92,134,152,.55) rgba(6,15,19,.35) !important; }
        body.b-theme__template__night .r4-settings > ul::-webkit-scrollbar-track { background: rgba(6,15,19,.35) !important; }
        body.b-theme__template__night .r4-settings > ul::-webkit-scrollbar-thumb { background: rgba(92,134,152,.55) !important; }
        body.b-theme__template__night .r4-settings > ul::-webkit-scrollbar-thumb:hover { background: rgba(77,208,225,.65) !important; }

        .r4-settings > ul::before,
        .r4-settings > ul::after { display: none !important; }
        .r4-settings:has(> ul:not(.hidden))::before,
        .r4-settings:has(> ul:not(.hidden))::after { content: '' !important; display: block !important; position: absolute !important; width: 0 !important; height: 0 !important; pointer-events: none !important; }
        .r4-settings:has(> ul:not(.hidden))::before { top: 40px !important; left: 20px !important; border-left: 10px solid transparent !important; border-right: 10px solid transparent !important; border-bottom: 10px solid #222d33 !important; z-index: 10 !important; }
        .r4-settings:has(> ul:not(.hidden))::after { top: 44px !important; left: 21px !important; border-left: 9px solid transparent !important; border-right: 9px solid transparent !important; border-bottom: 9px solid #313131 !important; z-index: 11 !important; }
        body.b-theme__template__night .r4-settings:has(> ul:not(.hidden))::after { border-bottom-color: #060f13 !important; }
        #top-head .r4-settings.hde-moved-settings:has(> ul:not(.hidden))::before { left: auto !important; right: 14px !important; }
        #top-head .r4-settings.hde-moved-settings:has(> ul:not(.hidden))::after { left: auto !important; right: 15px !important; }
        .r4-settings > ul .r4-tooltip .tooltiptext { left: auto !important; right: -52px !important; top: 28px !important; width: 315px !important; max-width: 315px !important; box-sizing: border-box !important; white-space: normal !important; z-index: 20 !important; }
        .r4-settings > ul .r4-setting-opensubtitles-key .r4-tooltip .tooltiptext { right: -4px !important; }
        .r4-settings > ul .r4-tooltip .tooltiptext::before,
        .r4-settings > ul .r4-tooltip .tooltiptext::after { display: none !important; }

        /* Поворот стрелок раскрытых категорий в меню HDrezka Improvement */
        .r4-settings > ul .r4-setting-submenu-arrow { transition: transform .18s ease !important; }
        .r4-settings > ul li:not(#hde-menu-section) .r4-setting-submenu-arrow { transform: rotate(180deg) !important; }
        .r4-settings > ul li:not(#hde-menu-section) .r4-setting-submenu-arrow.hde-arrow-open { transform: rotate(0deg) !important; }

        /* Популярные в шапке */
        .hde-tophead-popular { display: none !important; }
        html.hde-popular-links .hde-tophead-popular { float: left !important; display: inline-block !important; color: #b6bec2; font: 12px/40px Arial, sans-serif; white-space: nowrap; padding: 0 !important; margin: 0 18px 0 0 !important; }
        .hde-tophead-popular, .hde-tophead-popular a { text-transform: none !important; letter-spacing: normal !important; font-family: inherit !important; font-size: inherit !important; font-weight: inherit !important; }
        .hde-tophead-popular a { color: inherit !important; text-decoration: none !important; padding: 0 !important; margin: 0 !important; background: none !important; border: 0 !important; float: none !important; display: inline !important; transition: color .15s; }
        .hde-tophead-popular a:hover { color: #fff !important; text-decoration: underline !important; }

        /* Раздел «HDrezka Extended» + категории и 3-позиционный тумблер */
        .hde-submenu { position: relative; cursor: pointer; }
        .hde-submenu > ul { background: #212121; margin: 30px -10px -5px; padding: 10px 0; cursor: auto; }
        body.b-theme__template__night .hde-submenu > ul { background: #0c171d; }
        .hde-submenu > ul > li { color: #777; font-size: 10px; font-weight: bold; margin: 0 !important; padding: 6px 10px; min-height: 30px; box-sizing: border-box; }
        .hde-submenu > ul > li.hde-group-header {
            min-height: 0 !important;
            padding: 9px 10px 4px !important;
            margin-top: 6px !important;
            border-top: 1px solid rgba(255, 255, 255, 0.08);
            color: #4dd0e1 !important;
            font-size: 9px !important;
            letter-spacing: 0.7px !important;
            text-transform: uppercase !important;
            pointer-events: none !important;
            user-select: none !important;
        }
        .hde-submenu > ul > li.hde-group-header:first-child {
            margin-top: 0 !important;
            padding-top: 2px !important;
            border-top: 0 !important;
        }
        html:not(.hde-group-menu) .hde-submenu > ul > li.hde-group-header {
            display: none !important;
        }
        .hde-submenu > ul > li .r4-setting {
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 10px !important;
            width: 100% !important;
            box-sizing: border-box !important;
            cursor: pointer;
        }
        .hde-submenu > ul > li .r4-setting-text-block {
            order: 1 !important;
            flex: 1 1 auto !important;
            min-width: 0 !important;
            float: none !important;
            display: flex !important;
            flex-direction: column !important;
            gap: 2px !important;
        }
        .hde-submenu > ul > li .r4-setting-label,
        .hde-submenu > ul > li .r4-setting-text-value {
            position: static !important;
            display: block !important;
            float: none !important;
            white-space: normal !important;
            line-height: 1.3 !important;
            word-break: break-word !important;
        }
        .hde-submenu > ul > li .r4-tumbler {
            order: 2 !important;
            float: none !important;
            flex: 0 0 auto !important;
            width: 40px !important;
            margin: 0 !important;
        }
        .hde-submenu > ul > li .hde-tri-item .r4-tumbler { width: 60px !important; }
        .hde-item .r4-tumbler-dot { transform: translateX(0%) !important; }
        .hde-item.is-on .r4-tumbler-dot { transform: translateX(100%) !important; }
        .hde-tri-item[data-tri-idx="0"] .r4-tumbler-dot { transform: translateX(0%) !important; }
        .hde-tri-item[data-tri-idx="1"] .r4-tumbler-dot { transform: translateX(100%) !important; }
        .hde-tri-item[data-tri-idx="2"] .r4-tumbler-dot { transform: translateX(200%) !important; }

        /* Рейтинги Rotten Tomatoes и плеер HDrezka Extended (включая режим r4-player-no-margin) */
        html.hde-rt-enabled :is(#hde-rt-holder, .b-post__info_rates) { display: block !important; float: none !important; clear: both !important; padding: 0 !important; }
        html.hde-rt-enabled #hde-rt-holder { margin: 0 !important; }
        html.hde-rt-enabled .b-post__info_rates { margin: 0 0 4px 0 !important; }
        html.hde-rt-enabled td > .b-post__info_rates:last-child { margin-bottom: 0 !important; }
        html:not(.hde-rt-enabled) :is(#hde-rt-holder, #hde-custom-rates-row) { display: none !important; }

        .hde-hidden { display: none !important; }
        .hde-translator-item { cursor: pointer; user-select: none; }
        .b-translators__block { margin-bottom: 0 !important; }
        .hde-player-box { width: 100%; margin: 0 !important; padding: 0 !important; background: #000; position: relative; overflow: hidden; box-sizing: border-box; }
        body.r4-player-no-margin #hde-player-box { width: calc(100% + 60px) !important; margin-left: -30px !important; margin-right: -30px !important; }
        .hde-iframe { width: 100%; height: 460px; border: 0; margin: 0; padding: 0; display: block; background: #000; }

        /* Панель кнопок под рейтингом (Отзывы | В закладки | История просмотра | Посмотреть позже) */
        html:is(.hde-watch-later, .hde-watch-history) .b-post .b-post__actions { display: block !important; width: 100% !important; border-collapse: collapse !important; border-spacing: 0 !important; margin: 15px 0 20px 0 !important; padding: 0 !important; }
        html:is(.hde-watch-later, .hde-watch-history) .b-post .b-post__actions > tbody { display: block !important; width: 100% !important; }
        html:is(.hde-watch-later, .hde-watch-history) .b-post .b-post__actions > tbody > tr { display: flex !important; align-items: stretch !important; width: 100% !important; gap: 2px !important; }
        html:is(.hde-watch-later, .hde-watch-history) body.r4-content-size-mobile .b-post .b-post__actions > tbody > tr { flex-wrap: wrap !important; }
        html:is(.hde-watch-later, .hde-watch-history) .b-post .b-post__actions > tbody > tr > td { flex: 1 1 0 !important; min-width: 0 !important; width: auto !important; display: flex !important; align-items: stretch !important; position: relative !important; overflow: visible !important; padding: 0 !important; margin: 0 !important; border: 0 !important; }
        html:is(.hde-watch-later, .hde-watch-history) body.r4-content-size-mobile .b-post .b-post__actions > tbody > tr > td { flex: 1 1 calc(50% - 2px) !important; }
        html:is(.hde-watch-later, .hde-watch-history) .b-post .b-post__actions :is(.b-sideactions__reviews, .b-sideactions__fav, .b-sideactions__history, .b-sideactions__later, [id^="fav-id-"]) { width: 100% !important; display: flex !important; align-items: stretch !important; position: relative !important; overflow: visible !important; margin: 0 !important; padding: 0 !important; }
        html:is(.hde-watch-later, .hde-watch-history) .b-post .b-post__actions .btn {
            width: 100% !important; height: 38px !important; min-height: 38px !important; max-height: 38px !important;
            line-height: 1 !important; padding: 0 12px !important; margin: 0 !important; font-size: 13px !important; font-weight: bold !important;
            box-sizing: border-box !important; display: inline-flex !important; align-items: center !important; justify-content: center !important;
            gap: 0 !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
            border: 0 !important; border-radius: 0 !important; box-shadow: none !important; transition: background-color .15s ease, color .15s ease !important;
        }
        html:is(.hde-watch-later, .hde-watch-history) .b-post .b-post__actions .btn em { font-style: normal !important; }
        html:is(.hde-watch-later, .hde-watch-history) :is(body, body.r4-style) .b-post .b-post__actions .btn { background: #ddd !important; color: #000 !important; }
        html:is(.hde-watch-later, .hde-watch-history) :is(body, body.r4-style) .b-post .b-post__actions .btn:hover { background: #d0d5d8 !important; color: #000 !important; }
        html:is(.hde-watch-later, .hde-watch-history) :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn { background: #192125 !important; color: #fff !important; }
        html:is(.hde-watch-later, .hde-watch-history) :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn:hover { background: #222d33 !important; color: #fff !important; }

        html.hde-fav-highlight :is(body, body.r4-style) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .hde-fav-saved) { background: #d4eef2 !important; color: #005662 !important; }
        html.hde-fav-highlight :is(body, body.r4-style) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .hde-fav-saved):hover { background: #c2e5eb !important; color: #005662 !important; }
        html.hde-fav-highlight :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .hde-fav-saved) { background: #163a42 !important; color: #4dd0e1 !important; }
        html.hde-fav-highlight :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .hde-fav-saved):hover { background: #1c4953 !important; color: #4dd0e1 !important; }

        html.hde-watch-history :is(body, body.r4-style) .b-post .b-post__actions .btn.hde-watch-history-btn.is-active { background: #d4eef2 !important; color: #005662 !important; }
        html.hde-watch-history :is(body, body.r4-style) .b-post .b-post__actions .btn.hde-watch-history-btn.is-active:hover { background: #c2e5eb !important; color: #005662 !important; }
        html.hde-watch-history :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn.hde-watch-history-btn.is-active { background: #163a42 !important; color: #4dd0e1 !important; }
        html.hde-watch-history :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn.hde-watch-history-btn.is-active:hover { background: #1c4953 !important; color: #4dd0e1 !important; }

        html.hde-watch-later :is(body, body.r4-style) .b-post .b-post__actions .btn.hde-watch-later-btn.is-saved { background: #d4eef2 !important; color: #005662 !important; }
        html.hde-watch-later :is(body, body.r4-style) .b-post .b-post__actions .btn.hde-watch-later-btn.is-saved:hover { background: #c2e5eb !important; }
        html.hde-watch-later :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn.hde-watch-later-btn.is-saved { background: #163a42 !important; color: #4dd0e1 !important; }
        html.hde-watch-later :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn.hde-watch-later-btn.is-saved:hover { background: #1c4953 !important; }
        html.hde-watch-later :is(body, body.r4-style) .b-post .b-post__actions .btn.hde-watch-later-btn.is-watched { background: #dcf0e2 !important; color: #1b5e20 !important; }
        html.hde-watch-later :is(body, body.r4-style) .b-post .b-post__actions .btn.hde-watch-later-btn.is-watched:hover { background: #cce7d4 !important; }
        html.hde-watch-later :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn.hde-watch-later-btn.is-watched { background: #193829 !important; color: #81c784 !important; }
        html.hde-watch-later :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn.hde-watch-later-btn.is-watched:hover { background: #204734 !important; }
        html.hde-watch-later :is(body, body.r4-style) .b-post .b-post__actions .btn.hde-watch-later-btn.is-error { background: #f8d7da !important; color: #842029 !important; }
        html.hde-watch-later :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .btn.hde-watch-later-btn.is-error { background: #3d1c20 !important; color: #ef9a9a !important; }
        html:not(.hde-watch-later) .hde-actions-later-cell { display: none !important; }
        html:not(.hde-watch-history) .hde-actions-history-cell { display: none !important; }
    `;

    function ensureStyleElement() {
        const target = document.head || document.documentElement;
        if (target && !document.getElementById('hdrezka-extended-styles')) {
            runSafeDomUpdate(() => target.appendChild(baseStyle));
        }
    }

    applyInitialRootClasses();
    ensureStyleElement();
    installRezkaHistoryInterceptor();

    // =========================================================================
    // 2. БАННЕРЫ, ГОРЯЧИЕ СЕРИАЛЫ, СЕТКА, СЛАЙДЕР НОВИНОК, ПАНЕЛИ И ВРЕМЯ
    // =========================================================================
    function hidePromoBanners() {
        const toHide = Array.from(document.querySelectorAll('.b-dwnapp:not(.hde-hidden-promo-banner), .r4-russia:not(.hde-hidden-promo-banner)'));
        const main = document.getElementById('main');
        if (main) {
            const sliderWrapper = main.querySelector('.b-newest_slider_wrapper');
            const stopNode = main.querySelector('.b-collections__newest') || main.querySelector('.b-container.b-content');
            if (sliderWrapper && stopNode) {
                for (let cur = sliderWrapper.nextElementSibling; cur && cur !== stopNode; cur = cur.nextElementSibling) {
                    if (!cur.classList.contains('hde-hidden-promo-banner')) toHide.push(cur);
                }
            }
            const skipIds = new Set(['hde-header-fixed', 'hde-header-spacer', 'top-head', 'top-nav', 'top-nav-wrapper']);
            for (const el of main.children) {
                if (checkedBannerNodes.has(el)) continue;
                if (skipIds.has(el.id) || el.matches('.hde-hidden-promo-banner, .b-newest_slider_wrapper, .b-collections__newest, .b-container')) {
                    checkedBannerNodes.add(el);
                    continue;
                }
                const href = el.getAttribute('href') || '';
                const html = el.innerHTML || '';
                if (!href && !html.trim()) continue;
                checkedBannerNodes.add(el);
                if (html.includes('android_hdrezka_app') || /terroris/i.test(href) || /terroris/i.test(html)) toHide.push(el);
            }
        }
        if (toHide.length) runSafeDomUpdate(() => toHide.forEach(el => el.classList.add('hde-hidden-promo-banner')));
    }

    function markHotSeriesBlocks() {
        const toMark = [];
        document.querySelectorAll('.b-seriesupdate__wrapper:not(.hde-hot-series-block), .b-content__inline_sidebar:not(.hde-hot-series-block)').forEach(el => {
            if (el.classList.contains('b-seriesupdate__wrapper')) {
                toMark.push(el);
                const sb = el.closest('.b-content__inline_sidebar');
                if (sb && !sb.classList.contains('hde-hot-series-block')) toMark.push(sb);
            } else if (el.querySelector('.b-seriesupdate__wrapper, .b-seriesupdate__block, .b-seriesupdate__block_list') || /Горячие обновления сериалов/i.test(el.textContent || '')) {
                toMark.push(el);
            }
        });
        if (toMark.length) runSafeDomUpdate(() => toMark.forEach(el => el.classList.add('hde-hot-series-block')));
    }

    function getReferenceWrapperWidth() {
        const ref = document.querySelector('.b-container.b-content.b-wrapper, #top-nav .b-wrapper, #top-head .b-wrapper');
        if (!ref) return null;
        const w = Math.round(ref.clientWidth);
        return w > 260 ? w : null;
    }

    function getNewestSliderMetrics() {
        const holder = document.getElementById('newest-slider-holder');
        const content = document.getElementById('newest-slider-content');
        if (!holder || !content) return null;
        const holderWidth = holder.clientWidth;
        if (!holderWidth || holderWidth <= 0) return null;

        const gap = 12;
        const visibleCount = Math.max(4, Math.floor((holderWidth + gap) / (104 + gap)));
        const itemWidth = (holderWidth - gap * (visibleCount - 1)) / visibleCount;
        const visibleItems = Array.from(content.querySelectorAll(':scope > .b-content__inline_item'))
            .filter(el => el.style.display !== 'none' && window.getComputedStyle(el).display !== 'none');

        return { holder, content, gap, visibleCount, itemWidth, maxOffset: Math.max(0, visibleItems.length - visibleCount) };
    }

    function syncNewestSliderLayout() {
        const slider = document.getElementById('newest-slider');
        const content = document.getElementById('newest-slider-content');
        if (!slider || !content) return;
        newestSliderRuntime.lastItemCount = content.childElementCount;
        if (!settings.expandNewestSlider) {
            if (content.style.transform || content.style.getPropertyValue('--hde-slider-item-w') || slider.style.getPropertyValue('--hde-slider-wrap-w')) {
                runSafeDomUpdate(() => {
                    slider.style.removeProperty('--hde-slider-wrap-w');
                    content.style.removeProperty('transform');
                    content.style.removeProperty('--hde-slider-item-w');
                });
            }
            return;
        }
        const refW = getReferenceWrapperWidth();
        if (refW) runSafeDomUpdate(() => setStyleIfChanged(slider, '--hde-slider-wrap-w', refW + 'px'));

        const m = getNewestSliderMetrics();
        if (!m) return;
        newestSliderRuntime.offset = Math.max(0, Math.min(newestSliderRuntime.offset, m.maxOffset));
        const widthVal = m.itemWidth.toFixed(2) + 'px';
        const transformVal = `translateX(-${Math.round(newestSliderRuntime.offset * (m.itemWidth + m.gap))}px)`;
        runSafeDomUpdate(() => {
            setStyleIfChanged(content, '--hde-slider-item-w', widthVal);
            if (content.style.transform !== transformVal) content.style.transform = transformVal;
        });
    }

    function syncNewestSliderIfNeeded() {
        const content = document.getElementById('newest-slider-content');
        if (!content) return;
        if (content.childElementCount !== newestSliderRuntime.lastItemCount) {
            syncNewestSliderLayout();
        }
    }

    function installNewestSliderControls() {
        const slider = document.getElementById('newest-slider');
        const holder = document.getElementById('newest-slider-holder');
        if (!slider || !holder || newestSliderRuntime.bound) return;
        newestSliderRuntime.bound = true;

        slider.addEventListener('click', (e) => {
            if (!settings.expandNewestSlider) return;
            if (e.target && e.target.closest && e.target.closest('.b-newest_slider__title span[data-id]')) {
                newestSliderRuntime.offset = 0;
                setTimeout(() => { syncCatalogFilters(false); syncNewestSliderLayout(); }, 250);
                setTimeout(() => { syncCatalogFilters(false); syncNewestSliderLayout(); }, 700);
                return;
            }
            const btn = e.target && e.target.closest && e.target.closest('.cntrl.prev, .cntrl.next');
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            const m = getNewestSliderMetrics();
            if (!m || m.maxOffset <= 0) return;
            const step = Math.max(1, m.visibleCount - 1);
            newestSliderRuntime.offset = btn.classList.contains('next')
                ? (newestSliderRuntime.offset >= m.maxOffset ? 0 : Math.min(m.maxOffset, newestSliderRuntime.offset + step))
                : (newestSliderRuntime.offset <= 0 ? m.maxOffset : Math.max(0, newestSliderRuntime.offset - step));
            syncNewestSliderLayout();
        }, true);

        if (typeof ResizeObserver === 'function') {
            newestSliderRuntime.resizeObserver = new ResizeObserver(() => syncNewestSliderLayout());
            newestSliderRuntime.resizeObserver.observe(holder);
            const ref = document.querySelector('.b-container.b-content.b-wrapper, #top-nav .b-wrapper');
            if (ref) newestSliderRuntime.resizeObserver.observe(ref);
        }
        syncNewestSliderLayout();
    }

    const applyGroupCustomMenu = (v) => setRootFeature('groupCustomMenu', 'hde-group-menu', v);
    const applyHideHotSeries = (v) => setRootFeature('hideHotSeries', 'hde-hide-hot-series', v, markHotSeriesBlocks);
    const applyStretchContentGrid = (v) => setRootFeature('stretchContentGrid', 'hde-stretch-content-grid', v);
    const applyExpandNewestSlider = (v) => setRootFeature('expandNewestSlider', 'hde-expand-newest-slider', v, () => {
        newestSliderRuntime.offset = 0;
        installNewestSliderControls();
        requestAnimationFrame(syncNewestSliderLayout);
    });
    const applyHideSocialBar = (v) => setRootFeature('hideSocialBar', 'hde-hide-social-bar', v);
    const applyHideActiveTranslator = (v) => setRootFeature('hideActiveTranslator', 'hde-hide-active-translator', v);
    const applyHighlightActiveFavs = (v) => setRootFeature('highlightActiveFavs', 'hde-fav-highlight', v, normalizeFavoriteButtonText);

    function formatMinutesToHours(totalMinutes) {
        const mins = parseInt(totalMinutes, 10);
        if (isNaN(mins) || mins < 60) return null;
        const h = Math.floor(mins / 60), m = mins % 60;
        return m > 0 ? `${h} ч. ${m} мин.` : `${h} ч.`;
    }

    function syncDurationDisplay() {
        if (!isWatchPage() || document.readyState === 'loading') return;
        let cell = document.querySelector('.b-post__info td[itemprop="duration"]');
        if (!cell) {
            for (const tr of document.querySelectorAll('.b-post__info tr')) {
                if (/^\s*Время\s*:?\s*$/i.test((tr.querySelector('td.l') || {}).textContent || '')) {
                    cell = tr.querySelector('td:last-child');
                    break;
                }
            }
        }
        if (!cell) return;
        const modeFlag = settings.convertDuration ? '1' : '0';
        if (cell.dataset.hdeDurationMode === modeFlag && cell.dataset.hdeOrigDuration) return;
        if (!cell.dataset.hdeOrigDuration) {
            const raw = (cell.textContent || '').trim();
            if (!raw) return;
            cell.dataset.hdeOrigDuration = raw;
        }
        const orig = cell.dataset.hdeOrigDuration;
        let target = orig;
        if (settings.convertDuration) {
            const pure = orig.match(/^(\d+)\s*мин\.?(?:\s*\/\s*\d{1,2}:\d{2})?$/i);
            target = pure
                ? (formatMinutesToHours(pure[1]) || orig)
                : orig.replace(/(\d+)\s*мин\.?(?:\s*\/\s*\d{1,2}:\d{2})?/i, (full, n) => formatMinutesToHours(n) || full);
        }
        runSafeDomUpdate(() => {
            if ((cell.textContent || '').trim() !== target) cell.textContent = target;
            cell.dataset.hdeDurationMode = modeFlag;
        });
    }

    function applyConvertDuration(enabled) {
        settings.convertDuration = Boolean(enabled);
        saveSettings(settings);
        syncDurationDisplay();
    }

    function applySyncSettingsAcrossMirrors(enabled) {
        settings.syncSettingsAcrossMirrors = Boolean(enabled);
        saveSettings(settings);
    }

    // =========================================================================
    // 2.5. ИНДИКАТОРЫ /continue/ И /favorites/ + ФИЛЬТРЫ ПРОСМОТРЕННОГО И СТРАН
    // =========================================================================
    function getCurrentUserId() {
        const el = document.getElementById('member_user_id');
        return (el && el.value && el.value !== '0') ? String(el.value).trim() : null;
    }
    const getHeaderSavesCount = () => ((document.getElementById('saves-count') || {}).textContent || '').trim();

    function readJsonCache(key) {
        try {
            const parsed = JSON.parse(localStorage.getItem(key) || 'null');
            return (parsed && parsed.items && typeof parsed.items === 'object') ? parsed : null;
        } catch { return null; }
    }
    function writeJsonCache(key, payload) {
        try { localStorage.setItem(key, JSON.stringify(payload)); } catch {}
    }

    function parseContinueDocument(doc) {
        const items = {};
        for (const row of doc.querySelectorAll('.b-videosaves__list_item[id^="videosave-"]')) {
            const link = row.querySelector('.td.title a[href]');
            const postId = link && extractPostIdFromUrl(link.getAttribute('href'));
            if (!postId || items[postId]) continue;
            const ctrl = row.querySelector('.i-sprt.view[data-id], .i-sprt.delete[data-id]');
            const viewBtn = row.querySelector('.i-sprt.view');
            const infoTxt = (row.querySelector('.td.info')?.textContent || '').trim();
            const seM = infoTxt.match(/(\d+)\s*сезон[\s,]+(\d+)\s*сери/i);
            items[postId] = {
                rowId: (ctrl ? ctrl.getAttribute('data-id') : String(row.id || '').replace(/^videosave-/, '')) || null,
                isWatched: row.classList.contains('watched-row') || Boolean(viewBtn && viewBtn.classList.contains('watched')),
                season: seM ? parseInt(seM[1], 10) : 0,
                episode: seM ? parseInt(seM[2], 10) : 0
            };
        }
        return items;
    }

    function syncContinueCacheFromCurrentPage() {
        if (!isContinuePage()) return;
        const userId = getCurrentUserId();
        if (!userId || !document.querySelector('.b-videosaves__list, .b-videosaves__list_item')) return;
        const items = parseContinueDocument(document);
        continueRuntime.userId = userId;
        continueRuntime.map = items;
        writeJsonCache(CONTINUE_CACHE_PREFIX + userId, { ts: Date.now(), savesCount: getHeaderSavesCount(), items });
    }

    function fetchHtmlDocument(url) {
        return fetch(url, { credentials: 'same-origin', cache: 'no-store' })
            .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
            .then(html => new DOMParser().parseFromString(html, 'text/html'));
    }

    function fetchContinueMap(force = false) {
        const userId = getCurrentUserId();
        if (!userId) return Promise.resolve({});
        continueRuntime.userId = userId;
        const headerCount = getHeaderSavesCount();

        if (!force) {
            const cached = readJsonCache(CONTINUE_CACHE_PREFIX + userId);
            if (cached) {
                continueRuntime.map = cached.items;
                if ((Date.now() - (cached.ts || 0)) < CONTINUE_CACHE_TTL_MS && (!headerCount || cached.savesCount === headerCount)) {
                    return Promise.resolve(continueRuntime.map);
                }
            }
        }
        if (continueRuntime.fetching) return continueRuntime.fetching;

        continueRuntime.fetching = fetchHtmlDocument('/continue/')
            .then(doc => {
                const items = parseContinueDocument(doc);
                continueRuntime.map = items;
                writeJsonCache(CONTINUE_CACHE_PREFIX + userId, { ts: Date.now(), savesCount: getHeaderSavesCount(), items });
                applyContinueIndicatorsToDom();
                return items;
            })
            .catch(() => continueRuntime.map || {})
            .finally(() => { continueRuntime.fetching = null; });
        return continueRuntime.fetching;
    }

    function updateContinueCacheEntry(postId, entry) {
        const userId = getCurrentUserId();
        if (!postId || !userId) return;
        if (!continueRuntime.map) {
            const cached = readJsonCache(CONTINUE_CACHE_PREFIX + userId);
            continueRuntime.map = (cached && cached.items) ? { ...cached.items } : {};
        }
        if (!entry) {
            delete continueRuntime.map[postId];
        } else {
            const prev = continueRuntime.map[postId] || {};
            continueRuntime.map[postId] = {
                rowId: entry.rowId || prev.rowId || null,
                isWatched: Boolean(entry.isWatched),
                season: entry.season !== undefined ? entry.season : (prev.season || 0),
                episode: entry.episode !== undefined ? entry.episode : (prev.episode || 0)
            };
        }
        writeJsonCache(CONTINUE_CACHE_PREFIX + userId, { ts: Date.now(), savesCount: getHeaderSavesCount(), items: continueRuntime.map });
        applyContinueIndicatorsToDom();
    }

    function collectFavoriteIdsFromDocument(doc, targetMap) {
        for (const card of doc.querySelectorAll('.b-content__inline_item')) {
            const link = card.querySelector('.b-content__inline_item-link a[href], .b-content__inline_item-cover a[href]');
            const postId = card.getAttribute('data-id') || extractPostIdFromUrl(card.getAttribute('data-url')) || (link && extractPostIdFromUrl(link.getAttribute('href')));
            if (postId) targetMap[String(postId)] = 1;
        }
    }

    function getMaxPageFromNav(doc) {
        let maxPage = 1;
        for (const a of doc.querySelectorAll('.b-navigation a[href]')) {
            const m = (a.getAttribute('href') || '').match(/\/page\/(\d+)\//i);
            if (m) maxPage = Math.max(maxPage, parseInt(m[1], 10));
        }
        return Math.min(maxPage, 20);
    }

    function buildPaginatedUrl(basePath, pageNum) {
        const u = new URL(basePath, location.origin);
        u.pathname = u.pathname.replace(/\/page\/\d+\/?$/i, '/').replace(/\/?$/, '/') + 'page/' + pageNum + '/';
        return u.pathname + u.search;
    }

    async function fetchFavoritesMap(force = false) {
        const userId = getCurrentUserId();
        if (!userId) return {};
        favoritesRuntime.userId = userId;
        const cacheKey = FAVORITES_CACHE_PREFIX + userId;

        if (!force) {
            const cached = readJsonCache(cacheKey);
            if (cached) {
                favoritesRuntime.map = cached.items;
                if ((Date.now() - (cached.ts || 0)) < FAVORITES_CACHE_TTL_MS) return favoritesRuntime.map;
            }
        }
        if (favoritesRuntime.fetching) return favoritesRuntime.fetching;

        favoritesRuntime.fetching = (async () => {
            const items = {};
            const extraPages = [];
            const firstDoc = await fetchHtmlDocument('/favorites/');
            collectFavoriteIdsFromDocument(firstDoc, items);

            const catUrls = [];
            const activeCats = new Set();
            for (const a of firstDoc.querySelectorAll('.b-favorites_content__sidebar a[href*="/favorites/"], .b-favorites_content__cats_list a[href*="/favorites/"]')) {
                try {
                    const u = new URL(a.getAttribute('href'), location.origin);
                    if (!/\/favorites\/(?:\d+|all)\/?$/i.test(u.pathname)) continue;
                    const p = u.pathname.replace(/\/?$/, '/');
                    const parent = a.closest('li, .b-favorites_content__cats_list_item');
                    if (a.classList.contains('active') || (parent && parent.classList.contains('active'))) activeCats.add(p);
                    if (!catUrls.includes(p)) catUrls.push(p);
                } catch {}
            }

            let firstBase = '/favorites/';
            const firstNav = firstDoc.querySelector('.b-navigation a[href*="/favorites/"]');
            if (firstNav) {
                try { firstBase = new URL(firstNav.getAttribute('href'), location.origin).pathname.replace(/\/page\/\d+\/?$/i, '/').replace(/\/?$/, '/'); } catch {}
            } else if (activeCats.size) {
                firstBase = Array.from(activeCats)[0];
            }

            for (let p = 2, max = getMaxPageFromNav(firstDoc); p <= max; p++) extraPages.push(buildPaginatedUrl(firstBase, p));

            for (const catUrl of catUrls.filter(u => u !== firstBase && !activeCats.has(u))) {
                try {
                    const catDoc = await fetchHtmlDocument(catUrl);
                    collectFavoriteIdsFromDocument(catDoc, items);
                    for (let p = 2, max = getMaxPageFromNav(catDoc); p <= max; p++) extraPages.push(buildPaginatedUrl(catUrl, p));
                } catch {}
            }

            const limitedPages = extraPages.slice(0, 30);
            for (let i = 0; i < limitedPages.length; i += 2) {
                await Promise.all(limitedPages.slice(i, i + 2).map(u => fetchHtmlDocument(u).then(d => collectFavoriteIdsFromDocument(d, items)).catch(() => {})));
            }

            favoritesRuntime.map = items;
            writeJsonCache(cacheKey, { ts: Date.now(), items });
            applyContinueIndicatorsToDom();
            return items;
        })().catch(() => favoritesRuntime.map || {})
          .finally(() => { favoritesRuntime.fetching = null; });

        return favoritesRuntime.fetching;
    }

    function updateFavoritesCacheEntry(postId, isFavorite) {
        const userId = getCurrentUserId();
        if (!postId || !userId) return;
        const id = String(postId), want = Boolean(isFavorite), cacheKey = FAVORITES_CACHE_PREFIX + userId;
        const cached = readJsonCache(cacheKey);
        if (!favoritesRuntime.map) favoritesRuntime.map = (cached && cached.items) ? { ...cached.items } : {};
        if (Boolean(favoritesRuntime.map[id]) === want) return;
        if (want) favoritesRuntime.map[id] = 1;
        else delete favoritesRuntime.map[id];
        writeJsonCache(cacheKey, { ts: (cached && cached.ts) ? cached.ts : 0, items: favoritesRuntime.map });
        applyContinueIndicatorsToDom();
    }

    const STATUS_ICON_META = {
        watched: ['Просмотрено', '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 8.5 6.5 12 13 4.5"></polyline></svg>'],
        watching: ['Посмотреть позже', '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"></circle><polyline points="8 4.8 8 8.2 10.4 9.6"></polyline></svg>'],
        favorite: ['В закладках', '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5h8a.5.5 0 0 1 .5.5v10.5L8 10.6l-4.5 2.9V3a.5.5 0 0 1 .5-.5z"></path></svg>']
    };

    const CAT_RATING_TEXT_RE = /^\(\s*\d{1,2}(?:[.,]\d+)?\s*\)$/;
    const CAT_INLINE_RATING_RE = /^(.*?)(\(\s*\d{1,2}(?:[.,]\d+)?\s*\))(.*)$/;

    function createCatStatusIcon(status) {
        const [title, svg] = STATUS_ICON_META[status] || STATUS_ICON_META.watching;
        const icon = document.createElement('span');
        icon.className = 'hde-cat-status-icon';
        icon.dataset.hdeStatus = status;
        icon.title = title;
        icon.innerHTML = svg;
        return icon;
    }

    function findCatRatingNode(anchor) {
        if (!anchor) return null;
        for (const ch of anchor.children) {
            if (ch.classList.contains('hde-cat-status-icon') || ch.classList.contains('icon')) continue;
            const cls = typeof ch.className === 'string' ? ch.className : '';
            const txt = (ch.textContent || '').trim();
            if (/rating|score/i.test(cls) || CAT_RATING_TEXT_RE.test(txt)) return ch;
        }
        return null;
    }

    function hasUnwrappedCatRatingText(anchor) {
        if (!anchor) return false;
        for (const n of anchor.childNodes) {
            if (n.nodeType === 3 && CAT_INLINE_RATING_RE.test(n.nodeValue || '')) return true;
        }
        return false;
    }

    function ensureCatRatingNode(anchor) {
        const existing = findCatRatingNode(anchor);
        if (existing) return existing;
        for (const n of Array.from(anchor.childNodes)) {
            if (n.nodeType !== 3) continue;
            const m = (n.nodeValue || '').match(CAT_INLINE_RATING_RE);
            if (!m) continue;
            const before = m[1];
            const ratingSpan = document.createElement('span');
            ratingSpan.className = 'hde-cat-rating-part';
            ratingSpan.textContent = m[2];
            const after = m[3];
            if (before) anchor.insertBefore(document.createTextNode(before), n);
            anchor.insertBefore(ratingSpan, n);
            if (after) anchor.insertBefore(document.createTextNode(after), n);
            n.remove();
            return ratingSpan;
        }
        return null;
    }

    function catStatusIconMatches(anchor, status) {
        if (!anchor) return true;
        const icon = anchor.querySelector(':scope > .hde-cat-status-icon');
        if (!status) return !icon;
        if (!icon || icon.dataset.hdeStatus !== status) return false;
        const ratingEl = findCatRatingNode(anchor);
        if (ratingEl) return icon.nextElementSibling === ratingEl;
        if (hasUnwrappedCatRatingText(anchor)) return false;
        return true;
    }

    function syncCatStatusIcon(anchor, status) {
        if (!anchor) return;
        let icon = anchor.querySelector(':scope > .hde-cat-status-icon');
        if (!status) {
            if (icon) icon.remove();
            return;
        }
        const ratingEl = ensureCatRatingNode(anchor);
        if (!icon || icon.dataset.hdeStatus !== status) {
            if (icon) icon.remove();
            icon = createCatStatusIcon(status);
        }
        if (ratingEl) {
            if (icon.parentNode !== anchor || icon.nextElementSibling !== ratingEl) {
                anchor.insertBefore(icon, ratingEl);
            }
        } else if (icon.parentNode !== anchor) {
            anchor.appendChild(icon);
        }
    }

    function isWatchedCatalogFilterEligiblePage() {
        if (isContinuePage() || isFavoritesPage()) return false;
        if (settings.watchedCatalogMode === 'off') return false;
        if (!settings.watchedFilterOnlyFeatured) return !isSearchPage();

        const path = location.pathname.toLowerCase();
        if (/^\/(?:ua\/)?(?:new|announce|collections|best)(?:\/|$)/i.test(path)) return true;
        if (/^\/(?:ua\/)?(?:films|series|cartoons|animation|show)\/best(?:\/|$)/i.test(path)) return true;
        if (/^\/(?:ua\/)?(?:page\/\d+\/?)?$/i.test(path)) return true;
        try {
            const filter = new URLSearchParams(location.search).get('filter');
            if (filter && ['popular', 'watching', 'last', 'soon'].includes(filter.toLowerCase())) return true;
        } catch {}
        if (document.querySelector('.b-content__main_filters')) return true;
        return false;
    }

    function detectCardCountryFlags(card) {
        if (!card) return '';
        if (card.dataset.hdeCountryFlags !== undefined) return card.dataset.hdeCountryFlags;
        const linkBox = card.querySelector('.b-content__inline_item-link');
        if (!linkBox) return '';
        let metaText = '';
        for (const ch of linkBox.children) {
            if (ch.tagName !== 'DIV') continue;
            if (ch.classList.contains('hde-hi-rate-row') || ch.classList.contains('b-content__inline_item-prem-label')) continue;
            metaText += ' ' + (ch.textContent || '');
        }
        metaText = metaText.trim();
        if (!metaText) return '';
        const flags = [];
        if (COUNTRY_KZ_RE.test(metaText)) flags.push('kz');
        if (COUNTRY_UZ_RE.test(metaText)) flags.push('uz');
        const res = flags.join(',');
        card.dataset.hdeCountryFlags = res;
        return res;
    }

    function cardMatchesBlockedCountry(card) {
        if (!settings.hideCountryKazakhstan && !settings.hideCountryUzbekistan) return false;
        const flags = detectCardCountryFlags(card);
        if (!flags) return false;
        if (settings.hideCountryKazakhstan && flags.includes('kz')) return true;
        if (settings.hideCountryUzbekistan && flags.includes('uz')) return true;
        return false;
    }

    function bindHiddenCounterClick(counterEl) {
        if (!counterEl || counterEl.dataset.hdeCounterBound === '1') return;
        counterEl.dataset.hdeCounterBound = '1';
        counterEl.addEventListener('click', () => {
            if (settings.watchedCatalogMode === 'hide' && !watchedCatalogRuntime.tempRevealed) {
                watchedCatalogRuntime.tempRevealed = true;
            }
            if ((settings.hideCountryKazakhstan || settings.hideCountryUzbekistan) && !countryFilterRuntime.tempRevealed) {
                countryFilterRuntime.tempRevealed = true;
            }
            syncCatalogFilterRootClasses();
            if (document.body?.classList.contains('r4-hide-countries-hide')) {
                runSafeDomUpdate(() => {
                    document.body.classList.remove('r4-hide-countries-hide');
                    document.body.classList.add('r4-hide-countries-dim');
                });
            }
            syncCatalogFilters(true);
        });
    }

    function syncCatalogFilters(forceRecount = false) {
        if (isContinuePage() || isFavoritesPage()) return;
        syncCatalogFilterRootClasses();

        const watchedEligible = isWatchedCatalogFilterEligiblePage();
        const watchedMode = getEffectiveWatchedCatalogMode();
        const isWatchedHide = watchedEligible && watchedMode === 'hide';
        const isWatchedActive = watchedEligible && (watchedMode === 'dim' || watchedMode === 'hide');

        const countryMode = getEffectiveCountryFilterMode();
        const isCountryHide = countryMode === 'hide';
        const isCountryActive = countryMode === 'dim' || countryMode === 'hide';

        const hasOurCounter = Boolean(document.querySelector('.hde-hidden-counter-item, .hde-counter-active, [data-hde-merged-count="1"]'));
        if (
            !isWatchedActive &&
            !isCountryActive &&
            !hasOurCounter &&
            !document.querySelector('.hde-watched-filtered, .hde-country-filtered')
        ) return;

        // 1. Фильтр стран в слайдере новинок (обновляем ширину/смещение, только если статус карточек изменился)
        const sliderContent = document.getElementById('newest-slider-content');
        let sliderChanged = false;
        if (sliderContent) {
            const sliderUpdates = [];
            for (const card of sliderContent.querySelectorAll(':scope > .b-content__inline_item')) {
                const wantCountry = Boolean(isCountryActive && cardMatchesBlockedCountry(card));
                if (card.classList.contains('hde-country-filtered') !== wantCountry) {
                    sliderChanged = true;
                    sliderUpdates.push(() => card.classList.toggle('hde-country-filtered', wantCountry));
                }
            }
            if (sliderUpdates.length) runSafeDomUpdate(() => sliderUpdates.forEach(fn => fn()));
            if (sliderChanged) syncNewestSliderLayout();
        }

        // 2. Основные сетки каталога и боковые списки
        const containers = Array.from(document.querySelectorAll('.b-content__inline_items, .b-sidelist'))
            .filter(c => !c.closest('.b-newest_slider, #newest-slider'));
        if (!containers.length) return;

        const markUpdates = [];
        for (const container of containers) {
            const allowWatchedInContainer = isWatchedActive && (!settings.watchedFilterOnlyFeatured || container.classList.contains('b-content__inline_items'));
            const cards = container.querySelectorAll(':scope > .b-content__inline_item:not(.r4-hode-countries-couner-item):not(.hde-hidden-counter-item)');
            for (const card of cards) {
                const wantWatched = Boolean(allowWatchedInContainer && card.classList.contains('hde-status-watched'));
                const wantCountry = Boolean(isCountryActive && cardMatchesBlockedCountry(card));
                if (card.classList.contains('hde-watched-filtered') !== wantWatched) {
                    markUpdates.push(() => card.classList.toggle('hde-watched-filtered', wantWatched));
                }
                if (card.classList.contains('hde-country-filtered') !== wantCountry) {
                    markUpdates.push(() => card.classList.toggle('hde-country-filtered', wantCountry));
                }
            }
        }
        if (markUpdates.length) runSafeDomUpdate(() => markUpdates.forEach(fn => fn()));

        if (!isWatchedHide && !isCountryHide && !hasOurCounter) return;

        const r4HideActive = Boolean(document.body?.classList.contains('r4-hide-countries-hide'));
        const counterUpdates = [];

        for (const container of containers) {
            const cards = Array.from(container.querySelectorAll(':scope > .b-content__inline_item:not(.r4-hode-countries-couner-item):not(.hde-hidden-counter-item)'));
            if (!cards.length) continue;

            const existingCounters = Array.from(container.querySelectorAll(':scope > .r4-hode-countries-couner-item, :scope > .hde-hidden-counter-item'));
            const r4Counter = existingCounters.find(el => !el.classList.contains('hde-hidden-counter-item')) || null;
            const customCounter = existingCounters.find(el => el.classList.contains('hde-hidden-counter-item')) || null;
            const activeCounter = r4Counter || customCounter;

            let watchedCount = 0;
            let countryCount = 0;
            let r4ClassHidden = 0;
            for (const card of cards) {
                if (card.classList.contains('hde-watched-filtered')) watchedCount++;
                if (card.classList.contains('hde-country-filtered')) countryCount++;
                if (card.style.display === 'none' || (typeof card.className === 'string' && R4_COUNTRY_HIDE_CLS_RE.test(card.className))) r4ClassHidden++;
            }
            const curSpanText = activeCounter?.querySelector('.r4-hode-countries-couner span')?.textContent || '';
            const tileFlags = `${r4Counter ? 1 : 0}${customCounter ? 1 : 0}`;
            const containerSig = `${cards.length}|${watchedCount}|${countryCount}|${r4ClassHidden}|${r4HideActive ? 1 : 0}|${isWatchedHide ? 1 : 0}|${isCountryHide ? 1 : 0}|${tileFlags}|${curSpanText}`;
            if (!forceRecount && catalogContainerSigMap.get(container) === containerSig) continue;

            let totalHidden = 0;
            let hiddenByUs = 0;
            for (const card of cards) {
                const byUs = (isWatchedHide && card.classList.contains('hde-watched-filtered')) ||
                    (isCountryHide && card.classList.contains('hde-country-filtered'));
                const hiddenNow = byUs || (window.getComputedStyle && window.getComputedStyle(card).display === 'none');
                if (hiddenNow) totalHidden++;
                if (byUs) hiddenByUs++;
            }

            if (r4Counter && customCounter) {
                counterUpdates.push(() => customCounter.remove());
            }

            const needOurTile = (isWatchedHide || isCountryHide) && hiddenByUs > 0;
            const needTileVisible = totalHidden > 0 && (needOurTile || (r4HideActive && Boolean(r4Counter)));

            if (!needTileVisible) {
                if (customCounter) counterUpdates.push(() => customCounter.remove());
                if (r4Counter && (r4Counter.classList.contains('hde-counter-active') || r4Counter.dataset.hdeMergedCount === '1')) {
                    counterUpdates.push(() => {
                        r4Counter.classList.remove('hde-counter-active');
                        delete r4Counter.dataset.hdeMergedCount;
                        const sp = r4Counter.querySelector('.r4-hode-countries-couner span');
                        if (sp && totalHidden > 0 && sp.textContent !== String(totalHidden)) sp.textContent = String(totalHidden);
                    });
                }
                catalogContainerSigMap.set(container, `${cards.length}|${watchedCount}|${countryCount}|${r4ClassHidden}|${r4HideActive ? 1 : 0}|${isWatchedHide ? 1 : 0}|${isCountryHide ? 1 : 0}|${r4Counter ? 1 : 0}0|${totalHidden || ''}`);
                continue;
            }

            const tooltipText = `Скрыто: ${totalHidden}. Нажмите, чтобы временно показать затемнёнными`;

            if (activeCounter) {
                const span = activeCounter.querySelector('.r4-hode-countries-couner span');
                const needText = span && span.textContent !== String(totalHidden);
                const needActiveCls = activeCounter.classList.contains('hde-counter-active') !== needOurTile;
                const needMergedAttr = (activeCounter.dataset.hdeMergedCount === '1') !== needOurTile;
                const needTitle = activeCounter.title !== tooltipText;
                if (needText || needActiveCls || needMergedAttr || needTitle || activeCounter.dataset.hdeCounterBound !== '1') {
                    counterUpdates.push(() => {
                        if (span && needText) span.textContent = String(totalHidden);
                        activeCounter.classList.toggle('hde-counter-active', needOurTile);
                        if (needOurTile) activeCounter.dataset.hdeMergedCount = '1';
                        else delete activeCounter.dataset.hdeMergedCount;
                        activeCounter.title = tooltipText;
                        bindHiddenCounterClick(activeCounter);
                    });
                }
                const nextTileFlags = r4Counter ? '10' : '01';
                catalogContainerSigMap.set(container, `${cards.length}|${watchedCount}|${countryCount}|${r4ClassHidden}|${r4HideActive ? 1 : 0}|${isWatchedHide ? 1 : 0}|${isCountryHide ? 1 : 0}|${nextTileFlags}|${totalHidden}`);
            } else {
                const refVisible = cards.find(c => window.getComputedStyle(c).display !== 'none') || cards[cards.length - 1];
                const refCover = refVisible && refVisible.querySelector('.b-content__inline_item-cover');
                const w = (refCover && refCover.offsetWidth > 60) ? refCover.offsetWidth : 166;
                const h = (refCover && refCover.offsetHeight > 80) ? refCover.offsetHeight : 250;
                const navEl = container.querySelector(':scope > .b-navigation, :scope > .b-content__inline_more');

                counterUpdates.push(() => {
                    const tile = document.createElement('div');
                    tile.className = 'b-content__inline_item r4-hode-countries-couner-item hde-hidden-counter-item hde-counter-active';
                    tile.style.width = w + 'px';
                    tile.style.height = h + 'px';
                    tile.title = tooltipText;
                    tile.innerHTML = `<div class="b-content__inline_item-cover"><div class="r4-hode-countries-couner"><div>Скрыто<span>${totalHidden}</span></div></div></div>`;
                    bindHiddenCounterClick(tile);
                    if (navEl) container.insertBefore(tile, navEl);
                    else container.appendChild(tile);
                });
                catalogContainerSigMap.set(container, `${cards.length}|${watchedCount}|${countryCount}|${r4ClassHidden}|${r4HideActive ? 1 : 0}|${isWatchedHide ? 1 : 0}|${isCountryHide ? 1 : 0}|01|${totalHidden}`);
            }
        }

        if (counterUpdates.length) runSafeDomUpdate(() => counterUpdates.forEach(fn => fn()));
    }

    const isAnyContinueVisualEnabled = () => Boolean(
        settings.continueIndicators ||
        settings.continuePosterBadges ||
        settings.watchedCatalogMode !== 'off'
    );

    function getCardPostId(card) {
        if (!card) return '';
        if (card.dataset.hdePostId !== undefined) return card.dataset.hdePostId;
        const link = card.querySelector('.b-content__inline_item-link a[href], .b-content__inline_item-cover a[href]');
        const postId = card.getAttribute('data-id') || extractPostIdFromUrl(card.getAttribute('data-url')) || (link && extractPostIdFromUrl(link.getAttribute('href'))) || '';
        card.dataset.hdePostId = String(postId);
        return card.dataset.hdePostId;
    }

    function applyContinueIndicatorsToDom() {
        if (isContinuePage() || !isAnyContinueVisualEnabled() || (!continueRuntime.map && !favoritesRuntime.map)) return false;
        const map = continueRuntime.map || {};
        const favMap = favoritesRuntime.map || {};
        const hideFavOnFavPage = isFavoritesPage();
        const updates = [];

        const getStatus = (postId) => {
            if (!postId) return '';
            const id = String(postId);
            if (map[id]) return map[id].isWatched ? 'watched' : 'watching';
            return (!hideFavOnFavPage && favMap[id]) ? 'favorite' : '';
        };

        const queueStatus = (el, status, catAnchor = null) => {
            if (!el) return;
            if ((el.dataset.hdeContinueStatus || '') === status && (!catAnchor || catStatusIconMatches(catAnchor, status))) return;
            updates.push(() => {
                el.classList.toggle('hde-status-watched', status === 'watched');
                el.classList.toggle('hde-status-watching', status === 'watching' || status === 'favorite');
                el.dataset.hdeContinueStatus = status;
                if (catAnchor) syncCatStatusIcon(catAnchor, status);
            });
        };

        for (const card of document.querySelectorAll('.b-content__inline_item:not(.r4-hode-countries-couner-item):not(.hde-hidden-counter-item)')) {
            const postId = getCardPostId(card);
            const catAnchor = card.querySelector('.b-content__inline_item-cover .cat .entity') || card.querySelector('.b-content__inline_item-cover .cat');
            queueStatus(card, getStatus(postId), catAnchor);
        }

        if (isWatchPage()) {
            const base = getBaseMedia();
            const currentId = (base && base.postId) || extractPostIdFromDom();
            const curStatus = getStatus(currentId);
            queueStatus(document.querySelector('.b-post__title'), curStatus);

            for (const row of document.querySelectorAll('.b-post__partcontent .b-post__partcontent_item')) {
                const rowLink = row.querySelector('.td.title a[href]');
                const rowId = row.classList.contains('current')
                    ? currentId
                    : (extractPostIdFromUrl(row.getAttribute('data-url')) || (rowLink && extractPostIdFromUrl(rowLink.getAttribute('href'))));
                queueStatus(row, getStatus(rowId));
            }
        }

        for (const li of document.querySelectorAll('#search-results .b-search__section_list li')) {
            const a = li.querySelector('a[href]');
            queueStatus(li, getStatus(a && extractPostIdFromUrl(a.getAttribute('href'))));
        }

        for (const item of document.querySelectorAll('.b-seriesupdate__block_list_item')) {
            const a = item.querySelector('.b-seriesupdate__block_list_link[href], a[href]');
            queueStatus(item, getStatus(extractPostIdFromUrl(item.getAttribute('data-url')) || (a && extractPostIdFromUrl(a.getAttribute('href')))));
        }

        if (updates.length) runSafeDomUpdate(() => updates.forEach(fn => fn()));
        syncCatalogFilters(false);
        return true;
    }

    function syncContinueIndicators() {
        if (isContinuePage()) { syncContinueCacheFromCurrentPage(); return true; }
        if (!isAnyContinueVisualEnabled()) { syncCatalogFilters(false); return true; }
        const userId = getCurrentUserId();
        if (!userId) return false;

        if ((continueRuntime.userId && continueRuntime.userId !== userId) || (favoritesRuntime.userId && favoritesRuntime.userId !== userId)) {
            continueRuntime.initialized = favoritesRuntime.initialized = false;
            continueRuntime.map = favoritesRuntime.map = null;
        }

        let needRender = false;
        if (!continueRuntime.initialized) {
            continueRuntime.initialized = true;
            const cached = readJsonCache(CONTINUE_CACHE_PREFIX + userId);
            if (cached && cached.items) { continueRuntime.map = cached.items; needRender = true; }
            fetchContinueMap(false).then(() => applyContinueIndicatorsToDom());
        } else if (continueRuntime.map) {
            needRender = true;
        }

        if (!favoritesRuntime.initialized) {
            favoritesRuntime.initialized = true;
            const favCached = readJsonCache(FAVORITES_CACHE_PREFIX + userId);
            if (favCached && favCached.items) {
                favoritesRuntime.map = favCached.items;
                needRender = true;
            } else if (isFavoritesPage()) {
                const seed = {};
                collectFavoriteIdsFromDocument(document, seed);
                if (Object.keys(seed).length) { favoritesRuntime.map = seed; needRender = true; }
            }
            fetchFavoritesMap(false).then(() => applyContinueIndicatorsToDom());
        } else if (favoritesRuntime.map) {
            needRender = true;
        }

        return needRender ? applyContinueIndicatorsToDom() : false;
    }

    const applyContinueIndicators = (v) => setRootFeature('continueIndicators', 'hde-continue-indicators', v, (on) => { if (on && !isContinuePage()) syncContinueIndicators(); });
    const applyContinuePosterBadges = (v) => setRootFeature('continuePosterBadges', 'hde-continue-posters', v, (on) => { if (on && !isContinuePage()) syncContinueIndicators(); });

    function applyWatchedCatalogMode(mode) {
        settings.watchedCatalogMode = ['off', 'dim', 'hide'].includes(mode) ? mode : 'off';
        watchedCatalogRuntime.tempRevealed = false;
        saveSettings(settings);
        syncCatalogFilterRootClasses();
        const synced = (settings.watchedCatalogMode !== 'off') ? syncContinueIndicators() : false;
        if (!synced) syncCatalogFilters(true);
    }

    function applyWatchedFilterOnlyFeatured(enabled) {
        settings.watchedFilterOnlyFeatured = Boolean(enabled);
        watchedCatalogRuntime.tempRevealed = false;
        saveSettings(settings);
        syncCatalogFilters(true);
    }

    function applyHideCountryKazakhstan(enabled) {
        settings.hideCountryKazakhstan = Boolean(enabled);
        countryFilterRuntime.tempRevealed = false;
        saveSettings(settings);
        syncCatalogFilters(true);
    }

    function applyHideCountryUzbekistan(enabled) {
        settings.hideCountryUzbekistan = Boolean(enabled);
        countryFilterRuntime.tempRevealed = false;
        saveSettings(settings);
        syncCatalogFilters(true);
    }

    // =========================================================================
    // 2.6. ТЕКСТОВЫЙ ВИД РЕЙТИНГА IMDB НА КАРТОЧКАХ
    // =========================================================================
    function findImdbRatingTargetInCard(card) {
        if (!card) return null;
        const existing = card.querySelector('.hde-hi-rate-row');
        if (existing) return { type: 'existing', el: existing };

        const r4Rating = card.querySelector('.b-content__inline_item-link > span.rating');
        if (r4Rating) return { type: 'mark', el: r4Rating };

        const rateTextRe = /^\s*(?:imdb\s*:?\s*)?(?:\d{1,2}(?:[.,]\d)?|—|-|n\/a)\s*(?:\/\s*[\d.,]+\s*[kKmMкКмМ]?)?\s*$/i;
        const hasRateNumRe = /\b\d{1,2}(?:[.,]\d)?\b/;
        const hasGenreTextRe = /[а-яёА-ЯЁ]{3,}/;
        const linkBox = card.querySelector('.b-content__inline_item-link');

        const scopeNodes = [];
        if (linkBox) scopeNodes.push(...linkBox.querySelectorAll('div, span, p'));
        for (const ch of card.children) {
            if (ch !== linkBox && !ch.classList.contains('b-content__inline_item-cover')) {
                scopeNodes.push(ch, ...ch.querySelectorAll('div, span, p'));
            }
        }

        for (let i = scopeNodes.length - 1; i >= 0; i--) {
            const el = scopeNodes[i];
            if (!el || el.classList.contains('hde-imdb-text') || el.classList.contains('b-content__inline_item-prem-label')) continue;
            if (el.querySelector('.b-content__inline_item-prem-label, a[href]')) continue;

            const cls = typeof el.className === 'string' ? el.className : '';
            const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!txt || hasGenreTextRe.test(txt)) continue;

            const hasR4OrImdb = /\br4-/.test(cls) || /\bimdb\b/i.test(cls) || Boolean(el.querySelector('svg, [class*="r4-"], [class*="imdb" i], [alt*="imdb" i], [src*="imdb" i]'));
            if (rateTextRe.test(txt) || (hasR4OrImdb && hasRateNumRe.test(txt))) {
                let row = el;
                while (
                    row.parentElement &&
                    row.parentElement !== linkBox &&
                    row.parentElement !== card &&
                    !row.parentElement.querySelector('a[href]') &&
                    !hasGenreTextRe.test((row.parentElement.textContent || '').replace(/\s+/g, ' ').trim())
                ) {
                    row = row.parentElement;
                }
                return { type: 'mark', el: row };
            }
        }

        if (linkBox) {
            for (const box of linkBox.children) {
                if (box.tagName === 'A') continue;
                const brs = Array.from(box.querySelectorAll('br'));
                if (!brs.length) continue;
                const lastBr = brs[brs.length - 1];
                let afterText = '';
                let hasAfterSvg = false;
                for (let n = lastBr.nextSibling; n; n = n.nextSibling) {
                    if (n.nodeType === 1) {
                        if (n.tagName === 'SVG' || n.querySelector?.('svg, [class*="r4-"], [class*="imdb" i]')) hasAfterSvg = true;
                        afterText += ' ' + (n.textContent || '');
                    } else if (n.nodeType === 3) {
                        afterText += ' ' + (n.nodeValue || '');
                    }
                }
                afterText = afterText.replace(/\s+/g, ' ').trim();
                if ((hasAfterSvg && hasRateNumRe.test(afterText)) || (afterText && rateTextRe.test(afterText))) {
                    return { type: 'wrap-br', parent: box, br: lastBr };
                }
            }
        }
        return null;
    }

    function syncCardRatingsStyle(forceRestyle = false) {
        if (!settings.restyleCardRatings) return;
        const cards = document.querySelectorAll('.b-content__inline_item:not(.r4-hode-countries-couner-item):not(.hde-hidden-counter-item)');
        if (!cards.length) return;

        const fontCache = new WeakMap();
        const getCardTypography = (card) => {
            const container = card.parentElement || document.body;
            let cached = fontCache.get(container);
            if (!cached) {
                const titleLink = card.querySelector('.b-content__inline_item-link > a');
                const metaDiv = card.querySelector('.b-content__inline_item-link > div.misc, .b-content__inline_item-link > div:not(.hde-hi-rate-row)');
                cached = { fontFamily: '', fontSize: '', lineHeight: '' };
                if (window.getComputedStyle) {
                    if (titleLink) cached.fontFamily = window.getComputedStyle(titleLink).fontFamily || '';
                    if (metaDiv) {
                        const metaCs = window.getComputedStyle(metaDiv);
                        cached.fontSize = metaCs.fontSize || '';
                        cached.lineHeight = (metaCs.lineHeight && metaCs.lineHeight !== 'normal') ? metaCs.lineHeight : '';
                    }
                }
                fontCache.set(container, cached);
            }
            return cached;
        };

        const updates = [];
        for (const card of cards) {
            const linkBox = card.querySelector('.b-content__inline_item-link');
            const scanSig = linkBox ? `${card.childElementCount}:${linkBox.childElementCount}:${(linkBox.textContent || '').length}` : '';
            const existingRateRow = card.querySelector('.hde-hi-rate-row');
            const pendingRateNum = Boolean(existingRateRow && existingRateRow.dataset.hdeHasNum !== '1');
            if (!forceRestyle && !pendingRateNum && scanSig && card.dataset.hdeRateScanSig === scanSig) continue;

            const target = findImdbRatingTargetInCard(card);
            if (!target) {
                if (scanSig) card.dataset.hdeRateScanSig = scanSig;
                continue;
            }

            if (target.type === 'existing') {
                const row = target.el;
                const badge = row.querySelector(':scope > .hde-imdb-text');
                if (!forceRestyle && badge && row.dataset.hdeRawRate && row.dataset.hdeHasNum === '1') {
                    if (scanSig) card.dataset.hdeRateScanSig = scanSig;
                    continue;
                }
                const clone = row.cloneNode(true);
                clone.querySelectorAll('.hde-imdb-text').forEach(el => el.remove());
                const rawText = (clone.textContent || '').replace(/\s+/g, ' ').trim();
                if (!rawText || (!forceRestyle && badge && rawText === row.dataset.hdeRawRate)) {
                    if (scanSig) card.dataset.hdeRateScanSig = scanSig;
                    continue;
                }
                const typo = getCardTypography(card);
                updates.push(() => {
                    applyImdbTextBadgeToRow(row, rawText, typo);
                    if (linkBox) card.dataset.hdeRateScanSig = `${card.childElementCount}:${linkBox.childElementCount}:${(linkBox.textContent || '').length}`;
                });
            } else if (target.type === 'mark') {
                const row = target.el;
                const rawText = (row.textContent || '').replace(/\s+/g, ' ').trim();
                if (!rawText) continue;
                const typo = getCardTypography(card);
                updates.push(() => {
                    row.classList.add('hde-hi-rate-row');
                    applyImdbTextBadgeToRow(row, rawText, typo);
                    if (linkBox) card.dataset.hdeRateScanSig = `${card.childElementCount}:${linkBox.childElementCount}:${(linkBox.textContent || '').length}`;
                });
            } else if (target.type === 'wrap-br') {
                const typo = getCardTypography(card);
                updates.push(() => {
                    const wrap = document.createElement('span');
                    wrap.className = 'hde-hi-rate-row hde-wrapped-br';
                    let cur = target.br.nextSibling;
                    target.parent.insertBefore(wrap, target.br);
                    target.br.remove();
                    while (cur) {
                        const next = cur.nextSibling;
                        wrap.appendChild(cur);
                        cur = next;
                    }
                    const rawText = (wrap.textContent || '').replace(/\s+/g, ' ').trim();
                    if (rawText) applyImdbTextBadgeToRow(wrap, rawText, typo);
                    if (linkBox) card.dataset.hdeRateScanSig = `${card.childElementCount}:${linkBox.childElementCount}:${(linkBox.textContent || '').length}`;
                });
            }
        }

        if (updates.length) runSafeDomUpdate(() => updates.forEach(fn => fn()));
    }

    function applyImdbTextBadgeToRow(row, rawText, typo) {
        const withoutLabel = rawText.replace(/imdb\s*:?/gi, '').trim();
        const beforeSlash = withoutLabel.split('/')[0].trim();
        const numMatch = beforeSlash.match(/(\d{1,2}(?:[.,]\d)?)/);
        const scoreStr = numMatch ? numMatch[1].replace(',', '.') : '';
        const scoreColor = scoreStr ? getScoreColor(scoreStr, 10) : '#93a1a8';

        row.dataset.hdeRawRate = rawText;
        row.dataset.hdeHasNum = scoreStr ? '1' : '0';
        let badge = row.querySelector(':scope > .hde-imdb-text');
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'hde-imdb-text';
            row.appendChild(badge);
        }

        if (typo) {
            if (typo.fontFamily) setStyleIfChanged(badge, 'font-family', typo.fontFamily, 'important');
            if (typo.fontSize) setStyleIfChanged(badge, 'font-size', typo.fontSize, 'important');
            if (typo.lineHeight) setStyleIfChanged(badge, 'line-height', typo.lineHeight, 'important');
        }
        setStyleIfChanged(badge, 'font-weight', '400', 'important');
        setStyleIfChanged(badge, 'color', scoreColor || '#93a1a8', 'important');

        badge.title = withoutLabel ? `IMDb: ${withoutLabel}` : 'IMDb';
        badge.textContent = `IMDB: ${scoreStr || '—'}`;

        const card = row.closest('.b-content__inline_item');
        const postId = card && getCardPostId(card);
        if (postId && scoreStr) {
            const votesPart = withoutLabel.includes('/') ? withoutLabel.split('/').slice(1).join('/').trim() : '';
            saveImdbCacheEntry(postId, scoreStr, votesPart);
        }
    }

    const applyRestyleCardRatings = (v) => setRootFeature('restyleCardRatings', 'hde-restyle-ratings', v, (on) => { if (on) syncCardRatingsStyle(true); });

    // =========================================================================
    // 2.7. КЭШ IMDB, СТОЛБЕЦ РЕЙТИНГА И СОРТИРОВКА ПО СТОЛБЦАМ НА /continue/
    // =========================================================================
    function getImdbCache() {
        if (!continueImdbRuntime.cache) {
            const raw = gmGetWithMigration(IMDB_CACHE_KEY, LEGACY_IMDB_CACHE_KEY, {});
            continueImdbRuntime.cache = (raw && typeof raw === 'object') ? raw : {};
        }
        return continueImdbRuntime.cache;
    }

    function readR4ImdbFromLocalStorage(postId) {
        try {
            const raw = localStorage.getItem(String(postId));
            if (!raw || raw[0] !== '{') return null;
            const item = JSON.parse(raw);
            if (!item || !item.value || typeof item.value !== 'object' || !item.expiry || Date.now() > item.expiry) return null;
            if (item.value.rating === undefined) return null;
            const originalTs = Math.max(0, Number(item.expiry) - R4_IMDB_TTL_MS);
            return {
                score: String(item.value.rating || '').replace(',', '.').trim(),
                votes: String(item.value.votes || '').trim(),
                ts: originalTs || Date.now()
            };
        } catch { return null; }
    }

    function flushImdbCache() {
        if (continueImdbRuntime.flushTimer) {
            clearTimeout(continueImdbRuntime.flushTimer);
            continueImdbRuntime.flushTimer = null;
        }
        if (!continueImdbRuntime.dirty || !continueImdbRuntime.cache) return;
        continueImdbRuntime.dirty = false;
        const cache = continueImdbRuntime.cache;
        const keys = Object.keys(cache);
        if (keys.length > 2000) {
            keys.sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0));
            for (let i = 0; i < keys.length - 1700; i++) delete cache[keys[i]];
        }
        gmSet(IMDB_CACHE_KEY, cache);
    }

    function saveImdbCacheEntry(postId, score, votes = '', customTs = null, skipRender = false) {
        if (!postId) return;
        const id = String(postId);
        const cleanScore = String(score || '').replace(',', '.').trim();
        const cleanVotes = String(votes || '').trim();
        const cache = getImdbCache();
        const prev = cache[id];
        const now = Date.now();
        const ts = (typeof customTs === 'number' && customTs > 0) ? customTs : now;

        if (prev && prev.score === cleanScore && (prev.votes || '') === cleanVotes && (now - (prev.ts || 0) < 12 * 3600000)) {
            return;
        }
        cache[id] = { score: cleanScore, votes: cleanVotes, ts };
        continueImdbRuntime.dirty = true;
        if (!continueImdbRuntime.flushTimer) {
            continueImdbRuntime.flushTimer = setTimeout(flushImdbCache, 800);
        }
        if (!skipRender && isContinuePage()) renderContinueImdbForPostId(id);
    }

    function parseImdbFromQuickContent(html) {
        let score = '', votes = '';
        try {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const imdbBox = doc.querySelector('.imdb, [class*="imdb"]');
            if (imdbBox) {
                const valEl = imdbBox.querySelector('b, .bold, strong');
                const m = ((valEl ? valEl.textContent : imdbBox.textContent) || '').match(/(\d{1,2}(?:[.,]\d)?)/);
                if (m) score = m[1].replace(',', '.');
                const vEl = imdbBox.querySelector('i');
                if (vEl) votes = (vEl.textContent || '').replace(/[()]/g, '').trim();
            }
        } catch {}
        if (!score) {
            const m = String(html).match(/IMDb\s*:?\s*(?:<[^>]+>\s*)*(\d{1,2}(?:[.,]\d)?)(?:\s*<\/[^>]+>)?(?:\s*(?:<[^>]+>\s*)*\(([^)]+)\))?/i);
            if (m) {
                score = m[1].replace(',', '.');
                if (m[2]) votes = m[2].replace(/<[^>]+>/g, '').trim();
            }
        }
        return { score, votes };
    }

    async function fetchImdbViaQuickContent(postId) {
        const id = String(postId);
        if (continueImdbRuntime.inFlight.has(id)) return continueImdbRuntime.inFlight.get(id);

        let shouldRetry = false;
        const task = (async () => {
            const res = await fetch('/engine/ajax/quick_content.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'X-Requested-With': 'XMLHttpRequest'
                },
                body: new URLSearchParams({ id, is_touch: '1' }).toString()
            });
            if (res.status === 429 || res.status === 503) {
                continueImdbRuntime.backoffUntil = Date.now() + 2500;
                const nextAttempt = (continueImdbRuntime.retries.get(id) || 0) + 1;
                if (nextAttempt <= 2) {
                    continueImdbRuntime.retries.set(id, nextAttempt);
                    shouldRetry = true;
                    return;
                }
                continueImdbRuntime.retries.delete(id);
                throw new Error('HTTP ' + res.status);
            }
            if (!res.ok) throw new Error('HTTP ' + res.status);
            continueImdbRuntime.retries.delete(id);
            const html = await res.text();
            if (!html || !html.trim()) return;
            const parsed = parseImdbFromQuickContent(html);
            saveImdbCacheEntry(id, parsed.score, parsed.votes);
        })().catch(() => {
            if (isContinuePage()) renderContinueImdbForPostId(id, true);
        }).finally(() => {
            continueImdbRuntime.inFlight.delete(id);
            if (shouldRetry) enqueueContinueImdbFetch(id);
        });

        continueImdbRuntime.inFlight.set(id, task);
        return task;
    }

    function pumpContinueImdbQueue() {
        const now = Date.now();
        if (continueImdbRuntime.backoffUntil > now) {
            if (!continueImdbRuntime.backoffTimer) {
                continueImdbRuntime.backoffTimer = setTimeout(() => {
                    continueImdbRuntime.backoffTimer = null;
                    pumpContinueImdbQueue();
                }, continueImdbRuntime.backoffUntil - now + 50);
            }
            return;
        }
        while (continueImdbRuntime.activeWorkers < 2 && continueImdbRuntime.queue.length > 0) {
            const postId = continueImdbRuntime.queue.shift();
            if (!postId) break;
            continueImdbRuntime.queuedIds.delete(postId);
            continueImdbRuntime.activeWorkers++;
            fetchImdbViaQuickContent(postId).finally(() => {
                setTimeout(() => {
                    continueImdbRuntime.activeWorkers--;
                    pumpContinueImdbQueue();
                }, 140);
            });
        }
    }

    function enqueueContinueImdbFetch(postId) {
        if (!postId) return;
        const id = String(postId);
        if (continueImdbRuntime.inFlight.has(id) || continueImdbRuntime.queuedIds.has(id)) return;
        continueImdbRuntime.queuedIds.add(id);
        continueImdbRuntime.queue.push(id);
        pumpContinueImdbQueue();
    }

    function enqueueAllContinueImdbFetches() {
        if (!isContinuePage() || !settings.continueImdbColumn) return;
        const cache = getImdbCache();
        const now = Date.now();
        for (const row of document.querySelectorAll('.b-videosaves__list_item[id^="videosave-"]')) {
            const link = row.querySelector('.td.title a[href]');
            const id = row.dataset.hdeImdbPostId || (link && extractPostIdFromUrl(link.getAttribute('href')));
            if (!id) continue;
            const cached = cache[id];
            const ttl = (cached && cached.score) ? IMDB_CACHE_TTL_MS : IMDB_EMPTY_TTL_MS;
            if (!cached || (now - (cached.ts || 0) >= ttl)) {
                if (continueImdbRuntime.io) continueImdbRuntime.io.unobserve(row);
                enqueueContinueImdbFetch(id);
            }
        }
    }

    function ensureContinueImdbObserver() {
        if (continueImdbRuntime.io || typeof IntersectionObserver !== 'function') return;
        continueImdbRuntime.io = new IntersectionObserver((entries) => {
            if (!settings.continueImdbColumn || !isContinuePage()) return;
            for (const ent of entries) {
                if (!ent.isIntersecting) continue;
                const row = ent.target;
                continueImdbRuntime.io.unobserve(row);
                const postId = row.dataset.hdeImdbPostId;
                if (postId) enqueueContinueImdbFetch(postId);
            }
        }, { rootMargin: '250px 0px' });
    }

    function ensureContinueImdbCellInRow(row, isHeader = false, refreshStyles = false) {
        if (!row) return null;
        const controlsCell = row.querySelector(':scope > .controls');
        let cell = row.querySelector(':scope > .hde-continue-imdb-col');
        const created = !cell;
        if (!cell) {
            cell = document.createElement('div');
            cell.className = (isHeader ? 'th' : 'td') + ' hde-continue-imdb-col' + (isHeader ? ' hde-continue-imdb-head' : '');
            if (isHeader) cell.textContent = 'IMDB';
            if (controlsCell) controlsCell.insertAdjacentElement('afterend', cell);
            else row.appendChild(cell);
        } else if (controlsCell && cell.previousElementSibling !== controlsCell) {
            controlsCell.insertAdjacentElement('afterend', cell);
        }

        if (created || refreshStyles) {
            const refCell = row.querySelector(isHeader ? ':scope > .th.title, :scope > .th.info, :scope > .th.date' : ':scope > .td.title, :scope > .td.info, :scope > .td.date');
            if (refCell && window.getComputedStyle) {
                const refCs = window.getComputedStyle(refCell);
                if (refCs.fontFamily) setStyleIfChanged(cell, 'font-family', refCs.fontFamily);
                if (refCs.fontSize) setStyleIfChanged(cell, 'font-size', refCs.fontSize);
                if (refCs.lineHeight && refCs.lineHeight !== 'normal') setStyleIfChanged(cell, 'line-height', refCs.lineHeight);

                const ctrlCs = controlsCell ? window.getComputedStyle(controlsCell) : null;
                if (parseFloat(refCs.borderRightWidth) > 0) {
                    if (!ctrlCs || parseFloat(ctrlCs.borderRightWidth) === 0) {
                        setStyleIfChanged(cell, 'border-left', refCs.borderRight);
                    }
                    setStyleIfChanged(cell, 'border-right', refCs.borderRight);
                }
                if (isHeader) {
                    const dateCell = row.querySelector(':scope > .th.date');
                    const dateRadius = dateCell && window.getComputedStyle(dateCell).borderTopLeftRadius;
                    if (dateRadius && parseFloat(dateRadius) > 0) {
                        setStyleIfChanged(cell, 'border-top-right-radius', dateRadius);
                    }
                }
            }
        }
        return cell;
    }

    function renderContinueImdbCell(cell, entry, isLoading = false) {
        if (!cell) return;
        const sig = isLoading ? 'loading' : (entry ? `${entry.score || ''}|${entry.votes || ''}` : 'empty');
        if (cell.dataset.hdeImdbSig === sig) return;
        cell.dataset.hdeImdbSig = sig;

        let span = cell.querySelector(':scope > .hde-continue-imdb-val');
        if (!span) {
            span = document.createElement('span');
            span.className = 'hde-continue-imdb-val';
            cell.textContent = '';
            cell.appendChild(span);
        }

        if (isLoading) {
            span.classList.add('is-muted');
            span.style.removeProperty('color');
            span.textContent = '…';
            span.title = 'Загрузка рейтинга IMDb...';
            return;
        }

        if (entry && entry.score) {
            const color = getScoreColor(entry.score, 10) || '#93a1a8';
            span.classList.remove('is-muted');
            setStyleIfChanged(span, 'color', color, 'important');
            span.textContent = entry.score;
            span.title = entry.votes ? `IMDb: ${entry.score} (${entry.votes})` : `IMDb: ${entry.score}`;
        } else {
            span.classList.add('is-muted');
            span.style.removeProperty('color');
            span.textContent = '—';
            span.title = 'Рейтинг IMDb отсутствует';
        }
    }

    function renderContinueImdbForPostId(postId, failed = false) {
        if (!isContinuePage() || !settings.continueImdbColumn || !postId) return;
        const id = String(postId);
        if (!/^\d+$/.test(id)) return;
        const entry = getImdbCache()[id] || null;
        const rows = document.querySelectorAll(`.b-videosaves__list_item[data-hde-imdb-post-id="${id}"]`);
        if (!rows.length) return;
        runSafeDomUpdate(() => {
            rows.forEach(row => {
                const cell = ensureContinueImdbCellInRow(row, false);
                renderContinueImdbCell(cell, failed && !entry ? null : entry, false);
            });
        });
        if (continueSortRuntime.key === 'imdb') scheduleContinueSortRefresh();
    }

    function parseContinueDateTs(raw) {
        const s = String(raw || '').trim().toLowerCase();
        if (!s) return null;
        const timeM = s.match(/(\d{1,2}):(\d{2})/);
        const hh = timeM ? parseInt(timeM[1], 10) : 0;
        const mm = timeM ? parseInt(timeM[2], 10) : 0;
        if (s.includes('сегодня') || s.includes('сьогодні')) {
            const d = new Date();
            d.setHours(hh, mm, 0, 0);
            return d.getTime();
        }
        if (s.includes('вчера') || s.includes('вчора')) {
            const d = new Date();
            d.setDate(d.getDate() - 1);
            d.setHours(hh, mm, 0, 0);
            return d.getTime();
        }
        const dmy = s.match(/(\d{2})[-./](\d{2})[-./](\d{4})/);
        if (dmy) return new Date(parseInt(dmy[3], 10), parseInt(dmy[2], 10) - 1, parseInt(dmy[1], 10), hh, mm).getTime();
        const ymd = s.match(/(\d{4})[-./](\d{2})[-./](\d{2})/);
        if (ymd) return new Date(parseInt(ymd[1], 10), parseInt(ymd[2], 10) - 1, parseInt(ymd[3], 10), hh, mm).getTime();
        return null;
    }

    function getContinueRowImdbNum(row) {
        const id = row.dataset.hdeImdbPostId || extractPostIdFromUrl(row.querySelector('.td.title a[href]')?.getAttribute('href'));
        const cachedScore = id && getImdbCache()[id]?.score;
        const raw = cachedScore || (row.querySelector(':scope > .hde-continue-imdb-col .hde-continue-imdb-val')?.textContent || '');
        const num = parseFloat(String(raw).replace(',', '.'));
        return isNaN(num) ? null : num;
    }

    function scheduleContinueSortRefresh() {
        if (continueSortRuntime.resortTimer) return;
        continueSortRuntime.resortTimer = setTimeout(() => {
            continueSortRuntime.resortTimer = null;
            if (continueSortRuntime.key === 'imdb') applyContinueTableSort();
        }, 650);
    }

    function applyContinueTableSort() {
        if (!isContinuePage()) return;
        const list = document.querySelector('.b-videosaves__list');
        if (!list) return;

        const { key, dir } = continueSortRuntime;
        const headRows = Array.from(list.querySelectorAll(':scope > .b-videosaves__list_item:not([id^="videosave-"])'))
            .filter(r => r.querySelector(':scope > .th'));
        const rows = Array.from(list.querySelectorAll(':scope > .b-videosaves__list_item[id^="videosave-"]'));
        if (!rows.length) return;

        rows.forEach((r, idx) => {
            if (r.dataset.hdeOrigIdx === undefined) r.dataset.hdeOrigIdx = String(idx);
        });

        const sorted = [...rows];
        const mul = dir === 'asc' ? 1 : -1;

        if (!key || !dir) {
            sorted.sort((a, b) => Number(a.dataset.hdeOrigIdx || 0) - Number(b.dataset.hdeOrigIdx || 0));
        } else if (key === 'date') {
            const tsMap = new Map(sorted.map(r => [r, parseContinueDateTs(r.querySelector('.td.date')?.textContent)]));
            sorted.sort((a, b) => {
                const va = tsMap.get(a), vb = tsMap.get(b);
                if (va === null && vb === null) return Number(a.dataset.hdeOrigIdx) - Number(b.dataset.hdeOrigIdx);
                if (va === null) return 1;
                if (vb === null) return -1;
                if (va !== vb) return (va - vb) * mul;
                return Number(a.dataset.hdeOrigIdx) - Number(b.dataset.hdeOrigIdx);
            });
        } else if (key === 'title') {
            const titleMap = new Map(sorted.map(r => [r, ((r.querySelector('.td.title a') || r.querySelector('.td.title'))?.textContent || '').trim()]));
            sorted.sort((a, b) => {
                const cmp = titleMap.get(a).localeCompare(titleMap.get(b), 'ru', { numeric: true, sensitivity: 'base' });
                return cmp !== 0 ? cmp * mul : Number(a.dataset.hdeOrigIdx) - Number(b.dataset.hdeOrigIdx);
            });
        } else if (key === 'imdb') {
            const scoreMap = new Map(sorted.map(r => [r, getContinueRowImdbNum(r)]));
            sorted.sort((a, b) => {
                const va = scoreMap.get(a), vb = scoreMap.get(b);
                if (va === null && vb === null) return Number(a.dataset.hdeOrigIdx) - Number(b.dataset.hdeOrigIdx);
                if (va === null) return 1;
                if (vb === null) return -1;
                if (va !== vb) return (va - vb) * mul;
                return Number(a.dataset.hdeOrigIdx) - Number(b.dataset.hdeOrigIdx);
            });
        }

        runSafeDomUpdate(() => {
            for (const hr of headRows) {
                hr.querySelectorAll(':scope > .th.hde-sortable-th').forEach(th => {
                    const active = key && th.dataset.hdeSort === key;
                    th.classList.toggle('hde-sort-asc', Boolean(active && dir === 'asc'));
                    th.classList.toggle('hde-sort-desc', Boolean(active && dir === 'desc'));
                });
            }
            const anchor = headRows.length ? headRows[headRows.length - 1] : null;
            const frag = document.createDocumentFragment();
            sorted.forEach(r => frag.appendChild(r));
            if (anchor) anchor.parentNode.insertBefore(frag, anchor.nextSibling);
            else list.appendChild(frag);
        });
    }

    function syncContinueSorting() {
        if (!isContinuePage()) return;
        const list = document.querySelector('.b-videosaves__list');
        if (!list) return;

        const updates = [];
        let rowIdx = 0;
        for (const r of list.querySelectorAll(':scope > .b-videosaves__list_item[id^="videosave-"]')) {
            if (r.dataset.hdeOrigIdx === undefined) {
                const i = rowIdx;
                updates.push(() => { r.dataset.hdeOrigIdx = String(i); });
            }
            rowIdx++;
        }

        for (const headRow of list.querySelectorAll(':scope > .b-videosaves__list_item:not([id^="videosave-"])')) {
            if (!headRow.querySelector(':scope > .th')) continue;
            const defs = [
                [':scope > .th.date', 'date', 'Сортировать по дате'],
                [':scope > .th.title', 'title', 'Сортировать по названию'],
                [':scope > .th.hde-continue-imdb-col', 'imdb', 'Сортировать по рейтингу IMDb']
            ];
            for (const [sel, sortKey, titleTxt] of defs) {
                const th = headRow.querySelector(sel);
                if (!th) continue;
                const want = Boolean(settings.continueSortEnabled && (sortKey !== 'imdb' || settings.continueImdbColumn));
                if (th.classList.contains('hde-sortable-th') !== want || (want && th.dataset.hdeSort !== sortKey)) {
                    updates.push(() => {
                        th.classList.toggle('hde-sortable-th', want);
                        if (want) {
                            th.dataset.hdeSort = sortKey;
                            th.title = titleTxt;
                        } else {
                            delete th.dataset.hdeSort;
                            th.classList.remove('hde-sort-asc', 'hde-sort-desc');
                            if (th.title === titleTxt) th.removeAttribute('title');
                        }
                    });
                }
            }
        }
        if (updates.length) runSafeDomUpdate(() => updates.forEach(fn => fn()));

        if (continueSortRuntime.boundList !== list) {
            continueSortRuntime.boundList = list;
            list.addEventListener('click', (e) => {
                if (!settings.continueSortEnabled) return;
                const th = e.target?.closest?.('.th.hde-sortable-th');
                if (!th || !list.contains(th)) return;
                const key = th.dataset.hdeSort;
                if (!key || (key === 'imdb' && !settings.continueImdbColumn)) return;

                const defaultDir = key === 'title' ? 'asc' : 'desc';
                const altDir = defaultDir === 'asc' ? 'desc' : 'asc';
                if (continueSortRuntime.key !== key) {
                    continueSortRuntime.key = key;
                    continueSortRuntime.dir = defaultDir;
                } else if (continueSortRuntime.dir === defaultDir) {
                    continueSortRuntime.dir = altDir;
                } else {
                    continueSortRuntime.key = null;
                    continueSortRuntime.dir = null;
                }

                if (continueSortRuntime.key === 'imdb') enqueueAllContinueImdbFetches();
                applyContinueTableSort();
            });
        }
    }

    function syncContinueImdbColumn(refreshStyles = false) {
        if (!isContinuePage()) return;
        if (settings.continueImdbColumn) {
            const list = document.querySelector('.b-videosaves__list');
            if (!list) return;

            ensureContinueImdbObserver();
            const cache = getImdbCache();
            const now = Date.now();
            const updates = [];
            const toObserve = [];

            for (const headRow of list.querySelectorAll(':scope > .b-videosaves__list_item:not([id^="videosave-"])')) {
                if (!headRow.querySelector(':scope > .th')) continue;
                if (refreshStyles || !headRow.querySelector(':scope > .hde-continue-imdb-col')) {
                    updates.push(() => ensureContinueImdbCellInRow(headRow, true, refreshStyles));
                }
            }

            for (const row of list.querySelectorAll('.b-videosaves__list_item[id^="videosave-"]')) {
                const link = row.querySelector('.td.title a[href]');
                const postId = link && extractPostIdFromUrl(link.getAttribute('href'));
                if (!postId) continue;

                const id = String(postId);
                let cached = cache[id] || null;
                if (!cached) {
                    const fromR4 = readR4ImdbFromLocalStorage(id);
                    if (fromR4) {
                        cached = fromR4;
                        saveImdbCacheEntry(id, fromR4.score, fromR4.votes, fromR4.ts, true);
                    }
                }
                const ttl = (cached && cached.score) ? IMDB_CACHE_TTL_MS : IMDB_EMPTY_TTL_MS;
                const isFresh = Boolean(cached && (now - (cached.ts || 0) < ttl));
                const existingCell = row.querySelector(':scope > .hde-continue-imdb-col');

                if (refreshStyles || !existingCell || row.dataset.hdeImdbPostId !== id || (cached && existingCell.dataset.hdeImdbSig === 'loading')) {
                    updates.push(() => {
                        row.dataset.hdeImdbPostId = id;
                        const cell = ensureContinueImdbCellInRow(row, false, refreshStyles);
                        renderContinueImdbCell(cell, cached, !cached);
                    });
                }

                if (!isFresh && row.dataset.hdeImdbObserved !== id) {
                    row.dataset.hdeImdbObserved = id;
                    row.dataset.hdeImdbPostId = id;
                    toObserve.push(row);
                }
            }

            if (updates.length) runSafeDomUpdate(() => updates.forEach(fn => fn()));
            if (toObserve.length) {
                if (continueImdbRuntime.io) toObserve.forEach(row => continueImdbRuntime.io.observe(row));
                else toObserve.forEach(row => enqueueContinueImdbFetch(row.dataset.hdeImdbPostId));
            }
        }
        syncContinueSorting();
    }

    const applyContinueImdbColumn = (v) => setRootFeature('continueImdbColumn', 'hde-continue-imdb', v, (on) => {
        if (!on && continueSortRuntime.key === 'imdb') {
            continueSortRuntime.key = null;
            continueSortRuntime.dir = null;
            applyContinueTableSort();
        }
        syncContinueImdbColumn(true);
    });

    const applyContinueSortEnabled = (v) => setRootFeature('continueSortEnabled', 'hde-continue-sort', v, (on) => {
        if (!on) {
            continueSortRuntime.key = null;
            continueSortRuntime.dir = null;
            applyContinueTableSort();
        }
        syncContinueSorting();
    });

    // =========================================================================
    // 2.8. СТИЛИЗАЦИЯ РЕЙТИНГА В СПИСКЕ ФРАНШИЗ (БЕЗ ПРЯМОУГОЛЬНИКА)
    // =========================================================================
    function syncFranchiseRatingsStyle(forceRestyle = false) {
        if (!settings.restyleFranchiseRatings || !isWatchPage()) return;
        const rows = document.querySelectorAll('.b-post__partcontent .b-post__partcontent_item');
        if (!rows.length) return;

        let sharedTitleCs = null;
        const updates = [];
        for (const row of rows) {
            const ratingEl = row.querySelector('.td.rating i');
            if (!ratingEl) continue;

            const rawText = (ratingEl.textContent || '').trim();
            const numMatch = rawText.match(/(\d{1,2}(?:[.,]\d{1,2})?)/);
            const scoreStr = numMatch ? numMatch[1].replace(',', '.') : '';
            if (!scoreStr || (!forceRestyle && ratingEl.dataset.hdeFrScore === scoreStr)) continue;

            if (!sharedTitleCs && window.getComputedStyle) {
                const titleEl = row.querySelector('.td.title a') || row.querySelector('.td.title');
                if (titleEl) sharedTitleCs = window.getComputedStyle(titleEl);
            }
            const color = getScoreColor(scoreStr, 10);
            const fontFamily = sharedTitleCs?.fontFamily || '';
            const fontSize = sharedTitleCs?.fontSize || '';
            const lineHeight = (sharedTitleCs?.lineHeight && sharedTitleCs.lineHeight !== 'normal') ? sharedTitleCs.lineHeight : '';

            updates.push(() => {
                ratingEl.dataset.hdeFrScore = scoreStr;
                if (color) setStyleIfChanged(ratingEl, '--hde-fr-color', color);
                if (fontFamily) setStyleIfChanged(ratingEl, '--hde-fr-font-family', fontFamily);
                if (fontSize) setStyleIfChanged(ratingEl, '--hde-fr-font-size', fontSize);
                if (lineHeight) setStyleIfChanged(ratingEl, '--hde-fr-line-height', lineHeight);
            });
        }

        if (updates.length) runSafeDomUpdate(() => updates.forEach(fn => fn()));
    }

    const applyRestyleFranchiseRatings = (v) => setRootFeature('restyleFranchiseRatings', 'hde-restyle-franchise-ratings', v, (on) => {
        if (on) syncFranchiseRatingsStyle(true);
    });

    // =========================================================================
    // 3–6. ШАПКА, ЛОГОТИП, КНОПКА НАСТРОЕК, ТЁМНАЯ ТЕМА И «ПОПУЛЯРНЫЕ»
    // =========================================================================
    function syncHeaderSpacer() {
        const fixedWrap = document.getElementById('hde-header-fixed');
        const spacer = document.getElementById('hde-header-spacer');
        const topHead = document.getElementById('top-head');
        if (!fixedWrap || !spacer) return;

        let targetBg = '';
        if (window.getComputedStyle && topHead) {
            const headBg = window.getComputedStyle(topHead).backgroundColor;
            const bodyBg = document.body ? window.getComputedStyle(document.body).backgroundColor : '';
            const isOpaque = (c) => c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent';
            targetBg = isOpaque(headBg) ? headBg : (isOpaque(bodyBg) ? bodyBg : '');
        }
        const wrapH = fixedWrap.offsetHeight;
        const targetHeight = settings.fixedHeader ? (wrapH > 0 ? wrapH + 'px' : '') : '0px';
        const bgChg = Boolean(targetBg && fixedWrap.style.backgroundColor !== targetBg);
        const hChg = Boolean(targetHeight && spacer.style.height !== targetHeight);
        if (!bgChg && !hChg) return;
        runSafeDomUpdate(() => {
            if (bgChg) fixedWrap.style.backgroundColor = targetBg;
            if (hChg) {
                spacer.style.height = targetHeight;
                if (wrapH > 0) setStyleIfChanged(document.documentElement, '--hde-header-h', wrapH + 'px');
            }
        });
    }

    function installUnifiedHeader() {
        const topHead = document.getElementById('top-head'), topNav = document.getElementById('top-nav');
        if (!topHead || !topNav) return;
        let fixedWrap = document.getElementById('hde-header-fixed');
        if (!fixedWrap) {
            runSafeDomUpdate(() => {
                const parent = topHead.parentNode;
                fixedWrap = document.createElement('div');
                fixedWrap.id = 'hde-header-fixed';
                const spacer = document.createElement('div');
                spacer.id = 'hde-header-spacer';
                parent.insertBefore(fixedWrap, topHead);
                fixedWrap.append(topHead, topNav);
                parent.insertBefore(spacer, fixedWrap.nextSibling);
            });
            if (typeof ResizeObserver === 'function' && !headerResizeObserver) {
                headerResizeObserver = new ResizeObserver(() => syncHeaderSpacer());
                headerResizeObserver.observe(fixedWrap);
            }
            syncHeaderSpacer();
        }
    }

    const applyFixedHeader = (v) => setRootFeature('fixedHeader', 'hde-fixed-header', v, () => { installUnifiedHeader(); syncHeaderSpacer(); });
    const applyLogoLeft = (v) => setRootFeature('logoLeft', 'hde-logo-left', v, syncHeaderSpacer);

    function moveSettingsButtonToThemeSlot() {
        const settingsBtn = document.querySelector('#top-head .r4-settings');
        const themeSwitcher = document.querySelector('#top-head .b-theme__switcher');
        if (!settingsBtn || !themeSwitcher || !themeSwitcher.parentNode) return;
        if (settingsBtn.previousElementSibling !== themeSwitcher || !settingsBtn.classList.contains('hde-moved-settings')) {
            runSafeDomUpdate(() => {
                settingsBtn.classList.add('hde-moved-settings');
                themeSwitcher.insertAdjacentElement('afterend', settingsBtn);
            });
        }
    }

    const isDarkThemeActive = () => (document.body ? document.body.classList.contains('b-theme__template__night') : true);

    function applyDarkTheme(enabled) {
        const wantDark = Boolean(enabled);
        if (wantDark === isDarkThemeActive()) return;
        const nativeSw = document.querySelector('#top-head .b-theme__switcher .tumbler__wrapper, #top-head .b-theme__switcher .tumbler, #top-head .b-theme__switcher');
        if (nativeSw) nativeSw.click();
        else if (document.body) runSafeDomUpdate(() => document.body.classList.toggle('b-theme__template__night', wantDark));
        requestAnimationFrame(() => { syncHeaderSpacer(); syncPopularLinksLayout(); });
    }

    function syncPopularLinksLayout() {
        const box = document.getElementById('hde-tophead-popular');
        const contwatchEl = document.querySelector('#top-head .b-tophead__contwatch');
        const favsEl = document.querySelector('#top-head .b-tophead__favs');
        const refEl = contwatchEl || favsEl || document.querySelector('#top-head .b-tophead__profile');
        if (!box) return;

        runSafeDomUpdate(() => {
            if (!settings.popularLinks || document.body?.classList.contains('r4-content-size-mobile')) {
                if (contwatchEl) contwatchEl.style.removeProperty('margin-left');
                return;
            }
            if (refEl && window.getComputedStyle) {
                const cs = window.getComputedStyle(refEl);
                setStyleIfChanged(box, 'font-family', cs.fontFamily, 'important');
                setStyleIfChanged(box, 'font-size', cs.fontSize, 'important');
                setStyleIfChanged(box, 'font-weight', cs.fontWeight, 'important');
                if (cs.lineHeight && cs.lineHeight !== 'normal') setStyleIfChanged(box, 'line-height', cs.lineHeight, 'important');
                setStyleIfChanged(box, 'padding-top', cs.paddingTop, 'important');
                setStyleIfChanged(box, 'padding-bottom', cs.paddingBottom, 'important');
                setStyleIfChanged(box, 'margin-top', cs.marginTop, 'important');
                setStyleIfChanged(box, 'color', cs.color, 'important');
            }
            if (contwatchEl && favsEl) {
                const gap = Math.round(favsEl.getBoundingClientRect().left - contwatchEl.getBoundingClientRect().right);
                if (gap > 0) {
                    setStyleIfChanged(contwatchEl, 'margin-left', '0px', 'important');
                    setStyleIfChanged(box, 'margin-right', gap + 'px', 'important');
                }
            }
        });
    }

    function installPopularLinks() {
        if (document.getElementById('hde-tophead-popular')) return;
        const rightBox = document.querySelector('#top-head .b-tophead-right');
        const refEl = document.querySelector('#top-head .b-tophead__contwatch, #top-head .b-tophead__favs, #top-head .b-tophead__profile');
        const fallback = document.querySelector('#top-head .b-tophead');
        if (!rightBox && !fallback) return;

        runSafeDomUpdate(() => {
            const box = document.createElement('div');
            box.id = 'hde-tophead-popular';
            box.className = 'hde-tophead-popular';
            box.innerHTML = 'Популярные <a href="/?filter=watching&genre=1">фильмы</a>, <a href="/?filter=watching&genre=2">сериалы</a>, <a href="/?filter=watching&genre=3">мультфильмы</a>';
            if (rightBox && refEl) rightBox.insertBefore(box, refEl);
            else if (fallback) fallback.appendChild(box);
        });
        syncPopularLinksLayout();
    }

    const applyPopularLinks = (v) => setRootFeature('popularLinks', 'hde-popular-links', v, () => { installPopularLinks(); syncPopularLinksLayout(); });

    // =========================================================================
    // 7. КНОПКИ «ИСТОРИЯ ПРОСМОТРА» И «ПОСМОТРЕТЬ ПОЗЖЕ», ЗАКЛАДКИ, КОПИРОВАНИЕ
    // =========================================================================
    function clearCopyFeedback(el) {
        if (!el) return;
        if (el._hdeCopyTimer) {
            clearTimeout(el._hdeCopyTimer);
            el._hdeCopyTimer = null;
        }
        if (el.classList.contains('hde-copy-feedback') || el.dataset.hdeCopied !== undefined) {
            runSafeDomUpdate(() => {
                el.classList.remove('hde-copy-feedback');
                delete el.dataset.hdeCopied;
            });
        }
    }

    function showCopyFeedback(el, label = '✓ Ссылка скопирована') {
        if (!el) return;
        if (el._hdeCopyTimer) clearTimeout(el._hdeCopyTimer);
        runSafeDomUpdate(() => {
            el.dataset.hdeCopied = label;
            el.classList.add('hde-copy-feedback');
        });
        el._hdeCopyTimer = setTimeout(() => {
            el._hdeCopyTimer = null;
            runSafeDomUpdate(() => {
                el.classList.remove('hde-copy-feedback');
                delete el.dataset.hdeCopied;
            });
        }, 1800);
    }

    function installTitleCopyLink() {
        if (!isWatchPage() || document.readyState === 'loading') return;
        const h1 = document.querySelector('.b-post__title h1');
        const origEl = document.querySelector('.b-post__origtitle');

        if (h1) {
            if (!settings.copyTitleLink) {
                clearCopyFeedback(h1);
                if (h1.dataset.hdeOrigH1 && h1.querySelector('a.hde-title-copy-link')) {
                    runSafeDomUpdate(() => { h1.textContent = h1.dataset.hdeOrigH1; });
                }
            } else {
                const existingLink = h1.querySelector(':scope > a.hde-title-copy-link');
                if (!existingLink) {
                    const rawTitle = (h1.dataset.hdeOrigH1 || h1.textContent || '').trim();
                    if (rawTitle) {
                        runSafeDomUpdate(() => {
                            h1.dataset.hdeOrigH1 = rawTitle;
                            const a = document.createElement('a');
                            a.className = 'hde-title-copy-link';
                            a.href = location.href;
                            a.title = 'Клик — скопировать ссылку на страницу';
                            a.textContent = rawTitle;

                            a.addEventListener('click', (e) => {
                                if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                if (window.getSelection && window.getSelection().toString().trim()) {
                                    e.preventDefault();
                                    return;
                                }
                                e.preventDefault();
                                copyTextToClipboard(location.href).then((ok) => {
                                    if (ok) showCopyFeedback(h1, '✓ Ссылка скопирована');
                                });
                            });

                            h1.textContent = '';
                            h1.appendChild(a);
                        });
                    }
                } else if (existingLink.href !== location.href) {
                    runSafeDomUpdate(() => { existingLink.href = location.href; });
                }
            }
        }

        if (origEl) {
            if (!settings.copyOrigTitle) {
                clearCopyFeedback(origEl);
                if (origEl.classList.contains('hde-orig-copyable')) {
                    runSafeDomUpdate(() => {
                        origEl.classList.remove('hde-orig-copyable');
                        if (origEl.title === 'Клик — скопировать оригинальное название') origEl.removeAttribute('title');
                    });
                }
            } else {
                if (!origEl.classList.contains('hde-orig-copyable')) {
                    runSafeDomUpdate(() => {
                        origEl.classList.add('hde-orig-copyable');
                        origEl.title = 'Клик — скопировать оригинальное название';
                    });
                }
                if (!origEl.dataset.hdeOrigBound) {
                    origEl.dataset.hdeOrigBound = '1';
                    origEl.addEventListener('click', () => {
                        if (!settings.copyOrigTitle) return;
                        if (window.getSelection && window.getSelection().toString().trim()) return;
                        const txt = (origEl.textContent || '').trim();
                        if (!txt) return;
                        const base = getBaseMedia();
                        const payload = (base && base.primaryYear && !txt.includes(String(base.primaryYear)))
                            ? `${txt} (${base.primaryYear})`
                            : txt;
                        copyTextToClipboard(payload).then((ok) => {
                            if (ok) showCopyFeedback(origEl, '✓ Скопировано');
                        });
                    });
                }
            }
        }
    }

    const applyCopyTitleLink = (v) => setRootFeature('copyTitleLink', 'hde-copy-title-link', v, installTitleCopyLink);
    const applyCopyOrigTitle = (v) => setRootFeature('copyOrigTitle', 'hde-copy-orig-title', v, installTitleCopyLink);

    function normalizeFavoriteButtonText() {
        if (!isWatchPage()) return;
        const favBtn = document.querySelector(
            '.b-post__actions .b-sideactions__fav button.add-favorite, .b-post__actions .b-sideactions__fav [id^="fav-id-"] button'
        );
        if (!favBtn) return;

        const rawText = (favBtn.textContent || '').trim();
        let nextText = null;
        const countMatch = rawText.match(/Находится в (?:закладках|коллекциях)\s*\(\s*в\s*(\d+)\s*раздел/i);
        if (countMatch) nextText = `В закладках (${countMatch[1]})`;
        else if (/^Добавить к себе в (?:коллекцию|закладки)/i.test(rawText)) nextText = 'В закладки';

        const effectiveText = nextText || rawText;
        const isSaved = favBtn.classList.contains('btn-primary') || /^В закладках\s*\(\d+\)/i.test(effectiveText);
        const textChanged = Boolean(nextText && rawText !== nextText);
        const classChanged = favBtn.classList.contains('hde-fav-saved') !== isSaved;

        if (textChanged || classChanged) {
            runSafeDomUpdate(() => {
                if (textChanged) favBtn.textContent = nextText;
                favBtn.classList.toggle('hde-fav-saved', isSaved);
            });
        }

        const base = getBaseMedia();
        const currentPostId = (base && base.postId) || extractPostIdFromDom();
        if (currentPostId) updateFavoritesCacheEntry(currentPostId, isSaved);
    }

    function updateHeaderSavesCount(count) {
        if (count === undefined || count === null || count === '') return;
        const el = document.getElementById('saves-count');
        if (el && el.textContent !== String(count)) {
            runSafeDomUpdate(() => { el.textContent = String(count); });
        }
    }

    function syncWatchHistoryButtonState() {
        const btn = watchHistoryRuntime.btn || document.getElementById('hde-watch-history-btn');
        if (!btn) return;
        watchHistoryRuntime.btn = btn;
        const active = Boolean(settings.watchHistoryRecording);
        const nextTitle = active
            ? 'Запись истории просмотра включена: при запуске видео в Rezka и HDrezka Extended прогресс сохраняется в «Досмотреть». Нажмите, чтобы отключить'
            : 'Запись истории просмотра отключена: запуск видео в Rezka и HDrezka Extended не сохраняется в «Досмотреть». Нажмите, чтобы включить';

        if (btn.classList.contains('is-active') !== active || btn.title !== nextTitle || btn.getAttribute('aria-pressed') !== String(active)) {
            runSafeDomUpdate(() => {
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', String(active));
                btn.title = nextTitle;
            });
        }
    }

    function installWatchHistoryAction() {
        if (!isWatchPage() || document.readyState === 'loading') return;
        installRezkaHistoryInterceptor();
        if (!settings.watchHistoryBtnEnabled) return;

        const existingBtn = document.getElementById('hde-watch-history-btn');
        if (existingBtn) {
            watchHistoryRuntime.btn = existingBtn;
            syncWatchHistoryButtonState();
            return;
        }

        const row = document.querySelector('table.b-post__actions tr');
        if (!row) return;

        const td = document.createElement('td');
        td.className = 'hde-actions-history-cell';
        const holder = document.createElement('div');
        holder.className = 'b-sideactions__history';
        const btn = document.createElement('button');
        btn.id = 'hde-watch-history-btn';
        btn.type = 'button';
        btn.className = 'btn btn-helper hde-watch-history-btn';
        btn.textContent = 'История просмотра';

        btn.addEventListener('click', () => {
            applyWatchHistoryRecording(!settings.watchHistoryRecording);
        });

        holder.appendChild(btn);
        td.appendChild(holder);
        watchHistoryRuntime.btn = btn;

        const laterCell = row.querySelector('.hde-actions-later-cell');
        runSafeDomUpdate(() => {
            if (laterCell) row.insertBefore(td, laterCell);
            else row.appendChild(td);
        });
        syncWatchHistoryButtonState();
    }

    const applyWatchHistoryBtnEnabled = (v) => setRootFeature('watchHistoryBtnEnabled', 'hde-watch-history', v, (on) => {
        if (on) installWatchHistoryAction();
    });

    function applyWatchHistoryRecording(enabled) {
        settings.watchHistoryRecording = Boolean(enabled);
        saveSettings(settings);
        syncWatchHistoryRootAttr();
        syncWatchHistoryButtonState();

        if (!settings.watchHistoryRecording) {
            if (extPlayerRuntime.saveSync.debounceTimer) {
                clearTimeout(extPlayerRuntime.saveSync.debounceTimer);
                extPlayerRuntime.saveSync.debounceTimer = null;
            }
        } else if (
            settings.extPlayerAutoSaveContinue &&
            extPlayerRuntime.installed &&
            extPlayerRuntime.activeTab === 'ext' &&
            extPlayerRuntime.progress.playing
        ) {
            scheduleExtPlayerWatchSave(600);
        }

        if (isCustomSectionOpen) syncCustomMenuStates();
    }

    function pickSafeDefaultTranslatorId(base) {
        const activeTr = document.querySelector('.b-translator__item.active:not(.hde-translator-item)[data-translator_id]');
        if (activeTr && activeTr.getAttribute('data-translator_id')) {
            return activeTr.getAttribute('data-translator_id');
        }
        if (extPlayerRuntime.lastActiveNativeItem && extPlayerRuntime.lastActiveNativeItem.getAttribute('data-translator_id')) {
            return extPlayerRuntime.lastActiveNativeItem.getAttribute('data-translator_id');
        }
        if (base && base.defaultTranslatorId) {
            return String(base.defaultTranslatorId);
        }
        const nativeItems = Array.from(document.querySelectorAll('.b-translator__item[data-translator_id]'))
            .filter(el => el.id !== 'hde-translator-ext');
        const ruNonSub = nativeItems.find(el => {
            const lbl = (el.getAttribute('title') || el.textContent || '').trim();
            const isUa = detectUaTranslator(lbl, el);
            const isSub = /(?<![а-яёіїєґa-z0-9])(?:суб|sub|subs|subtitles?|субтитр[а-яё]*|оригинал[а-яё]*|orig)(?![а-яёіїєґa-z0-9])/i.test(lbl);
            return !isUa && !isSub;
        });
        return (ruNonSub || nativeItems[0])?.getAttribute('data-translator_id') || 1;
    }

    function getRezkaWatchParams(isSeries) {
        const base = getBaseMedia();
        const postId = (base && base.postId) || extractPostIdFromDom();
        const useExtPlayer = Boolean(extPlayerRuntime.installed && extPlayerRuntime.activeTab === 'ext');
        const tp = extPlayerRuntime.progress;
        const savedEntry = (postId && continueRuntime.map) ? continueRuntime.map[String(postId)] : null;

        const translatorId = (useExtPlayer && settings.extPlayerSyncTranslator && tp.matchedTranslatorId) || pickSafeDefaultTranslatorId(base);

        let season = isSeries ? ((savedEntry && savedEntry.season > 0 ? savedEntry.season : 0) || (base && base.season) || 1) : 0;
        let episode = isSeries ? ((savedEntry && savedEntry.episode > 0 ? savedEntry.episode : 0) || (base && base.episode) || 1) : 0;
        if (isSeries) {
            if (useExtPlayer && tp.season > 0) {
                season = tp.season;
            } else if (!savedEntry || !savedEntry.season) {
                const sEl = document.querySelector('.b-simple_season__item.active, .b-simple_season__item');
                if (sEl && sEl.getAttribute('data-tab_id')) season = parseInt(sEl.getAttribute('data-tab_id'), 10) || season;
            }
            if (useExtPlayer && tp.episode > 0) {
                episode = tp.episode;
            } else if (!savedEntry || !savedEntry.episode) {
                const eEl = document.querySelector('.b-simple_episode__item.active, .b-simple_episode__item');
                if (eEl && eEl.getAttribute('data-episode_id')) episode = parseInt(eEl.getAttribute('data-episode_id'), 10) || episode;
            }
        }
        return { post_id: postId, translator_id: translatorId, season, episode };
    }

    const getContinueRowInfo = (postId, force = false) =>
        fetchContinueMap(force).then(map => {
            const e = map && map[String(postId)];
            return e ? { rowId: e.rowId, isWatched: e.isWatched } : null;
        });

    function ensureContinueRowId(postId, state) {
        if (state.rowId) return Promise.resolve(state.rowId);
        return getContinueRowInfo(postId, true).then(info => {
            if (!info || !info.rowId) throw new Error('Row ID not found');
            state.rowId = info.rowId;
            return info.rowId;
        });
    }

    function postContinueSaveAction(endpoints, rowId) {
        const body = new URLSearchParams({ id: String(rowId) }).toString();
        const tryNext = (idx) => {
            if (idx >= endpoints.length) return Promise.reject(new Error('All endpoints failed'));
            return fetch(endpoints[idx], {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                body
            })
                .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
                .then(res => { if (res && res.success !== false) return res; throw new Error('Action failed'); })
                .catch(() => tryNext(idx + 1));
        };
        return tryNext(0);
    }

    function installWatchLaterAction() {
        if (!isWatchPage() || document.readyState === 'loading') return;
        normalizeFavoriteButtonText();
        if (!settings.watchLaterEnabled || document.getElementById('hde-watch-later-btn')) return;

        const row = document.querySelector('table.b-post__actions tr');
        if (!row) return;

        const movie = getBaseMedia();
        const isSeries = movie ? movie.isSeries : /^\/series\//.test(location.pathname);
        const state = { step: 0, rowId: null, busy: false, errorTimer: null };

        const td = document.createElement('td');
        td.className = 'hde-actions-later-cell';
        const holder = document.createElement('div');
        holder.className = 'b-sideactions__later';
        const btn = document.createElement('button');
        btn.id = 'hde-watch-later-btn';
        btn.type = 'button';
        btn.className = 'btn btn-helper hde-watch-later-btn';
        btn.textContent = 'Посмотреть позже';
        btn.title = 'Нажмите, чтобы добавить в список «Досмотреть» (/continue/)';

        const formatSavedTooltip = () => {
            const tp = extPlayerRuntime.progress;
            const parts = [];
            if (isSeries) {
                const p = getRezkaWatchParams(true);
                if (p.season > 0 && p.episode > 0) parts.push(`${p.season} сезон, ${p.episode} серия`);
            }
            if (settings.extPlayerSyncTranslator && tp.matchedTranslatorLabel) {
                parts.push(tp.matchedTranslatorLabel);
            }
            const suffix = parts.length ? ` (${parts.join(' · ')})` : '';
            return `В списке «Досмотреть»${suffix}. Нажмите, чтобы отметить как просмотренное`;
        };

        const renderBtnState = () => runSafeDomUpdate(() => {
            if (state.errorTimer) { clearTimeout(state.errorTimer); state.errorTimer = null; }
            state.busy = false;
            btn.disabled = false;
            btn.classList.remove('is-saved', 'is-watched', 'is-error');
            if (state.step === 1) {
                btn.classList.add('is-saved');
                btn.textContent = 'Посмотреть позже';
                btn.title = formatSavedTooltip();
            } else if (state.step === 2) {
                btn.classList.add('is-watched');
                btn.textContent = 'Просмотрено';
                btn.title = 'Нажмите, чтобы удалить из просмотренного (сбросить статус)';
            } else {
                btn.textContent = 'Посмотреть позже';
                btn.title = 'Нажмите, чтобы добавить в список «Досмотреть» (/continue/)';
            }
        });

        const setBtnError = (msg, autoRestore = true) => runSafeDomUpdate(() => {
            if (state.errorTimer) clearTimeout(state.errorTimer);
            state.busy = false;
            btn.disabled = false;
            btn.classList.remove('is-saved', 'is-watched');
            btn.classList.add('is-error');
            btn.textContent = msg;
            if (autoRestore) {
                state.errorTimer = setTimeout(renderBtnState, 2500);
            }
        });

        watchLaterRuntime.syncFromAutoSave = (rowId) => {
            if (rowId) state.rowId = String(rowId);
            if (!state.busy) {
                state.step = 1;
                renderBtnState();
            }
        };

        watchLaterRuntime.refreshTooltip = () => {
            if (!state.busy && state.step === 1) renderBtnState();
        };

        const initParams = getRezkaWatchParams(isSeries);
        const initStatusPromise = (initParams.post_id && getCurrentUserId())
            ? getContinueRowInfo(initParams.post_id, false).then(info => {
                if (info) {
                    state.rowId = info.rowId;
                    state.step = info.isWatched ? 2 : 1;
                    if (!state.busy) renderBtnState();
                }
            }).catch(() => {})
            : Promise.resolve();

        btn.addEventListener('click', async () => {
            if (state.busy) return;
            if (!getCurrentUserId()) return setBtnError('Войдите в аккаунт', false);
            const p = getRezkaWatchParams(isSeries);
            if (!p.post_id) return setBtnError('Ошибка ID');

            state.busy = true;
            runSafeDomUpdate(() => { btn.disabled = true; });
            await initStatusPromise;

            if (state.step === 0) {
                runSafeDomUpdate(() => { btn.textContent = 'Добавление...'; });
                const curTime = (extPlayerRuntime.activeTab === 'ext' && extPlayerRuntime.progress.time > 0)
                    ? Math.round(extPlayerRuntime.progress.time) : 60;
                const curDur = (extPlayerRuntime.activeTab === 'ext' && extPlayerRuntime.progress.duration > 0)
                    ? Math.round(extPlayerRuntime.progress.duration) : 5400;
                const body = new URLSearchParams({
                    post_id: String(p.post_id), translator_id: String(p.translator_id),
                    season: String(p.season), episode: String(p.episode),
                    current_time: String(curTime), duration: String(curDur)
                }).toString();

                // Разрешаем ручное добавление через кнопку «Посмотреть позже» даже при выключенной автозаписи истории
                let reqPromise;
                document.documentElement.dataset.hdeManualSave = '1';
                try {
                    reqPromise = fetch('/ajax/send_save/', {
                        method: 'POST', credentials: 'same-origin',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                        body
                    });
                } finally {
                    delete document.documentElement.dataset.hdeManualSave;
                }

                reqPromise
                    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
                    .then(res => {
                        if (!res || res.success === false) throw new Error('Save failed');
                        updateHeaderSavesCount(res.count);
                        state.step = 1;
                        state.rowId = res.id ? String(res.id) : null;
                        renderBtnState();
                        updateContinueCacheEntry(p.post_id, { rowId: state.rowId, isWatched: false, season: p.season, episode: p.episode });
                    })
                    .catch(() => setBtnError('Ошибка сохранения'));
            } else if (state.step === 1) {
                runSafeDomUpdate(() => { btn.textContent = 'Отмечаем...'; });
                ensureContinueRowId(p.post_id, state)
                    .then(id => postContinueSaveAction(['/engine/ajax/cdn_saves_view.php', '/ajax/send_save_view/'], id))
                    .then(res => {
                        updateHeaderSavesCount(res.count);
                        state.step = 2;
                        renderBtnState();
                        updateContinueCacheEntry(p.post_id, { rowId: state.rowId, isWatched: true });
                    })
                    .catch(() => setBtnError('Ошибка отметки'));
            } else {
                runSafeDomUpdate(() => { btn.textContent = 'Удаление...'; });
                ensureContinueRowId(p.post_id, state)
                    .then(id => postContinueSaveAction(['/engine/ajax/cdn_saves_remove.php', '/ajax/send_save_remove/'], id))
                    .then(res => {
                        updateHeaderSavesCount(res.count);
                        state.step = 0;
                        state.rowId = null;
                        renderBtnState();
                        updateContinueCacheEntry(p.post_id, null);
                    })
                    .catch(() => setBtnError('Ошибка удаления'));
            }
        });

        holder.appendChild(btn);
        td.appendChild(holder);
        runSafeDomUpdate(() => row.appendChild(td));
    }

    const applyWatchLaterEnabled = (v) => setRootFeature('watchLaterEnabled', 'hde-watch-later', v, (on) => { if (on) installWatchLaterAction(); });

    // =========================================================================
    // 8. ПАРСИНГ МЕТАДАННЫХ REZKA + ЗАЩИТА ОТ ОМОНИМОВ + WIKIDATA
    // =========================================================================
    function pruneObjectCache(cache, maxSize = 500, keepSize = 400) {
        const keys = Object.keys(cache);
        if (keys.length <= maxSize) return;
        keys.sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0));
        for (let i = 0; i < keys.length - keepSize; i++) delete cache[keys[i]];
    }

    function getBaseMedia() {
        if (!isWatchPage() || document.readyState === 'loading') return null;
        if (!cachedBaseMovie) {
            cachedBaseMovie = extractRezkaMedia();
            if (cachedBaseMovie?.postId) {
                const imdbEl = document.querySelector('.b-post__info_rates.imdb');
                const score = (imdbEl?.querySelector('.bold')?.textContent || '').trim();
                const votes = (imdbEl?.querySelector('i')?.textContent || '').replace(/[()]/g, '').trim();
                if (score) saveImdbCacheEntry(cachedBaseMovie.postId, score, votes);
            }
        }
        return cachedBaseMovie;
    }

    function extractRezkaMedia() {
        const catMatch = location.pathname.match(/^\/(?:ua\/)?(films|series|cartoons|animation|show)\//i);
        const category = catMatch ? catMatch[1].toLowerCase() : 'films';
        const isAnime = category === 'animation' || Boolean(document.querySelector('.b-post__info a[href*="/animation/"], .b-post__info a[href*="/anime/"]'));

        let cdnInitType = null, cdnPostId = null, cdnTranslatorId = null, cdnSeason = null, cdnEpisode = null;
        for (const sc of document.querySelectorAll('script:not([src])')) {
            const code = sc.textContent || '';
            const serM = code.match(/initCDNSeriesEvents\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
            if (serM) {
                cdnInitType = 'series'; cdnPostId = serM[1]; cdnTranslatorId = serM[2];
                cdnSeason = parseInt(serM[3], 10) || 1; cdnEpisode = parseInt(serM[4], 10) || 1;
                break;
            }
            const movM = code.match(/initCDNMoviesEvents\(\s*(\d+)\s*,\s*(\d+)/);
            if (movM) { cdnInitType = 'movie'; cdnPostId = movM[1]; cdnTranslatorId = movM[2]; break; }
        }

        const ogType = ((document.querySelector('meta[property="og:type"]') || {}).getAttribute?.('content') || '').trim();
        const hasEpisodesDom = Boolean(document.querySelector('#simple-episodes-tabs, #simple-seasons-tabs, .b-simple_episodes__list'));
        const isSeries = cdnInitType ? cdnInitType === 'series' : (ogType === 'video.tv_series' || ogType === 'video.episode' || category === 'series' || hasEpisodesDom);
        const isUpcomingTrailer = !document.getElementById('cdnplayer') && Boolean(document.querySelector('.b-post__go_status, .b-post__wait_status, #ownplayer'));

        const h1El = document.querySelector('.b-post__title h1, h1[itemprop="name"], h1');
        const rawH1 = ((h1El && (h1El.dataset.hdeOrigH1 || h1El.textContent)) || '').trim();
        let rawOg = ((document.querySelector('meta[property="og:title"]') || {}).getAttribute?.('content') || '').trim();
        let ogYear = null;
        if (rawOg) {
            const m = rawOg.match(/\((\d{4})(?:\s*[-–—]\s*(?:\d{4}|\.{3}))?\)\s*$/);
            if (m) { ogYear = parseInt(m[1], 10); rawOg = rawOg.replace(/\s*\(\d{4}(?:\s*[-–—]\s*(?:\d{4}|\.{3}))?\)\s*$/, '').trim(); }
        }

        const rawRuTitle = rawH1 || rawOg;
        if (!rawRuTitle) return null;

        let detectedSeason = cdnSeason;
        const tvM = rawRuTitle.match(/\[\s*(?:ТВ|TV)\s*[-–—]?\s*(\d+)\s*\]/i);
        if (tvM) detectedSeason = parseInt(tvM[1], 10);
        if (!detectedSeason && isSeries) {
            const tab = document.querySelector('#simple-seasons-tabs .b-simple_season__item.active, #simple-seasons-tabs .b-simple_season__item');
            const tabSeason = tab && parseInt(tab.getAttribute('data-tab_id') || '', 10);
            if (tabSeason > 1 && document.querySelectorAll('#simple-seasons-tabs .b-simple_season__item').length === 1) detectedSeason = tabSeason;
        }

        const rawOrigTitle = ((document.querySelector('.b-post__origtitle') || {}).textContent || '').trim();
        const t = buildTitleCandidates(rawRuTitle, rawOrigTitle, detectedSeason);
        const yf = analyzeYearsAndFranchise(ogYear, isSeries, t.baseRu[0] || t.cleanRuFull);
        const kpId = extractExternalId('.b-post__info_rates.kp a', [/kinopoisk\.ru\/(?:film|series)\/(\d+)/i, /\/(\d+)\/?$/]);
        const imdbId = extractExternalId('.b-post__info_rates.imdb a', [/(tt\d{5,10})/i]);
        const mainTitle = t.baseRu[0] || t.cleanRuFull;

        return {
            postId: cdnPostId || extractPostIdFromDom(),
            defaultTranslatorId: cdnTranslatorId || null,
            category, isSeries, isAnime, isUpcomingTrailer,
            season: detectedSeason || null, episode: cdnEpisode || null,
            title: yf.primaryYear ? `${mainTitle} (${yf.primaryYear})` : mainTitle,
            cleanTitle: mainTitle, rawRuTitle, rawOrigTitle: rawOrigTitle || null,
            orig: t.allOrig[0] || null,
            ruCandidates: t.allRu, baseRuCandidates: t.baseRu, seasonRuCandidates: t.seasonRu,
            origCandidates: t.allOrig, baseOrigCandidates: t.baseOrig, englishCandidates: t.englishOrig, seasonOrigCandidates: t.seasonOrig,
            year: yf.primaryYear ? String(yf.primaryYear) : null,
            primaryYear: yf.primaryYear || null,
            validYears: yf.validYears, conflictingYears: yf.conflictingYears,
            hasHomonym: yf.hasHomonym, homonymUrls: yf.homonymUrls, seriesFranchiseUrls: yf.seriesFranchiseUrls,
            kinopoisk: kpId || null, imdb: imdbId || null, tmdb: null, rtSlug: null,
            blacklistKp: [], blacklistImdb: []
        };
    }

    function analyzeYearsAndFranchise(ogYear, isSeries, currentBaseRuTitle) {
        const yearLink = document.querySelector('.b-post__info a[href*="/year/"]');
        const ym = yearLink && ((yearLink.getAttribute('href') || '').match(/\/year\/(\d{4})/) || (yearLink.textContent || '').match(/\b(19\d{2}|20\d{2})\b/));
        const tableYear = ym ? parseInt(ym[1], 10) : null;

        const curRow = document.querySelector('.b-post__partcontent .b-post__partcontent_item.current .td.year');
        const cpm = curRow && (curRow.textContent || '').match(/\b(19\d{2}|20\d{2})\b/);
        const currentPartYear = cpm ? parseInt(cpm[1], 10) : null;

        const pum = location.pathname.match(/-((?:19|20)\d{2})(?:-latest)?\.html$/i);
        const urlYear = pum ? parseInt(pum[1], 10) : null;

        const primaryYear = tableYear || currentPartYear || ogYear || urlYear || null;
        const validYears = [], conflictingYears = [], homonymUrls = [], seriesFranchiseUrls = [];
        let hasHomonym = false;
        const addValidYear = (y) => { const n = parseInt(y, 10); if (n >= 1895 && n <= 2035 && !validYears.includes(n)) validYears.push(n); };

        if (primaryYear) addValidYear(primaryYear);
        if (ogYear && primaryYear && Math.abs(ogYear - primaryYear) <= 1) addValidYear(ogYear);
        if (urlYear && primaryYear && Math.abs(urlYear - primaryYear) <= 1) addValidYear(urlYear);

        const normCur = normalizeForComparison(currentBaseRuTitle);
        for (const row of document.querySelectorAll('.b-post__partcontent .b-post__partcontent_item:not(.current)')) {
            const dataUrl = row.getAttribute('data-url') || '';
            const rawRowTitle = ((row.querySelector('.td.title') || {}).textContent || '').trim();
            const normRow = normalizeForComparison(rawRowTitle.replace(/\[\s*(?:ТВ|TV|OVA|ONA)[^\]]*\]/gi, '').replace(/\(\d{4}\)/g, '').split('/')[0].trim());
            const rym = ((row.querySelector('.td.year') || {}).textContent || '').match(/\b(19\d{2}|20\d{2})\b/);
            const rowYear = rym ? parseInt(rym[1], 10) : null;
            const sameName = Boolean(normCur && normRow && normCur === normRow);

            if (isSeries && /\/(series|animation)\//i.test(dataUrl) && sameName && /\[\s*(?:ТВ|TV)\s*[-–—]?\s*\d+\s*\]/i.test(rawRowTitle)) {
                if (rowYear) addValidYear(rowYear);
                if (dataUrl && !seriesFranchiseUrls.includes(dataUrl)) seriesFranchiseUrls.push(dataUrl);
            } else if (sameName && primaryYear && rowYear && Math.abs(rowYear - primaryYear) >= 2) {
                hasHomonym = true;
                if (!conflictingYears.includes(rowYear)) conflictingYears.push(rowYear);
                if (dataUrl && !homonymUrls.includes(dataUrl)) homonymUrls.push(dataUrl);
            }
        }
        return { primaryYear, validYears, conflictingYears, hasHomonym, homonymUrls, seriesFranchiseUrls };
    }

    function buildTitleCandidates(rawRu, rawOrig, seasonNum) {
        const stripTags = (s) => String(s || '')
            .replace(/\[\s*(?:ТВ|TV|OVA|ONA|Special|Movie|Фильм|Сериал)[^\]]*\]/gi, ' ')
            .replace(/\(\s*(?:фильм|сериал|аниме|мультфильм|спешл|special|movie|tv|ova|ona|\d{4}(?:\s*[-–—]\s*(?:\d{4}|\.{3}))?)\s*\)/gi, ' ')
            .replace(/\s+/g, ' ').trim();

        const stripSeason = (s) => {
            let c = stripTags(s);
            if (seasonNum && seasonNum > 1) c = c.replace(new RegExp('(?:\\s+(?:season|сезон|part|часть))?\\s+' + seasonNum + '\\s*$', 'i'), '').trim();
            return c.replace(/\s+(?:season|сезон)\s+\d+\s*$/i, '').replace(/\s+\d+\s+(?:season|сезон)\s*$/i, '').trim();
        };

        const addUnique = (arr, v) => { const s = String(v || '').replace(/\s+/g, ' ').trim(); if (s && !arr.includes(s)) arr.push(s); };
        const baseRu = [], seasonRu = [], allRu = [], baseOrig = [], seasonOrig = [], englishOrig = [], allOrig = [];

        for (const p of String(rawRu || '').split(/\s*\/\s*/)) {
            const clean = stripTags(p);
            if (!clean) continue;
            const base = stripSeason(clean);
            if (seasonNum && seasonNum > 1) addUnique(seasonRu, `${base} ${seasonNum}`);
            addUnique(baseRu, base); addUnique(allRu, clean); addUnique(allRu, base);
        }

        const romajiRe = /\b(no|wa|ga|wo|ni|de|to|kara|made|tachi|monogatari|hitorigoto|kusuriya|shingeki|kimetsu|jujutsu|boku|watashi|ore|kami|mahou|isekai|tensei|sensou|densetsu)\b/i;
        const origItems = String(rawOrig || '').split(/\s*\/\s*/).map(p => {
            const full = stripTags(p), base = stripSeason(full);
            return full ? { full, base, isEn: /[a-zA-Z]/.test(base) && !romajiRe.test(base) } : null;
        }).filter(Boolean);

        for (const passEn of [true, false]) {
            for (const it of origItems) {
                if (it.isEn !== passEn) continue;
                if (passEn) addUnique(englishOrig, it.base);
                addUnique(baseOrig, it.base);
                if (seasonNum && seasonNum > 1) addUnique(seasonOrig, `${it.base} ${seasonNum}`);
                addUnique(allOrig, it.base); addUnique(allOrig, it.full);
            }
        }
        return { cleanRuFull: stripTags(rawRu), baseRu, seasonRu, allRu, baseOrig, englishOrig, seasonOrig, allOrig };
    }

    function extractIdFromHref(href, patterns) {
        if (!href) return null;
        const urls = [href];
        if (href.includes('/help/')) {
            try {
                const b64 = (href.split('/help/')[1] || '').split('/')[0];
                if (b64) {
                    let dec = base64ToUtf8(decodeURIComponent(b64));
                    try { dec = decodeURIComponent(dec); } catch {}
                    urls.unshift(dec);
                }
            } catch {}
        }
        for (const u of urls) for (const pat of patterns) { const m = u.match(pat); if (m && m[1]) return m[1]; }
        return null;
    }

    const extractExternalId = (sel, pats) => {
        const a = document.querySelector(sel);
        return a ? extractIdFromHref(a.getAttribute('href') || '', pats) : null;
    };

    function extractPostIdFromDom() {
        const fav = document.querySelector('[data-post_id]');
        if (fav && fav.getAttribute('data-post_id')) return fav.getAttribute('data-post_id');
        const input = document.getElementById('post_id');
        return (input && input.value) ? input.value : extractPostIdFromUrl(location.pathname);
    }

    function getVerifiedMediaPromise() {
        if (sharedMetadataPromise) return sharedMetadataPromise;
        const base = getBaseMedia();
        if (!base) return Promise.resolve(null);
        sharedMetadataPromise = resolveAndVerifyMediaMetadata(base);
        return sharedMetadataPromise;
    }

    function resolveAndVerifyMediaMetadata(movie) {
        const step1 = (movie.isSeries && !movie.kinopoisk && !movie.imdb && movie.season > 1 && movie.seriesFranchiseUrls.length)
            ? fetchHtmlDocument(movie.seriesFranchiseUrls[movie.seriesFranchiseUrls.length - 1]).then(doc => {
                const kp = extractIdFromHref((doc.querySelector('.b-post__info_rates.kp a') || {}).getAttribute?.('href') || '', [/kinopoisk\.ru\/(?:film|series)\/(\d+)/i]);
                const imdb = extractIdFromHref((doc.querySelector('.b-post__info_rates.imdb a') || {}).getAttribute?.('href') || '', [/(tt\d{5,10})/i]);
                if (kp) movie.kinopoisk = kp;
                if (imdb) movie.imdb = imdb;
            }).catch(() => {})
            : Promise.resolve();

        const step2 = (movie.hasHomonym && movie.homonymUrls.length)
            ? Promise.all(movie.homonymUrls.slice(0, 3).map(u => fetchHtmlDocument(u).then(doc => {
                const bKp = extractIdFromHref((doc.querySelector('.b-post__info_rates.kp a') || {}).getAttribute?.('href') || '', [/kinopoisk\.ru\/(?:film|series)\/(\d+)/i]);
                const bImdb = extractIdFromHref((doc.querySelector('.b-post__info_rates.imdb a') || {}).getAttribute?.('href') || '', [/(tt\d{5,10})/i]);
                if (bKp && bKp !== movie.kinopoisk && !movie.blacklistKp.includes(bKp)) movie.blacklistKp.push(bKp);
                if (bImdb && bImdb !== movie.imdb && !movie.blacklistImdb.includes(bImdb)) movie.blacklistImdb.push(bImdb);
            }).catch(() => {})))
            : Promise.resolve();

        return Promise.all([step1, step2]).then(() => enrichViaWikidata(movie)).catch(() => movie);
    }

    function enrichViaWikidata(movie) {
        const cacheKey = `${movie.imdb || ''}|${movie.kinopoisk || ''}|${movie.cleanTitle || ''}|${movie.primaryYear || ''}`;
        const cache = gmGetWithMigration(WD_CACHE_KEY, LEGACY_WD_CACHE_KEY, {});
        const now = Date.now();
        for (const k in cache) if (now - (cache[k].ts || 0) > 7 * 86400000) delete cache[k];
        if (cache[cacheKey] && cache[cacheKey].data) {
            movie._wdNetworkError = false;
            applyWikidataEnrichment(movie, cache[cacheKey].data);
            return Promise.resolve(movie);
        }

        movie._wdNetworkError = false;
        const sparqlPromise = (movie.imdb || movie.kinopoisk)
            ? (() => {
                const clauses = [];
                if (movie.imdb && /^tt\d{5,10}$/i.test(movie.imdb)) clauses.push(`{ ?item wdt:P345 "${movie.imdb}" . }`);
                if (movie.kinopoisk && /^\d+$/.test(movie.kinopoisk)) clauses.push(`{ ?item wdt:P2603 "${movie.kinopoisk}" . }`);
                if (!clauses.length) return Promise.resolve(null);
                const q = `SELECT ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt (MIN(YEAR(?pubDate)) AS ?minYear) (MAX(YEAR(?pubDate)) AS ?maxYear) ?enLabel ?ruLabel WHERE { ${clauses.join(' UNION ')} OPTIONAL { ?item wdt:P345 ?imdb . } OPTIONAL { ?item wdt:P2603 ?kp . } OPTIONAL { ?item wdt:P4947 ?tmdbMovie . } OPTIONAL { ?item wdt:P4983 ?tmdbTv . } OPTIONAL { ?item wdt:P1258 ?rt . } OPTIONAL { ?item wdt:P577 ?pubDate . } OPTIONAL { ?item rdfs:label ?enLabel . FILTER(LANG(?enLabel) = "en") } OPTIONAL { ?item rdfs:label ?ruLabel . FILTER(LANG(?ruLabel) = "ru") } } GROUP BY ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt ?enLabel ?ruLabel LIMIT 5`;
                return gmFetchText('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), { Accept: 'application/sparql-results+json' }, WD_TIMEOUT_MS, 0)
                    .then(t => parseWikidataBindings((JSON.parse(t).results || {}).bindings || [], movie))
                    .catch((e) => { if (e?.isNetwork) movie._wdNetworkError = true; return null; });
            })()
            : searchWikidataByTitleAndYear(movie);

        return sparqlPromise.then(wd => {
            if (wd) {
                movie._wdNetworkError = false;
                cache[cacheKey] = { data: wd, ts: Date.now() };
                pruneObjectCache(cache, 500, 400);
                gmSet(WD_CACHE_KEY, cache);
                applyWikidataEnrichment(movie, wd);
            }
            return movie;
        });
    }

    function parseWikidataBindings(bindings, movie) {
        for (const b of bindings || []) {
            const minY = b.minYear?.value ? parseInt(b.minYear.value, 10) : null;
            const maxY = b.maxYear?.value ? parseInt(b.maxYear.value, 10) : null;
            const rawImdb = String(b.imdb?.value || '').trim();
            const rawKp = String(b.kp?.value || '').trim();
            const rawTmdb = String((movie.isSeries ? b.tmdbTv?.value : b.tmdbMovie?.value) || b.tmdbMovie?.value || b.tmdbTv?.value || '').trim();
            const rawRt = String(b.rt?.value || '').trim();

            const bImdb = /^tt\d{5,10}$/i.test(rawImdb) ? rawImdb : null;
            const bKp = /^\d+$/.test(rawKp) ? rawKp : null;
            const bTmdb = /^\d+$/.test(rawTmdb) ? rawTmdb : null;
            const bRt = (/^\/?(?:m|tv)\/[a-z0-9_/-]+$/i.test(rawRt) && !rawRt.includes('..')) ? rawRt : null;

            if (!movie.isSeries && movie.primaryYear && minY) {
                const diff = Math.min(Math.abs(minY - movie.primaryYear), maxY ? Math.abs(maxY - movie.primaryYear) : 999);
                if (diff > 2) {
                    if (bKp && !movie.blacklistKp.includes(bKp)) movie.blacklistKp.push(bKp);
                    if (bImdb && !movie.blacklistImdb.includes(bImdb)) movie.blacklistImdb.push(bImdb);
                    continue;
                }
            }
            return {
                imdb: bImdb, kinopoisk: bKp, tmdb: bTmdb, rtSlug: bRt,
                enLabel: b.enLabel?.value || null, ruLabel: b.ruLabel?.value || null, year: minY || maxY || null
            };
        }
        return null;
    }

    function searchWikidataByTitleAndYear(movie) {
        const term = movie.primaryYear && (movie.englishCandidates[0] || movie.baseOrigCandidates[0] || movie.baseRuCandidates[0]);
        if (!term) return Promise.resolve(null);
        const lang = /[а-яёА-ЯЁ]/.test(term) ? 'ru' : 'en';
        const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(term)}&language=${lang}&limit=5&format=json&origin=*`;
        return gmFetchText(url, { Accept: 'application/json' }, WD_TIMEOUT_MS, 0).then(txt => {
            const qIds = (JSON.parse(txt).search || []).filter(i => /^Q\d+$/.test(i.id || '')).map(i => 'wd:' + i.id);
            if (!qIds.length) return null;
            const q = `SELECT ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt (MIN(YEAR(?pubDate)) AS ?minYear) (MAX(YEAR(?pubDate)) AS ?maxYear) ?enLabel ?ruLabel WHERE { VALUES ?item { ${qIds.join(' ')} } ?item wdt:P577 ?pubDate . OPTIONAL { ?item wdt:P345 ?imdb . } OPTIONAL { ?item wdt:P2603 ?kp . } OPTIONAL { ?item wdt:P4947 ?tmdbMovie . } OPTIONAL { ?item wdt:P4983 ?tmdbTv . } OPTIONAL { ?item wdt:P1258 ?rt . } OPTIONAL { ?item rdfs:label ?enLabel . FILTER(LANG(?enLabel) = "en") } OPTIONAL { ?item rdfs:label ?ruLabel . FILTER(LANG(?ruLabel) = "ru") } } GROUP BY ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt ?enLabel ?ruLabel`;
            return gmFetchText('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), { Accept: 'application/sparql-results+json' }, WD_TIMEOUT_MS, 0)
                .then(sTxt => {
                    const filtered = ((JSON.parse(sTxt).results || {}).bindings || []).filter(b => {
                        const y1 = b.minYear?.value ? parseInt(b.minYear.value, 10) : 0;
                        const y2 = b.maxYear?.value ? parseInt(b.maxYear.value, 10) : y1;
                        return y1 && movie.validYears.some(vy => Math.abs(y1 - vy) <= 1 || Math.abs(y2 - vy) <= 1);
                    });
                    return parseWikidataBindings(filtered, movie);
                });
        }).catch((e) => { if (e?.isNetwork) movie._wdNetworkError = true; return null; });
    }

    function applyWikidataEnrichment(movie, wd) {
        if (!wd) return;
        if (movie.kinopoisk && movie.blacklistKp.includes(movie.kinopoisk)) movie.kinopoisk = null;
        if (movie.imdb && movie.blacklistImdb.includes(movie.imdb)) movie.imdb = null;
        if (wd.kinopoisk && !movie.kinopoisk && !movie.blacklistKp.includes(wd.kinopoisk)) movie.kinopoisk = wd.kinopoisk;
        if (wd.imdb && !movie.imdb && !movie.blacklistImdb.includes(wd.imdb)) movie.imdb = wd.imdb;
        if (wd.tmdb && !movie.tmdb) movie.tmdb = wd.tmdb;
        if (wd.rtSlug && !movie.rtSlug) movie.rtSlug = wd.rtSlug;
        if (wd.enLabel) {
            const en = wd.enLabel.replace(/\s*\(\d{4}[^)]*\)\s*$/, '').trim();
            if (en && !movie.englishCandidates.includes(en)) movie.englishCandidates.unshift(en);
            if (en && !movie.baseOrigCandidates.includes(en)) movie.baseOrigCandidates.unshift(en);
        }
        if (wd.ruLabel) {
            const ru = wd.ruLabel.replace(/\s*\(\d{4}[^)]*\)\s*$/, '').trim();
            if (ru && !movie.baseRuCandidates.includes(ru)) movie.baseRuCandidates.push(ru);
        }
    }

    // =========================================================================
    // 9. ROTTEN TOMATOES (Popcornmeter, Tomatometer, IMDb, Kinopoisk)
    // =========================================================================
    function formatRtCount(val) {
        const s = String(val ?? '').trim();
        const digits = s.replace(/\D+/g, '');
        if (!digits) return '';
        return (/(?:fewer\s+than|under|less\s+than|<)/i.test(s) ? '<' : '') + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (/\+/.test(s) ? '+' : '');
    }

    function normalizeForComparison(s) {
        return String(s || '')
            .toLowerCase().replace(/ё/g, 'е').replace(/&/g, ' and ')
            .replace(/['’`":!?,.\-—()[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function formatNativeRates(ratesCell, enabled) {
        if (!ratesCell) return;
        const target = enabled ? '1' : '0';
        if (ratesCell.dataset.hdeRatesState === target) return;
        const imdbEl = ratesCell.querySelector('.b-post__info_rates.imdb');
        const kpEl = ratesCell.querySelector('.b-post__info_rates.kp');

        runSafeDomUpdate(() => {
            const kpLink = kpEl && kpEl.querySelector('a');
            if (kpLink) {
                if (rtRuntime.originalKpText === null) rtRuntime.originalKpText = kpLink.textContent;
                kpLink.textContent = enabled ? 'Kinopoisk' : rtRuntime.originalKpText;
            }
            if (enabled && imdbEl && kpEl && imdbEl.nextSibling !== kpEl) ratesCell.append(imdbEl, kpEl);
            for (const el of [imdbEl, kpEl]) {
                const bold = el && el.querySelector('.bold');
                if (!bold) continue;
                if (enabled) { const c = getScoreColor(bold.textContent, 10); if (c) bold.style.setProperty('color', c, 'important'); }
                else bold.style.removeProperty('color');
            }
            ratesCell.dataset.hdeRatesState = target;
        });
    }

    function getNativeRatesCell() {
        const r = document.querySelector('.b-post__info_rates:not(.hde-rt)');
        return r ? r.parentNode : null;
    }

    function ensureRtHolder() {
        const existing = document.getElementById('hde-rt-holder');
        if (existing) return existing;
        let cell = getNativeRatesCell();
        if (!cell) {
            let row = document.getElementById('hde-custom-rates-row');
            if (!row) {
                const tbl = document.querySelector('table.b-post__info tbody, table.b-post__info');
                if (!tbl) return null;
                row = document.createElement('tr');
                row.id = 'hde-custom-rates-row';
                row.innerHTML = '<td class="l"><h2>Рейтинги</h2>:</td><td></td>';
                runSafeDomUpdate(() => tbl.insertBefore(row, tbl.firstChild));
            }
            cell = row.querySelector('td:last-child');
        }
        if (!cell) return null;
        const holder = document.createElement('div');
        holder.id = 'hde-rt-holder';
        runSafeDomUpdate(() => cell.insertBefore(holder, cell.firstChild));
        return holder;
    }

    function renderRtScores(data) {
        if (!data || (!hasScoreValue(data.tomatometer) && !hasScoreValue(data.popcornmeter))) return;
        const holder = ensureRtHolder();
        if (!holder) return;
        const safeUrl = escapeHtml(sanitizeHttpUrl(data.url, 'https://www.rottentomatoes.com/'));
        const rowHtml = (label, rawScore, rawCount) => {
            const num = hasScoreValue(rawScore) ? String(rawScore).replace(/%+$/, '').trim() : null;
            const c = hasScoreValue(num) ? getScoreColor(num, 100) : '';
            const cnt = formatRtCount(rawCount);
            return `<span class="b-post__info_rates hde-rt"><a href="${safeUrl}" target="_blank" rel="nofollow noopener">${escapeHtml(label)}</a>: <span class="bold"${c ? ` style="color:${c} !important;"` : ''}>${hasScoreValue(num) ? `${escapeHtml(num)}%` : '—'}</span>${cnt ? ` <i>(${escapeHtml(cnt)})</i>` : ''}</span>`;
        };
        runSafeDomUpdate(() => {
            holder.innerHTML = rowHtml('Popcornmeter', data.popcornmeter, data.popcornmeterCount) + rowHtml('Tomatometer', data.tomatometer, data.tomatometerCount);
        });
    }

    function gmFetchText(url, headers, timeoutMs, retries = 1) {
        const defaultHeaders = {
            Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9'
        };
        const mergedHeaders = headers ? { ...defaultHeaders, ...headers } : defaultHeaders;

        const attempt = (left) => new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') return reject(new Error('GM_xmlhttpRequest unavailable'));
            const fail = (msg, retryable) => {
                if (retryable && left > 0) {
                    setTimeout(() => attempt(left - 1).then(resolve, reject), 750);
                } else {
                    const err = new Error(msg);
                    err.isNetwork = retryable;
                    reject(err);
                }
            };
            GM_xmlhttpRequest({
                method: 'GET', url, timeout: timeoutMs || NET_TIMEOUT_MS,
                headers: mergedHeaders,
                onload: res => {
                    if (res.status >= 200 && res.status < 400 && res.responseText) return resolve(res.responseText);
                    const retryable = res.status === 429 || res.status >= 500 || res.status === 0;
                    fail('HTTP ' + res.status, retryable);
                },
                onerror: () => fail('Network error', true),
                ontimeout: () => fail('Timeout', true)
            });
        });
        return attempt(retries);
    }

    async function fetchRottenTomatoesData(movie) {
        let hadNetworkError = false;
        if (movie.rtSlug) {
            const exactUrl = 'https://www.rottentomatoes.com/' + movie.rtSlug.replace(/^\/+/, '');
            try {
                const html = await gmFetchText(exactUrl, null, NET_TIMEOUT_MS, 2);
                const parsed = parseRtPageHtml(html, exactUrl);
                if (parsed) return { data: parsed, hadNetworkError: false };
            } catch (e) {
                if (e?.isNetwork) hadNetworkError = true;
            }
        }
        const searchRes = await searchRtByCandidates(movie);
        return { data: searchRes.data, hadNetworkError: hadNetworkError || searchRes.hadNetworkError };
    }

    async function searchRtByCandidates(movie) {
        const queries = [];
        const addQ = (q) => { const s = String(q || '').trim(); if (s && !queries.includes(s)) queries.push(s); };
        [...(movie.englishCandidates || []), ...(movie.baseOrigCandidates || []), ...(movie.origCandidates || [])].forEach(addQ);
        if (!queries.length) (movie.baseRuCandidates || []).forEach(addQ);

        let hadNetworkError = false;
        for (const q of queries.slice(0, 4)) {
            try {
                const html = await gmFetchText('https://www.rottentomatoes.com/search?search=' + encodeURIComponent(q), null, NET_TIMEOUT_MS, 1);
                const best = pickBestRtSearchResult(html, q, movie);
                if (!best) continue;
                const pageHtml = await gmFetchText(best, null, NET_TIMEOUT_MS, 1);
                const parsed = parseRtPageHtml(pageHtml, best);
                if (parsed) return { data: parsed, hadNetworkError: false };
            } catch (e) {
                if (e?.isNetwork) hadNetworkError = true;
            }
        }
        return { data: null, hadNetworkError };
    }

    function pickBestRtSearchResult(html, query, movie) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const validYears = movie.validYears || (movie.primaryYear ? [movie.primaryYear] : []);
        const conflicting = movie.conflictingYears || [];
        const known = [...(movie.englishCandidates || []), ...(movie.baseOrigCandidates || []), ...(movie.origCandidates || []), query].map(normalizeForComparison).filter(Boolean);

        let best = null, bestScore = -999;
        for (const row of doc.querySelectorAll('search-page-media-row')) {
            const a = row.querySelector('a[data-qa="info-name"], a[slot="title"], a[href*="/m/"], a[href*="/tv/"]');
            let href = a && (a.getAttribute('href') || '').trim();
            if (!href) continue;
            if (href.startsWith('//')) href = 'https:' + href;
            else if (!href.startsWith('http')) href = 'https://www.rottentomatoes.com' + (href.startsWith('/') ? '' : '/') + href;
            if (movie.isSeries !== href.includes('/tv/')) continue;

            const name = normalizeForComparison(a.textContent || '');
            let tScore = 0;
            for (const c of known) {
                if (name === c) tScore = Math.max(tScore, 60);
                else if (name.length >= 4 && c.length >= 4 && (name.includes(c) || c.includes(name))) tScore = Math.max(tScore, 30);
            }
            if (!tScore) continue;

            const rYear = parseInt(row.getAttribute('release-year') || row.getAttribute('start-year') || '0', 10);
            let yScore = 0;
            if (rYear) {
                if (conflicting.includes(rYear)) continue;
                if (validYears.length) {
                    const diff = Math.min(...validYears.map(vy => Math.abs(rYear - vy)));
                    if (diff > 2) continue;
                    yScore = diff === 0 ? 45 : (diff === 1 ? 30 : 10);
                }
            } else if (movie.hasHomonym) continue;

            const score = tScore + yScore + 25 + (row.getAttribute('tomatometerscore') ? 5 : 0);
            if (score > bestScore) { bestScore = score; best = href; }
        }
        return bestScore >= 70 ? best : null;
    }

    function parseRtPageHtml(html, pageUrl) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const pickScore = (...vals) => {
            for (const v of vals) {
                if (hasScoreValue(v)) return String(v).replace(/%+$/, '').trim();
            }
            return null;
        };

        let tomatometer = null, popcornmeter = null;
        let tomatometerCount = formatRtCount((doc.querySelector('[slot="criticsReviews"], [slot="critics-reviews"], [data-qa="tomatometer-review-count"]') || {}).textContent);
        let popcornmeterCount = formatRtCount((doc.querySelector('[slot="audienceReviews"], [slot="audience-reviews"], [data-qa="audience-rating-count"]') || {}).textContent);

        const scScript = doc.getElementById('media-scorecard-json');
        if (scScript && scScript.textContent) {
            try {
                const sc = JSON.parse(scScript.textContent);
                if (sc.criticsScore) {
                    tomatometer = pickScore(sc.criticsScore.score, sc.criticsScore.scorePercent);
                    if (!tomatometerCount) tomatometerCount = formatRtCount(sc.criticsScore.reviewCount || sc.criticsScore.bandedRatingCount || sc.criticsScore.ratingCount);
                }
                if (sc.audienceScore) {
                    popcornmeter = pickScore(sc.audienceScore.score, sc.audienceScore.scorePercent);
                    if (!popcornmeterCount) popcornmeterCount = formatRtCount(sc.audienceScore.bandedRatingCount || sc.audienceScore.ratingCount || sc.audienceScore.reviewCount);
                }
            } catch {}
        }

        const cEl = !hasScoreValue(tomatometer) && doc.querySelector('rt-text[slot="criticsScore"], rt-text[slot="critics-score"], [slot="criticsScore"]');
        if (cEl) tomatometer = ((cEl.textContent || '').match(/(\d+)\s*%/) || [])[1] ?? null;
        const aEl = !hasScoreValue(popcornmeter) && doc.querySelector('rt-text[slot="audienceScore"], rt-text[slot="audience-score"], [slot="audienceScore"]');
        if (aEl) popcornmeter = ((aEl.textContent || '').match(/(\d+)\s*%/) || [])[1] ?? null;

        const sb = doc.querySelector('score-board');
        if (sb) {
            if (!hasScoreValue(tomatometer)) tomatometer = pickScore(sb.getAttribute('tomatometerscore'));
            if (!hasScoreValue(popcornmeter)) popcornmeter = pickScore(sb.getAttribute('audiencescore'));
            if (!tomatometerCount) tomatometerCount = formatRtCount(sb.getAttribute('tomatometercount'));
            if (!popcornmeterCount) popcornmeterCount = formatRtCount(sb.getAttribute('audiencecount'));
        }

        if (!hasScoreValue(tomatometer)) tomatometer = (html.match(/"criticsScore"\s*:\s*\{(?:[^{}]|\{[^{}]*\})*?"score"\s*:\s*"?(\d+)"?/) || [])[1] ?? null;
        if (!hasScoreValue(popcornmeter)) popcornmeter = (html.match(/"audienceScore"\s*:\s*\{(?:[^{}]|\{[^{}]*\})*?"score"\s*:\s*"?(\d+)"?/) || [])[1] ?? null;
        if (!popcornmeterCount) popcornmeterCount = formatRtCount((html.match(/"audienceScore"\s*:\s*\{(?:[^{}]|\{[^{}]*\})*?"bandedRatingCount"\s*:\s*"([^"]+)"/) || [])[1]);

        return (hasScoreValue(tomatometer) || hasScoreValue(popcornmeter))
            ? { url: pageUrl, tomatometer, tomatometerCount: tomatometerCount || null, popcornmeter, popcornmeterCount: popcornmeterCount || null }
            : null;
    }

    function installRottenTomatoesRatings() {
        if (!isWatchPage() || document.readyState === 'loading') return;
        const cell = getNativeRatesCell();
        if (cell) formatNativeRates(cell, settings.rtRatingsEnabled);
        if (!settings.rtRatingsEnabled) return;

        if (rtRuntime.data) {
            const holder = document.getElementById('hde-rt-holder');
            if (!holder || !holder.querySelector('.hde-rt')) renderRtScores(rtRuntime.data);
            return;
        }

        if (cell && !document.getElementById('hde-rt-holder')) ensureRtHolder();
        if (rtRuntime.state === 'loading' || rtRuntime.state === 'done') return;

        const base = getBaseMedia();
        if (!base) return;

        const scheduleRtRetry = (resetMetadata) => {
            if (rtRuntime.attempts >= 2) {
                rtRuntime.state = 'done';
                return;
            }
            rtRuntime.attempts++;
            rtRuntime.state = 'idle';
            if (resetMetadata) sharedMetadataPromise = null;
            if (rtRuntime.retryTimer) clearTimeout(rtRuntime.retryTimer);
            rtRuntime.retryTimer = setTimeout(() => {
                rtRuntime.retryTimer = null;
                installRottenTomatoesRatings();
            }, 1500);
        };

        rtRuntime.state = 'loading';
        getVerifiedMediaPromise().then(async (movie) => {
            if (!movie) { rtRuntime.state = 'idle'; return; }
            const cacheKey = `${movie.imdb || movie.kinopoisk || movie.cleanTitle || ''}_${movie.primaryYear || ''}`;
            const cache = gmGetWithMigration(RT_CACHE_KEY, LEGACY_RT_CACHE_KEY, {});
            const now = Date.now();
            for (const k in cache) if (now - (cache[k].ts || 0) > 86400000) delete cache[k];
            if (cache[cacheKey] && (hasScoreValue(cache[cacheKey].tomatometer) || hasScoreValue(cache[cacheKey].popcornmeter))) {
                rtRuntime.data = cache[cacheKey];
                rtRuntime.state = 'done';
                renderRtScores(cache[cacheKey]);
                return;
            }
            const res = await fetchRottenTomatoesData(movie);
            if (res && res.data) {
                cache[cacheKey] = { ...res.data, ts: Date.now() };
                pruneObjectCache(cache, 500, 400);
                gmSet(RT_CACHE_KEY, cache);
                rtRuntime.data = res.data;
                rtRuntime.state = 'done';
                renderRtScores(res.data);
            } else if ((res && res.hadNetworkError) || movie._wdNetworkError) {
                const needWdReset = Boolean(movie._wdNetworkError);
                movie._wdNetworkError = false;
                scheduleRtRetry(needWdReset);
            } else {
                rtRuntime.state = 'done';
            }
        }).catch(() => scheduleRtRetry(true));
    }

    const applyRtRatingsEnabled = (v) => setRootFeature('rtRatingsEnabled', 'hde-rt-enabled', v, installRottenTomatoesRatings);

    // =========================================================================
    // 10. ПЛЕЕР HDREZKA EXTENDED, АВТОСОХРАНЕНИЕ В /continue/ И МАТЧЕР ОЗВУЧЕК
    // =========================================================================
    const STUDIO_ALIASES = [
        [/(?<![а-яёіїєґa-z0-9])hdrezka\s+в\s+кубе(?:\s*\(?\s*kubik[³3]?\s*\)?)?(?![а-яёіїєґa-z0-9])/gi, 'кубик в кубе'],
        [/(?<![а-яёіїєґa-z0-9])(?:квк|кубик\s*в\s*кубе|kubik[³3]?)(?![а-яёіїєґa-z0-9])/gi, 'кубик в кубе'],
        [/(?<![а-яёіїєґa-z0-9])(?:rhs|ред\s*хед(?:\s*саунд)?|red\s*head\s*sound)(?![а-яёіїєґa-z0-9])/gi, 'red head sound'],
        [/(?<![а-яёіїєґa-z0-9])(?:лостфильм|lost\s*film)(?![а-яёіїєґa-z0-9])/gi, 'lostfilm'],
        [/(?<![а-яёіїєґa-z0-9])(?:ньюстудио|new\s*studio)(?![а-яёіїєґa-z0-9])/gi, 'newstudio'],
        [/(?<![а-яёіїєґa-z0-9])(?:алексфильм|alex\s*film)(?![а-яёіїєґa-z0-9])/gi, 'alexfilm'],
        [/(?<![а-яёіїєґa-z0-9])(?:колдфильм|cold\s*film)(?![а-яёіїєґa-z0-9])/gi, 'coldfilm'],
        [/(?<![а-яёіїєґa-z0-9])(?:яск[ьъ]ер|jaskier)(?![а-яёіїєґa-z0-9])/gi, 'jaskier'],
        [/(?<![а-яёіїєґa-z0-9])(?:твшоус|tv\s*shows)(?![а-яёіїєґa-z0-9])/gi, 'tvshows'],
        [/(?<![а-яёіїєґa-z0-9])(?:вируспроджект|viruse\s*project)(?![а-яёіїєґa-z0-9])/gi, 'viruseproject'],
        [/(?<![а-яёіїєґa-z0-9])(?:левитация|le[\s-]*vitation)(?![а-яёіїєґa-z0-9])/gi, 'levitation'],
        [/(?<![а-яёіїєґa-z0-9])(?:анидаб|ani\s*dub)(?![а-яёіїєґa-z0-9])/gi, 'anidub'],
        [/(?<![а-яёіїєґa-z0-9])(?:анилибрия|ani\s*libria)(?![а-яёіїєґa-z0-9])/gi, 'anilibria'],
        [/(?<![а-яёіїєґa-z0-9])(?:студийная\s*банда|studio\s*band)(?![а-яёіїєґa-z0-9])/gi, 'студийная банда'],
        [/(?<![а-яёіїєґa-z0-9])(?:фларроу|flarrow\s*films?)(?![а-яёіїєґa-z0-9])/gi, 'flarrow films'],
        [/(?<![а-яёіїєґa-z0-9])(?:hdrezka\s*st\.?|hdrezka\s*studio|hdrezka|резка)(?![а-яёіїєґa-z0-9])/gi, 'hdrezka']
    ];

    const GENERIC_TR_STOP = new Set([
        'дубляж', 'дублированный', 'дублированная', 'дуб', 'дб', 'пд', 'dub',
        'многоголосый', 'многоголосая', 'многоголосный', 'многоголосная',
        'двухголосый', 'двухголосая', 'двухголосный', 'двухголосная',
        'одноголосый', 'одноголосая', 'одноголосный', 'одноголосная',
        'профессиональный', 'профессиональная', 'проф', 'любительский', 'любительская',
        'закадровый', 'закадровая', 'авторский', 'авторская', 'озвучка', 'озвучивание', 'перевод',
        'mvo', 'dvo', 'avo', 'lvo', 'vo', 'пм', 'пмз', 'двз',
        'студия', 'studio', 'официальный', 'официальная', 'оф', 'полный', 'полное', 'снг', 'рф',
        'русский', 'русская', 'русские', 'рус',
        'укр', 'ua', 'украинский', 'украинская', 'украинские', 'український', 'українська', 'українські',
        'субтитры', 'суб', 'sub', 'subs', 'subtitle', 'subtitles',
        'оригинал', 'оригинальный', 'оригинальная', 'orig', 'original',
        'английский', 'английская', 'английские', 'english', 'eng',
        'версия', 'реж', 'режиссерская', 'расширенная', 'extended', 'uncensored', 'без', 'цензуры'
    ]);

    const CYR_TO_LAT = {
        а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', ё: 'e', є: 'e',
        ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
        н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h',
        ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
    };

    function translitCanonical(str) {
        let out = '';
        const low = String(str || '').toLowerCase();
        for (let i = 0; i < low.length; i++) {
            const ch = low[i];
            out += (CYR_TO_LAT[ch] !== undefined) ? CYR_TO_LAT[ch] : ch;
        }
        return out
            .replace(/ph/g, 'f')
            .replace(/ck/g, 'k')
            .replace(/kh/g, 'h')
            .replace(/qu/g, 'kv')
            .replace(/c(?=[eiy])/g, 's')
            .replace(/c(?!h)/g, 'k')
            .replace(/w/g, 'v')
            .replace(/j/g, 'y')
            .replace(/oo/g, 'u')
            .replace(/ee|ea/g, 'i')
            .replace(/y/g, 'i')
            .replace(/([a-z])\1+/g, '$1')
            .replace(/[^a-z0-9 ]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function diceSimilarity(a, b) {
        const s1 = String(a || '').replace(/\s+/g, '');
        const s2 = String(b || '').replace(/\s+/g, '');
        if (!s1 || !s2) return 0;
        if (s1 === s2) return 1;
        if (s1.length < 2 || s2.length < 2) return 0;
        const bg = new Map();
        for (let i = 0; i < s1.length - 1; i++) {
            const g = s1.slice(i, i + 2);
            bg.set(g, (bg.get(g) || 0) + 1);
        }
        let hits = 0;
        for (let i = 0; i < s2.length - 1; i++) {
            const g = s2.slice(i, i + 2);
            const cnt = bg.get(g) || 0;
            if (cnt > 0) {
                bg.set(g, cnt - 1);
                hits++;
            }
        }
        return (2 * hits) / ((s1.length - 1) + (s2.length - 1));
    }

    function getImgLangMeta(el) {
        if (!el) return '';
        const parts = [];
        for (const img of el.querySelectorAll('img')) {
            const rawSrc = img.getAttribute('src') || '';
            const fileName = rawSrc.split(/[?#]/)[0].split('/').pop() || '';
            const alt = img.getAttribute('alt') || '';
            const title = img.getAttribute('title') || '';
            if (fileName) parts.push(fileName);
            if (alt) parts.push(alt);
            if (title) parts.push(title);
        }
        return parts.join(' ');
    }

    function detectOtherLangTag(raw, el = null) {
        const s = String(raw || '');
        const imgMeta = getImgLangMeta(el);
        if (/(?<![а-яёіїєґa-z0-9])(?:каз(?:ах[а-яё]*)?|kaz(?:akh(?:stan)?)?)(?![а-яёіїєґa-z0-9])/i.test(s) || s.includes('🇰🇿') || (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:kz|kaz(?:akh(?:stan)?)?|каз[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta))) return 'kz';
        if (/(?<![а-яёіїєґa-z0-9])(?:узб(?:ек[а-яё]*)?|uzb(?:ek(?:istan)?)?)(?![а-яёіїєґa-z0-9])/i.test(s) || s.includes('🇺🇿') || (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:uz|uzb(?:ek(?:istan)?)?|узб[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta))) return 'uz';
        if (/(?<![а-яёіїєґa-z0-9])(?:бел(?:орус|арус)[а-яёіїєґ]*|belarus[a-z]*)(?![а-яёіїєґa-z0-9])/i.test(s) || s.includes('🇧🇾') || (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:by|bel(?:arus[a-z]*)?|бел(?:орус|арус)[а-яёіїєґ]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta))) return 'by';
        if (/(?<![а-яёіїєґa-z0-9])(?:грузин[а-яё]*|georgia[a-z]*)(?![а-яёіїєґa-z0-9])/i.test(s) || s.includes('🇬🇪') || (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:ge|geo|georgia[a-z]*|грузин[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta))) return 'ge';
        if (/(?<![а-яёіїєґa-z0-9])(?:армян[а-яё]*|armenia[a-z]*)(?![а-яёіїєґa-z0-9])/i.test(s) || s.includes('🇦🇲') || (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:am|arm|armenia[a-z]*|армян[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta))) return 'am';
        if (/(?<![а-яёіїєґa-z0-9])(?:азерб[а-яё]*|azerbaijan[a-z]*)(?![а-яёіїєґa-z0-9])/i.test(s) || s.includes('🇦🇿') || (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:az|aze|azerbaijan[a-z]*|азерб[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta))) return 'az';
        if (/(?<![а-яёіїєґa-z0-9])татар[а-яё]*(?![а-яёіїєґa-z0-9])/i.test(s) || (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:tt|tatar|татар[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta))) return 'tt';
        return '';
    }

    function detectUaTranslator(raw, el = null, otherLang = null) {
        const s = String(raw || '');
        if (/(?<![а-яёіїєґa-z0-9])(?:укр|ukr|ukrain(?:e|ian)|украин[а-яё]*|україн[а-яёіїєґ]*|ua)(?![а-яёіїєґa-z0-9])/i.test(s)) return true;
        if (s.includes('🇺🇦')) return true;
        const resolvedOther = otherLang !== null ? otherLang : detectOtherLangTag(s, el);
        if (!resolvedOther && /[іїєґ]/i.test(s)) return true;
        const imgMeta = getImgLangMeta(el);
        if (imgMeta && /(?<![а-яёіїєґa-z0-9])(?:ua|ukr|ukrain(?:e|ian)|укр|україн[а-яёіїєґ]*|украин[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(imgMeta)) return true;
        return false;
    }

    function normalizeTranslatorStr(raw) {
        let s = String(raw || '');
        for (const [re, rep] of STUDIO_ALIASES) s = s.replace(re, ` ${rep} `);
        return normalizeForComparison(
            s
                .replace(/(?<![а-яёіїєґa-z0-9])(?:4k|uhd|hdr10\+?|hdr|dolby\s*vision|dv|1080p?|720p?|480p?|fhd|hd|sd|2160p|60fps|sdr|hevc|x264|x265|18\+|16\+|12\+|6\+|0\+)(?![а-яёіїєґa-z0-9])/gi, ' ')
                .replace(/(?<![а-яёіїєґa-z0-9])(?:без\s+цензуры|нецензурн[а-яё]*|uncensored|реж\.?\s*верси[яи]|режисс[её]рск[а-яё]*|расширенн[а-яё]*|director'?s?\s*cut)(?![а-яёіїєґa-z0-9])/gi, ' ')
                .replace(/(?<![а-яёіїєґa-z0-9])(?:дублированн[а-яё]+|полное\s+дублирование|дубляж|дуб|дб|пд)(?![а-яёіїєґa-z0-9])/gi, ' дубляж ')
        );
    }

    function extractStudioTokens(normStr) {
        return Array.from(new Set(
            String(normStr || '')
                .split(' ')
                .filter(w => w.length >= 2 && !GENERIC_TR_STOP.has(w))
        ));
    }

    function parseTranslatorMeta(raw, el = null) {
        const s = String(raw || '').trim();
        const norm = normalizeTranslatorStr(s);
        const studio = extractStudioTokens(norm);
        const studioStr = studio.join(' ');
        const rawLat = translitCanonical(studioStr);
        const latTokens = rawLat ? Array.from(new Set(rawLat.split(' ').filter(w => w.length >= 2))) : [];
        const lat = latTokens.length ? latTokens.join(' ') : rawLat;
        const otherLang = detectOtherLangTag(s, el);
        const isUa = detectUaTranslator(s, el, otherLang);
        return {
            raw: s,
            norm,
            studio,
            studioStr,
            lat,
            latNoSpace: lat.replace(/\s+/g, ''),
            latTokens,
            otherLang,
            isUa,
            isSub: /(?<![а-яёіїєґa-z0-9])(?:суб|sub|subs|subtitles?|субтитр[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(s),
            isOrig: /(?<![а-яёіїєґa-z0-9])(?:оригинал[а-яё]*|orig(?:inal)?|english|eng|английск[а-яё]*)(?![а-яёіїєґa-z0-9])/i.test(s),
            isDub: /(?<![а-яёіїєґa-z0-9])(?:дублирован[а-яё]*|дубляж|дуб|дб|пд|dub)(?![а-яёіїєґa-z0-9])/i.test(s),
            isMvo: /(?<![а-яёіїєґa-z0-9])(?:многоголос[а-яё]*|профессиональн[а-яё]*|закадров[а-яё]*|mvo|пм|пмз)(?![а-яёіїєґa-z0-9])/i.test(s),
            isDvo: /(?<![а-яёіїєґa-z0-9])(?:двухголос[а-яё]*|dvo|двз)(?![а-яёіїєґa-z0-9])/i.test(s),
            isAvo: /(?<![а-яёіїєґa-z0-9])(?:одноголос[а-яё]*|авторск[а-яё]*|любительск[а-яё]*|avo|lvo|vo)(?![а-яёіїєґa-z0-9])/i.test(s),
            is18Plus: /(?:18\+|(?<![а-яёіїєґa-z0-9])(?:без\s+цензур[а-яё]*|нецензур[а-яё]*|uncensored)(?![а-яёіїєґa-z0-9]))/i.test(s),
            isDirCut: /(?<![а-яёіїєґa-z0-9])(?:реж\.|режисс[её]рск[а-яё]*|расширенн[а-яё]*|director'?s?\s*cut|extended)(?![а-яёіїєґa-z0-9])/i.test(s)
        };
    }

    function matchRezkaTranslator(rawName) {
        const raw = String(rawName || '').trim();
        if (!raw || /^\d+$/.test(raw)) return null;

        const inp = parseTranslatorMeta(raw, null);
        if (!inp.norm && !inp.isUa && !inp.isSub && !inp.isOrig && !inp.otherLang) return null;

        const items = Array.from(document.querySelectorAll('#translators-list .b-translator__item[data-translator_id], .b-translators__list .b-translator__item[data-translator_id]'))
            .filter(el => el.id !== 'hde-translator-ext');
        if (!items.length) return null;

        let bestMatch = null;
        let bestScore = 0;

        for (const el of items) {
            const trId = el.getAttribute('data-translator_id');
            if (!trId) continue;
            const rawLabel = (el.getAttribute('title') || el.textContent || '').trim();
            const it = parseTranslatorMeta(rawLabel, el);

            if (inp.otherLang !== it.otherLang) continue;
            if (inp.isUa !== it.isUa) continue;
            if (inp.isSub && !it.isSub && !it.isOrig) continue;
            if (!inp.isSub && !inp.isOrig && (it.isSub || it.isOrig)) continue;
            if (!it.norm && !it.isUa && !it.isSub && !it.isOrig && !it.otherLang) continue;

            let score = 0;

            if (inp.studio.length > 0 && it.studio.length > 0) {
                if (inp.studioStr === it.studioStr || (inp.lat && inp.lat === it.lat)) {
                    score = 100;
                } else if (inp.latNoSpace.length >= 4 && inp.latNoSpace === it.latNoSpace) {
                    score = 96;
                } else if (inp.studioStr.length >= 3 && it.studioStr.length >= 3 && (it.studioStr.includes(inp.studioStr) || inp.studioStr.includes(it.studioStr))) {
                    score = 92;
                } else if (inp.latTokens.length > 0 && it.latTokens.length > 0 && (
                    inp.latTokens.every(t => it.latTokens.includes(t)) ||
                    it.latTokens.every(t => inp.latTokens.includes(t))
                )) {
                    score = 88;
                } else {
                    let hits = 0;
                    for (const tok of inp.latTokens) {
                        if (it.latTokens.some(t => t === tok || (tok.length >= 4 && t.length >= 4 && (t.includes(tok) || tok.includes(t))))) hits++;
                    }
                    if (hits > 0) {
                        score = Math.round((hits / Math.max(inp.latTokens.length, it.latTokens.length)) * 86);
                    }
                    if (inp.latNoSpace.length >= 4 && it.latNoSpace.length >= 4) {
                        const sim = diceSimilarity(inp.latNoSpace, it.latNoSpace);
                        if (sim >= 0.74) {
                            score = Math.max(score, Math.round(sim * 92));
                        }
                    }
                }
                if (score > 0 && inp.isDub && it.isDub) score = Math.min(100, score + 3);
            } else if (inp.studio.length === 0) {
                if (inp.isOrig && it.isOrig) {
                    score = 96;
                } else if (inp.isSub && it.isSub) {
                    score = it.isOrig ? 88 : 96;
                } else if (inp.isSub && it.isOrig) {
                    score = 80;
                } else if (inp.isDub && it.isDub && it.studio.length === 0) {
                    score = /(?<![а-яёіїєґa-z0-9])официальн/i.test(rawLabel) ? 95 : 92;
                } else if (inp.isDub && it.isDub) {
                    score = 70;
                } else if (inp.isDvo && it.isDvo && it.studio.length === 0) {
                    score = 92;
                } else if (inp.isDvo && it.isDvo) {
                    score = 68;
                } else if (inp.isMvo && it.isMvo && it.studio.length === 0) {
                    score = 90;
                } else if (inp.isMvo && it.isMvo) {
                    score = 68;
                } else if (inp.isAvo && it.isAvo && it.studio.length === 0) {
                    score = 90;
                } else if (inp.isAvo && it.isAvo) {
                    score = 66;
                } else if (inp.isUa && it.isUa) {
                    if (it.isDub && it.studio.length === 0) score = 95;
                    else if (it.studio.length === 0) score = 92;
                    else if (it.isMvo || it.isDvo) score = 74;
                    else score = 52;
                } else if (inp.otherLang && it.otherLang === inp.otherLang) {
                    score = it.studio.length === 0 ? 92 : 76;
                }
            } else {
                // У балансера указана студия, которой нет среди студий на Rezka — аккуратный откат по типу/языку
                if (inp.isOrig && it.isOrig) score = 54;
                else if (inp.isSub && it.isSub) score = it.isOrig ? 52 : 54;
                else if (inp.isSub && it.isOrig) score = 50;
                else if (inp.isDub && it.isDub && it.studio.length === 0) score = 52;
                else if (inp.isDvo && it.isDvo && it.studio.length === 0) score = 50;
                else if (inp.isMvo && it.isMvo && it.studio.length === 0) score = 50;
                else if (inp.isAvo && it.isAvo && it.studio.length === 0) score = 50;
                else if (inp.isUa && it.isUa && it.isDub && it.studio.length === 0) score = 50;
            }

            if (score > 0) {
                if (inp.is18Plus && it.is18Plus) score += 6;
                else if (inp.is18Plus !== it.is18Plus) score -= (inp.is18Plus ? 18 : 14);

                if (inp.isDirCut && it.isDirCut) score += 6;
                else if (inp.isDirCut !== it.isDirCut) score -= 14;
            }

            if (score > bestScore) {
                bestScore = score;
                bestMatch = { id: trId, label: rawLabel };
            }
        }

        return bestScore >= 48 ? bestMatch : null;
    }

    function sendExtPlayerWatchSave(forceImmediate = false, useKeepalive = false) {
        if (!settings.extPlayerAutoSaveContinue || !settings.watchHistoryRecording || !isWatchPage() || !getCurrentUserId()) return;
        if (!extPlayerRuntime.installed || extPlayerRuntime.activeTab !== 'ext') return;

        const base = getBaseMedia();
        if (!base || !base.postId) return;

        const ss = extPlayerRuntime.saveSync;
        const tp = extPlayerRuntime.progress;
        const p = getRezkaWatchParams(base.isSeries);
        if (!p.post_id) return;

        const season = base.isSeries ? (p.season || 1) : 0;
        const episode = base.isSeries ? (p.episode || 1) : 0;

        // Не сбрасываем статус «Просмотрено» (зелёный) при пересмотре фильма или старых серий
        const existingEntry = continueRuntime.map?.[String(p.post_id)];
        if (existingEntry && existingEntry.isWatched) {
            const isForwardEpisode = base.isSeries && (
                (existingEntry.season > 0 && season > existingEntry.season) ||
                (existingEntry.season > 0 && season === existingEntry.season && existingEntry.episode > 0 && episode > existingEntry.episode)
            );
            if (!isForwardEpisode) return;
        }

        const translatorId = String(p.translator_id || 1);
        const curTime = tp.time > 0 ? Math.max(10, Math.round(tp.time)) : 60;
        const curDur = tp.duration > 0 ? Math.max(curTime + 10, Math.round(tp.duration)) : 5400;

        const now = Date.now();
        const keyChanged = !ss.savedOnce ||
            ss.lastSeason !== season ||
            ss.lastEpisode !== episode ||
            ss.lastTranslatorId !== translatorId;
        const timeAdvanced = Math.abs(curTime - ss.lastTime) >= 25 && (now - ss.lastSaveTs) >= 45000;

        if (!keyChanged && !timeAdvanced && !forceImmediate) return;
        if (ss.inFlight && !useKeepalive) return;

        const body = new URLSearchParams({
            post_id: String(p.post_id),
            translator_id: translatorId,
            season: String(season),
            episode: String(episode),
            current_time: String(curTime),
            duration: String(curDur)
        }).toString();

        if (useKeepalive) {
            try {
                fetch('/ajax/send_save/', {
                    method: 'POST',
                    credentials: 'same-origin',
                    keepalive: true,
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                    body
                }).catch(() => {});
                ss.lastSaveTs = now;
                ss.lastTime = curTime;
            } catch {}
            return;
        }

        ss.inFlight = true;
        fetch('/ajax/send_save/', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
            body
        })
            .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(res => {
                if (!res || res.success === false) return;
                ss.savedOnce = true;
                ss.lastSaveTs = Date.now();
                ss.lastSeason = season;
                ss.lastEpisode = episode;
                ss.lastTranslatorId = translatorId;
                ss.lastTime = curTime;
                updateHeaderSavesCount(res.count);
                const rowId = res.id ? String(res.id) : (continueRuntime.map?.[String(p.post_id)]?.rowId || null);
                updateContinueCacheEntry(p.post_id, { rowId, isWatched: false, season, episode });
                if (typeof watchLaterRuntime.syncFromAutoSave === 'function') {
                    watchLaterRuntime.syncFromAutoSave(rowId);
                }
            })
            .catch(() => {})
            .finally(() => { ss.inFlight = false; });
    }

    function scheduleExtPlayerWatchSave(delayMs = 900) {
        if (!settings.extPlayerAutoSaveContinue || !settings.watchHistoryRecording || !getCurrentUserId()) return;
        const ss = extPlayerRuntime.saveSync;
        if (ss.debounceTimer) clearTimeout(ss.debounceTimer);
        ss.debounceTimer = setTimeout(() => {
            ss.debounceTimer = null;
            sendExtPlayerWatchSave(false, false);
        }, delayMs);
    }

    function handleExtPlayerProgressMessage(data) {
        if (!data || !extPlayerRuntime.installed || extPlayerRuntime.activeTab !== 'ext') return;
        const tp = extPlayerRuntime.progress;
        const ss = extPlayerRuntime.saveSync;
        let stateChanged = false;
        let tooltipNeedsRefresh = false;

        if (data.resetTranslation) {
            tp.translation = '';
            tp.matchedTranslatorId = null;
            tp.matchedTranslatorLabel = '';
            tp.hasExplicitTranslation = false;
            tooltipNeedsRefresh = true;
        }

        if (typeof data.season === 'number' && data.season > 0 && tp.season !== data.season) {
            tp.season = data.season;
            tp.hasExplicitEpisode = true;
            stateChanged = true;
            tooltipNeedsRefresh = true;
        }
        if (typeof data.episode === 'number' && data.episode > 0 && tp.episode !== data.episode) {
            tp.episode = data.episode;
            tp.hasExplicitEpisode = true;
            stateChanged = true;
            tooltipNeedsRefresh = true;
        }
        if (typeof data.translation === 'string' && data.translation.trim() && tp.translation !== data.translation.trim()) {
            tp.translation = data.translation.trim();
            tp.hasExplicitTranslation = true;
            const matched = matchRezkaTranslator(tp.translation);
            const nextId = matched ? matched.id : null;
            const nextLabel = matched ? matched.label : '';
            if (tp.matchedTranslatorId !== nextId || tp.matchedTranslatorLabel !== nextLabel) {
                tp.matchedTranslatorId = nextId;
                tp.matchedTranslatorLabel = nextLabel;
                tooltipNeedsRefresh = true;
                if (settings.extPlayerSyncTranslator) stateChanged = true;
            }
        }
        if (typeof data.time === 'number' && data.time >= 0) tp.time = data.time;
        if (typeof data.duration === 'number' && data.duration > 0) tp.duration = data.duration;

        if (tooltipNeedsRefresh && typeof watchLaterRuntime.refreshTooltip === 'function') {
            watchLaterRuntime.refreshTooltip();
        }

        if (data.event === 'play') {
            tp.playing = true;
            pauseRezkaNativePlayer();
            collapseR4FullPage();
        } else if (data.event === 'pause') {
            tp.playing = false;
            // Отменяем отложенную запись при мгновенном play(0)->pause(0) во время переключения озвучки
            if (!ss.savedOnce && tp.time < 2 && ss.debounceTimer) {
                clearTimeout(ss.debounceTimer);
                ss.debounceTimer = null;
            }
        }

        if (!settings.extPlayerAutoSaveContinue || !settings.watchHistoryRecording) return;

        if (data.event === 'play' || data.event === 'interact') {
            scheduleExtPlayerWatchSave(data.event === 'play' ? 750 : 1400);
        } else if (stateChanged && (tp.playing || ss.savedOnce)) {
            scheduleExtPlayerWatchSave(950);
        } else if (tp.playing && tp.time > 0) {
            if (!ss.savedOnce || (Math.abs(tp.time - ss.lastTime) >= 25 && Date.now() - ss.lastSaveTs >= 45000)) {
                sendExtPlayerWatchSave(false, false);
            }
        }
    }

    function getNativePlayerNodes() {
        const nodes = [];
        const add = (el) => { if (el && !nodes.includes(el)) nodes.push(el); };
        document.querySelectorAll('#player, #simple-seasons-tabs, .b-simple_seasons__list, #simple-episodes-tabs, .b-simple_episodes__list, #simple-episodes-list, .b-player__restricted').forEach(add);
        const player = document.getElementById('player');
        const pWrap = player && player.parentElement;
        if (pWrap && pWrap !== document.body && !pWrap.classList.contains('b-content__main') && !pWrap.contains(extPlayerRuntime.playerBox)) add(pWrap);
        return nodes;
    }

    function setNativePlayerHidden(hidden) {
        const nodes = getNativePlayerNodes();
        if (nodes.some(n => n.classList.contains('hde-hidden') !== hidden)) {
            runSafeDomUpdate(() => nodes.forEach(n => n.classList.toggle('hde-hidden', hidden)));
        }
    }

    function collapseR4FullPage() {
        if (!document.body?.classList.contains('r4-player-full-page')) return;
        try {
            document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));
        } catch {}
        if (document.body.classList.contains('r4-player-full-page')) {
            runSafeDomUpdate(() => document.body.classList.remove('r4-player-full-page'));
        }
    }

    function pauseRezkaNativePlayer() {
        try {
            pageWindow.sof?.tv?.player?.api?.('pause');
            pageWindow.CDNPlayer?.api?.('pause');
            document.querySelectorAll('#player video').forEach(v => v.pause());
        } catch {}
    }

    function pauseExtPlayer() {
        try {
            extPlayerRuntime.iframe?.contentWindow?.postMessage(
                { type: 'hde-pause' },
                extPlayerRuntime.iframeOrigin || 'https://tapeop.dev'
            );
        } catch {}
    }

    function syncExtPlayerFallbackButtonState() {
        try {
            extPlayerRuntime.iframe?.contentWindow?.postMessage(
                { type: 'hde-fallback-btn', show: Boolean(settings.extPlayerFallbackButton) },
                extPlayerRuntime.iframeOrigin || 'https://tapeop.dev'
            );
        } catch {}
    }

    function launchExtPlayerIframe(iframe, movie) {
        const movieForPlayer = {
            ...movie,
            showFallbackButton: Boolean(settings.extPlayerFallbackButton),
            parentOrigin: location.origin
        };
        const tabId = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
        const now = Date.now();
        let store = gmGet(EXT_PLAYER_MOVIE_KEY, {});
        if (!store || typeof store !== 'object') store = {};
        for (const k in store) if (now - (store[k].ts || 0) > 1800000) delete store[k];
        store[tabId] = store.latest = { movie: movieForPlayer, ts: now };
        gmSet(EXT_PLAYER_MOVIE_KEY, store);

        let payload = '';
        try { payload = encodeURIComponent(utf8ToBase64(JSON.stringify(movieForPlayer))); } catch {}
        runSafeDomUpdate(() => { iframe.src = 'https://tapeop.dev/#hde=' + tabId + (payload ? '&hded=' + payload : ''); });
    }

    function ensureExtPlayerIframeLoaded() {
        if (extPlayerRuntime.iframeLoaded || !extPlayerRuntime.iframe) return;
        if (!extPlayerRuntime.metadataResolved || !extPlayerRuntime.movie) { extPlayerRuntime.pendingLoad = true; return; }
        extPlayerRuntime.iframeLoaded = true;
        extPlayerRuntime.pendingLoad = false;
        launchExtPlayerIframe(extPlayerRuntime.iframe, extPlayerRuntime.movie);
    }

    function updateExtPlayerIframeHeight() {
        const { playerBox: box, iframe } = extPlayerRuntime;
        const w = box && box.clientWidth;
        if (!w || !iframe) return;
        const h = Math.max(460, Math.round(w * 9 / 16) + 40) + 'px';
        if (iframe.style.height !== h) runSafeDomUpdate(() => { iframe.style.height = h; });
    }

    function ensureExtPlayerItemPosition() {
        const { translatorsList: list, extPlayerItem: item } = extPlayerRuntime;
        if (list && item && list.firstElementChild !== item) runSafeDomUpdate(() => list.insertBefore(item, list.firstElementChild));
    }

    function syncTranslatorsActiveState() {
        const { translatorsList: list, extPlayerItem: item } = extPlayerRuntime;
        if (!list || !item) return;
        const natives = Array.from(list.querySelectorAll('.b-translator__item')).filter(el => el !== item);

        if (extPlayerRuntime.activeTab === 'ext' && settings.extPlayerEnabled) {
            const cur = natives.find(el => el.classList.contains('active'));
            if (cur) extPlayerRuntime.lastActiveNativeItem = cur;
            if (!item.classList.contains('active') || cur) {
                runSafeDomUpdate(() => { natives.forEach(el => el.classList.remove('active')); item.classList.add('active'); });
            }
        } else {
            const hasNative = natives.some(el => el.classList.contains('active'));
            if (item.classList.contains('active') || !hasNative) {
                runSafeDomUpdate(() => {
                    item.classList.remove('active');
                    if (!hasNative) (extPlayerRuntime.lastActiveNativeItem || natives[0])?.classList.add('active');
                });
            }
        }
    }

    function switchPlayerTab(tabName, clickedNativeItem = null) {
        if (!extPlayerRuntime.installed || !extPlayerRuntime.playerBox) return;
        if (clickedNativeItem) extPlayerRuntime.lastActiveNativeItem = clickedNativeItem;
        extPlayerRuntime.activeTab = tabName;
        syncTranslatorsActiveState();

        if (tabName === 'ext') collapseR4FullPage();

        runSafeDomUpdate(() => {
            if (tabName === 'ext') {
                pauseRezkaNativePlayer();
                setNativePlayerHidden(true);
                extPlayerRuntime.playerBox.classList.remove('hde-hidden');
                ensureExtPlayerIframeLoaded();
                updateExtPlayerIframeHeight();
            } else {
                pauseExtPlayer();
                extPlayerRuntime.playerBox.classList.add('hde-hidden');
                setNativePlayerHidden(false);
                window.dispatchEvent(new Event('resize'));
            }
        });
    }

    function getOrCreateTranslatorsList(anchor) {
        let list = document.querySelector('#translators-list, .b-translators__list');
        if (list) return list;
        const block = document.createElement('div');
        block.className = 'b-translators__block hde-synthetic-translators';
        block.innerHTML = '<div class="b-translators__title">Выбрать озвучку:</div><ul id="translators-list" class="b-translators__list"><li class="b-translator__item active" title="HDrezka">HDrezka</li></ul>';
        anchor.parentNode.insertBefore(block, anchor);
        return block.querySelector('#translators-list');
    }

    function installExtPlayerUi() {
        if (!settings.extPlayerEnabled || !isWatchPage() || document.readyState === 'loading') return false;
        if (extPlayerRuntime.installed || document.getElementById('hde-player-box')) return true;
        const player = document.getElementById('player');
        const initialMovie = player && getBaseMedia();
        if (!initialMovie) return false;

        runSafeDomUpdate(() => {
            const anchor = (player.parentElement && !player.parentElement.classList.contains('b-content__main')) ? player.parentElement : player;
            const list = getOrCreateTranslatorsList(anchor);
            extPlayerRuntime.lastActiveNativeItem = list.querySelector('.b-translator__item.active') || extPlayerRuntime.lastActiveNativeItem;

            const item = document.createElement('li');
            item.id = 'hde-translator-ext';
            item.className = 'b-translator__item hde-translator-item';
            item.title = 'Плеер HDrezka Extended';
            item.textContent = 'HDrezka Extended';
            list.insertBefore(item, list.firstChild);

            const box = document.createElement('div');
            box.id = 'hde-player-box';
            box.className = 'hde-player-box';
            const iframe = document.createElement('iframe');
            iframe.className = 'hde-iframe';
            iframe.allow = 'autoplay; fullscreen; encrypted-media';
            iframe.src = 'about:blank';
            box.appendChild(iframe);
            anchor.parentNode.insertBefore(box, anchor);

            Object.assign(extPlayerRuntime, { translatorsList: list, extPlayerItem: item, playerBox: box, iframe, movie: initialMovie, installed: true });

            item.addEventListener('click', (e) => {
                e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
                if (extPlayerRuntime.activeTab !== 'ext') {
                    switchPlayerTab('ext');
                } else if (document.body?.classList.contains('r4-translators-hide-enabled')) {
                    list.closest('.b-translators__block')?.classList.toggle('r4-show-translators');
                }
            }, true);

            list.addEventListener('click', (e) => {
                const clicked = e.target?.closest?.('.b-translator__item');
                if (clicked && clicked !== item) switchPlayerTab('rezka', clicked);
            }, true);

            if (typeof ResizeObserver === 'function') {
                extPlayerRuntime.resizeObserver = new ResizeObserver(updateExtPlayerIframeHeight);
                extPlayerRuntime.resizeObserver.observe(box);
            }
        });

        switchPlayerTab(settings.extPlayerDefault ? 'ext' : 'rezka');
        Promise.race([getVerifiedMediaPromise(), new Promise(r => setTimeout(() => r(initialMovie), EXT_PLAYER_METADATA_WAIT_MS))]).then(resolved => {
            if (resolved) extPlayerRuntime.movie = resolved;
            extPlayerRuntime.metadataResolved = true;
            if (extPlayerRuntime.activeTab === 'ext' || extPlayerRuntime.pendingLoad) ensureExtPlayerIframeLoaded();
        });
        return true;
    }

    function applyExtPlayerEnabled(enabled) {
        settings.extPlayerEnabled = Boolean(enabled);
        saveSettings(settings);
        if (!settings.extPlayerEnabled) {
            if (!extPlayerRuntime.installed) return;
            pauseExtPlayer();
            runSafeDomUpdate(() => {
                extPlayerRuntime.extPlayerItem?.classList.add('hde-hidden');
                extPlayerRuntime.playerBox?.classList.add('hde-hidden');
            });
            extPlayerRuntime.activeTab = 'rezka';
            syncTranslatorsActiveState();
            setNativePlayerHidden(false);
            window.dispatchEvent(new Event('resize'));
        } else if (extPlayerRuntime.installed) {
            runSafeDomUpdate(() => extPlayerRuntime.extPlayerItem?.classList.remove('hde-hidden'));
            ensureExtPlayerItemPosition();
            switchPlayerTab(settings.extPlayerDefault ? 'ext' : 'rezka');
        } else {
            installExtPlayerUi();
        }
    }

    function applyExtPlayerDefault(enabled) {
        settings.extPlayerDefault = Boolean(enabled);
        saveSettings(settings);
        if (settings.extPlayerEnabled && extPlayerRuntime.installed) switchPlayerTab(settings.extPlayerDefault ? 'ext' : 'rezka');
    }

    function applyExtPlayerAutoSaveContinue(enabled) {
        settings.extPlayerAutoSaveContinue = Boolean(enabled);
        saveSettings(settings);
    }

    function applyExtPlayerSyncTranslator(enabled) {
        settings.extPlayerSyncTranslator = Boolean(enabled);
        saveSettings(settings);
        if (typeof watchLaterRuntime.refreshTooltip === 'function') {
            watchLaterRuntime.refreshTooltip();
        }
    }

    function applyExtPlayerFallbackButton(enabled) {
        settings.extPlayerFallbackButton = Boolean(enabled);
        saveSettings(settings);
        syncExtPlayerFallbackButtonState();
    }

    function applyExtPlayerAutoFallback(enabled) {
        settings.extPlayerAutoFallback = Boolean(enabled);
        saveSettings(settings);
    }

    // =========================================================================
    // 11–12. МЕНЮ «HDrezka Extended» В HDREZKA IMPROVEMENT
    // =========================================================================
    const CUSTOM_FEATURES = [
        // Плеер HDrezka Extended
        { id: 'extPlayerEnabled', group: 'Плеер HDrezka Extended', label: 'Включить плеер HDrezka Extended', getValue: () => settings.extPlayerEnabled, onChange: applyExtPlayerEnabled },
        { id: 'extPlayerDefault', group: 'Плеер HDrezka Extended', label: 'Плеер HDrezka Extended по умолчанию', getValue: () => settings.extPlayerDefault, onChange: applyExtPlayerDefault },
        { id: 'extPlayerAutoSaveContinue', group: 'Плеер HDrezka Extended', label: 'Автосохранение просмотра из HDrezka Extended в «Досмотреть»', getValue: () => settings.extPlayerAutoSaveContinue, onChange: applyExtPlayerAutoSaveContinue },
        { id: 'extPlayerSyncTranslator', group: 'Плеер HDrezka Extended', label: 'Синхронизация озвучки из HDrezka Extended', getValue: () => settings.extPlayerSyncTranslator, onChange: applyExtPlayerSyncTranslator },
        { id: 'extPlayerFallbackButton', group: 'Плеер HDrezka Extended', label: 'Кнопка перехода на Rezka в заглушке HDrezka Extended', getValue: () => settings.extPlayerFallbackButton, onChange: applyExtPlayerFallbackButton },
        { id: 'extPlayerAutoFallback', group: 'Плеер HDrezka Extended', label: 'Автопереход на Rezka, если HDrezka Extended пуст', getValue: () => settings.extPlayerAutoFallback, onChange: applyExtPlayerAutoFallback },

        // Рейтинги
        { id: 'rtRatingsEnabled', group: 'Рейтинги', label: 'Рейтинги Rotten Tomatoes', getValue: () => settings.rtRatingsEnabled, onChange: applyRtRatingsEnabled },
        { id: 'restyleCardRatings', group: 'Рейтинги', label: 'Изменить облик оценок', getValue: () => settings.restyleCardRatings, onChange: applyRestyleCardRatings },
        { id: 'restyleFranchiseRatings', group: 'Рейтинги', label: 'Изменить стиль рейтинга у франшиз', getValue: () => settings.restyleFranchiseRatings, onChange: applyRestyleFranchiseRatings },
        { id: 'continueImdbColumn', group: 'Рейтинги', label: 'Добавление рейтинга в списке просмотренного', getValue: () => settings.continueImdbColumn, onChange: applyContinueImdbColumn },

        // Досмотреть, закладки и каталог
        {
            id: 'watchedCatalogMode',
            group: 'Досмотреть, закладки и каталог',
            type: 'tri',
            label: 'Фильтр просмотренного в каталоге',
            options: [
                { value: 'off', text: 'Выкл' },
                { value: 'dim', text: 'Затемнять' },
                { value: 'hide', text: 'Скрыть' }
            ],
            getValue: () => settings.watchedCatalogMode,
            onChange: applyWatchedCatalogMode
        },
        { id: 'watchedFilterOnlyFeatured', group: 'Досмотреть, закладки и каталог', label: 'Фильтр только в Популярных / Новинках / Подборках / Лучшем', getValue: () => settings.watchedFilterOnlyFeatured, onChange: applyWatchedFilterOnlyFeatured },
        { id: 'hideCountryKazakhstan', group: 'Досмотреть, закладки и каталог', label: 'Скрывать контент: Казахстан', getValue: () => settings.hideCountryKazakhstan, onChange: applyHideCountryKazakhstan },
        { id: 'hideCountryUzbekistan', group: 'Досмотреть, закладки и каталог', label: 'Скрывать контент: Узбекистан', getValue: () => settings.hideCountryUzbekistan, onChange: applyHideCountryUzbekistan },
        { id: 'continueSortEnabled', group: 'Досмотреть, закладки и каталог', label: 'Сортировка столбцов в «Досмотреть»', getValue: () => settings.continueSortEnabled, onChange: applyContinueSortEnabled },
        { id: 'watchHistoryBtnEnabled', group: 'Досмотреть, закладки и каталог', label: 'Кнопка «История просмотра»', getValue: () => settings.watchHistoryBtnEnabled, onChange: applyWatchHistoryBtnEnabled },
        { id: 'watchHistoryRecording', group: 'Досмотреть, закладки и каталог', label: 'Запись истории просмотра в «Досмотреть»', getValue: () => settings.watchHistoryRecording, onChange: applyWatchHistoryRecording },
        { id: 'watchLaterEnabled', group: 'Досмотреть, закладки и каталог', label: 'Кнопка «Посмотреть позже»', getValue: () => settings.watchLaterEnabled, onChange: applyWatchLaterEnabled },
        { id: 'continueIndicators', group: 'Досмотреть, закладки и каталог', label: 'Индикаторы «Досмотреть»', getValue: () => settings.continueIndicators, onChange: applyContinueIndicators },
        { id: 'continuePosterBadges', group: 'Досмотреть, закладки и каталог', label: 'Включить постеры со статусами', getValue: () => settings.continuePosterBadges, onChange: applyContinuePosterBadges },
        { id: 'highlightActiveFavs', group: 'Досмотреть, закладки и каталог', label: 'Подсветка активных закладок', getValue: () => settings.highlightActiveFavs, onChange: applyHighlightActiveFavs },

        // Интерфейс и шапка
        { id: 'darkTheme', group: 'Интерфейс и шапка', label: 'Темная тема сайта', getValue: isDarkThemeActive, onChange: applyDarkTheme },
        { id: 'fixedHeader', group: 'Интерфейс и шапка', label: 'Фиксированная шапка', getValue: () => settings.fixedHeader, onChange: applyFixedHeader },
        { id: 'logoLeft', group: 'Интерфейс и шапка', label: 'Перенос логотипа', getValue: () => settings.logoLeft, onChange: applyLogoLeft },
        { id: 'popularLinks', group: 'Интерфейс и шапка', label: 'Популярные в шапке', getValue: () => settings.popularLinks, onChange: applyPopularLinks },
        { id: 'stretchContentGrid', group: 'Интерфейс и шапка', label: 'Растянуть сетку контента', getValue: () => settings.stretchContentGrid, onChange: applyStretchContentGrid },
        { id: 'expandNewestSlider', group: 'Интерфейс и шапка', label: 'Расширить список новинок на главной', getValue: () => settings.expandNewestSlider, onChange: applyExpandNewestSlider },
        { id: 'hideHotSeries', group: 'Интерфейс и шапка', label: 'Отключить список горячих сериалов', getValue: () => settings.hideHotSeries, onChange: applyHideHotSeries },
        { id: 'hideSocialBar', group: 'Интерфейс и шапка', label: 'Отключить панель под плеером', getValue: () => settings.hideSocialBar, onChange: applyHideSocialBar },
        { id: 'hideActiveTranslator', group: 'Интерфейс и шапка', label: 'Скрытие текущей озвучки', getValue: () => settings.hideActiveTranslator, onChange: applyHideActiveTranslator },
        { id: 'convertDuration', group: 'Интерфейс и шапка', label: 'Конвертация времени', getValue: () => settings.convertDuration, onChange: applyConvertDuration },
        { id: 'copyTitleLink', group: 'Интерфейс и шапка', label: 'Копирование ссылки кликом по названию', getValue: () => settings.copyTitleLink, onChange: applyCopyTitleLink },
        { id: 'copyOrigTitle', group: 'Интерфейс и шапка', label: 'Копирование оригинального названия кликом', getValue: () => settings.copyOrigTitle, onChange: applyCopyOrigTitle },

        // Служебные настройки
        { id: 'groupCustomMenu', group: 'Служебные настройки', label: 'Группировка пунктов по категориям', getValue: () => settings.groupCustomMenu, onChange: applyGroupCustomMenu },
        { id: 'syncSettingsAcrossMirrors', group: 'Служебные настройки', label: 'Синхронизация настроек между зеркалами', getValue: () => settings.syncSettingsAcrossMirrors, onChange: applySyncSettingsAcrossMirrors }
    ];
    const CUSTOM_FEATURES_MAP = new Map(CUSTOM_FEATURES.map(f => [f.id, f]));

    function cleanRussiaLabelInMenu() {
        const settingsRoot = document.querySelector('.r4-settings');
        if (!settingsRoot) return;
        if (russiaLabelCleaned && settingsRoot.dataset.hdeCleaned === '1') return;
        const labelPattern = /[\s\u00A0]*\(\s*страна[\s\u00A0\-\u2010-\u2015]оккупант[^)]*\)/gi;
        for (const scope of [settingsRoot, document.getElementById('top-head')].filter(Boolean)) {
            if (!/оккупант/i.test(scope.textContent || '')) continue;
            runSafeDomUpdate(() => {
                const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null);
                for (let n; (n = walker.nextNode());) {
                    if (n.nodeValue && /страна[\s\u00A0\-\u2010-\u2015]оккупант/i.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(labelPattern, '');
                }
            });
        }
        settingsRoot.dataset.hdeCleaned = '1';
        russiaLabelCleaned = true;
    }

    function syncNativeSubmenuArrows() {
        const menuList = document.querySelector('.r4-settings > ul');
        if (!menuList) return;
        const menuVisible = !menuList.classList.contains('hidden');
        const updates = [];

        for (const li of menuList.children) {
            if (!li || li.id === 'hde-menu-section') continue;
            const arrow = li.querySelector('.r4-setting-submenu-arrow');
            if (!arrow) continue;
            const container = arrow.parentElement;
            const panel = (container && container.querySelector(':scope > ul')) ||
                li.querySelector(':scope > ul, :scope > div > ul') ||
                arrow.nextElementSibling;
            let isOpen = false;
            if (panel) {
                const cs = window.getComputedStyle ? window.getComputedStyle(panel) : null;
                isOpen = !panel.classList.contains('hidden') &&
                    panel.style.display !== 'none' &&
                    (!cs || (cs.display !== 'none' && cs.visibility !== 'hidden'));
                if (isOpen && menuVisible && panel.getBoundingClientRect().height <= 1) {
                    isOpen = false;
                }
            }
            if (arrow.classList.contains('hde-arrow-open') !== isOpen) {
                updates.push(() => arrow.classList.toggle('hde-arrow-open', isOpen));
            }
        }

        if (updates.length) runSafeDomUpdate(() => updates.forEach(fn => fn()));
    }

    function syncCustomMenuStates() {
        const items = document.querySelectorAll('#hde-menu-section .hde-item, #hde-menu-section .hde-tri-item');
        if (!items.length) return;
        runSafeDomUpdate(() => items.forEach(wrap => {
            const f = CUSTOM_FEATURES_MAP.get(wrap.dataset.featureId);
            if (!f) return;
            const val = wrap.querySelector('.r4-setting-text-value');
            if (f.type === 'tri') {
                const curVal = f.getValue();
                const idx = Math.max(0, f.options.findIndex(o => o.value === curVal));
                const txt = f.options[idx].text;
                if (wrap.dataset.triIdx !== String(idx)) wrap.dataset.triIdx = String(idx);
                if (val && val.textContent !== txt) val.textContent = txt;
            } else {
                const on = Boolean(f.getValue());
                const txt = on ? 'Вкл' : 'Выкл';
                if (wrap.classList.contains('is-on') !== on) wrap.classList.toggle('is-on', on);
                if (val && val.textContent !== txt) val.textContent = txt;
            }
        }));
    }

    function injectIntoImprovementMenu() {
        cleanRussiaLabelInMenu();
        const menuList = document.querySelector('.r4-settings > ul');
        if (!menuList) return false;

        syncNativeSubmenuArrows();

        const existing = document.getElementById('hde-menu-section');
        if (existing) {
            if (menuList.lastElementChild !== existing) runSafeDomUpdate(() => menuList.appendChild(existing));
            if (isCustomSectionOpen) syncCustomMenuStates();
            return true;
        }

        const liSection = document.createElement('li');
        liSection.id = 'hde-menu-section';
        liSection.innerHTML = `<div class="r4-setting hde-submenu"><div class="r4-setting-text-block"><span class="r4-setting-label">HDrezka Extended</span></div><span class="r4-setting-submenu-arrow" style="transform:rotate(${isCustomSectionOpen ? '0deg' : '180deg'})"></span><ul class="${isCustomSectionOpen ? '' : 'hidden'}"></ul></div>`;

        const submenuDiv = liSection.firstElementChild;
        const arrowSpan = submenuDiv.querySelector('.r4-setting-submenu-arrow');
        const subUl = submenuDiv.querySelector('ul');
        subUl.addEventListener('click', (e) => e.stopPropagation());

        let lastGroup = null;
        for (const f of CUSTOM_FEATURES) {
            if (f.group && f.group !== lastGroup) {
                lastGroup = f.group;
                const grpLi = document.createElement('li');
                grpLi.className = 'hde-group-header';
                grpLi.textContent = f.group;
                subUl.appendChild(grpLi);
            }

            const itemLi = document.createElement('li');
            if (f.type === 'tri') {
                const curVal = f.getValue();
                const idx = Math.max(0, f.options.findIndex(o => o.value === curVal));
                itemLi.innerHTML = `<div class="r4-tumbler-wrapper r4-setting hde-tri-item" data-feature-id="${f.id}" data-tri-idx="${idx}"><div class="r4-tumbler"><div class="r4-tumbler-point" data-opt-idx="0"></div><div class="r4-tumbler-point" data-opt-idx="1"></div><div class="r4-tumbler-point" data-opt-idx="2"></div><div class="r4-tumbler-dot"></div></div><div class="r4-setting-text-block"><span class="r4-setting-label"></span><span class="r4-setting-text-value">${escapeHtml(f.options[idx].text)}</span></div></div>`;
                const wrap = itemLi.firstElementChild;
                wrap.querySelector('.r4-setting-label').textContent = f.label;
                const valSpan = wrap.querySelector('.r4-setting-text-value');

                wrap.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const pt = e.target?.closest?.('.r4-tumbler-point[data-opt-idx]');
                    const curIdx = Math.max(0, f.options.findIndex(o => o.value === f.getValue()));
                    const nextIdx = pt ? parseInt(pt.dataset.optIdx, 10) : ((curIdx + 1) % f.options.length);
                    f.onChange(f.options[nextIdx].value);
                    runSafeDomUpdate(() => {
                        const actualIdx = Math.max(0, f.options.findIndex(o => o.value === f.getValue()));
                        wrap.dataset.triIdx = String(actualIdx);
                        valSpan.textContent = f.options[actualIdx].text;
                    });
                });
            } else {
                const on = Boolean(f.getValue());
                itemLi.innerHTML = `<div class="r4-tumbler-wrapper r4-on-of-tumbler r4-setting hde-item${on ? ' is-on' : ''}" data-feature-id="${f.id}"><div class="r4-tumbler"><div class="r4-tumbler-point"></div><div class="r4-tumbler-point"></div><div class="r4-tumbler-dot"></div></div><div class="r4-setting-text-block"><span class="r4-setting-label"></span><span class="r4-setting-text-value">${on ? 'Вкл' : 'Выкл'}</span></div></div>`;
                const wrap = itemLi.firstElementChild;
                wrap.querySelector('.r4-setting-label').textContent = f.label;
                const valSpan = wrap.querySelector('.r4-setting-text-value');

                wrap.addEventListener('click', (e) => {
                    e.stopPropagation();
                    f.onChange(!Boolean(f.getValue()));
                    runSafeDomUpdate(() => {
                        const actual = Boolean(f.getValue());
                        wrap.classList.toggle('is-on', actual);
                        valSpan.textContent = actual ? 'Вкл' : 'Выкл';
                    });
                });
            }
            subUl.appendChild(itemLi);
        }

        submenuDiv.addEventListener('click', (e) => {
            e.stopPropagation();
            isCustomSectionOpen = !isCustomSectionOpen;
            runSafeDomUpdate(() => {
                subUl.classList.toggle('hidden', !isCustomSectionOpen);
                if (arrowSpan) arrowSpan.style.transform = isCustomSectionOpen ? 'rotate(0deg)' : 'rotate(180deg)';
            });
            if (isCustomSectionOpen) {
                syncCustomMenuStates();
                requestAnimationFrame(() => {
                    const ul = document.querySelector('.r4-settings > ul');
                    if (ul && ul.scrollTop < Math.max(0, liSection.offsetTop - 8)) {
                        ul.scrollTo({ top: Math.max(0, liSection.offsetTop - 8), behavior: 'smooth' });
                    }
                });
            }
        });

        runSafeDomUpdate(() => menuList.appendChild(liSection));
        return true;
    }

    // =========================================================================
    // 13. ЗАПУСК, ЗАЩИТА ОТ ГОРЯЧИХ КЛАВИШ R4 И ОПТИМИЗИРОВАННЫЕ НАБЛЮДАТЕЛИ
    // =========================================================================
    const R4_BLOCKED_HOTKEYS = new Set(['Space', 'KeyF', 'KeyN', 'KeyP', 'ArrowLeft', 'ArrowRight']);

    function guardR4HotkeysWhenExtPlayerActive(e) {
        if (!extPlayerRuntime.installed || extPlayerRuntime.activeTab !== 'ext' || !settings.extPlayerEnabled) return;
        if (!R4_BLOCKED_HOTKEYS.has(e.code)) return;
        const active = document.activeElement;
        const target = e.target;
        const isEditable = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
        if (isEditable(active) || isEditable(target)) return;
        e.stopPropagation();
    }

    window.addEventListener('keydown', guardR4HotkeysWhenExtPlayerActive, true);
    window.addEventListener('keyup', guardR4HotkeysWhenExtPlayerActive, true);

    window.addEventListener('message', (ev) => {
        const fromExtPlayer = Boolean(
            extPlayerRuntime.iframe &&
            extPlayerRuntime.iframe.contentWindow &&
            ev.source === extPlayerRuntime.iframe.contentWindow &&
            EXT_PLAYER_ORIGINS.has(ev.origin)
        );
        if (fromExtPlayer && ev.origin) {
            extPlayerRuntime.iframeOrigin = ev.origin;
        }
        if (ev.data?.type === 'hde-progress') {
            if (fromExtPlayer) handleExtPlayerProgressMessage(ev.data);
            return;
        }
        if (ev.data?.type === 'hde-switch-rezka') {
            if (extPlayerRuntime.installed && fromExtPlayer) switchPlayerTab('rezka');
            return;
        }
        if (ev.data?.type === 'hde-no-players') {
            if (!fromExtPlayer) return;
            if (extPlayerRuntime.extPlayerItem && extPlayerRuntime.movie) {
                extPlayerRuntime.extPlayerItem.title = `В базе HDrezka Extended пока нет источников для этого релиза (${extPlayerRuntime.movie.year || ''})`;
            }
            if (
                settings.extPlayerAutoFallback &&
                !extPlayerRuntime.autoFallbackDone &&
                extPlayerRuntime.installed &&
                extPlayerRuntime.activeTab === 'ext' &&
                !extPlayerRuntime.movie?.isUpcomingTrailer &&
                Boolean(document.getElementById('cdnplayer'))
            ) {
                extPlayerRuntime.autoFallbackDone = true;
                switchPlayerTab('rezka');
            }
            return;
        }
        if (
            ev.source !== window &&
            extPlayerRuntime.installed &&
            extPlayerRuntime.activeTab === 'ext' &&
            settings.extPlayerEnabled &&
            (ev.data?.event === 'play' || ev.data?.event === 'resumed' || ev.data?.event === 'started')
        ) {
            pauseRezkaNativePlayer();
            collapseR4FullPage();
        }
    });

    window.addEventListener('resize', () => {
        syncHeaderSpacer();
        syncPopularLinksLayout();
        syncNewestSliderLayout();
        updateExtPlayerIframeHeight();
    }, { passive: true });

    window.addEventListener('pagehide', () => {
        flushImdbCache();
        if (settings.watchHistoryRecording && extPlayerRuntime.progress.playing && extPlayerRuntime.saveSync.savedOnce) {
            sendExtPlayerWatchSave(true, true);
        }
    });

    document.addEventListener('click', (e) => {
        const t = e.target;
        if (t?.closest?.('#top-head')) {
            requestAnimationFrame(() => { syncHeaderSpacer(); moveSettingsButtonToThemeSlot(); injectIntoImprovementMenu(); });
        }
        if (t?.closest?.('.r4-settings')) {
            requestAnimationFrame(syncNativeSubmenuArrows);
            setTimeout(syncNativeSubmenuArrows, 80);
        }
        if (isContinuePage() && t?.closest?.('.b-videosaves__list_item[id^="videosave-"] .controls')) {
            setTimeout(syncContinueCacheFromCurrentPage, 450);
            setTimeout(syncContinueCacheFromCurrentPage, 1100);
        }
        if (isFavoritesPage() && t?.closest?.('.b-content__inline_item, .b-favorites_content__cats_list')) {
            setTimeout(() => fetchFavoritesMap(true), 600);
        }
    }, true);

    document.addEventListener('change', (e) => {
        if (e.target?.closest?.('#user-favorites-holder')) {
            setTimeout(normalizeFavoriteButtonText, 250);
            setTimeout(normalizeFavoriteButtonText, 750);
        }
    }, true);

    function syncPageUi() {
        ensureStyleElement();
        installRezkaHistoryInterceptor();
        installUnifiedHeader();
        moveSettingsButtonToThemeSlot();
        installPopularLinks();
        hidePromoBanners();
        markHotSeriesBlocks();
        installNewestSliderControls();
        syncNewestSliderIfNeeded();
        injectIntoImprovementMenu();
        installTitleCopyLink();
        installRottenTomatoesRatings();
        syncDurationDisplay();
        installWatchHistoryAction();
        installWatchLaterAction();
        normalizeFavoriteButtonText();
        const indicatorsSynced = syncContinueIndicators();
        if (!indicatorsSynced) syncCatalogFilters(false);
        syncCardRatingsStyle();
        syncContinueImdbColumn();
        syncFranchiseRatingsStyle();
        if (settings.extPlayerEnabled && isWatchPage()) {
            if (!extPlayerRuntime.installed) installExtPlayerUi();
            else {
                ensureExtPlayerItemPosition();
                if (extPlayerRuntime.activeTab === 'ext') { syncTranslatorsActiveState(); setNativePlayerHidden(true); }
            }
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncPageUi, { once: true });
    else syncPageUi();

    window.addEventListener('load', () => {
        syncPageUi();
        syncHeaderSpacer();
        syncPopularLinksLayout();
        syncNewestSliderLayout();
    }, { once: true });

    function isIgnoredMutation(mutations) {
        for (let i = 0; i < mutations.length; i++) {
            const t = mutations[i].target;
            const el = t && (t.nodeType === 1 ? t : t.parentElement);
            if (!el || !el.closest('#cdnplayer, #oframecdnplayer, #hde-player-box, #hd-comments-list')) return false;
        }
        return true;
    }

    let mutationTimer = null;
    observer = new MutationObserver((mutations) => {
        if (internalMutationDepth > 0 || mutationTimer !== null) return;
        if (isIgnoredMutation(mutations)) return;
        mutationTimer = setTimeout(() => { mutationTimer = null; syncPageUi(); }, 120);
    });

    const RELEVANT_BODY_CLASS_RE = /^(?:b-theme__template__night|r4-style|r4-imdb|r4-content-size-|r4-font-|r4-player-|r4-hide-)/;
    const getBodyStyleSignature = () => document.body
        ? Array.from(document.body.classList).filter(c => RELEVANT_BODY_CLASS_RE.test(c)).sort().join(' ')
        : '';

    let lastBodyStyleSignature = '';
    let prevR4CountriesHide = false;
    let bodyClassRaf = 0;

    function onBodyClassChange() {
        const nextSig = getBodyStyleSignature();
        if (nextSig === lastBodyStyleSignature) return;
        lastBodyStyleSignature = nextSig;

        const isR4CountriesHide = Boolean(document.body?.classList.contains('r4-hide-countries-hide'));
        if (isR4CountriesHide && !prevR4CountriesHide) {
            countryFilterRuntime.tempRevealed = false;
        }
        prevR4CountriesHide = isR4CountriesHide;

        if (bodyClassRaf) return;
        bodyClassRaf = requestAnimationFrame(() => {
            bodyClassRaf = 0;
            syncHeaderSpacer();
            syncPopularLinksLayout();
            syncNewestSliderLayout();
            syncCatalogFilters(true);
            updateExtPlayerIframeHeight();
            if (isContinuePage() && settings.continueImdbColumn) syncContinueImdbColumn(true);
            if (settings.restyleCardRatings) syncCardRatingsStyle(true);
            if (settings.restyleFranchiseRatings) syncFranchiseRatingsStyle(true);
            if (isCustomSectionOpen) syncCustomMenuStates();
        });
    }

    (function startObserving() {
        if (document.body) {
            lastBodyStyleSignature = getBodyStyleSignature();
            prevR4CountriesHide = Boolean(document.body.classList.contains('r4-hide-countries-hide'));
            observer.observe(document.body, { childList: true, subtree: true });
            bodyClassObserver = new MutationObserver(onBodyClassChange);
            bodyClassObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        } else {
            requestAnimationFrame(startObserving);
        }
    })();

    // =========================================================================
    // 14. СТОРОНА ПЛЕЕРА HDREZKA EXTENDED: ПОИСК, ПРОГРЕСС И УМНЫЙ FALLBACK
    // =========================================================================
    function initExtPlayerSide() {
        if (window.self === window.top) return;
        const movie = resolveMovieDataOnExtPlayer();
        if (!movie) return;
        try {
            window.name = 'hde_cache:' + JSON.stringify(movie);
            if (location.hash && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
        } catch {}
        cleanExtPlayerEmbedUi();
        installExtPlayerPauseListener();
        injectKinoboxSmartSearch(movie);
    }

    function resolveMovieDataOnExtPlayer() {
        const hash = String(location.hash || '');
        const dm = hash.match(/(?:[?#&]|^)hded=([^&]+)/i);
        if (dm) {
            try { const p = JSON.parse(base64ToUtf8(decodeURIComponent(dm[1]))); if (p?.title) return p; } catch {}
        }
        const store = gmGet(EXT_PLAYER_MOVIE_KEY, null);
        const im = hash.match(/(?:[?#&]|^)hde=([a-z0-9_]+)/i);
        if (store && im && store[im[1]]?.movie) return store[im[1]].movie;
        try {
            if (window.name?.startsWith('hde_cache:')) {
                const c = JSON.parse(window.name.slice(10));
                if (c?.title) return c;
            }
        } catch {}
        if (store?.latest?.movie && (Date.now() - (store.latest.ts || 0) < 1800000)) return store.latest.movie;
        return null;
    }

    function installExtPlayerPauseListener() {
        window.addEventListener('message', (ev) => {
            if (ev.source !== window.parent || ev.data?.type !== 'hde-pause') return;
            document.querySelectorAll('video').forEach(v => v.pause());
            document.querySelectorAll('iframe').forEach(f => {
                try {
                    f.contentWindow.postMessage(JSON.stringify({ api: 'pause', method: 'pause' }), '*');
                    f.contentWindow.postMessage({ api: 'pause', method: 'pause', key: 'kodik_player_api', value: { method: 'pause' } }, '*');
                } catch {}
            });
        });
    }

    function injectKinoboxSmartSearch(movie) {
        const movieLit = JSON.stringify(JSON.stringify(movie));
        const verLit = JSON.stringify(EXT_PLAYER_PROTOCOL_VERSION);
        const code = `(function(){
            var D=JSON.parse(${movieLit}),V=${verLit},origFetch=window.fetch.bind(window);
            var P_ORIGIN="*";
            try{
                if(location.ancestorOrigins&&location.ancestorOrigins.length&&/^https?:\\/\\/[^/]+$/i.test(location.ancestorOrigins[0])){
                    P_ORIGIN=location.ancestorOrigins[0];
                }else if(document.referrer){
                    var refOrigin=new URL(document.referrer).origin;
                    if(/^https?:\\/\\/[^/]+$/i.test(refOrigin))P_ORIGIN=refOrigin;
                }
            }catch(e){}
            if(P_ORIGIN==="*"&&/^https?:\\/\\/[^/]+$/i.test(String(D.parentOrigin||""))){
                P_ORIGIN=String(D.parentOrigin);
            }
            var P={playing:false,season:0,episode:0,time:0,duration:0,translation:""};
            var lastEmitTs=0,interactTimer=null,hasRealPlay=false,bridgeConnected=false,lastBalSrc="",balWatchScheduled=false;
            var frameTag=D.isSeries?"hde_bal_frame:1":"hde_bal_frame:0";

            function esc(s){return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}
            function buildUrl(p){var u=new URL("https://api.kinobox.tv/api/players");for(var k in p)if(p[k]!==undefined&&p[k]!==null&&String(p[k]).trim()!=="")u.searchParams.set(k,String(p[k]).trim());return u.toString();}
            function urlKey(s){return String(s||"").replace(/^https?:/i,"").trim();}
            function toInt(v){
                if(typeof v==="number")return (v>0&&v<5000)?Math.floor(v):0;
                if(typeof v!=="string")return 0;
                var m=v.match(/(?:^|\\D)(\\d{1,4})(?:\\D|$)/);
                var n=m?parseInt(m[1],10):0;
                return (n>0&&n<5000)?n:0;
            }
            function toSec(v){var n=parseFloat(v);return (!isNaN(n)&&n>=0&&n<86400)?n:null;}
            function cleanTr(v){
                if(!v)return "";
                if(typeof v==="object")v=v.title||v.name||v.label||"";
                if(typeof v!=="string")return "";
                var s=v.replace(/(?<![а-яёіїєґa-z0-9])(?:4k|uhd|hdr)(?![а-яёіїєґa-z0-9])/gi,"").replace(/\\s+/g," ").trim().slice(0,80);
                return /^\\d+$/.test(s)?"":s;
            }
            function emitProgress(evName,force,resetTr){
                var now=Date.now();
                if(!force&&evName==="time"&&now-lastEmitTs<5000)return;
                lastEmitTs=now;
                try{
                    window.parent.postMessage({
                        type:"hde-progress",
                        event:evName||"update",
                        playing:P.playing,
                        season:P.season||0,
                        episode:P.episode||0,
                        time:Math.round(P.time||0),
                        duration:Math.round(P.duration||0),
                        translation:P.translation||"",
                        resetTranslation:!!resetTr
                    },P_ORIGIN);
                }catch(e){}
            }
            function watchBalancerSrcSwitch(){
                balWatchScheduled=false;
                var frames=document.querySelectorAll("iframe"),mainFrame=null,mainIsBig=false;
                for(var j=0;j<frames.length;j++){
                    if(frames[j].name!==frameTag)frames[j].name=frameTag;
                }
                if(frames.length===1){
                    var s0=frames[0].getAttribute("src")||"";
                    if(s0&&s0!=="about:blank")mainFrame=frames[0];
                }else{
                    for(var i=0;i<frames.length;i++){
                        var f=frames[i],src=f.getAttribute("src")||"";
                        if(!src||src==="about:blank")continue;
                        var r=f.getBoundingClientRect();
                        var isBig=r.width>200&&r.height>150;
                        if(isBig&&!mainIsBig){mainFrame=f;mainIsBig=true;}
                        else if(!mainFrame){mainFrame=f;}
                    }
                }
                if(mainFrame){
                    var mainSrc=mainFrame.getAttribute("src")||"";
                    if(mainSrc&&mainSrc!==lastBalSrc){
                        var switched=!!lastBalSrc;
                        lastBalSrc=mainSrc;
                        if(switched){
                            P.translation="";
                            P.playing=false;
                            hasRealPlay=false;
                            bridgeConnected=false;
                            emitProgress("update",true,true);
                        }
                    }
                }
            }
            function scheduleBalWatch(){
                if(balWatchScheduled)return;
                balWatchScheduled=true;
                requestAnimationFrame(watchBalancerSrcSwitch);
            }
            watchBalancerSrcSwitch();
            if(typeof MutationObserver==="function"&&document.documentElement){
                new MutationObserver(scheduleBalWatch).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:["src"]});
            }

            function applyExtracted(info,evName,resetTr){
                if(!info)return;
                var changed=!!resetTr;
                if(info.season&&info.season!==P.season){P.season=info.season;changed=true;}
                if(info.episode&&info.episode!==P.episode){P.episode=info.episode;changed=true;}
                if(info.translation&&info.translation!==P.translation){P.translation=info.translation;changed=true;}
                if(info.time!==null&&info.time!==undefined&&(info.time>0||evName!=="update"||P.time===0)){P.time=info.time;}
                if(info.duration&&info.duration>0){P.duration=info.duration;}
                if(evName==="play"){
                    P.playing=true;hasRealPlay=true;
                    if(interactTimer){clearTimeout(interactTimer);interactTimer=null;}
                    emitProgress("play",true,resetTr);
                }else if(evName==="pause"){
                    P.playing=false;
                    emitProgress("pause",true,resetTr);
                }else if(changed){
                    emitProgress(evName||"update",true,resetTr);
                }else if(evName==="time"&&P.playing){
                    emitProgress("time",false,false);
                }
            }
            function pickTranslation(obj){
                if(!obj||typeof obj!=="object")return "";
                return cleanTr(obj.translation||obj.translation_name||obj.translationName||obj.voice||obj.voiceName||obj.dub||obj.studio||obj.translator);
            }
            function parseObjRecursive(obj,depth){
                if(!obj||typeof obj!=="object"||depth>3)return {season:0,episode:0,time:null,duration:0,translation:""};
                var res={
                    season:toInt(obj.season||obj.season_number||obj.seasonNumber),
                    episode:toInt(obj.episode||obj.episode_number||obj.episodeNumber||obj.seria||obj.series),
                    time:toSec(obj.time!==undefined?obj.time:(obj.currentTime!==undefined?obj.currentTime:obj.current_time)),
                    duration:toSec(obj.duration)||0,
                    translation:pickTranslation(obj)
                };
                var nested=[obj.value,obj.data,obj.info,obj.payload,obj.detail,obj.episodeInfo];
                for(var i=0;i<nested.length;i++){
                    if(nested[i]&&typeof nested[i]==="object"){
                        var sub=parseObjRecursive(nested[i],depth+1);
                        if(!res.season&&sub.season)res.season=sub.season;
                        if(!res.episode&&sub.episode)res.episode=sub.episode;
                        if(res.time===null&&sub.time!==null)res.time=sub.time;
                        if(!res.duration&&sub.duration)res.duration=sub.duration;
                        if(!res.translation&&sub.translation)res.translation=sub.translation;
                    }
                }
                return res;
            }
            function detectEventName(raw){
                if(!raw||typeof raw!=="object")return "";
                var ev=String(raw.event||raw.key||raw.type||raw.api||raw.method||raw.action||"").toLowerCase();
                if(/(?:^|_|:)(?:play|started|resumed|playing)$|kodik_player_play/.test(ev))return "play";
                if(/(?:^|_|:)(?:pause|paused|stop|stopped)$|kodik_player_pause/.test(ev))return "pause";
                if(/time|progress|position|seek/.test(ev))return "time";
                if(/episode|season|seria|translation|voice|audio|new|change/.test(ev))return "update";
                return "";
            }
            function parseUrlParams(uStr){
                try{
                    var u=new URL(uStr,location.href);
                    return {
                        season:toInt(u.searchParams.get("season")||u.searchParams.get("s")),
                        episode:toInt(u.searchParams.get("episode")||u.searchParams.get("e")||u.searchParams.get("seria")),
                        time:null,duration:0,
                        translation:cleanTr(u.searchParams.get("translation")||u.searchParams.get("voice")||"")
                    };
                }catch(e){return null;}
            }
            window.addEventListener("message",function(ev){
                var d=ev.data;
                if(d&&d.type==="hde-fallback-btn"){
                    if(ev.source!==window.parent)return;
                    D.showFallbackButton=!!d.show;
                    var b=document.getElementById("hde-fallback-rezka-btn");
                    if(b)b.style.display=D.showFallbackButton?"inline-block":"none";
                    return;
                }
                if(!d||ev.source===window.parent)return;
                if(d&&d.type==="hde-bal-state"){
                    var balEv=d.event==="hello"?"update":(d.event||"update");
                    var balInfo={
                        season:toInt(d.season),
                        episode:toInt(d.episode),
                        translation:cleanTr(d.translation),
                        time:toSec(d.time),
                        duration:toSec(d.duration)||0
                    };
                    if(d.event!=="hello"||balInfo.season||balInfo.episode||balInfo.translation||(balInfo.time!==null&&balInfo.time>0)){
                        bridgeConnected=true;
                        if(interactTimer){clearTimeout(interactTimer);interactTimer=null;}
                    }
                    applyExtracted(balInfo,balEv,false);
                    return;
                }
                if(typeof d==="string"){
                    if(d[0]==="{"){try{d=JSON.parse(d);}catch(e){return;}}
                    else return;
                }
                if(!d||typeof d!=="object"||String(d.type||"").indexOf("hde-")===0)return;
                var evName=detectEventName(d);
                var info=parseObjRecursive(d,0);
                if(evName==="time"&&info.time===null&&typeof d.value==="number")info.time=toSec(d.value);
                if(evName==="time"&&info.time===null&&typeof d.data==="number")info.time=toSec(d.data);
                if(String(d.key||"").toLowerCase()==="kodik_player_duration_update"&&typeof d.value==="number")info.duration=toSec(d.value)||0;
                if(evName==="time"&&info.time!==null&&info.time>0&&!P.playing){P.playing=true;hasRealPlay=true;emitProgress("play",true,false);}
                if(evName||info.season||info.episode||info.translation)applyExtracted(info,evName,false);
            });
            try{
                var origLsSet=Storage.prototype.setItem;
                Storage.prototype.setItem=function(k,v){
                    origLsSet.call(this,k,v);
                    if(this===window.localStorage&&typeof v==="string"&&v[0]==="{"){
                        try{
                            var parsed=JSON.parse(v);
                            var info=parseObjRecursive(parsed,0);
                            if(info.season||info.episode||info.translation)applyExtracted(info,"update",false);
                        }catch(e){}
                    }
                };
            }catch(e){}
            window.addEventListener("blur",function(){
                setTimeout(function(){
                    if(hasRealPlay||bridgeConnected||document.getElementById("hde-empty-notice"))return;
                    var act=document.activeElement;
                    if(act&&act.tagName==="IFRAME"){
                        var urlInfo=parseUrlParams(act.src||"");
                        if(urlInfo&&(urlInfo.season||urlInfo.episode||urlInfo.translation))applyExtracted(urlInfo,"update",false);
                        if(!interactTimer){
                            interactTimer=setTimeout(function(){
                                interactTimer=null;
                                if(!hasRealPlay&&!bridgeConnected&&!document.getElementById("hde-empty-notice")&&document.visibilityState!=="hidden"){
                                    P.playing=true;
                                    emitProgress("interact",true,false);
                                }
                            },7000);
                        }
                    }
                },60);
            });

            function isValid(pl,titleOnly,blUrls){
                if(!pl||!pl.iframeUrl)return false;
                var raw=String(pl.iframeUrl),low=raw.toLowerCase();
                if(blUrls&&blUrls[urlKey(raw)])return false;
                for(var i=0,a=D.blacklistKp||[];i<a.length;i++)if(a[i]&&/^\\d+$/.test(String(a[i]))&&new RegExp("(?:kp|kinopoisk|id)[=/_-]"+a[i]+"(?:\\\\D|$)","i").test(raw))return false;
                for(var j=0,b=D.blacklistImdb||[];j<b.length;j++)if(b[j]&&low.indexOf(String(b[j]).toLowerCase())!==-1)return false;
                if(titleOnly){var isS=/\\/(serial|season|seria|tv|show)\\//i.test(low),isM=/\\/(film|movie)\\//i.test(low);if(D.isSeries&&isM&&!isS)return false;if(!D.isSeries&&isS&&!isM)return false;}
                return true;
            }
            function merge(out,seen,arr,titleOnly,blUrls){
                if(!Array.isArray(arr))return;
                for(var i=0;i<arr.length;i++){var it=arr[i];if(!isValid(it,titleOnly,blUrls))continue;var k=String(it.source||it.iframeUrl||i).toLowerCase().trim();if(!seen[k]){seen[k]=true;out.push(it);}}
            }
            function hasBal(list,part){for(var i=0;i<list.length;i++)if(String(list[i].source||list[i].iframeUrl||"").toLowerCase().indexOf(part)!==-1)return true;return false;}
            async function qKb(p){try{var r=await origFetch(buildUrl(p));if(!r.ok)return[];var j=await r.json();return j&&Array.isArray(j.data)?j.data:[];}catch(e){return[];}}
            async function loadBlUrls(){
                var map={};if(!D.hasHomonym)return map;
                var tasks=[];
                (D.blacklistKp||[]).slice(0,2).forEach(function(kp){tasks.push(qKb({kinopoisk:kp,title:D.cleanTitle}));});
                (D.blacklistImdb||[]).slice(0,2).forEach(function(im){tasks.push(qKb({imdb:im,title:D.cleanTitle}));});
                if(!tasks.length)return map;
                (await Promise.all(tasks)).forEach(function(arr){(arr||[]).forEach(function(x){if(x&&x.iframeUrl)map[urlKey(x.iframeUrl)]=true;});});
                return map;
            }
            function showEmpty(){
                try{window.parent.postMessage({type:"hde-no-players"},P_ORIGIN);}catch(e){}
                if(document.getElementById("hde-empty-notice"))return;
                var btnLabel=D.isUpcomingTrailer?"Открыть плеер Rezka (трейлер)":"Смотреть в плеере Rezka";
                var btnDisp=D.showFallbackButton===false?"none":"inline-block";
                var box=document.createElement("div");box.id="hde-empty-notice";
                box.style.cssText="position:fixed;inset:0;z-index:999999;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0d1317;color:#cfd8dc;font-family:Arial,sans-serif;text-align:center;padding:24px;box-sizing:border-box;";
                box.innerHTML='<div style="font-size:16px;font-weight:bold;color:#fff;margin-bottom:8px;">Источники для «'+esc(D.title||D.cleanTitle)+'» в базе HDrezka Extended пока отсутствуют</div><div style="font-size:13px;color:#8fa1ab;max-width:480px;line-height:1.45;margin-bottom:18px;">Релиз ещё не появился у балансеров под своим ID ('+esc(D.imdb||D.kinopoisk||D.year||"новый релиз")+'). Одноимённые старые фильмы других лет заблокированы защитой от подмены.</div><button id="hde-fallback-rezka-btn" type="button" style="display:'+btnDisp+';background:#0097a7;color:#fff;border:0;border-radius:4px;padding:10px 20px;font-size:13px;font-weight:bold;cursor:pointer;transition:background .15s ease;">'+esc(btnLabel)+'</button>';
                var btn=box.querySelector("#hde-fallback-rezka-btn");
                if(btn){
                    btn.addEventListener("mouseenter",function(){btn.style.background="#00acc1";});
                    btn.addEventListener("mouseleave",function(){btn.style.background="#0097a7";});
                    btn.addEventListener("click",function(){try{window.parent.postMessage({type:"hde-switch-rezka"},P_ORIGIN);}catch(e){}});
                }
                (document.body||document.documentElement).appendChild(box);
            }
            async function resolveBest(){
                var out=[],seen={},bl=await loadBlUrls(),tC=D.cleanTitle||D.title;
                var tO=(D.englishCandidates&&D.englishCandidates[0])||(D.baseOrigCandidates&&D.baseOrigCandidates[0])||D.orig||null;
                var hasId=!!(D.kinopoisk||D.imdb||D.tmdb),qs=[];
                if(D.kinopoisk&&D.imdb){qs.push({kinopoisk:D.kinopoisk,imdb:D.imdb,tmdb:D.tmdb,title:tC});if(tO&&tO!==tC)qs.push({kinopoisk:D.kinopoisk,imdb:D.imdb,tmdb:D.tmdb,title:tO});}
                else if(D.kinopoisk){qs.push({kinopoisk:D.kinopoisk,tmdb:D.tmdb,title:tC});if(tO&&tO!==tC)qs.push({kinopoisk:D.kinopoisk,tmdb:D.tmdb,title:tO});}
                else if(D.imdb){if(D.hasHomonym||D.isUpcomingTrailer)qs.push({imdb:D.imdb,tmdb:D.tmdb});else{qs.push({imdb:D.imdb,tmdb:D.tmdb,title:tC});if(tO&&tO!==tC)qs.push({imdb:D.imdb,tmdb:D.tmdb,title:tO});}}
                else if(D.tmdb){qs.push({tmdb:D.tmdb,title:tC});}
                for(var i=0;i<qs.length;i++){merge(out,seen,await qKb(qs[i]),false,bl);if(out.length>=5&&(!D.isAnime||hasBal(out,"kodik")))break;}
                if(D.isAnime&&D.season>1&&!hasBal(out,"kodik")){
                    var st=[].concat(D.seasonOrigCandidates||[],D.seasonRuCandidates||[]);
                    for(var s=0;s<st.length;s++){merge(out,seen,await qKb({title:st[s]}),true,bl);if(hasBal(out,"kodik"))break;}
                }
                if(out.length)return out;
                if(hasId||D.isUpcomingTrailer||D.hasHomonym){showEmpty();return[];}
                var tq=[];function addT(t){var c=String(t||"").trim();if(c&&tq.indexOf(c)===-1)tq.push(c);}
                if(D.season>1){(D.seasonOrigCandidates||[]).forEach(addT);(D.seasonRuCandidates||[]).forEach(addT);}
                (D.englishCandidates||[]).forEach(addT);(D.baseOrigCandidates||[]).forEach(addT);(D.baseRuCandidates||[]).forEach(addT);
                for(var ti=0;ti<tq.length;ti++){merge(out,seen,await qKb({title:tq[ti]}),true,bl);if(out.length>=5)break;}
                if(!out.length)showEmpty();
                return out;
            }
            var cached=null;
            window.fetch=function(input,init){
                var u=(input&&input.url)?input.url:String(input);
                if(u.indexOf("api.kinobox.tv/api/players")===-1)return origFetch(input,init);
                if(!cached)cached=resolveBest();
                return cached.then(function(p){return new Response(JSON.stringify({data:p}),{status:200,headers:{"Content-Type":"application/json"}});});
            };
            var t0=Date.now(),tm=setInterval(function(){if(typeof globalThis.init==="function"){clearInterval(tm);globalThis.init(D,V);}else if(Date.now()-t0>20000)clearInterval(tm);},80);
        })();`;

        const tryInject = () => {
            if (!injectPageScript(code)) requestAnimationFrame(tryInject);
        };
        tryInject();
    }

    function cleanExtPlayerEmbedUi() {
        const st = document.createElement('style');
        st.textContent = `
            html,body{margin:0!important;padding:0!important;width:100%!important;height:100vh!important;max-height:100vh!important;background:#000!important;overflow:hidden!important;display:flex!important;flex-direction:column!important;box-sizing:border-box!important;}
            body:not(.hde-ready) > *:not(#hde-empty-notice){opacity:0!important;}
        `;
        const attachStyle = () => {
            const target = document.head || document.documentElement;
            if (target) {
                if (!st.parentNode) target.appendChild(st);
            } else {
                requestAnimationFrame(attachStyle);
            }
        };
        attachStyle();

        let embedObs = null, isFitting = false, fitScheduled = false;

        function fitPlayer() {
            if (!document.body || isFitting) return;
            isFitting = true;
            try {
                const frames = document.querySelectorAll('iframe');
                const pFrame = Array.from(frames).find(f => { const r = f.getBoundingClientRect(); return r.width > 200 && r.height > 150; }) || frames[0];
                if (!pFrame) return;

                for (const node of document.body.querySelectorAll('header, nav, div, section')) {
                    if (node.id === 'hde-empty-notice' || node.closest?.('#hde-empty-notice') || node.dataset.hdeTopbarHidden === '1' || node.contains(pFrame) || pFrame.contains(node) || node.querySelector('iframe, video')) continue;
                    const r = node.getBoundingClientRect();
                    if (r.height >= 16 && r.height <= 65 && r.top >= -5 && r.top <= 25 && r.width > 120) {
                        let topBar = node;
                        while (topBar.parentElement && topBar.parentElement !== document.body && topBar.parentElement !== document.documentElement && !topBar.parentElement.contains(pFrame)) {
                            const pr = topBar.parentElement.getBoundingClientRect();
                            if (pr.height <= 65 && pr.top <= 25) topBar = topBar.parentElement; else break;
                        }
                        topBar.dataset.hdeTopbarHidden = '1';
                        setStyleIfChanged(topBar, 'display', 'none', 'important');
                    }
                }

                for (let anc = pFrame.parentElement; anc && anc !== document.body && anc !== document.documentElement; anc = anc.parentElement) {
                    for (const [k, v] of [['margin', '0'], ['padding', '0'], ['border', 'none'], ['border-radius', '0'], ['box-shadow', 'none'], ['max-width', '100%'], ['width', '100%'], ['background', '#000'], ['display', 'flex'], ['flex-direction', 'column'], ['flex', '1 1 0%'], ['min-height', '0'], ['box-sizing', 'border-box']]) {
                        setStyleIfChanged(anc, k, v, 'important');
                    }
                    if (anc.parentElement === document.body) {
                        setStyleIfChanged(anc, 'height', '100vh', 'important');
                        setStyleIfChanged(anc, 'max-height', '100vh', 'important');
                    }
                    for (const ch of anc.children) {
                        if (ch.id !== 'hde-empty-notice' && !ch.contains(pFrame) && ch !== pFrame && ch.dataset.hdeTopbarHidden !== '1') {
                            setStyleIfChanged(ch, 'flex-shrink', '0', 'important');
                        }
                    }
                }

                for (const [k, v] of [['flex', '1 1 0%'], ['min-height', '0'], ['width', '100%'], ['height', '100%'], ['border', 'none']]) setStyleIfChanged(pFrame, k, v, 'important');
                document.body.classList.add('hde-ready');
            } finally {
                if (embedObs) embedObs.takeRecords();
                isFitting = false;
            }
        }

        const scheduleFit = () => {
            if (isFitting || fitScheduled) return;
            fitScheduled = true;
            requestAnimationFrame(() => { fitScheduled = false; fitPlayer(); });
        };

        const init = () => {
            attachStyle();
            fitPlayer();
            if (document.documentElement) {
                embedObs = new MutationObserver(scheduleFit);
                embedObs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
            }
            window.addEventListener('resize', scheduleFit, { passive: true });
            document.addEventListener('click', () => { setTimeout(scheduleFit, 60); setTimeout(scheduleFit, 300); }, true);
            let ticks = 0;
            const id = setInterval(() => { if (++ticks > 32) clearInterval(id); scheduleFit(); }, 300);
            setTimeout(() => embedObs?.disconnect(), 20000);
            setTimeout(() => document.body?.classList.add('hde-ready'), 3500);
        };

        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
        else init();
    }

    // =========================================================================
    // 15. СЕНСОР ВНУТРИ БАЛАНСЕРОВ (ТОЧЕЧНЫЕ ДОМЕНЫ + МЕТОД ИСКЛЮЧЕНИЯ)
    // =========================================================================
    function detectExtPlayerBalancerContext() {
        const extPlayerOriginRe = /^https:\/\/(?:www\.)?tapeop\.dev$/i;
        let targetOrigin = '';
        let depth = 0;

        try {
            const ao = location.ancestorOrigins;
            if (ao && ao.length > 0) {
                for (let i = 0; i < ao.length; i++) {
                    if (extPlayerOriginRe.test(ao[i])) {
                        targetOrigin = ao[i];
                        depth = i;
                        break;
                    }
                }
                if (!targetOrigin) return null;
            }
        } catch {}

        if (!targetOrigin) {
            const ref = document.referrer || '';
            const refM = ref.match(/^(https:\/\/(?:www\.)?tapeop\.dev)(?:\/|$)/i);
            if (refM) {
                targetOrigin = refM[1];
                depth = 0;
            } else if (/^hde_bal_frame(?::[01])?$/.test(window.name || '')) {
                targetOrigin = 'https://tapeop.dev';
                depth = 0;
            } else {
                return null;
            }
        }

        const nameM = String(window.name || '').match(/^hde_bal_frame:([01])$/);
        const isSeries = nameM ? nameM[1] === '1' : null;
        return { targetOrigin, depth, isSeries };
    }

    function initBalancerBridge(balCtx) {
        const needSeriesScan = balCtx.isSeries !== false;
        const targetOrigin = balCtx.targetOrigin || 'https://tapeop.dev';
        let targetWin = window.parent;
        try {
            for (let i = 0; i < (balCtx.depth || 0); i++) {
                if (targetWin && targetWin.parent && targetWin.parent !== targetWin) {
                    targetWin = targetWin.parent;
                }
            }
        } catch {}

        const state = { season: 0, episode: 0, translation: '', playing: false, time: 0, duration: 0 };
        let lastSentSig = '';
        let lastTimeSentTs = 0;
        let lastFullScanTs = 0;

        const SEASON_RE = /(?:^|[\s(])(?:сезон|season)\s*(\d{1,3})(?![а-яёіїєґa-z0-9])|(?:^|[\s(])(\d{1,3})(?:-?[йя])?\s*(?:сезон|season)(?![а-яёіїєґa-z0-9])/i;
        const EPISODE_RE = /(?:^|[\s(])(?:серия|эпизод|episode|ep\.?)\s*(\d{1,4})(?![а-яёіїєґa-z0-9])|(?:^|[\s(])(\d{1,4})(?:-?[йя])?\s*(?:серия|эпизод|episode)(?![а-яёіїєґa-z0-9])/i;
        const AD_TOKEN_RE = /(?:^|[\s_-])(?:ad|ads|adv|advert|advertising|vast|vpaid|preroll|midroll|postroll|promo|sponsor|commercial)(?:$|[\s_-])/i;
        const QUALITY_SPEED_RE = /^(?:\d{3,4}p?|4k|2k|uhd|fhd|hd|sd|hdr|auto|авто|обычная|normal|\d+(?:[.,]\d+)?x|\d{1,2}:\d{2}(?::\d{2})?)$/i;
        const UI_NOISE_RE = /^(?:сезон|season|серия|episode|качество|quality|скорость|speed|субтитры\s*:?\s*(?:выкл|откл|off|нет)|выкл|вкл|откл|off|on|none|нет|поделиться|share|настройки|settings|fullscreen|полный\s*экран|плей|play|пауза|pause|трейлер|trailer|смотреть|продолжить(?:\s+просмотр)?|закрыть|close|пропустить|skip|реклама|звук|громкость|сервер|server|источник|source|плеер|player|помощь|help|ошибка|error|жалоба|скачать|download|hls|mp4|p2p)$/i;
        const EXCLUDED_GROUP_META_RE = /(?:season|сезон|episode|seria|сери|quality|качеств|resolut|speed|скорост|playbackrate|subtitl|субтитр|caption|volume|share|setting|настройк|modal|popup|dialog|resume|continue|alert|toast|bottom|controlbar|controls-bar)/i;
        const TR_GROUP_META_RE = /(?:translat|voice|audio|dub|studio|озвуч|перевод|дорожк)/i;

        const parseNum = (txt, re) => {
            const m = String(txt || '').match(re);
            if (!m) return 0;
            const raw = m[1] || m[2] || m[3] || '';
            const n = parseInt(raw, 10);
            return (n > 0 && n < 5000) ? n : 0;
        };

        const isLikelyTranslation = (s) => {
            if (!s || s.length < 2 || s.length > 65) return false;
            if (/^\d+$/.test(s) || QUALITY_SPEED_RE.test(s) || UI_NOISE_RE.test(s)) return false;
            if (/вы\s+остановились|\b\d{1,2}:\d{2}\b/i.test(s)) return false;
            if (SEASON_RE.test(s) || EPISODE_RE.test(s)) return false;
            return true;
        };

        function getCleanLabel(el) {
            if (!el) return '';
            let raw = '';
            if (el.childElementCount === 0) {
                raw = el.textContent || '';
            } else {
                const clone = el.cloneNode(true);
                clone.querySelectorAll('.uhd, [class*="uhd"], [class*="badge"], [class*="quality"], svg, i').forEach(n => n.remove());
                raw = clone.textContent || '';
            }
            return raw
                .replace(/(?<![а-яёіїєґa-z0-9])(?:4k|uhd|hdr10\+?|hdr|2160p|1080p|720p)(?![а-яёіїєґa-z0-9])/gi, ' ')
                .replace(/\s+/g, ' ')
                .trim();
        }

        function isElementVisible(el) {
            if (!el || !el.getBoundingClientRect) return false;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            const cs = window.getComputedStyle(el);
            return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0;
        }

        function isExcludedContainer(el, checkSiblings = true) {
            if (!el) return true;
            const group = el.closest('.select, [class*="select"], [class*="drop"], [class*="menu"], [class*="list"], ul, [role="listbox"], dialog, [role="dialog"], [class*="modal"], [class*="popup"], [class*="toast"], [class*="resume"]');
            if (group) {
                const meta = `${group.id || ''} ${typeof group.className === 'string' ? group.className : ''} ${group.getAttribute('aria-label') || ''} ${group.getAttribute('data-name') || ''}`;
                if (EXCLUDED_GROUP_META_RE.test(meta) && !TR_GROUP_META_RE.test(meta)) return true;

                // Проверяем соседей только внутри выпадающих списков (не для кнопок-триггеров верхней панели)
                if (checkSiblings) {
                    const parent = el.parentElement;
                    if (parent && parent.children.length >= 2) {
                        let checked = 0, noise = 0;
                        for (const ch of parent.children) {
                            if (checked >= 8) break;
                            const t = getCleanLabel(ch);
                            if (!t) continue;
                            checked++;
                            if (QUALITY_SPEED_RE.test(t) || SEASON_RE.test(t) || EPISODE_RE.test(t) || UI_NOISE_RE.test(t)) noise++;
                        }
                        if (checked >= 2 && noise / checked >= 0.6) return true;
                    }
                }
            }
            return false;
        }

        function sendState(eventName = 'update', force = false) {
            const sig = `${state.season}|${state.episode}|${state.translation}|${state.playing ? 1 : 0}`;
            const now = Date.now();
            if (!force && eventName === 'time' && now - lastTimeSentTs < 5000) return;
            if (!force && eventName !== 'time' && sig === lastSentSig) return;
            lastSentSig = sig;
            if (eventName === 'time') lastTimeSentTs = now;

            const payload = {
                type: 'hde-bal-state',
                event: eventName,
                season: needSeriesScan ? state.season : 0,
                episode: needSeriesScan ? state.episode : 0,
                translation: state.translation,
                playing: state.playing,
                time: state.time > 0 ? Math.round(state.time) : null,
                duration: Math.round(state.duration || 0)
            };
            try {
                if (targetWin && targetWin !== window.self) {
                    targetWin.postMessage(payload, targetOrigin);
                }
            } catch {}
        }

        function scanUrl() {
            try {
                const u = new URL(location.href);
                if (needSeriesScan) {
                    const s = parseNum(u.searchParams.get('season') || u.searchParams.get('s') || '', /^(\d+)$/);
                    const e = parseNum(u.searchParams.get('episode') || u.searchParams.get('e') || u.searchParams.get('seria') || '', /^(\d+)$/);
                    if (s > 0) state.season = s;
                    if (e > 0) state.episode = e;
                }
                const t = (u.searchParams.get('translation') || u.searchParams.get('voice') || '').trim();
                if (isLikelyTranslation(t)) state.translation = t;
            } catch {}
        }

        function scanDom(fastOnly = false) {
            let foundSeason = 0;
            let foundEpisode = 0;
            let foundTranslation = '';

            // 1. Точный приоритет для Alloha и похожих плееров (.select__drop-item.active / data-id^="t")
            const activeDropItems = document.querySelectorAll(
                '.select__drop-item.active, .select__drop-item.selected, ' +
                'button.active[data-id^="t"], [data-id^="t"].active, [data-id^="t"].selected'
            );
            for (const el of activeDropItems) {
                const dataId = el.getAttribute('data-id') || '';
                const label = getCleanLabel(el);
                if (!label) continue;

                if (/^t\d+/i.test(dataId)) {
                    if (isLikelyTranslation(label)) foundTranslation = label;
                    continue;
                }
                if (needSeriesScan) {
                    const sN = parseNum(label, SEASON_RE);
                    const eN = parseNum(label, EPISODE_RE);
                    if (sN > 0) foundSeason = sN;
                    if (eN > 0) foundEpisode = eN;
                    if (sN > 0 || eN > 0) continue;
                }
                if (!foundTranslation && isLikelyTranslation(label) && !isExcludedContainer(el, true)) {
                    foundTranslation = label;
                }
            }

            // 2. Нативные <select> (Kodik, Videoseed, Collaps, Turbo) — метод исключения без словаря студий
            for (const sel of document.querySelectorAll('select')) {
                const opt = sel.options?.[sel.selectedIndex];
                const optText = getCleanLabel(opt);
                if (!optText) continue;

                const meta = `${sel.name || ''} ${sel.id || ''} ${sel.className || ''} ${sel.getAttribute('aria-label') || ''}`.toLowerCase();
                const sampleOpts = Array.from(sel.options || []).slice(0, 8).map(o => getCleanLabel(o)).filter(Boolean);
                const sampleText = sampleOpts.join(' ');

                if (needSeriesScan && !foundSeason && (/season|сезон/.test(meta) || /сезон|season/i.test(sampleText))) {
                    const n = parseNum(optText, SEASON_RE) || parseNum(optText, /(\d{1,3})/);
                    if (n > 0) foundSeason = n;
                    continue;
                }
                if (needSeriesScan && !foundEpisode && (/episode|seria|сери/.test(meta) || /сери|episode/i.test(sampleText))) {
                    const n = parseNum(optText, EPISODE_RE) || parseNum(optText, /(\d{1,4})/);
                    if (n > 0) foundEpisode = n;
                    continue;
                }
                if (EXCLUDED_GROUP_META_RE.test(meta) && !TR_GROUP_META_RE.test(meta)) continue;
                const noiseCount = sampleOpts.filter(t => QUALITY_SPEED_RE.test(t) || SEASON_RE.test(t) || EPISODE_RE.test(t) || UI_NOISE_RE.test(t)).length;
                if (sampleOpts.length >= 2 && noiseCount / sampleOpts.length >= 0.6) continue;

                if (!foundTranslation && isLikelyTranslation(optText)) {
                    foundTranslation = optText;
                }
            }

            const stillMissing = () => !foundTranslation || (needSeriesScan && (!foundSeason || !foundEpisode));

            if (!fastOnly && stillMissing()) {
                lastFullScanTs = Date.now();

                // 3. Другие активные/выбранные пункты в списках и выпадающих меню (метод исключения)
                const activeEls = document.querySelectorAll(
                    '.active, .selected, [aria-selected="true"], [data-active="true"], [class*="--active"], [class*="_active"]'
                );
                for (const el of activeEls) {
                    if (el.children.length > 3) continue;
                    const txt = getCleanLabel(el);
                    if (!txt || txt.length > 65) continue;

                    if (needSeriesScan) {
                        const seCombo = txt.match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
                        if (seCombo) {
                            const s = parseInt(seCombo[1], 10);
                            const e = parseInt(seCombo[2], 10);
                            if (!foundSeason && s > 0 && s < 500) foundSeason = s;
                            if (!foundEpisode && e > 0 && e < 5000) foundEpisode = e;
                            continue;
                        }
                        const sN = !foundSeason ? parseNum(txt, SEASON_RE) : 0;
                        const eN = !foundEpisode ? parseNum(txt, EPISODE_RE) : 0;
                        if (sN > 0) foundSeason = sN;
                        if (eN > 0) foundEpisode = eN;
                        if (sN > 0 || eN > 0) continue;
                    }
                    if (!foundTranslation && isLikelyTranslation(txt) && !isExcludedContainer(el, true)) {
                        const inMenuOrList = Boolean(el.closest('ul, [role="listbox"], [class*="select"], [class*="drop"], [class*="list"], [class*="menu"], [class*="translat" i], [class*="voice" i], [class*="audio" i]'));
                        if (inMenuOrList) {
                            foundTranslation = txt;
                        }
                    }
                }

                // 4. Резерв: видимые кнопки-триггеры в верхней части плеера (вне выпадающих списков)
                if (stillMissing()) {
                    const triggers = document.querySelectorAll('button, [role="button"], [class*="current"], [class*="selected"]');
                    for (const el of triggers) {
                        if (el.classList.contains('select__drop-item')) continue;
                        if (el.closest('.baron__scroller, [class*="drop"], [class*="dropdown-list"], ul')) continue;
                        if (!isElementVisible(el)) continue;
                        const rect = el.getBoundingClientRect();
                        if (rect.top > 130) continue;
                        const txt = getCleanLabel(el);
                        if (!txt || txt.length > 65) continue;

                        if (needSeriesScan) {
                            const sN = !foundSeason ? parseNum(txt, SEASON_RE) : 0;
                            const eN = !foundEpisode ? parseNum(txt, EPISODE_RE) : 0;
                            if (sN > 0) foundSeason = sN;
                            if (eN > 0) foundEpisode = eN;
                            if (sN > 0 || eN > 0) continue;
                        }
                        if (!foundTranslation && isLikelyTranslation(txt) && !isExcludedContainer(el, false)) {
                            const cls = typeof el.className === 'string' ? el.className : '';
                            const looksLikePicker = Boolean(el.querySelector('svg, i, [class*="arrow"], [class*="caret"]')) ||
                                /(?:select|drop|picker|translat|voice|audio|dub)/i.test(cls) ||
                                Boolean(el.closest('[class*="select"], [class*="top"], [class*="header"], [class*="head"]'));
                            if (looksLikePicker) {
                                foundTranslation = txt;
                            }
                        }
                    }
                }
            }

            let changed = false;
            if (needSeriesScan && foundSeason > 0 && state.season !== foundSeason) { state.season = foundSeason; changed = true; }
            if (needSeriesScan && foundEpisode > 0 && state.episode !== foundEpisode) { state.episode = foundEpisode; changed = true; }
            if (foundTranslation && state.translation !== foundTranslation) { state.translation = foundTranslation; changed = true; }
            if (changed) sendState('update', true);
        }

        function isAdVideo(v) {
            if (!v) return true;
            for (let cur = v, depth = 0; cur && cur !== document.body && cur !== document.documentElement && depth < 7; cur = cur.parentElement, depth++) {
                const cls = typeof cur.className === 'string' ? cur.className : '';
                const id = cur.id || '';
                if ((cls && AD_TOKEN_RE.test(cls)) || (id && AD_TOKEN_RE.test(id))) return true;
            }
            if (v.duration > 0 && isFinite(v.duration) && v.duration < 45) return true;
            return false;
        }

        function isPlaybackUiNoise(mutations) {
            const noiseSel = '[class*="progress" i], [class*="time" i], [class*="seek" i], [class*="buffer" i], [class*="volume" i], [class*="subtitle" i], [class*="caption" i]';
            for (let i = 0; i < mutations.length; i++) {
                const t = mutations[i].target;
                const el = t && (t.nodeType === 1 ? t : t.parentElement);
                if (!el || !el.closest(noiseSel)) return false;
            }
            return true;
        }

        document.addEventListener('loadedmetadata', (e) => {
            const v = e.target;
            if (!v || v.tagName !== 'VIDEO' || isAdVideo(v)) return;
            if (v.duration > 0 && isFinite(v.duration)) state.duration = v.duration;
            scanDom(false);
        }, true);

        document.addEventListener('play', (e) => {
            const v = e.target;
            if (!v || v.tagName !== 'VIDEO' || isAdVideo(v)) return;
            state.playing = true;
            if (v.currentTime > 0) state.time = v.currentTime;
            if (v.duration > 0 && isFinite(v.duration)) state.duration = v.duration;
            scanDom(false);
            sendState('play', true);
        }, true);

        document.addEventListener('pause', (e) => {
            const v = e.target;
            if (!v || v.tagName !== 'VIDEO' || isAdVideo(v)) return;
            state.playing = false;
            if (v.currentTime > 0) state.time = v.currentTime;
            sendState('pause', true);
        }, true);

        document.addEventListener('timeupdate', (e) => {
            const v = e.target;
            if (!v || v.tagName !== 'VIDEO' || v.paused || isAdVideo(v)) return;
            if (v.currentTime > 0) state.time = v.currentTime;
            if (v.duration > 0 && isFinite(v.duration)) state.duration = v.duration;
            if (!state.playing && v.currentTime > 1) {
                state.playing = true;
                scanDom(false);
                sendState('play', true);
            } else {
                sendState('time', false);
            }
        }, true);

        let scanTimer = null;
        const scheduleScan = (fromMutation = false) => {
            if (scanTimer) return;
            const delay = (fromMutation && state.playing) ? 1200 : 220;
            const fastOnly = Boolean(fromMutation && state.playing && (
                (!needSeriesScan && state.translation) ||
                (Date.now() - lastFullScanTs < 10000)
            ));
            scanTimer = setTimeout(() => {
                scanTimer = null;
                scanDom(fastOnly);
            }, delay);
        };

        scanUrl();
        sendState('hello', true);

        const startDomWatch = () => {
            scanDom(false);
            if (typeof MutationObserver === 'function' && document.body) {
                new MutationObserver((mutations) => {
                    if (isPlaybackUiNoise(mutations)) return;
                    scheduleScan(true);
                }).observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['class', 'aria-selected', 'data-active']
                });
            }
            document.addEventListener('click', () => { setTimeout(() => scanDom(false), 120); setTimeout(() => scanDom(false), 500); }, true);
            document.addEventListener('change', () => scheduleScan(false), true);
        };

        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startDomWatch, { once: true });
        else startDomWatch();
    }

    function injectPageScript(code) {
        const target = document.head || document.documentElement;
        if (!target) return false;
        const s = document.createElement('script');
        s.textContent = code;
        target.appendChild(s);
        s.remove();
        return true;
    }
})();
