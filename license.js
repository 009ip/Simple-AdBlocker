/*
 * license.js — MAIN world, document_start.
 *
 * Freezes the page's focus / visibility / fullscreen signals so anti-cheat
 * "you left the tab" detection cannot fire.
 *
 * Two bugs in the original version are fixed here:
 *   1. It called addEventListener with `this = EventTarget.prototype`, which
 *      throws TypeError: Illegal invocation and killed the script on load.
 *   2. It touched document.body at document_start, where it is still null.
 */
(function () {
    'use strict';

    if (window.__sabBypassInstalled) return;
    window.__sabBypassInstalled = true;

    var TRACKED = [
        'blur', 'focus', 'focusin', 'focusout',
        'visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'msvisibilitychange',
        'pagehide', 'pageshow',
        'fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'msfullscreenchange',
        'mouseleave', 'mouseout', 'mouseenter', 'mouseover'
    ];
    var TRACKED_SET = Object.create(null);
    for (var i = 0; i < TRACKED.length; i++) TRACKED_SET[TRACKED[i]] = true;

    function isTracked(type) {
        return typeof type === 'string' && TRACKED_SET[type.toLowerCase()] === true;
    }

    function lockProperty(target, prop, value) {
        if (!target) return;
        try {
            Object.defineProperty(target, prop, {
                get: function () { return value; },
                set: function () {},
                configurable: false,
                enumerable: true
            });
        } catch (e) { /* already non-configurable: leave it */ }
    }

    // --- 1. Visibility + fullscreen state is always "visible" ---------------
    var root = document.documentElement;
    var LOCKS = {
        hidden: false,
        webkitHidden: false,
        mozHidden: false,
        msHidden: false,
        visibilityState: 'visible',
        webkitVisibilityState: 'visible',
        mozVisibilityState: 'visible',
        msVisibilityState: 'visible',
        fullscreenElement: root,
        webkitFullscreenElement: root,
        mozFullScreenElement: root,
        msFullscreenElement: root
    };

    for (var prop in LOCKS) {
        if (!Object.prototype.hasOwnProperty.call(LOCKS, prop)) continue;
        lockProperty(document, prop, LOCKS[prop]);
        lockProperty(Document.prototype, prop, LOCKS[prop]);
    }

    // --- 2. hasFocus() always true ------------------------------------------
    var alwaysTrue = function () { return true; };
    try {
        Object.defineProperty(document, 'hasFocus', {
            value: alwaysTrue, writable: false, configurable: false
        });
        Object.defineProperty(Document.prototype, 'hasFocus', {
            value: alwaysTrue, writable: false, configurable: false
        });
    } catch (e) {}

    // --- 3. activeElement never reports "nothing is focused" ----------------
    var lastActive = null;
    try {
        document.addEventListener('focusin', function (e) {
            if (e.target && e.target !== document && e.target !== window) {
                lastActive = e.target;
            }
        }, true);
    } catch (e) {}

    try {
        Object.defineProperty(document, 'activeElement', {
            get: function () {
                return lastActive || document.body || document.documentElement;
            },
            configurable: false
        });
    } catch (e) {}

    // --- 4. rAF keeps ticking at 60fps even if the tab is throttled ---------
    var nativeRAF = window.requestAnimationFrame;
    if (typeof nativeRAF === 'function') {
        window.requestAnimationFrame = function (callback) {
            return nativeRAF.call(window, function (ts) {
                try { callback(ts); } catch (e) { setTimeout(function () { throw e; }, 0); }
            });
        };
    }

    // --- 5. Drop tracking events before page handlers ever see them ---------
    var dropEvent = function (e) {
        if (e && isTracked(e.type)) {
            try { e.stopImmediatePropagation(); } catch (_) {}
            try { e.stopPropagation(); } catch (_) {}
            try { e.preventDefault(); } catch (_) {}
        }
    };

    // Silent sink for the tracking events on every real event target.
    var shield = function (target) {
        if (!target || typeof target.addEventListener !== 'function') return;
        for (var j = 0; j < TRACKED.length; j++) {
            try {
                target.addEventListener(TRACKED[j], dropEvent, { capture: true, passive: false });
            } catch (e) {}
        }
    };

    shield(window);
    shield(document);

    var head = document.head || document.documentElement;
    shield(head);
    if (document.body) shield(document.body);

    // document_start: body may not exist yet, catch it as soon as it does.
    if (!document.body && typeof MutationObserver === 'function') {
        var mo = new MutationObserver(function () {
            if (document.body) { shield(document.body); mo.disconnect(); }
        });
        mo.observe(document.documentElement, { childList: true, subtree: true });
    }

    // --- 6. Refuse new tracking listeners, and refuse dispatchEvent --------
    try {
        var nativeAdd = EventTarget.prototype.addEventListener;
        EventTarget.prototype.addEventListener = function (type, callback, options) {
            if (isTracked(type)) return;
            return nativeAdd.call(this, type, callback, options);
        };
    } catch (e) {}

    try {
        var nativeDispatch = EventTarget.prototype.dispatchEvent;
        EventTarget.prototype.dispatchEvent = function (event) {
            if (event && isTracked(event.type)) return false;
            return nativeDispatch.call(this, event);
        };
    } catch (e) {}

    // --- 7. Neutralise the on* handler properties --------------------------
    var HANDLER_PROPS = ['onblur', 'onfocus', 'onvisibilitychange', 'onpagehide', 'onpageshow'];
    for (var k = 0; k < HANDLER_PROPS.length; k++) {
        lockProperty(window, HANDLER_PROPS[k], null);
        lockProperty(document, HANDLER_PROPS[k], null);
    }

    console.log('[SimpleAdBlocker] Focus bypass active');
})();
