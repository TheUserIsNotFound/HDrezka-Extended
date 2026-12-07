// ==UserScript==
// @name         HDrezka — Свои функции + TapeOp + Rotten Tomatoes
// @namespace    http://tampermonkey.net/
// @version      3.9
// @description  Синхронизация закладок с индикаторами «Досмотреть», расширение слайдера новинок строго по ширине HDrezka Improvement, усиленные градиенты постеров, фикс мелькания TapeOp, скролл меню, отключение горячих сериалов, адаптивная сетка, TapeOp (движок R2T 4.3), Rotten Tomatoes и фиксированная шапка
// @author       You
// @include      /^https?:\/\/(.*\.)?(hd)?rezka\..*/
// @match        *://tapeop.dev/*
// @match        *://www.tapeop.dev/*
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

    const STORAGE_KEY = 'hdrezka_custom_addon_settings';
    const CONTINUE_CACHE_PREFIX = 'hdrezka_continue_cache_v1_';
    const CONTINUE_CACHE_TTL_MS = 3 * 60 * 1000;
    const FAVORITES_CACHE_PREFIX = 'hdrezka_favorites_cache_v1_';
    const FAVORITES_CACHE_TTL_MS = 10 * 60 * 1000;
    const TAPEOP_MOVIE_KEY = 'rezka2tapeop-movie-v319';
    const RT_CACHE_KEY = 'rezka2tapeop-rt-cache-v319';
    const WD_CACHE_KEY = 'rezka2tapeop-wd-cache-v319';
    const TAPEOP_PROTOCOL_VERSION = '3.5.1'; // версия протокола с tapeop — не менять
    const NET_TIMEOUT_MS = 7000;
    const TAPEOP_METADATA_WAIT_MS = 4000;

    const pageWindow = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

    // =========================================================================
    // ОБЩИЕ УТИЛИТЫ
    // =========================================================================
    const gmGet = (k, fb) => { try { return typeof GM_getValue === 'function' ? GM_getValue(k, fb) : fb; } catch { return fb; } };
    const gmSet = (k, v) => { try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch {} };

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

    function setStyleIfChanged(el, prop, value, priority = '') {
        if (!el || !el.style) return;
        if (el.style.getPropertyValue(prop) !== value || el.style.getPropertyPriority(prop) !== priority) {
            el.style.setProperty(prop, value, priority);
        }
    }

    const isContinuePage = () => /^\/(?:ua\/)?continue(?:\/|$)/i.test(location.pathname);
    const isFavoritesPage = () => /^\/(?:ua\/)?favorites(?:\/|$)/i.test(location.pathname);
    const isWatchPage = () => /\/(films|series|cartoons|animation|show)\/.+\.html/i.test(location.pathname);
    const extractPostIdFromUrl = (url) => (String(url || '').match(/\/(\d+)-[^/?#]+\.html/i) || [])[1] || null;

    if (/(^|\.)tapeop\.dev$/i.test(location.hostname)) {
        initTapeopSide();
        return;
    }

    // =========================================================================
    // 0. НАСТРОЙКИ И СОСТОЯНИЕ REZKA
    // =========================================================================
    const defaultSettings = {
        fixedHeader: true, logoLeft: true, popularLinks: true,
        tapeopEnabled: true, tapeopDefault: true, rtRatingsEnabled: true,
        watchLaterEnabled: true, hideSocialBar: true, hideActiveTranslator: true,
        highlightActiveFavs: true, convertDuration: true, hideHotSeries: true,
        stretchContentGrid: true, expandNewestSlider: true,
        continueIndicators: true, continuePosterBadges: true
    };

    function loadSettings() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
            if (saved.hideSocialBar === undefined && saved.socialBarEnabled !== undefined) {
                saved.hideSocialBar = !Boolean(saved.socialBarEnabled);
            }
            delete saved.socialBarEnabled;
            return { ...defaultSettings, ...saved };
        } catch {
            return { ...defaultSettings };
        }
    }

    function saveSettings(s) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch {}
    }

    const settings = loadSettings();
    let isCustomSectionOpen = false;
    let internalMutationDepth = 0;
    let observer = null;
    let cachedBaseMovie = null;
    let sharedMetadataPromise = null;

    const continueRuntime = { map: null, userId: null, fetching: null, initialized: false };
    const favoritesRuntime = { map: null, userId: null, fetching: null, initialized: false };
    const newestSliderRuntime = { offset: 0, bound: false, resizeObserver: null };
    const rtRuntime = { started: false, originalKpText: null };
    const tapeopRuntime = {
        installed: false, activeTab: settings.tapeopDefault ? 'tapeop' : 'rezka',
        iframeLoaded: false, metadataResolved: false, pendingLoad: false,
        movie: null, playerBox: null, iframe: null, tapeopItem: null,
        translatorsList: null, lastActiveNativeItem: null, resizeObserver: null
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
        ['fixedHeader', 'custom-fixed-header'],
        ['logoLeft', 'custom-logo-left'],
        ['popularLinks', 'custom-popular-links'],
        ['hideSocialBar', 'custom-hide-social-bar'],
        ['hideActiveTranslator', 'custom-hide-active-translator'],
        ['highlightActiveFavs', 'custom-fav-highlight'],
        ['rtRatingsEnabled', 'custom-rt-enabled'],
        ['watchLaterEnabled', 'custom-watch-later'],
        ['hideHotSeries', 'custom-hide-hot-series'],
        ['stretchContentGrid', 'custom-stretch-content-grid'],
        ['expandNewestSlider', 'custom-expand-newest-slider']
    ];

    function applyInitialRootClasses() {
        const root = document.documentElement;
        if (!root) return;
        const notContinue = !isContinuePage();
        for (const [key, cls] of ROOT_CLASS_MAP) root.classList.toggle(cls, settings[key]);
        root.classList.toggle('custom-continue-indicators', settings.continueIndicators && notContinue);
        root.classList.toggle('custom-continue-posters', settings.continuePosterBadges && notContinue);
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
    // 1. СТИЛИ
    // =========================================================================
    const baseStyle = document.createElement('style');
    baseStyle.id = 'hdrezka-custom-addon-styles';
    baseStyle.textContent = `
        /* Баннеры */
        .b-dwnapp, .b-dwnapp.wide, .custom-hidden-promo-banner { display: none !important; }

        /* Постеры со статусами (плашка + усиленный на 25% градиент) */
        html:not(.custom-continue-posters) :is(.r2t-continue-badge, .r2t-continue-tint) { display: none !important; }
        html.custom-continue-posters .b-content__inline_item-cover { border-radius: 4px !important; overflow: hidden !important; }
        html.custom-continue-posters :is(.b-content__inline_item-cover, .b-sidecover) > a { position: relative !important; display: block !important; overflow: hidden !important; }
        html.custom-continue-posters .b-sidecover { position: relative !important; }
        html.custom-continue-posters .b-content__inline_item-cover :is(.cat, .info) { z-index: 4 !important; }
        html.custom-continue-posters .b-content__inline_item-cover .i-sprt.play { z-index: 5 !important; }

        html.custom-continue-posters .r2t-continue-badge {
            position: absolute !important; top: 0 !important; left: 0 !important; right: 0 !important;
            height: 26px !important; padding: 0 10px !important; box-sizing: border-box !important;
            display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 6px !important;
            font: bold 11.5px/1 Arial, Helvetica, sans-serif !important; letter-spacing: .1px !important;
            text-decoration: none !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important;
            pointer-events: none !important; z-index: 5 !important;
        }
        html.custom-continue-posters .r2t-continue-badge .r2t-cb-text { overflow: hidden !important; text-overflow: ellipsis !important; white-space: nowrap !important; min-width: 0 !important; }
        html.custom-continue-posters .r2t-continue-badge .r2t-cb-short { display: none !important; }
        html.custom-continue-posters .r2t-continue-badge .r2t-cb-icon { flex-shrink: 0 !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; line-height: 0 !important; opacity: .95 !important; }

        html.custom-continue-posters .b-newest_slider .r2t-continue-badge { height: 20px !important; padding: 0 4px !important; font-size: 9.5px !important; justify-content: center !important; }
        html.custom-continue-posters .b-newest_slider .r2t-continue-badge :is(.r2t-cb-full, .r2t-cb-icon) { display: none !important; }
        html.custom-continue-posters .b-newest_slider .r2t-continue-badge .r2t-cb-short { display: inline !important; }

        html.custom-continue-posters body .r2t-continue-badge.is-watched { background: #1f5c35 !important; color: #e8f5e9 !important; }
        html.custom-continue-posters body .r2t-continue-badge.is-watching { background: #0e5d6b !important; color: #e0f7fa !important; }
        html.custom-continue-posters body.b-theme__template__night .r2t-continue-badge.is-watched { background: #143326 !important; color: #81c784 !important; }
        html.custom-continue-posters body.b-theme__template__night .r2t-continue-badge.is-watching { background: #11343e !important; color: #4dd0e1 !important; }

        html.custom-continue-posters .r2t-continue-tint {
            position: absolute !important; top: 26px !important; left: 0 !important; right: 0 !important; bottom: 0 !important;
            pointer-events: none !important; z-index: 2 !important; transition: opacity .22s ease !important;
        }
        html.custom-continue-posters body.r4-style .b-content__inline_item .r2t-continue-tint { bottom: 26px !important; }
        html.custom-continue-posters .b-newest_slider .r2t-continue-tint { top: 20px !important; }
        html.custom-continue-posters body .r2t-continue-tint.is-watched { background: linear-gradient(180deg, rgba(34,122,64,.53) 0%, rgba(52,156,62,.22) 30%, rgba(46,142,58,.12) 72%, rgba(24,78,46,.33) 100%) !important; }
        html.custom-continue-posters body .r2t-continue-tint.is-watching { background: linear-gradient(180deg, rgba(12,118,136,.53) 0%, rgba(0,178,198,.22) 30%, rgba(0,156,174,.12) 72%, rgba(12,72,86,.33) 100%) !important; }
        html.custom-continue-posters body.b-theme__template__night .r2t-continue-tint.is-watched { background: linear-gradient(180deg, rgba(28,92,58,.70) 0%, rgba(58,176,98,.25) 28%, rgba(36,128,72,.14) 72%, rgba(16,56,34,.43) 100%) !important; }
        html.custom-continue-posters body.b-theme__template__night .r2t-continue-tint.is-watching { background: linear-gradient(180deg, rgba(20,88,106,.70) 0%, rgba(42,192,214,.25) 28%, rgba(24,124,146,.14) 72%, rgba(12,50,64,.43) 100%) !important; }
        html.custom-continue-posters :is(.b-content__inline_item, .b-sidecover):hover .r2t-continue-tint { opacity: .35 !important; }
        html.custom-continue-posters .b-content__inline_item.r2t-status-watched .b-content__inline_item-cover img { filter: saturate(.92) brightness(.96) !important; transition: filter .22s ease !important; }
        html.custom-continue-posters .b-content__inline_item.r2t-status-watched:hover .b-content__inline_item-cover img { filter: none !important; }

        /* Подсветка названий (Просмотрено / Посмотреть позже / Закладки) */
        html.custom-continue-indicators :is(body, body.r4-style) :is(
            .b-content__inline_item.r2t-status-watched .b-content__inline_item-link > a,
            .b-content__inline_item.r2t-status-watched .b-content__inline_item-link > a:visited,
            .b-post__title.r2t-status-watched h1,
            .b-post .b-post__partcontent_item.r2t-status-watched .td.title,
            .b-post .b-post__partcontent_item.r2t-status-watched .td.title a,
            #search-results .b-search__section_list li.r2t-status-watched .enty,
            .b-seriesupdate__block_list_item.r2t-status-watched .b-seriesupdate__block_list_link
        ) { color: #2e7d32 !important; }

        html.custom-continue-indicators :is(body, body.r4-style) :is(
            .b-content__inline_item.r2t-status-watching .b-content__inline_item-link > a,
            .b-content__inline_item.r2t-status-watching .b-content__inline_item-link > a:visited,
            .b-post__title.r2t-status-watching h1,
            .b-post .b-post__partcontent_item.r2t-status-watching .td.title,
            .b-post .b-post__partcontent_item.r2t-status-watching .td.title a,
            #search-results .b-search__section_list li.r2t-status-watching .enty,
            .b-seriesupdate__block_list_item.r2t-status-watching .b-seriesupdate__block_list_link
        ) { color: #007c91 !important; }

        html.custom-continue-indicators :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) :is(
            .b-content__inline_item.r2t-status-watched .b-content__inline_item-link > a,
            .b-content__inline_item.r2t-status-watched .b-content__inline_item-link > a:visited,
            .b-post__title.r2t-status-watched h1,
            .b-post .b-post__partcontent_item.r2t-status-watched .td.title,
            .b-post .b-post__partcontent_item.r2t-status-watched .td.title a,
            #search-results .b-search__section_list li.r2t-status-watched .enty,
            .b-seriesupdate__block_list_item.r2t-status-watched .b-seriesupdate__block_list_link
        ) { color: #81c784 !important; }

        html.custom-continue-indicators :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) :is(
            .b-content__inline_item.r2t-status-watching .b-content__inline_item-link > a,
            .b-content__inline_item.r2t-status-watching .b-content__inline_item-link > a:visited,
            .b-post__title.r2t-status-watching h1,
            .b-post .b-post__partcontent_item.r2t-status-watching .td.title,
            .b-post .b-post__partcontent_item.r2t-status-watching .td.title a,
            #search-results .b-search__section_list li.r2t-status-watching .enty,
            .b-seriesupdate__block_list_item.r2t-status-watching .b-seriesupdate__block_list_link
        ) { color: #4dd0e1 !important; }

        /* Горячие обновления сериалов */
        html.custom-hide-hot-series :is(.b-seriesupdate__wrapper, .custom-hot-series-block, .b-content__inline_sidebar:has(.b-seriesupdate__wrapper, .b-seriesupdate__block)) { display: none !important; }
        html.custom-hide-hot-series :is(.b-content__inline_inner_main, .b-content__inline_inner:has(.b-seriesupdate__wrapper, .custom-hot-series-block)) { padding-right: 0 !important; }

        /* Адаптивная сетка контента */
        html.custom-stretch-content-grid :is(.b-content__inline, .b-content__inline_inner) { width: 100% !important; max-width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; box-sizing: border-box !important; }
        html.custom-stretch-content-grid .b-content__inline_inner { padding-left: 0 !important; padding-right: 0 !important; }
        html.custom-stretch-content-grid:not(.custom-hide-hot-series) .b-content__inline_inner:has(.b-content__inline_sidebar) { display: flex !important; align-items: flex-start !important; gap: 20px !important; }
        html.custom-stretch-content-grid:not(.custom-hide-hot-series) .b-content__inline_inner:has(.b-content__inline_sidebar)::before,
        html.custom-stretch-content-grid:not(.custom-hide-hot-series) .b-content__inline_inner:has(.b-content__inline_sidebar)::after { display: none !important; content: none !important; }
        html.custom-stretch-content-grid:not(.custom-hide-hot-series) .b-content__inline_sidebar { width: 300px !important; flex: 0 0 300px !important; float: none !important; position: static !important; margin: 0 !important; box-sizing: border-box !important; }
        html.custom-stretch-content-grid:not(.custom-hide-hot-series) body.r4-content-size-mobile .b-content__inline_inner:has(.b-content__inline_sidebar) { flex-direction: column !important; }
        html.custom-stretch-content-grid:not(.custom-hide-hot-series) body.r4-content-size-mobile .b-content__inline_sidebar { width: 100% !important; flex: none !important; }
        html.custom-stretch-content-grid .b-content__inline_items {
            display: grid !important; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)) !important;
            column-gap: 16px !important; row-gap: 20px !important; justify-content: stretch !important; align-items: stretch !important;
            float: none !important; flex: 1 1 auto !important; min-width: 0 !important; width: 100% !important; max-width: 100% !important;
            margin: 0 !important; padding: 0 !important; box-sizing: border-box !important;
        }
        html.custom-stretch-content-grid .b-content__inline_items::before,
        html.custom-stretch-content-grid .b-content__inline_items::after { display: none !important; content: none !important; }
        html.custom-stretch-content-grid .b-content__inline_items > .b-content__inline_item { width: auto !important; min-width: 0 !important; max-width: none !important; margin: 0 !important; padding: 0 !important; float: none !important; box-sizing: border-box !important; }
        html.custom-stretch-content-grid .b-content__inline_items > .b-content__inline_item :is(.b-content__inline_item-cover, .b-content__inline_item-link) { width: 100% !important; box-sizing: border-box !important; }
        html.custom-stretch-content-grid .b-content__inline_items > .b-content__inline_item .b-content__inline_item-cover > a { display: block !important; }
        html.custom-stretch-content-grid .b-content__inline_items > .b-content__inline_item .b-content__inline_item-cover img { width: 100% !important; height: auto !important; aspect-ratio: 166 / 250; object-fit: cover; display: block !important; }
        html.custom-stretch-content-grid .b-content__inline_items > :is(.b-navigation, .b-content__inline_more) { grid-column: 1 / -1 !important; width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; box-sizing: border-box !important; }
        html.custom-stretch-content-grid .b-content__inline_items > :is(.clear, br) { display: none !important; }

        /* Расширение слайдера новинок на главной строго под ширину HDrezka Improvement */
        html.custom-expand-newest-slider .b-newest_slider_wrapper { width: 100% !important; padding-left: 0 !important; padding-right: 0 !important; box-sizing: border-box !important; }
        html.custom-expand-newest-slider .b-newest_slider { width: var(--r2t-slider-wrap-w, 100%) !important; max-width: 100% !important; margin-left: auto !important; margin-right: auto !important; position: relative !important; box-sizing: border-box !important; }
        html.custom-expand-newest-slider .b-newest_slider__title { width: auto !important; padding-left: 30px !important; padding-right: 30px !important; box-sizing: border-box !important; }
        html.custom-expand-newest-slider .b-newest_slider__wrapper { width: 100% !important; max-width: 100% !important; padding: 0 30px !important; margin: 0 !important; box-sizing: border-box !important; }
        html.custom-expand-newest-slider .b-newest_slider__inner { width: 100% !important; max-width: 100% !important; margin: 0 !important; overflow: hidden !important; box-sizing: border-box !important; }
        html.custom-expand-newest-slider #newest-slider-content.b-newest_slider__list {
            display: flex !important; flex-wrap: nowrap !important; align-items: flex-start !important; gap: 12px !important;
            width: max-content !important; left: 0 !important; margin-left: 0 !important;
            transition: transform .32s ease !important; will-change: transform;
        }
        html.custom-expand-newest-slider #newest-slider-content .b-content__inline_item {
            flex: 0 0 var(--r2t-slider-item-w, 108px) !important; width: var(--r2t-slider-item-w, 108px) !important;
            min-width: var(--r2t-slider-item-w, 108px) !important; max-width: var(--r2t-slider-item-w, 108px) !important;
            margin: 0 !important; float: none !important; box-sizing: border-box !important;
        }
        html.custom-expand-newest-slider #newest-slider-content :is(.b-content__inline_item-cover, .b-content__inline_item-link) { width: 100% !important; box-sizing: border-box !important; }
        html.custom-expand-newest-slider #newest-slider-content .b-content__inline_item-cover img { width: 100% !important; height: auto !important; aspect-ratio: 92 / 140; object-fit: cover; display: block !important; }
        html.custom-expand-newest-slider #newest-slider-content .b-content__inline_item-link { white-space: normal !important; }
        html.custom-expand-newest-slider .b-newest_slider .cntrl.prev { left: 0 !important; }
        html.custom-expand-newest-slider .b-newest_slider .cntrl.next { right: 0 !important; }

        /* Панель под плеером и скрытие текущей озвучки */
        html.custom-hide-social-bar .b-post__social_holder_wrapper { display: none !important; }
        html.custom-hide-social-bar .b-post .b-post__rating_table { margin-top: 15px !important; }
        html.custom-hide-active-translator body.r4-translators-hide-enabled:not(.r4-show-translators) .b-translators__block:not(.r4-show-translators) .b-translators__list:not(.r4-show-translators):has(.r4-toggle-translators-button) .b-translator__item.active { display: none !important; }
        html.custom-hide-active-translator body.r4-translators-hide-enabled:not(.r4-show-translators) .b-translators__block:not(.r4-show-translators) .b-translators__list:not(.r4-show-translators):has(.r4-toggle-translators-button)::after { content: ''; display: table; clear: both; }
        html.custom-hide-active-translator body.r4-translators-hide-enabled:not(.r4-show-translators) .b-translators__block:not(.r4-show-translators) .b-translators__list:not(.r4-show-translators):has(.r4-toggle-translators-button) .r4-toggle-translators-button { margin-top: 3px !important; margin-left: 0 !important; }

        /* Единая фиксированная шапка и перенос логотипа */
        #custom-header-fixed { display: contents; }
        #custom-header-spacer { display: none; width: 100%; height: 0; pointer-events: none; }
        html.custom-fixed-header body.fixed-header { padding-top: 0 !important; }
        html.custom-fixed-header #custom-header-fixed { position: fixed !important; top: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; z-index: 99999 !important; display: flex !important; flex-direction: column !important; overflow: visible !important; background: #09161c; }
        html.custom-fixed-header #custom-header-fixed :is(#top-head, #top-nav) { position: relative !important; top: 0 !important; left: 0 !important; right: 0 !important; width: 100% !important; margin: 0 !important; transform: none !important; overflow: visible !important; }
        html.custom-fixed-header #custom-header-fixed #top-head { z-index: 2 !important; }
        html.custom-fixed-header #custom-header-fixed #top-nav { z-index: 1 !important; }
        html.custom-fixed-header #top-nav-wrapper { display: none !important; height: 0 !important; }
        html.custom-fixed-header #custom-header-spacer { display: block !important; }

        html.custom-logo-left :is(.b-tophead__subscribe-dropdown, .b-tophead__holiday_icon) { display: none !important; }
        html.custom-logo-left #top-head .b-tophead-left { float: left !important; display: flex !important; align-items: center !important; gap: 12px !important; height: 40px !important; }
        html.custom-logo-left #top-head .b-tophead__logo { position: static !important; left: auto !important; top: auto !important; margin: 0 !important; float: none !important; display: inline-flex !important; align-items: center !important; }

        /* Кнопка настроек на месте темы + общий скролл меню */
        #top-head .b-theme__switcher { display: none !important; }
        #top-head .r4-settings.custom-moved-settings { float: right !important; position: relative !important; margin-left: 12px !important; }
        #top-head .r4-settings.custom-moved-settings > ul { left: auto !important; right: 0 !important; }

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
        #top-head .r4-settings.custom-moved-settings:has(> ul:not(.hidden))::before { left: auto !important; right: 14px !important; }
        #top-head .r4-settings.custom-moved-settings:has(> ul:not(.hidden))::after { left: auto !important; right: 15px !important; }
        .r4-settings > ul .r4-tooltip .tooltiptext { left: auto !important; right: -52px !important; top: 28px !important; width: 315px !important; max-width: 315px !important; box-sizing: border-box !important; white-space: normal !important; z-index: 20 !important; }
        .r4-settings > ul .r4-setting-opensubtitles-key .r4-tooltip .tooltiptext { right: -4px !important; }
        .r4-settings > ul .r4-tooltip .tooltiptext::before,
        .r4-settings > ul .r4-tooltip .tooltiptext::after { display: none !important; }

        /* Популярные в шапке */
        .custom-tophead-popular { display: none !important; }
        html.custom-popular-links .custom-tophead-popular { float: left !important; display: inline-block !important; color: #b6bec2; font: 12px/40px Arial, sans-serif; white-space: nowrap; padding: 0 !important; margin: 0 18px 0 0 !important; }
        .custom-tophead-popular, .custom-tophead-popular a { text-transform: none !important; letter-spacing: normal !important; font-family: inherit !important; font-size: inherit !important; font-weight: inherit !important; }
        .custom-tophead-popular a { color: inherit !important; text-decoration: none !important; padding: 0 !important; margin: 0 !important; background: none !important; border: 0 !important; float: none !important; display: inline !important; transition: color .15s; }
        .custom-tophead-popular a:hover { color: #fff !important; text-decoration: underline !important; }

        /* Раздел «Свои функции» */
        .custom-hi-submenu { position: relative; cursor: pointer; }
        .custom-hi-submenu > ul { background: #212121; margin: 30px -10px -5px; padding: 10px 0; cursor: auto; }
        .custom-hi-submenu > ul > li { color: #777; font-size: 10px; font-weight: bold; margin: 0 !important; padding: 5px 10px; min-height: 30px; }
        .custom-hi-submenu > ul > li .r4-setting { display: inline-block; width: 100%; cursor: pointer; }
        .custom-hi-submenu > ul > li .r4-tumbler { float: right; width: 40px !important; }
        .custom-hi-submenu .r4-setting-submenu-arrow { transition: none !important; animation: none !important; }
        .custom-hi-item .r4-tumbler-dot { transform: translateX(0%) !important; }
        .custom-hi-item.is-on .r4-tumbler-dot { transform: translateX(100%) !important; }

        /* Рейтинги Rotten Tomatoes и TapeOp */
        html.custom-rt-enabled :is(#r2t-rt-holder, .b-post__info_rates) { display: block !important; float: none !important; clear: both !important; padding: 0 !important; }
        html.custom-rt-enabled #r2t-rt-holder { margin: 0 !important; }
        html.custom-rt-enabled .b-post__info_rates { margin: 0 0 4px 0 !important; }
        html.custom-rt-enabled td > .b-post__info_rates:last-child { margin-bottom: 0 !important; }
        html:not(.custom-rt-enabled) :is(#r2t-rt-holder, #r2t-custom-rates-row) { display: none !important; }

        .r2t-hidden { display: none !important; }
        .r2t-translator-item { cursor: pointer; user-select: none; }
        .b-translators__block { margin-bottom: 0 !important; }
        .r2t-player-box { width: 100%; margin: 0 !important; padding: 0 !important; background: #000; position: relative; overflow: hidden; box-sizing: border-box; }
        .r2t-iframe { width: 100%; height: 460px; border: 0; margin: 0; padding: 0; display: block; background: #000; }

        /* Панель из 3 кнопок под рейтингом + подсветка закладок */
        html.custom-watch-later .b-post .b-post__actions { display: block !important; width: 100% !important; border-collapse: collapse !important; border-spacing: 0 !important; margin: 15px 0 20px 0 !important; padding: 0 !important; }
        html.custom-watch-later .b-post .b-post__actions > tbody { display: block !important; width: 100% !important; }
        html.custom-watch-later .b-post .b-post__actions > tbody > tr { display: flex !important; align-items: stretch !important; width: 100% !important; gap: 2px !important; }
        html.custom-watch-later .b-post .b-post__actions > tbody > tr > td { flex: 1 1 0 !important; min-width: 0 !important; width: auto !important; display: flex !important; align-items: stretch !important; position: relative !important; overflow: visible !important; padding: 0 !important; margin: 0 !important; border: 0 !important; }
        html.custom-watch-later .b-post .b-post__actions :is(.b-sideactions__reviews, .b-sideactions__fav, .b-sideactions__later, [id^="fav-id-"]) { width: 100% !important; display: flex !important; align-items: stretch !important; position: relative !important; overflow: visible !important; margin: 0 !important; padding: 0 !important; }
        html.custom-watch-later .b-post .b-post__actions .btn {
            width: 100% !important; height: 38px !important; min-height: 38px !important; max-height: 38px !important;
            line-height: 1 !important; padding: 0 12px !important; margin: 0 !important; font-size: 13px !important; font-weight: bold !important;
            box-sizing: border-box !important; display: inline-flex !important; align-items: center !important; justify-content: center !important;
            gap: 0 !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
            border: 0 !important; border-radius: 0 !important; box-shadow: none !important; transition: background-color .15s ease, color .15s ease !important;
        }
        html.custom-watch-later .b-post .b-post__actions .btn em { font-style: normal !important; }
        html.custom-watch-later body.r4-style .b-post .b-post__actions .btn { background: #ddd !important; color: #000 !important; }
        html.custom-watch-later body.r4-style .b-post .b-post__actions .btn:hover { background: #d0d5d8 !important; color: #000 !important; }
        html.custom-watch-later body.r4-style.b-theme__template__night .b-post .b-post__actions .btn { background: #192125 !important; color: #fff !important; }
        html.custom-watch-later body.r4-style.b-theme__template__night .b-post .b-post__actions .btn:hover { background: #222d33 !important; color: #fff !important; }

        html.custom-fav-highlight :is(body, body.r4-style) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .custom-fav-saved) { background: #d4eef2 !important; color: #005662 !important; }
        html.custom-fav-highlight :is(body, body.r4-style) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .custom-fav-saved):hover { background: #c2e5eb !important; color: #005662 !important; }
        html.custom-fav-highlight :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .custom-fav-saved) { background: #163a42 !important; color: #4dd0e1 !important; }
        html.custom-fav-highlight :is(body.b-theme__template__night, body.r4-style.b-theme__template__night) .b-post .b-post__actions .b-sideactions__fav .btn:is(.btn-primary, .custom-fav-saved):hover { background: #1c4953 !important; color: #4dd0e1 !important; }

        html.custom-watch-later body.r4-style .b-post .b-post__actions .btn.r2t-watch-later-btn.is-saved { background: #d4eef2 !important; color: #005662 !important; }
        html.custom-watch-later body.r4-style .b-post .b-post__actions .btn.r2t-watch-later-btn.is-saved:hover { background: #c2e5eb !important; }
        html.custom-watch-later body.r4-style.b-theme__template__night .b-post .b-post__actions .btn.r2t-watch-later-btn.is-saved { background: #163a42 !important; color: #4dd0e1 !important; }
        html.custom-watch-later body.r4-style.b-theme__template__night .b-post .b-post__actions .btn.r2t-watch-later-btn.is-saved:hover { background: #1c4953 !important; }
        html.custom-watch-later body.r4-style .b-post .b-post__actions .btn.r2t-watch-later-btn.is-watched { background: #dcf0e2 !important; color: #1b5e20 !important; }
        html.custom-watch-later body.r4-style .b-post .b-post__actions .btn.r2t-watch-later-btn.is-watched:hover { background: #cce7d4 !important; }
        html.custom-watch-later body.r4-style.b-theme__template__night .b-post .b-post__actions .btn.r2t-watch-later-btn.is-watched { background: #193829 !important; color: #81c784 !important; }
        html.custom-watch-later body.r4-style.b-theme__template__night .b-post .b-post__actions .btn.r2t-watch-later-btn.is-watched:hover { background: #204734 !important; }
        html.custom-watch-later body.r4-style .b-post .b-post__actions .btn.r2t-watch-later-btn.is-error { background: #f8d7da !important; color: #842029 !important; }
        html.custom-watch-later body.r4-style.b-theme__template__night .b-post .b-post__actions .btn.r2t-watch-later-btn.is-error { background: #3d1c20 !important; color: #ef9a9a !important; }
        html:not(.custom-watch-later) .r2t-actions-later-cell { display: none !important; }
    `;

    function ensureStyleElement() {
        const target = document.head || document.documentElement;
        if (target && !document.getElementById('hdrezka-custom-addon-styles')) {
            runSafeDomUpdate(() => target.appendChild(baseStyle));
        }
    }

    applyInitialRootClasses();
    ensureStyleElement();

    // =========================================================================
    // 2. БАННЕРЫ, ГОРЯЧИЕ СЕРИАЛЫ, СЕТКА, СЛАЙДЕР НОВИНОК, ПАНЕЛИ И ВРЕМЯ
    // =========================================================================
    function hidePromoBanners() {
        const toHide = Array.from(document.querySelectorAll('.b-dwnapp:not(.custom-hidden-promo-banner)'));
        const main = document.getElementById('main');
        if (main) {
            const sliderWrapper = main.querySelector('.b-newest_slider_wrapper');
            const stopNode = main.querySelector('.b-collections__newest') || main.querySelector('.b-container.b-content');
            if (sliderWrapper && stopNode) {
                for (let cur = sliderWrapper.nextElementSibling; cur && cur !== stopNode; cur = cur.nextElementSibling) {
                    if (!cur.classList.contains('custom-hidden-promo-banner')) toHide.push(cur);
                }
            }
            const skipIds = new Set(['custom-header-fixed', 'custom-header-spacer', 'top-head', 'top-nav', 'top-nav-wrapper']);
            for (const el of main.children) {
                if (skipIds.has(el.id) || el.matches('.custom-hidden-promo-banner, .b-newest_slider_wrapper, .b-collections__newest, .b-container')) continue;
                const html = el.innerHTML || '';
                if (html.includes('android_hdrezka_app') || /terrorist/i.test(html)) toHide.push(el);
            }
        }
        if (toHide.length) runSafeDomUpdate(() => toHide.forEach(el => el.classList.add('custom-hidden-promo-banner')));
    }

    function markHotSeriesBlocks() {
        const toMark = [];
        document.querySelectorAll('.b-seriesupdate__wrapper, .b-content__inline_sidebar').forEach(el => {
            if (el.classList.contains('b-seriesupdate__wrapper')) {
                toMark.push(el);
                const sb = el.closest('.b-content__inline_sidebar');
                if (sb) toMark.push(sb);
            } else if (el.querySelector('.b-seriesupdate__wrapper, .b-seriesupdate__block, .b-seriesupdate__block_list') || /Горячие обновления сериалов/i.test(el.textContent || '')) {
                toMark.push(el);
            }
        });
        const unmarked = toMark.filter(el => !el.classList.contains('custom-hot-series-block'));
        if (unmarked.length) runSafeDomUpdate(() => unmarked.forEach(el => el.classList.add('custom-hot-series-block')));
    }

    function getReferenceWrapperWidth() {
        const ref = document.querySelector('.b-container.b-content.b-wrapper, #top-nav .b-wrapper, #top-head .b-wrapper');
        if (!ref) return null;
        const cs = window.getComputedStyle(ref);
        const w = Math.round(ref.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0));
        return w > 200 ? w : null;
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
            .filter(el => window.getComputedStyle(el).display !== 'none');

        return { holder, content, gap, visibleCount, itemWidth, maxOffset: Math.max(0, visibleItems.length - visibleCount) };
    }

    function syncNewestSliderLayout() {
        const slider = document.getElementById('newest-slider');
        const content = document.getElementById('newest-slider-content');
        if (!slider || !content) return;
        if (!settings.expandNewestSlider) {
            if (content.style.transform || content.style.getPropertyValue('--r2t-slider-item-w') || slider.style.getPropertyValue('--r2t-slider-wrap-w')) {
                runSafeDomUpdate(() => {
                    slider.style.removeProperty('--r2t-slider-wrap-w');
                    content.style.removeProperty('transform');
                    content.style.removeProperty('--r2t-slider-item-w');
                });
            }
            return;
        }
        const refW = getReferenceWrapperWidth();
        if (refW) runSafeDomUpdate(() => setStyleIfChanged(slider, '--r2t-slider-wrap-w', refW + 'px'));

        const m = getNewestSliderMetrics();
        if (!m) return;
        newestSliderRuntime.offset = Math.max(0, Math.min(newestSliderRuntime.offset, m.maxOffset));
        const widthVal = m.itemWidth.toFixed(2) + 'px';
        const transformVal = `translateX(-${Math.round(newestSliderRuntime.offset * (m.itemWidth + m.gap))}px)`;
        runSafeDomUpdate(() => {
            setStyleIfChanged(content, '--r2t-slider-item-w', widthVal);
            if (content.style.transform !== transformVal) content.style.transform = transformVal;
        });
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
                setTimeout(syncNewestSliderLayout, 250);
                setTimeout(syncNewestSliderLayout, 700);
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
    }

    const applyHideHotSeries = (v) => setRootFeature('hideHotSeries', 'custom-hide-hot-series', v, markHotSeriesBlocks);
    const applyStretchContentGrid = (v) => setRootFeature('stretchContentGrid', 'custom-stretch-content-grid', v);
    const applyExpandNewestSlider = (v) => setRootFeature('expandNewestSlider', 'custom-expand-newest-slider', v, () => {
        newestSliderRuntime.offset = 0;
        installNewestSliderControls();
        requestAnimationFrame(syncNewestSliderLayout);
    });
    const applyHideSocialBar = (v) => setRootFeature('hideSocialBar', 'custom-hide-social-bar', v);
    const applyHideActiveTranslator = (v) => setRootFeature('hideActiveTranslator', 'custom-hide-active-translator', v);
    const applyHighlightActiveFavs = (v) => setRootFeature('highlightActiveFavs', 'custom-fav-highlight', v, normalizeFavoriteButtonText);

    function formatMinutesToHours(totalMinutes) {
        const mins = parseInt(totalMinutes, 10);
        if (isNaN(mins) || mins < 60) return null;
        const h = Math.floor(mins / 60), m = mins % 60;
        return m > 0 ? `${h} ч. ${m} мин.` : `${h} ч.`;
    }

    function syncDurationDisplay() {
        if (!isWatchPage()) return;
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
        if (!cell.dataset.r2tOrigDuration) {
            const raw = (cell.textContent || '').trim();
            if (!raw) return;
            cell.dataset.r2tOrigDuration = raw;
        }
        const orig = cell.dataset.r2tOrigDuration;
        let target = orig;
        if (settings.convertDuration) {
            const pure = orig.match(/^(\d+)\s*мин\.?(?:\s*\/\s*\d{1,2}:\d{2})?$/i);
            target = pure
                ? (formatMinutesToHours(pure[1]) || orig)
                : orig.replace(/(\d+)\s*мин\.?(?:\s*\/\s*\d{1,2}:\d{2})?/i, (full, n) => formatMinutesToHours(n) || full);
        }
        if ((cell.textContent || '').trim() !== target) runSafeDomUpdate(() => { cell.textContent = target; });
    }

    function applyConvertDuration(enabled) {
        settings.convertDuration = Boolean(enabled);
        saveSettings(settings);
        syncDurationDisplay();
    }

    // =========================================================================
    // 2.5. ИНДИКАТОРЫ /continue/ И /favorites/ ПО ВСЕМУ САЙТУ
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
            items[postId] = {
                rowId: (ctrl ? ctrl.getAttribute('data-id') : String(row.id || '').replace(/^videosave-/, '')) || null,
                isWatched: row.classList.contains('watched-row') || Boolean(viewBtn && viewBtn.classList.contains('watched'))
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
        if (!entry) delete continueRuntime.map[postId];
        else continueRuntime.map[postId] = { rowId: entry.rowId || null, isWatched: Boolean(entry.isWatched) };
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

    const STATUS_BADGE_META = {
        watched: ['is-watched', 'Просмотрено', 'Просмотрено', '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 8.5 6.5 12 13 4.5"></polyline></svg>'],
        watching: ['is-watching', 'Посмотреть позже', 'Досмотреть', '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"></circle><polyline points="8 4.8 8 8.2 10.4 9.6"></polyline></svg>'],
        favorite: ['is-watching', 'В закладках', 'Закладки', '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5h8a.5.5 0 0 1 .5.5v10.5L8 10.6l-4.5 2.9V3a.5.5 0 0 1 .5-.5z"></path></svg>']
    };

    function createContinueBadgeElement(status) {
        const [cls, full, short, svg] = STATUS_BADGE_META[status] || STATUS_BADGE_META.watching;
        const badge = document.createElement('span');
        badge.className = 'r2t-continue-badge ' + cls;
        badge.dataset.r2tStatus = status;
        badge.innerHTML = `<span class="r2t-cb-text r2t-cb-full">${full}</span><span class="r2t-cb-text r2t-cb-short">${short}</span><span class="r2t-cb-icon">${svg}</span>`;
        return badge;
    }

    function createContinueTintElement(status) {
        const tint = document.createElement('span');
        tint.className = 'r2t-continue-tint ' + (status === 'watched' ? 'is-watched' : 'is-watching');
        tint.dataset.r2tStatus = status;
        return tint;
    }

    function coverOverlayMatches(container, status) {
        if (!container) return true;
        const b = container.querySelector(':scope > .r2t-continue-badge');
        const t = container.querySelector(':scope > .r2t-continue-tint');
        return status ? Boolean(b && b.dataset.r2tStatus === status && t && t.dataset.r2tStatus === status) : (!b && !t);
    }

    function syncCoverOverlayInContainer(container, status) {
        if (!container) return;
        const b = container.querySelector(':scope > .r2t-continue-badge');
        const t = container.querySelector(':scope > .r2t-continue-tint');
        if (!status) {
            if (b) b.remove();
            if (t) t.remove();
            return;
        }
        if (!b || b.dataset.r2tStatus !== status) {
            if (b) b.remove();
            container.insertBefore(createContinueBadgeElement(status), container.firstChild);
        }
        if (!t || t.dataset.r2tStatus !== status) {
            if (t) t.remove();
            const badgeNow = container.querySelector(':scope > .r2t-continue-badge');
            const newTint = createContinueTintElement(status);
            if (badgeNow) badgeNow.insertAdjacentElement('afterend', newTint);
            else container.insertBefore(newTint, container.firstChild);
        }
    }

    const isAnyContinueVisualEnabled = () => Boolean(settings.continueIndicators || settings.continuePosterBadges);

    function applyContinueIndicatorsToDom() {
        if (isContinuePage() || !isAnyContinueVisualEnabled() || (!continueRuntime.map && !favoritesRuntime.map)) return;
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

        const queueStatus = (el, status, coverAnchor = null) => {
            if (!el) return;
            if ((el.dataset.r2tContinueStatus || '') === status && (!coverAnchor || coverOverlayMatches(coverAnchor, status))) return;
            updates.push(() => {
                el.classList.toggle('r2t-status-watched', status === 'watched');
                el.classList.toggle('r2t-status-watching', status === 'watching' || status === 'favorite');
                el.dataset.r2tContinueStatus = status;
                if (coverAnchor) syncCoverOverlayInContainer(coverAnchor, status);
            });
        };

        for (const card of document.querySelectorAll('.b-content__inline_item')) {
            const link = card.querySelector('.b-content__inline_item-link a[href], .b-content__inline_item-cover a[href]');
            const postId = card.getAttribute('data-id') || extractPostIdFromUrl(card.getAttribute('data-url')) || (link && extractPostIdFromUrl(link.getAttribute('href')));
            const cover = card.querySelector('.b-content__inline_item-cover > a') || card.querySelector('.b-content__inline_item-cover');
            queueStatus(card, getStatus(postId), cover);
        }

        if (isWatchPage()) {
            const base = getBaseMedia();
            const currentId = (base && base.postId) || extractPostIdFromDom();
            const curStatus = getStatus(currentId);
            queueStatus(document.querySelector('.b-post__title'), curStatus);
            const sideCover = document.querySelector('.b-sidecover');
            queueStatus(sideCover, curStatus, (sideCover && sideCover.querySelector(':scope > a')) || sideCover);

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
    }

    function syncContinueIndicators() {
        if (isContinuePage()) { syncContinueCacheFromCurrentPage(); return; }
        if (!isAnyContinueVisualEnabled()) return;
        const userId = getCurrentUserId();
        if (!userId) return;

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
            if (favCached && favCached.items) { favoritesRuntime.map = favCached.items; needRender = true; }
            fetchFavoritesMap(false).then(() => applyContinueIndicatorsToDom());
        } else if (favoritesRuntime.map) {
            needRender = true;
        }

        if (needRender) applyContinueIndicatorsToDom();
    }

    const applyContinueIndicators = (v) => setRootFeature('continueIndicators', 'custom-continue-indicators', v, (on) => { if (on && !isContinuePage()) syncContinueIndicators(); });
    const applyContinuePosterBadges = (v) => setRootFeature('continuePosterBadges', 'custom-continue-posters', v, (on) => { if (on && !isContinuePage()) syncContinueIndicators(); });

    // =========================================================================
    // 3–6. ШАПКА, ЛОГОТИП, КНОПКА НАСТРОЕК, ТЁМНАЯ ТЕМА И «ПОПУЛЯРНЫЕ»
    // =========================================================================
    function syncHeaderSpacer() {
        const fixedWrap = document.getElementById('custom-header-fixed');
        const spacer = document.getElementById('custom-header-spacer');
        const topHead = document.getElementById('top-head');
        if (!fixedWrap || !spacer) return;

        let targetBg = '';
        if (window.getComputedStyle && topHead) {
            const headBg = window.getComputedStyle(topHead).backgroundColor;
            const bodyBg = document.body ? window.getComputedStyle(document.body).backgroundColor : '';
            const isOpaque = (c) => c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent';
            targetBg = isOpaque(headBg) ? headBg : (isOpaque(bodyBg) ? bodyBg : '');
        }
        const targetHeight = settings.fixedHeader ? (fixedWrap.offsetHeight > 0 ? fixedWrap.offsetHeight + 'px' : '') : '0px';
        const bgChg = Boolean(targetBg && fixedWrap.style.backgroundColor !== targetBg);
        const hChg = Boolean(targetHeight && spacer.style.height !== targetHeight);
        if (!bgChg && !hChg) return;
        runSafeDomUpdate(() => {
            if (bgChg) fixedWrap.style.backgroundColor = targetBg;
            if (hChg) spacer.style.height = targetHeight;
        });
    }

    function installUnifiedHeader() {
        const topHead = document.getElementById('top-head'), topNav = document.getElementById('top-nav');
        if (!topHead || !topNav) return;
        if (!document.getElementById('custom-header-fixed')) {
            runSafeDomUpdate(() => {
                const parent = topHead.parentNode;
                const fixedWrap = document.createElement('div');
                fixedWrap.id = 'custom-header-fixed';
                const spacer = document.createElement('div');
                spacer.id = 'custom-header-spacer';
                parent.insertBefore(fixedWrap, topHead);
                fixedWrap.append(topHead, topNav);
                parent.insertBefore(spacer, fixedWrap.nextSibling);
            });
        }
        syncHeaderSpacer();
    }

    const applyFixedHeader = (v) => setRootFeature('fixedHeader', 'custom-fixed-header', v, () => { installUnifiedHeader(); syncHeaderSpacer(); });
    const applyLogoLeft = (v) => setRootFeature('logoLeft', 'custom-logo-left', v, syncHeaderSpacer);

    function moveSettingsButtonToThemeSlot() {
        const settingsBtn = document.querySelector('#top-head .r4-settings');
        const themeSwitcher = document.querySelector('#top-head .b-theme__switcher');
        if (!settingsBtn || !themeSwitcher || !themeSwitcher.parentNode) return;
        if (settingsBtn.previousElementSibling !== themeSwitcher || !settingsBtn.classList.contains('custom-moved-settings')) {
            runSafeDomUpdate(() => {
                settingsBtn.classList.add('custom-moved-settings');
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
        const box = document.getElementById('custom-tophead-popular');
        const contwatchEl = document.querySelector('#top-head .b-tophead__contwatch');
        const favsEl = document.querySelector('#top-head .b-tophead__favs');
        const refEl = contwatchEl || favsEl || document.querySelector('#top-head .b-tophead__profile');
        if (!box) return;

        runSafeDomUpdate(() => {
            if (!settings.popularLinks) {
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
        if (document.getElementById('custom-tophead-popular')) return;
        const rightBox = document.querySelector('#top-head .b-tophead-right');
        const refEl = document.querySelector('#top-head .b-tophead__contwatch, #top-head .b-tophead__favs, #top-head .b-tophead__profile');
        const fallback = document.querySelector('#top-head .b-tophead');
        if (!rightBox && !fallback) return;

        runSafeDomUpdate(() => {
            const box = document.createElement('div');
            box.id = 'custom-tophead-popular';
            box.className = 'custom-tophead-popular';
            box.innerHTML = 'Популярные <a href="/?filter=watching&genre=1">фильмы</a>, <a href="/?filter=watching&genre=2">сериалы</a>, <a href="/?filter=watching&genre=3">мультфильмы</a>';
            if (rightBox && refEl) rightBox.insertBefore(box, refEl);
            else if (fallback) fallback.appendChild(box);
        });
        syncPopularLinksLayout();
    }

    const applyPopularLinks = (v) => setRootFeature('popularLinks', 'custom-popular-links', v, () => { installPopularLinks(); syncPopularLinksLayout(); });

    // =========================================================================
    // 7. КНОПКА «ПОСМОТРЕТЬ ПОЗЖЕ» + ЗАКЛАДКИ
    // =========================================================================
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
        const classChanged = favBtn.classList.contains('custom-fav-saved') !== isSaved;

        if (textChanged || classChanged) {
            runSafeDomUpdate(() => {
                if (textChanged) favBtn.textContent = nextText;
                favBtn.classList.toggle('custom-fav-saved', isSaved);
            });
        }

        const base = getBaseMedia();
        const currentPostId = (base && base.postId) || extractPostIdFromDom();
        if (currentPostId) updateFavoritesCacheEntry(currentPostId, isSaved);
    }

    function getRezkaWatchParams(isSeries) {
        const base = getBaseMedia();
        const postId = (base && base.postId) || extractPostIdFromDom();
        const activeTr = document.querySelector('.b-translator__item.active:not(.r2t-translator-item)[data-translator_id]');
        const firstTr = document.querySelector('.b-translator__item[data-translator_id]');
        const translatorId = (activeTr && activeTr.getAttribute('data-translator_id')) ||
            (tapeopRuntime.lastActiveNativeItem && tapeopRuntime.lastActiveNativeItem.getAttribute('data-translator_id')) ||
            (base && base.defaultTranslatorId) ||
            (firstTr && firstTr.getAttribute('data-translator_id')) || 1;

        let season = isSeries ? ((base && base.season) || 1) : 0;
        let episode = isSeries ? ((base && base.episode) || 1) : 0;
        if (isSeries) {
            const sEl = document.querySelector('.b-simple_season__item.active, .b-simple_season__item');
            const eEl = document.querySelector('.b-simple_episode__item.active, .b-simple_episode__item');
            if (sEl && sEl.getAttribute('data-tab_id')) season = parseInt(sEl.getAttribute('data-tab_id'), 10) || season;
            if (eEl && eEl.getAttribute('data-episode_id')) episode = parseInt(eEl.getAttribute('data-episode_id'), 10) || episode;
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
        if (!isWatchPage()) return;
        normalizeFavoriteButtonText();
        if (!settings.watchLaterEnabled || document.getElementById('r2t-watch-later-btn')) return;

        const row = document.querySelector('table.b-post__actions tr');
        if (!row) return;

        const movie = getBaseMedia();
        const isSeries = movie ? movie.isSeries : /^\/series\//.test(location.pathname);
        const state = { step: 0, rowId: null };

        const td = document.createElement('td');
        td.className = 'r2t-actions-later-cell';
        const holder = document.createElement('div');
        holder.className = 'b-sideactions__later';
        const btn = document.createElement('button');
        btn.id = 'r2t-watch-later-btn';
        btn.type = 'button';
        btn.className = 'btn btn-helper r2t-watch-later-btn';
        btn.textContent = 'Посмотреть позже';
        btn.title = 'Нажмите, чтобы добавить в список «Досмотреть» (/continue/)';

        const renderBtnState = () => runSafeDomUpdate(() => {
            btn.disabled = false;
            btn.classList.remove('is-saved', 'is-watched', 'is-error');
            if (state.step === 1) {
                btn.classList.add('is-saved');
                btn.textContent = 'Посмотреть позже';
                btn.title = 'В списке «Досмотреть». Нажмите, чтобы отметить как просмотренное';
            } else if (state.step === 2) {
                btn.classList.add('is-watched');
                btn.textContent = 'Просмотрено';
                btn.title = 'Нажмите, чтобы удалить из просмотренного (сбросить статус)';
            } else {
                btn.textContent = 'Посмотреть позже';
                btn.title = 'Нажмите, чтобы добавить в список «Досмотреть» (/continue/)';
            }
        });

        const setBtnError = (msg) => runSafeDomUpdate(() => {
            btn.disabled = false;
            btn.classList.remove('is-saved', 'is-watched');
            btn.classList.add('is-error');
            btn.textContent = msg;
        });

        const updateHeaderCounter = (count) => {
            const el = count !== undefined && count !== null && document.getElementById('saves-count');
            if (el) runSafeDomUpdate(() => { el.textContent = String(count); });
        };

        const initParams = getRezkaWatchParams(isSeries);
        if (initParams.post_id && getCurrentUserId()) {
            getContinueRowInfo(initParams.post_id, false).then(info => {
                if (info) { state.rowId = info.rowId; state.step = info.isWatched ? 2 : 1; renderBtnState(); }
            }).catch(() => {});
        }

        btn.addEventListener('click', () => {
            if (!getCurrentUserId()) return setBtnError('Войдите в аккаунт');
            const p = getRezkaWatchParams(isSeries);
            if (!p.post_id) return setBtnError('Ошибка ID');
            runSafeDomUpdate(() => { btn.disabled = true; });

            if (state.step === 0) {
                runSafeDomUpdate(() => { btn.textContent = 'Добавление...'; });
                const body = new URLSearchParams({
                    post_id: String(p.post_id), translator_id: String(p.translator_id),
                    season: String(p.season), episode: String(p.episode),
                    current_time: '60', duration: '5400'
                }).toString();
                fetch('/ajax/send_save/', {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
                    body
                })
                    .then(r => r.json())
                    .then(res => {
                        if (!res || res.success === false) throw new Error('Save failed');
                        updateHeaderCounter(res.count);
                        state.step = 1;
                        state.rowId = res.id ? String(res.id) : null;
                        renderBtnState();
                        updateContinueCacheEntry(p.post_id, { rowId: state.rowId, isWatched: false });
                    })
                    .catch(() => setBtnError('Ошибка сохранения'));
            } else if (state.step === 1) {
                runSafeDomUpdate(() => { btn.textContent = 'Отмечаем...'; });
                ensureContinueRowId(p.post_id, state)
                    .then(id => postContinueSaveAction(['/engine/ajax/cdn_saves_view.php', '/ajax/send_save_view/'], id))
                    .then(res => {
                        updateHeaderCounter(res.count);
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
                        updateHeaderCounter(res.count);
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

    const applyWatchLaterEnabled = (v) => setRootFeature('watchLaterEnabled', 'custom-watch-later', v, (on) => { if (on) installWatchLaterAction(); });

    // =========================================================================
    // 8. ПАРСИНГ МЕТАДАННЫХ REZKA + ЗАЩИТА ОТ ОМОНИМОВ + WIKIDATA (R2T 4.3)
    // =========================================================================
    function getBaseMedia() {
        if (!cachedBaseMovie) cachedBaseMovie = extractRezkaMedia();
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

        const rawH1 = ((document.querySelector('.b-post__title h1, h1[itemprop="name"], h1') || {}).textContent || '').trim();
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
        const cache = gmGet(WD_CACHE_KEY, {});
        const now = Date.now();
        for (const k in cache) if (now - (cache[k].ts || 0) > 7 * 86400000) delete cache[k];
        if (cache[cacheKey] && cache[cacheKey].data) {
            applyWikidataEnrichment(movie, cache[cacheKey].data);
            return Promise.resolve(movie);
        }

        const sparqlPromise = (movie.imdb || movie.kinopoisk)
            ? (() => {
                const clauses = [];
                if (movie.imdb) clauses.push(`{ ?item wdt:P345 "${movie.imdb}" . }`);
                if (movie.kinopoisk) clauses.push(`{ ?item wdt:P2603 "${movie.kinopoisk}" . }`);
                const q = `SELECT ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt (MIN(YEAR(?pubDate)) AS ?minYear) (MAX(YEAR(?pubDate)) AS ?maxYear) ?enLabel ?ruLabel WHERE { ${clauses.join(' UNION ')} OPTIONAL { ?item wdt:P345 ?imdb . } OPTIONAL { ?item wdt:P2603 ?kp . } OPTIONAL { ?item wdt:P4947 ?tmdbMovie . } OPTIONAL { ?item wdt:P4983 ?tmdbTv . } OPTIONAL { ?item wdt:P1258 ?rt . } OPTIONAL { ?item wdt:P577 ?pubDate . } OPTIONAL { ?item rdfs:label ?enLabel . FILTER(LANG(?enLabel) = "en") } OPTIONAL { ?item rdfs:label ?ruLabel . FILTER(LANG(?ruLabel) = "ru") } } GROUP BY ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt ?enLabel ?ruLabel LIMIT 5`;
                return gmFetchText('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), { Accept: 'application/sparql-results+json' })
                    .then(t => parseWikidataBindings((JSON.parse(t).results || {}).bindings || [], movie))
                    .catch(() => null);
            })()
            : searchWikidataByTitleAndYear(movie);

        return sparqlPromise.then(wd => {
            if (wd) { cache[cacheKey] = { data: wd, ts: Date.now() }; gmSet(WD_CACHE_KEY, cache); applyWikidataEnrichment(movie, wd); }
            return movie;
        });
    }

    function parseWikidataBindings(bindings, movie) {
        for (const b of bindings || []) {
            const minY = b.minYear?.value ? parseInt(b.minYear.value, 10) : null;
            const maxY = b.maxYear?.value ? parseInt(b.maxYear.value, 10) : null;
            const bImdb = b.imdb?.value || null, bKp = b.kp?.value || null;
            if (!movie.isSeries && movie.primaryYear && minY) {
                const diff = Math.min(Math.abs(minY - movie.primaryYear), maxY ? Math.abs(maxY - movie.primaryYear) : 999);
                if (diff > 2) {
                    if (bKp && !movie.blacklistKp.includes(bKp)) movie.blacklistKp.push(bKp);
                    if (bImdb && !movie.blacklistImdb.includes(bImdb)) movie.blacklistImdb.push(bImdb);
                    continue;
                }
            }
            return {
                imdb: bImdb, kinopoisk: bKp,
                tmdb: (movie.isSeries ? b.tmdbTv?.value : b.tmdbMovie?.value) || b.tmdbMovie?.value || b.tmdbTv?.value || null,
                rtSlug: b.rt?.value || null, enLabel: b.enLabel?.value || null, ruLabel: b.ruLabel?.value || null, year: minY || maxY || null
            };
        }
        return null;
    }

    function searchWikidataByTitleAndYear(movie) {
        const term = movie.primaryYear && (movie.englishCandidates[0] || movie.baseOrigCandidates[0] || movie.baseRuCandidates[0]);
        if (!term) return Promise.resolve(null);
        const lang = /[а-яёА-ЯЁ]/.test(term) ? 'ru' : 'en';
        const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(term)}&language=${lang}&limit=5&format=json&origin=*`;
        return gmFetchText(url, { Accept: 'application/json' }).then(txt => {
            const qIds = (JSON.parse(txt).search || []).filter(i => /^Q\d+$/.test(i.id || '')).map(i => 'wd:' + i.id);
            if (!qIds.length) return null;
            const q = `SELECT ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt (MIN(YEAR(?pubDate)) AS ?minYear) (MAX(YEAR(?pubDate)) AS ?maxYear) ?enLabel ?ruLabel WHERE { VALUES ?item { ${qIds.join(' ')} } ?item wdt:P577 ?pubDate . OPTIONAL { ?item wdt:P345 ?imdb . } OPTIONAL { ?item wdt:P2603 ?kp . } OPTIONAL { ?item wdt:P4947 ?tmdbMovie . } OPTIONAL { ?item wdt:P4983 ?tmdbTv . } OPTIONAL { ?item wdt:P1258 ?rt . } OPTIONAL { ?item rdfs:label ?enLabel . FILTER(LANG(?enLabel) = "en") } OPTIONAL { ?item rdfs:label ?ruLabel . FILTER(LANG(?ruLabel) = "ru") } } GROUP BY ?item ?imdb ?kp ?tmdbMovie ?tmdbTv ?rt ?enLabel ?ruLabel`;
            return gmFetchText('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), { Accept: 'application/sparql-results+json' })
                .then(sTxt => {
                    const filtered = ((JSON.parse(sTxt).results || {}).bindings || []).filter(b => {
                        const y1 = b.minYear?.value ? parseInt(b.minYear.value, 10) : 0;
                        const y2 = b.maxYear?.value ? parseInt(b.maxYear.value, 10) : y1;
                        return y1 && movie.validYears.some(vy => Math.abs(y1 - vy) <= 1 || Math.abs(y2 - vy) <= 1);
                    });
                    return parseWikidataBindings(filtered, movie);
                });
        }).catch(() => null);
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
    function getScoreColor(val, maxVal) {
        const n = parseFloat(String(val).replace(',', '.'));
        return isNaN(n) ? '' : `hsl(${Math.round(Math.max(0, Math.min(1, n / maxVal)) * 120)}, 85%, 52%)`;
    }

    function formatRtCount(val) {
        const s = String(val ?? '').trim();
        const digits = s.replace(/\D+/g, '');
        if (!digits) return '';
        return (/(?:fewer\s+than|under|less\s+than|<)/i.test(s) ? '<' : '') + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (/\+/.test(s) ? '+' : '');
    }

    const normalizeForComparison = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/['’`":!?,.\-—()[\]]+/g, ' ').replace(/\s+/g, ' ').trim();

    function formatNativeRates(ratesCell, enabled) {
        if (!ratesCell) return;
        const target = enabled ? '1' : '0';
        if (ratesCell.dataset.r2tRatesState === target) return;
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
            ratesCell.dataset.r2tRatesState = target;
        });
    }

    function getNativeRatesCell() {
        const r = document.querySelector('.b-post__info_rates:not(.r2t-rt)');
        return r ? r.parentNode : null;
    }

    function ensureRtHolder() {
        const existing = document.getElementById('r2t-rt-holder');
        if (existing) return existing;
        let cell = getNativeRatesCell();
        if (!cell) {
            let row = document.getElementById('r2t-custom-rates-row');
            if (!row) {
                const tbl = document.querySelector('table.b-post__info tbody, table.b-post__info');
                if (!tbl) return null;
                row = document.createElement('tr');
                row.id = 'r2t-custom-rates-row';
                row.innerHTML = '<td class="l"><h2>Рейтинги</h2>:</td><td></td>';
                runSafeDomUpdate(() => tbl.insertBefore(row, tbl.firstChild));
            }
            cell = row.querySelector('td:last-child');
        }
        if (!cell) return null;
        const holder = document.createElement('div');
        holder.id = 'r2t-rt-holder';
        runSafeDomUpdate(() => cell.insertBefore(holder, cell.firstChild));
        return holder;
    }

    function renderRtScores(data) {
        if (!data || (!data.tomatometer && !data.popcornmeter)) return;
        const holder = ensureRtHolder();
        if (!holder) return;
        const safeUrl = escapeHtml(sanitizeHttpUrl(data.url, 'https://www.rottentomatoes.com/'));
        const rowHtml = (label, rawScore, rawCount) => {
            const num = rawScore ? String(rawScore).replace(/%+$/, '') : null;
            const c = num ? getScoreColor(num, 100) : '';
            const cnt = formatRtCount(rawCount);
            return `<span class="b-post__info_rates r2t-rt"><a href="${safeUrl}" target="_blank" rel="nofollow noopener">${escapeHtml(label)}</a>: <span class="bold"${c ? ` style="color:${c} !important;"` : ''}>${num ? `${escapeHtml(num)}%` : '—'}</span>${cnt ? ` <i>(${escapeHtml(cnt)})</i>` : ''}</span>`;
        };
        runSafeDomUpdate(() => {
            holder.innerHTML = rowHtml('Popcornmeter', data.popcornmeter, data.popcornmeterCount) + rowHtml('Tomatometer', data.tomatometer, data.tomatometerCount);
        });
    }

    function gmFetchText(url, headers, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') return reject(new Error('GM_xmlhttpRequest unavailable'));
            GM_xmlhttpRequest({
                method: 'GET', url, timeout: timeoutMs || NET_TIMEOUT_MS,
                headers: headers || { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' },
                onload: res => (res.status >= 200 && res.status < 400 && res.responseText) ? resolve(res.responseText) : reject(new Error('HTTP ' + res.status)),
                onerror: () => reject(new Error('Network error')),
                ontimeout: () => reject(new Error('Timeout'))
            });
        });
    }

    function fetchRottenTomatoesData(movie) {
        if (movie.rtSlug) {
            const exactUrl = 'https://www.rottentomatoes.com/' + movie.rtSlug.replace(/^\/+/, '');
            return gmFetchText(exactUrl).then(html => parseRtPageHtml(html, exactUrl) || searchRtByCandidates(movie)).catch(() => searchRtByCandidates(movie));
        }
        return searchRtByCandidates(movie);
    }

    function searchRtByCandidates(movie) {
        const queries = [];
        const addQ = (q) => { const s = String(q || '').trim(); if (s && !queries.includes(s)) queries.push(s); };
        [...(movie.englishCandidates || []), ...(movie.baseOrigCandidates || []), ...(movie.origCandidates || [])].forEach(addQ);
        if (!queries.length) (movie.baseRuCandidates || []).forEach(addQ);

        const tryNext = (idx) => {
            if (idx >= queries.length) return Promise.resolve(null);
            const q = queries[idx];
            return gmFetchText('https://www.rottentomatoes.com/search?search=' + encodeURIComponent(q)).then(html => {
                const best = pickBestRtSearchResult(html, q, movie);
                if (!best) return tryNext(idx + 1);
                return gmFetchText(best).then(p => parseRtPageHtml(p, best) || tryNext(idx + 1)).catch(() => tryNext(idx + 1));
            }).catch(() => tryNext(idx + 1));
        };
        return tryNext(0);
    }

    function pickBestRtSearchResult(html, query, movie) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const validYears = movie.validYears || (movie.primaryYear ? [movie.primaryYear] : []);
        const conflicting = movie.conflictingYears || [];
        const known = [...(movie.englishCandidates || []), ...(movie.baseOrigCandidates || []), ...(movie.origCandidates || []), query].map(normalizeForComparison).filter(Boolean);

        let best = null, bestScore = -999;
        for (const row of doc.querySelectorAll('search-page-media-row')) {
            const a = row.querySelector('a[data-qa="info-name"], a[slot="title"], a[href*="/m/"], a[href*="/tv/"]');
            let href = a && (a.getAttribute('href') || '');
            if (!href) continue;
            if (!href.startsWith('http')) href = 'https://www.rottentomatoes.com' + href;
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
        let tomatometer = null, popcornmeter = null;
        let tomatometerCount = formatRtCount((doc.querySelector('[slot="criticsReviews"], [slot="critics-reviews"], [data-qa="tomatometer-review-count"]') || {}).textContent);
        let popcornmeterCount = formatRtCount((doc.querySelector('[slot="audienceReviews"], [slot="audience-reviews"], [data-qa="audience-rating-count"]') || {}).textContent);

        const scScript = doc.getElementById('media-scorecard-json');
        if (scScript && scScript.textContent) {
            try {
                const sc = JSON.parse(scScript.textContent);
                if (sc.criticsScore) {
                    tomatometer = sc.criticsScore.score || sc.criticsScore.scorePercent || null;
                    if (!tomatometerCount) tomatometerCount = formatRtCount(sc.criticsScore.reviewCount || sc.criticsScore.bandedRatingCount || sc.criticsScore.ratingCount);
                }
                if (sc.audienceScore) {
                    popcornmeter = sc.audienceScore.score || sc.audienceScore.scorePercent || null;
                    if (!popcornmeterCount) popcornmeterCount = formatRtCount(sc.audienceScore.bandedRatingCount || sc.audienceScore.ratingCount || sc.audienceScore.reviewCount);
                }
            } catch {}
        }

        const cEl = !tomatometer && doc.querySelector('rt-text[slot="criticsScore"], rt-text[slot="critics-score"], [slot="criticsScore"]');
        if (cEl) tomatometer = ((cEl.textContent || '').match(/(\d+)\s*%/) || [])[1] || null;
        const aEl = !popcornmeter && doc.querySelector('rt-text[slot="audienceScore"], rt-text[slot="audience-score"], [slot="audienceScore"]');
        if (aEl) popcornmeter = ((aEl.textContent || '').match(/(\d+)\s*%/) || [])[1] || null;

        const sb = doc.querySelector('score-board');
        if (sb) {
            if (!tomatometer) tomatometer = sb.getAttribute('tomatometerscore') || null;
            if (!popcornmeter) popcornmeter = sb.getAttribute('audiencescore') || null;
            if (!tomatometerCount) tomatometerCount = formatRtCount(sb.getAttribute('tomatometercount'));
            if (!popcornmeterCount) popcornmeterCount = formatRtCount(sb.getAttribute('audiencecount'));
        }

        if (!tomatometer) tomatometer = (html.match(/"criticsScore"\s*:\s*\{[^}]*?"score"\s*:\s*"(\d+)"/) || [])[1] || null;
        if (!popcornmeter) popcornmeter = (html.match(/"audienceScore"\s*:\s*\{[^}]*?"score"\s*:\s*"(\d+)"/) || [])[1] || null;
        if (!popcornmeterCount) popcornmeterCount = formatRtCount((html.match(/"audienceScore"\s*:\s*\{[^}]*?"bandedRatingCount"\s*:\s*"([^"]+)"/) || [])[1]);

        return (tomatometer || popcornmeter) ? { url: pageUrl, tomatometer, tomatometerCount: tomatometerCount || null, popcornmeter, popcornmeterCount: popcornmeterCount || null } : null;
    }

    function installRottenTomatoesRatings() {
        if (!isWatchPage()) return;
        const cell = getNativeRatesCell();
        if (cell) formatNativeRates(cell, settings.rtRatingsEnabled);
        if (!settings.rtRatingsEnabled) return;
        if (cell && !document.getElementById('r2t-rt-holder')) ensureRtHolder();
        if (rtRuntime.started || !getBaseMedia()) return;
        rtRuntime.started = true;

        getVerifiedMediaPromise().then(movie => {
            if (!movie) return;
            const cacheKey = `${movie.imdb || movie.kinopoisk || movie.cleanTitle || ''}_${movie.primaryYear || ''}`;
            const cache = gmGet(RT_CACHE_KEY, {});
            const now = Date.now();
            for (const k in cache) if (now - (cache[k].ts || 0) > 86400000) delete cache[k];
            if (cache[cacheKey] && (cache[cacheKey].tomatometer || cache[cacheKey].popcornmeter)) { renderRtScores(cache[cacheKey]); return; }
            fetchRottenTomatoesData(movie).then(data => {
                if (!data) return;
                cache[cacheKey] = { ...data, ts: Date.now() };
                gmSet(RT_CACHE_KEY, cache);
                renderRtScores(data);
            }).catch(() => {});
        });
    }

    const applyRtRatingsEnabled = (v) => setRootFeature('rtRatingsEnabled', 'custom-rt-enabled', v, installRottenTomatoesRatings);

    // =========================================================================
    // 10. ПЛЕЕР TAPEOP В СПИСКЕ ОЗВУЧЕК (#translators-list)
    // =========================================================================
    function getNativePlayerNodes() {
        const nodes = [];
        const add = (el) => { if (el && !nodes.includes(el)) nodes.push(el); };
        document.querySelectorAll('#player, #simple-seasons-tabs, .b-simple_seasons__list, #simple-episodes-tabs, .b-simple_episodes__list, #simple-episodes-list, .b-player__restricted').forEach(add);
        const player = document.getElementById('player');
        const pWrap = player && player.parentElement;
        if (pWrap && pWrap !== document.body && !pWrap.classList.contains('b-content__main') && !pWrap.contains(tapeopRuntime.playerBox)) add(pWrap);
        return nodes;
    }

    function setNativePlayerHidden(hidden) {
        const nodes = getNativePlayerNodes();
        if (nodes.some(n => n.classList.contains('r2t-hidden') !== hidden)) {
            runSafeDomUpdate(() => nodes.forEach(n => n.classList.toggle('r2t-hidden', hidden)));
        }
    }

    function pauseRezkaNativePlayer() {
        try {
            pageWindow.sof?.tv?.player?.api?.('pause');
            pageWindow.CDNPlayer?.api?.('pause');
            document.querySelectorAll('#player video').forEach(v => v.pause());
        } catch {}
    }

    function pauseTapeopPlayer() {
        try { tapeopRuntime.iframe?.contentWindow?.postMessage({ type: 'r2t-pause' }, '*'); } catch {}
    }

    function launchTapeopIframe(iframe, movie) {
        const tabId = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
        const now = Date.now();
        let store = gmGet(TAPEOP_MOVIE_KEY, {});
        if (!store || typeof store !== 'object') store = {};
        for (const k in store) if (now - (store[k].ts || 0) > 1800000) delete store[k];
        store[tabId] = store.latest = { movie, ts: now };
        gmSet(TAPEOP_MOVIE_KEY, store);

        let payload = '';
        try { payload = encodeURIComponent(utf8ToBase64(JSON.stringify(movie))); } catch {}
        runSafeDomUpdate(() => { iframe.src = 'https://tapeop.dev/#r2t=' + tabId + (payload ? '&r2td=' + payload : ''); });
    }

    function ensureTapeopIframeLoaded() {
        if (tapeopRuntime.iframeLoaded || !tapeopRuntime.iframe) return;
        if (!tapeopRuntime.metadataResolved || !tapeopRuntime.movie) { tapeopRuntime.pendingLoad = true; return; }
        tapeopRuntime.iframeLoaded = true;
        tapeopRuntime.pendingLoad = false;
        launchTapeopIframe(tapeopRuntime.iframe, tapeopRuntime.movie);
    }

    function updateTapeopIframeHeight() {
        const { playerBox: box, iframe } = tapeopRuntime;
        const w = box && box.clientWidth;
        if (!w || !iframe) return;
        const h = Math.max(460, Math.round(w * 9 / 16) + 40) + 'px';
        if (iframe.style.height !== h) runSafeDomUpdate(() => { iframe.style.height = h; });
    }

    function ensureTapeopItemPosition() {
        const { translatorsList: list, tapeopItem: item } = tapeopRuntime;
        if (list && item && list.firstElementChild !== item) runSafeDomUpdate(() => list.insertBefore(item, list.firstElementChild));
    }

    function syncTranslatorsActiveState() {
        const { translatorsList: list, tapeopItem: item } = tapeopRuntime;
        if (!list || !item) return;
        const natives = Array.from(list.querySelectorAll('.b-translator__item')).filter(el => el !== item);

        if (tapeopRuntime.activeTab === 'tapeop' && settings.tapeopEnabled) {
            const cur = natives.find(el => el.classList.contains('active'));
            if (cur) tapeopRuntime.lastActiveNativeItem = cur;
            if (!item.classList.contains('active') || cur) {
                runSafeDomUpdate(() => { natives.forEach(el => el.classList.remove('active')); item.classList.add('active'); });
            }
        } else {
            const hasNative = natives.some(el => el.classList.contains('active'));
            if (item.classList.contains('active') || !hasNative) {
                runSafeDomUpdate(() => {
                    item.classList.remove('active');
                    if (!hasNative) (tapeopRuntime.lastActiveNativeItem || natives[0])?.classList.add('active');
                });
            }
        }
    }

    function switchPlayerTab(tabName, clickedNativeItem = null) {
        if (!tapeopRuntime.installed || !tapeopRuntime.playerBox) return;
        if (clickedNativeItem) tapeopRuntime.lastActiveNativeItem = clickedNativeItem;
        tapeopRuntime.activeTab = tabName;
        syncTranslatorsActiveState();

        runSafeDomUpdate(() => {
            if (tabName === 'tapeop') {
                pauseRezkaNativePlayer();
                setNativePlayerHidden(true);
                tapeopRuntime.playerBox.classList.remove('r2t-hidden');
                ensureTapeopIframeLoaded();
                updateTapeopIframeHeight();
            } else {
                pauseTapeopPlayer();
                tapeopRuntime.playerBox.classList.add('r2t-hidden');
                setNativePlayerHidden(false);
                window.dispatchEvent(new Event('resize'));
            }
        });
    }

    function getOrCreateTranslatorsList(anchor) {
        let list = document.querySelector('#translators-list, .b-translators__list');
        if (list) return list;
        const block = document.createElement('div');
        block.className = 'b-translators__block r2t-synthetic-translators';
        block.innerHTML = '<div class="b-translators__title">Выбрать озвучку:</div><ul id="translators-list" class="b-translators__list"><li class="b-translator__item active" title="HDrezka">HDrezka</li></ul>';
        anchor.parentNode.insertBefore(block, anchor);
        return block.querySelector('#translators-list');
    }

    function installTapeopUi() {
        if (!settings.tapeopEnabled || !isWatchPage()) return false;
        if (tapeopRuntime.installed || document.getElementById('r2t-player-box')) return true;
        const player = document.getElementById('player');
        const initialMovie = player && getBaseMedia();
        if (!initialMovie) return false;

        runSafeDomUpdate(() => {
            const anchor = (player.parentElement && !player.parentElement.classList.contains('b-content__main')) ? player.parentElement : player;
            const list = getOrCreateTranslatorsList(anchor);
            tapeopRuntime.lastActiveNativeItem = list.querySelector('.b-translator__item.active') || tapeopRuntime.lastActiveNativeItem;

            const item = document.createElement('li');
            item.id = 'r2t-translator-tapeop';
            item.className = 'b-translator__item r2t-translator-item';
            item.title = 'Плеер TapeOp';
            item.textContent = 'TapeOp';
            list.insertBefore(item, list.firstChild);

            const box = document.createElement('div');
            box.id = 'r2t-player-box';
            box.className = 'r2t-player-box';
            const iframe = document.createElement('iframe');
            iframe.className = 'r2t-iframe';
            iframe.allowFullscreen = true;
            iframe.allow = 'autoplay; fullscreen; encrypted-media';
            iframe.src = 'about:blank';
            box.appendChild(iframe);
            anchor.parentNode.insertBefore(box, anchor);

            Object.assign(tapeopRuntime, { translatorsList: list, tapeopItem: item, playerBox: box, iframe, movie: initialMovie, installed: true });

            item.addEventListener('click', (e) => {
                e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
                if (tapeopRuntime.activeTab !== 'tapeop') switchPlayerTab('tapeop');
            }, true);

            list.addEventListener('click', (e) => {
                const clicked = e.target?.closest?.('.b-translator__item');
                if (clicked && clicked !== item) switchPlayerTab('rezka', clicked);
            }, true);

            if (typeof ResizeObserver === 'function') {
                tapeopRuntime.resizeObserver = new ResizeObserver(updateTapeopIframeHeight);
                tapeopRuntime.resizeObserver.observe(box);
            }
        });

        switchPlayerTab(settings.tapeopDefault ? 'tapeop' : 'rezka');
        Promise.race([getVerifiedMediaPromise(), new Promise(r => setTimeout(() => r(initialMovie), TAPEOP_METADATA_WAIT_MS))]).then(resolved => {
            if (resolved) tapeopRuntime.movie = resolved;
            tapeopRuntime.metadataResolved = true;
            if (tapeopRuntime.activeTab === 'tapeop' || tapeopRuntime.pendingLoad) ensureTapeopIframeLoaded();
        });
        return true;
    }

    function applyTapeopEnabled(enabled) {
        settings.tapeopEnabled = Boolean(enabled);
        saveSettings(settings);
        if (!settings.tapeopEnabled) {
            if (!tapeopRuntime.installed) return;
            pauseTapeopPlayer();
            runSafeDomUpdate(() => {
                tapeopRuntime.tapeopItem?.classList.add('r2t-hidden');
                tapeopRuntime.playerBox?.classList.add('r2t-hidden');
            });
            tapeopRuntime.activeTab = 'rezka';
            syncTranslatorsActiveState();
            setNativePlayerHidden(false);
            window.dispatchEvent(new Event('resize'));
        } else if (tapeopRuntime.installed) {
            runSafeDomUpdate(() => tapeopRuntime.tapeopItem?.classList.remove('r2t-hidden'));
            ensureTapeopItemPosition();
            switchPlayerTab(settings.tapeopDefault ? 'tapeop' : 'rezka');
        } else {
            installTapeopUi();
        }
    }

    function applyTapeopDefault(enabled) {
        settings.tapeopDefault = Boolean(enabled);
        saveSettings(settings);
        if (settings.tapeopEnabled && tapeopRuntime.installed) switchPlayerTab(settings.tapeopDefault ? 'tapeop' : 'rezka');
    }

    // =========================================================================
    // 11–12. МЕНЮ «СВОИ ФУНКЦИИ» В HDREZKA IMPROVEMENT
    // =========================================================================
    const CUSTOM_FEATURES = [
        { id: 'darkTheme', label: 'Темная тема сайта', getValue: isDarkThemeActive, onChange: applyDarkTheme },
        { id: 'rtRatingsEnabled', label: 'Рейтинги Rotten Tomatoes', getValue: () => settings.rtRatingsEnabled, onChange: applyRtRatingsEnabled },
        { id: 'convertDuration', label: 'Конвертация времени', getValue: () => settings.convertDuration, onChange: applyConvertDuration },
        { id: 'watchLaterEnabled', label: 'Кнопка «Посмотреть позже»', getValue: () => settings.watchLaterEnabled, onChange: applyWatchLaterEnabled },
        { id: 'continueIndicators', label: 'Индикаторы «Досмотреть»', getValue: () => settings.continueIndicators, onChange: applyContinueIndicators },
        { id: 'continuePosterBadges', label: 'Включить постеры со статусами', getValue: () => settings.continuePosterBadges, onChange: applyContinuePosterBadges },
        { id: 'highlightActiveFavs', label: 'Подсветка активных закладок', getValue: () => settings.highlightActiveFavs, onChange: applyHighlightActiveFavs },
        { id: 'hideActiveTranslator', label: 'Скрытие текущей озвучки', getValue: () => settings.hideActiveTranslator, onChange: applyHideActiveTranslator },
        { id: 'hideSocialBar', label: 'Отключить панель под плеером', getValue: () => settings.hideSocialBar, onChange: applyHideSocialBar },
        { id: 'hideHotSeries', label: 'Отключить список горячих сериалов', getValue: () => settings.hideHotSeries, onChange: applyHideHotSeries },
        { id: 'stretchContentGrid', label: 'Растянуть сетку контента', getValue: () => settings.stretchContentGrid, onChange: applyStretchContentGrid },
        { id: 'expandNewestSlider', label: 'Расширить список новинок на главной', getValue: () => settings.expandNewestSlider, onChange: applyExpandNewestSlider },
        { id: 'fixedHeader', label: 'Фиксированная шапка', getValue: () => settings.fixedHeader, onChange: applyFixedHeader },
        { id: 'logoLeft', label: 'Перенос логотипа', getValue: () => settings.logoLeft, onChange: applyLogoLeft },
        { id: 'popularLinks', label: 'Популярные в шапке', getValue: () => settings.popularLinks, onChange: applyPopularLinks },
        { id: 'tapeopEnabled', label: 'Включить TapeOp', getValue: () => settings.tapeopEnabled, onChange: applyTapeopEnabled },
        { id: 'tapeopDefault', label: 'TapeOp по умолчанию', getValue: () => settings.tapeopDefault, onChange: applyTapeopDefault }
    ];
    const CUSTOM_FEATURES_MAP = new Map(CUSTOM_FEATURES.map(f => [f.id, f]));

    function cleanRussiaLabelInMenu() {
        const labelPattern = /[\s\u00A0]*\(\s*страна[\s\u00A0\-\u2010-\u2015]оккупант[^)]*\)/gi;
        for (const scope of [document.querySelector('.r4-settings'), document.getElementById('top-head')].filter(Boolean)) {
            if (!/оккупант/i.test(scope.textContent || '')) continue;
            runSafeDomUpdate(() => {
                const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null);
                for (let n; (n = walker.nextNode());) {
                    if (n.nodeValue && /страна[\s\u00A0\-\u2010-\u2015]оккупант/i.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(labelPattern, '');
                }
            });
        }
    }

    function syncCustomMenuStates() {
        const items = document.querySelectorAll('#custom-hi-section .custom-hi-item');
        if (!items.length) return;
        runSafeDomUpdate(() => items.forEach(wrap => {
            const f = CUSTOM_FEATURES_MAP.get(wrap.dataset.featureId);
            if (!f) return;
            const on = Boolean(f.getValue());
            const txt = on ? 'Вкл' : 'Выкл';
            if (wrap.classList.contains('is-on') !== on) wrap.classList.toggle('is-on', on);
            const val = wrap.querySelector('.r4-setting-text-value');
            if (val && val.textContent !== txt) val.textContent = txt;
        }));
    }

    function injectIntoImprovementMenu() {
        cleanRussiaLabelInMenu();
        const menuList = document.querySelector('.r4-settings > ul');
        if (!menuList) return false;

        const existing = document.getElementById('custom-hi-section');
        if (existing) {
            if (menuList.lastElementChild !== existing) runSafeDomUpdate(() => menuList.appendChild(existing));
            if (isCustomSectionOpen) syncCustomMenuStates();
            return true;
        }

        const liSection = document.createElement('li');
        liSection.id = 'custom-hi-section';
        liSection.innerHTML = `<div class="r4-setting custom-hi-submenu"><div class="r4-setting-text-block"><span class="r4-setting-label">Свои функции</span></div><span class="r4-setting-submenu-arrow" style="transform:rotate(180deg)"></span><ul class="${isCustomSectionOpen ? '' : 'hidden'}"></ul></div>`;

        const submenuDiv = liSection.firstElementChild;
        const subUl = submenuDiv.querySelector('ul');
        subUl.addEventListener('click', (e) => e.stopPropagation());

        for (const f of CUSTOM_FEATURES) {
            const on = Boolean(f.getValue());
            const itemLi = document.createElement('li');
            itemLi.innerHTML = `<div class="r4-tumbler-wrapper r4-on-of-tumbler r4-setting custom-hi-item${on ? ' is-on' : ''}" data-feature-id="${f.id}"><div class="r4-tumbler"><div class="r4-tumbler-point"></div><div class="r4-tumbler-point"></div><div class="r4-tumbler-dot"></div></div><div class="r4-setting-text-block"><span class="r4-setting-label"></span><span class="r4-setting-text-value">${on ? 'Вкл' : 'Выкл'}</span></div></div>`;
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
            subUl.appendChild(itemLi);
        }

        submenuDiv.addEventListener('click', (e) => {
            e.stopPropagation();
            isCustomSectionOpen = !isCustomSectionOpen;
            runSafeDomUpdate(() => subUl.classList.toggle('hidden', !isCustomSectionOpen));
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
    // 13. ЗАПУСК И ОТСЛЕЖИВАНИЕ ИЗМЕНЕНИЙ НА REZKA
    // =========================================================================
    window.addEventListener('message', (ev) => {
        if (ev.data?.type === 'r2t-no-players' && tapeopRuntime.tapeopItem && tapeopRuntime.movie) {
            tapeopRuntime.tapeopItem.title = `В базе TapeOp пока нет источников для этого релиза (${tapeopRuntime.movie.year || ''})`;
        }
    });

    window.addEventListener('resize', () => {
        syncHeaderSpacer();
        syncPopularLinksLayout();
        syncNewestSliderLayout();
        updateTapeopIframeHeight();
    }, { passive: true });

    document.addEventListener('click', (e) => {
        const t = e.target;
        if (t?.closest?.('#top-head')) {
            requestAnimationFrame(() => { syncHeaderSpacer(); moveSettingsButtonToThemeSlot(); injectIntoImprovementMenu(); });
        }
        if (isContinuePage() && t?.closest?.('.b-videosaves__list_item')) {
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
        installUnifiedHeader();
        moveSettingsButtonToThemeSlot();
        installPopularLinks();
        hidePromoBanners();
        markHotSeriesBlocks();
        installNewestSliderControls();
        syncNewestSliderLayout();
        injectIntoImprovementMenu();
        installRottenTomatoesRatings();
        syncDurationDisplay();
        installWatchLaterAction();
        normalizeFavoriteButtonText();
        syncContinueIndicators();
        if (settings.tapeopEnabled && isWatchPage()) {
            if (!tapeopRuntime.installed) installTapeopUi();
            else {
                ensureTapeopItemPosition();
                if (tapeopRuntime.activeTab === 'tapeop') { syncTranslatorsActiveState(); setNativePlayerHidden(true); }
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

    let mutationTimer = null;
    observer = new MutationObserver(() => {
        if (internalMutationDepth > 0 || mutationTimer !== null) return;
        mutationTimer = setTimeout(() => { mutationTimer = null; syncPageUi(); }, 120);
    });

    (function startObserving() {
        if (document.body) observer.observe(document.body, { childList: true, subtree: true });
        else requestAnimationFrame(startObserving);
    })();

    // =========================================================================
    // 14. СТОРОНА TAPEOP: ПОИСК ИСТОЧНИКОВ, ЗАЩИТА ОТ ПОДМЕНЫ И УВЕДОМЛЕНИЕ
    // =========================================================================
    function initTapeopSide() {
        if (window.self === window.top) return;
        const movie = resolveMovieDataOnTapeop();
        if (!movie) return;
        try {
            window.name = 'r2t_cache:' + JSON.stringify(movie);
            if (location.hash && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
        } catch {}
        cleanTapeopEmbedUi(movie);
        installTapeopPauseListener();
        injectKinoboxSmartSearch(movie);
    }

    function resolveMovieDataOnTapeop() {
        const hash = String(location.hash || '');
        const dm = hash.match(/(?:[?#&]|^)r2td=([^&]+)/i);
        if (dm) {
            try { const p = JSON.parse(base64ToUtf8(decodeURIComponent(dm[1]))); if (p?.title) return p; } catch {}
        }
        const store = gmGet(TAPEOP_MOVIE_KEY, null);
        const im = hash.match(/(?:[?#&]|^)r2t=([a-z0-9_]+)/i);
        if (store && im && store[im[1]]?.movie) return store[im[1]].movie;
        try {
            if (window.name?.startsWith('r2t_cache:')) {
                const c = JSON.parse(window.name.slice(10));
                if (c?.title) return c;
            }
        } catch {}
        if (store?.latest?.movie && (Date.now() - (store.latest.ts || 0) < 1800000)) return store.latest.movie;
        return null;
    }

    function installTapeopPauseListener() {
        window.addEventListener('message', (ev) => {
            if (ev.data?.type !== 'r2t-pause') return;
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
        const verLit = JSON.stringify(TAPEOP_PROTOCOL_VERSION);
        const code = `(function(){
            var D=JSON.parse(${movieLit}),V=${verLit},origFetch=window.fetch.bind(window);
            function esc(s){return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}
            function buildUrl(p){var u=new URL("https://api.kinobox.tv/api/players");for(var k in p)if(p[k]!==undefined&&p[k]!==null&&String(p[k]).trim()!=="")u.searchParams.set(k,String(p[k]).trim());return u.toString();}
            function urlKey(s){return String(s||"").replace(/^https?:/i,"").trim();}
            function isValid(pl,titleOnly,blUrls){
                if(!pl||!pl.iframeUrl)return false;
                var raw=String(pl.iframeUrl),low=raw.toLowerCase();
                if(blUrls&&blUrls[urlKey(raw)])return false;
                for(var i=0,a=D.blacklistKp||[];i<a.length;i++)if(a[i]&&new RegExp("(?:kp|kinopoisk|id)[=/_-]"+a[i]+"(?:\\\\D|$)","i").test(raw))return false;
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
                try{window.parent.postMessage({type:"r2t-no-players"},"*");}catch(e){}
                var bt=document.getElementById("r2t-bottom-title");if(bt)bt.style.setProperty("display","none","important");
                if(document.getElementById("r2t-empty-notice"))return;
                var box=document.createElement("div");box.id="r2t-empty-notice";
                box.style.cssText="position:fixed;inset:0;z-index:999999;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0d1317;color:#cfd8dc;font-family:Arial,sans-serif;text-align:center;padding:24px;box-sizing:border-box;";
                box.innerHTML='<div style="font-size:16px;font-weight:bold;color:#fff;margin-bottom:8px;">Источники для «'+esc(D.title||D.cleanTitle)+'» в базе TapeOp пока отсутствуют</div><div style="font-size:13px;color:#8fa1ab;max-width:480px;line-height:1.45;">Релиз ещё не появился у балансеров под своим ID ('+esc(D.imdb||D.kinopoisk||D.year||"новый релиз")+'). Одноимённые старые фильмы других лет заблокированы защитой от подмены.</div>';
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
        injectPageScript(code);
    }

    function cleanTapeopEmbedUi(movie) {
        const st = document.createElement('style');
        st.textContent = `
            html,body{margin:0!important;padding:0!important;width:100%!important;height:100vh!important;max-height:100vh!important;background:#000!important;overflow:hidden!important;display:flex!important;flex-direction:column!important;box-sizing:border-box!important;}
            #r2t-bottom-title{position:fixed!important;left:0!important;bottom:0!important;height:36px!important;padding:0 12px!important;display:flex!important;align-items:center!important;gap:5px!important;pointer-events:none!important;z-index:2147483647!important;box-sizing:border-box!important;overflow:hidden!important;white-space:nowrap!important;font:12.5px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif!important;user-select:none!important;}
            #r2t-bottom-title .r2t-bt-name{color:#fff!important;font-weight:700!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;}
            #r2t-bottom-title .r2t-bt-year{color:rgba(255,255,255,.45)!important;font-weight:400!important;flex-shrink:0!important;}
            body:not(.r2t-ready) > *:not(#r2t-empty-notice){opacity:0!important;}
        `;
        (document.head || document.documentElement).appendChild(st);

        const titleText = String(movie?.cleanTitle || (movie?.title || '').replace(/\s*\(\d{4}\)\s*$/, '')).trim();
        const yearText = String(movie?.year || '').trim();
        let embedObs = null, isFitting = false, fitScheduled = false;

        function ensureBadge() {
            if (!document.body || !titleText || document.getElementById('r2t-empty-notice')) return null;
            let b = document.getElementById('r2t-bottom-title');
            if (!b) {
                b = document.createElement('div');
                b.id = 'r2t-bottom-title';
                const n = document.createElement('span');
                n.className = 'r2t-bt-name';
                n.textContent = titleText;
                b.appendChild(n);
                if (yearText) {
                    const y = document.createElement('span');
                    y.className = 'r2t-bt-year';
                    y.textContent = `(${yearText})`;
                    b.appendChild(y);
                }
                document.body.appendChild(b);
            }
            return b;
        }

        function fitPlayer() {
            if (!document.body || isFitting) return;
            isFitting = true;
            try {
                const badge = ensureBadge();
                const frames = document.querySelectorAll('iframe');
                const pFrame = Array.from(frames).find(f => { const r = f.getBoundingClientRect(); return r.width > 200 && r.height > 150; }) || frames[0];
                if (!pFrame) return;

                for (const node of document.body.querySelectorAll('header, nav, div, section')) {
                    if (node === badge || badge?.contains(node) || node.id === 'r2t-empty-notice' || node.dataset.r2tTopbarHidden === '1' || node.contains(pFrame) || pFrame.contains(node) || node.querySelector('iframe, video')) continue;
                    const r = node.getBoundingClientRect();
                    if (r.height >= 16 && r.height <= 65 && r.top >= -5 && r.top <= 25 && r.width > 120) {
                        let topBar = node;
                        while (topBar.parentElement && topBar.parentElement !== document.body && topBar.parentElement !== document.documentElement && !topBar.parentElement.contains(pFrame)) {
                            const pr = topBar.parentElement.getBoundingClientRect();
                            if (pr.height <= 65 && pr.top <= 25) topBar = topBar.parentElement; else break;
                        }
                        topBar.dataset.r2tTopbarHidden = '1';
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
                        if (ch !== badge && ch.id !== 'r2t-empty-notice' && !ch.contains(pFrame) && ch !== pFrame && ch.dataset.r2tTopbarHidden !== '1') {
                            setStyleIfChanged(ch, 'flex-shrink', '0', 'important');
                        }
                    }
                }

                for (const [k, v] of [['flex', '1 1 0%'], ['min-height', '0'], ['width', '100%'], ['height', '100%'], ['border', 'none']]) setStyleIfChanged(pFrame, k, v, 'important');
                document.body.classList.add('r2t-ready');
                if (!badge) return;

                const pBox = pFrame.getBoundingClientRect();
                let minLeft = window.innerWidth - 16, topSum = 0, hSum = 0, cnt = 0;
                for (const c of document.body.querySelectorAll('button, a, li, div, span')) {
                    if (c === badge || badge.contains(c) || c.id === 'r2t-empty-notice' || c.children.length > 1) continue;
                    const txt = (c.textContent || '').trim();
                    if (!txt || txt.length > 22) continue;
                    const cr = c.getBoundingClientRect();
                    if (cr.top >= Math.max(pBox.bottom - 10, window.innerHeight - 65) && cr.height >= 14 && cr.height <= 48 && cr.width >= 24 && cr.width <= 140) {
                        if (cr.left > 100 && cr.left < minLeft) minLeft = cr.left;
                        topSum += cr.top; hSum += cr.height; cnt++;
                    }
                }
                const bottomH = Math.round(window.innerHeight - pBox.bottom);
                if (cnt > 0) {
                    setStyleIfChanged(badge, 'top', Math.round(topSum / cnt) + 'px', 'important');
                    setStyleIfChanged(badge, 'bottom', 'auto', 'important');
                    setStyleIfChanged(badge, 'height', Math.round(hSum / cnt) + 'px', 'important');
                } else if (bottomH >= 20 && bottomH <= 65) {
                    setStyleIfChanged(badge, 'top', Math.round(pBox.bottom) + 'px', 'important');
                    setStyleIfChanged(badge, 'bottom', 'auto', 'important');
                    setStyleIfChanged(badge, 'height', bottomH + 'px', 'important');
                } else {
                    setStyleIfChanged(badge, 'top', 'auto', 'important');
                    setStyleIfChanged(badge, 'bottom', '0px', 'important');
                    setStyleIfChanged(badge, 'height', '36px', 'important');
                }
                setStyleIfChanged(badge, 'max-width', Math.max(150, Math.floor(minLeft - 14)) + 'px', 'important');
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
            ensureBadge();
            fitPlayer();
            embedObs = new MutationObserver(scheduleFit);
            embedObs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
            window.addEventListener('resize', scheduleFit, { passive: true });
            let ticks = 0;
            const id = setInterval(() => { if (++ticks > 32) clearInterval(id); scheduleFit(); }, 300);
            setTimeout(() => embedObs?.disconnect(), 20000);
            setTimeout(() => document.body?.classList.add('r2t-ready'), 3500);
        };

        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
        else init();
    }

    function injectPageScript(code) {
        const s = document.createElement('script');
        s.textContent = code;
        (document.head || document.documentElement).appendChild(s);
        s.remove();
    }
})();
