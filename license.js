/*
 * license.js — MAIN world, document_start.
 *
 * Hides tab-switch signals from anti-cheat detection.
 *
 * DESIGN RULE: only *state getters* and *visibility events* are touched.
 * Nothing that the page's own editor relies on is modified.
 *
 * An earlier version of this file blocked focus/blur/focusin/focusout and the
 * mouse events, patched EventTarget.prototype.addEventListener and
 * dispatchEvent, and locked document.activeElement. That silently broke the
 * site's own focus tracking, so the essay editor stopped receiving keystrokes
 * (pressing Shift+S did nothing). All of that is gone.
 */
(function () {
    'use strict';

    if (window.__sabLicenseInstalled) return;
    window.__sabLicenseInstalled = true;

    // 'safe'   -> block visibility / fullscreen / page signals only. Recommended.
    // 'strict' -> also block focus and blur. Only use this if a site still
    //             detects tab switches, and be aware it can break editor focus.
    var MODE = 'safe';

    var VISIBILITY_EVENTS = [
        'visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'msvisibilitychange',
        'fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'msfullscreenchange',
        'pagehide', 'pageshow'
    ];
    var FOCUS_EVENTS = ['blur', 'focus'];

    var DROP = Object.create(null);
    function addAll(list) {
        for (var i = 0; i < list.length; i++) DROP[list[i]] = true;
    }
    addAll(VISIBILITY_EVENTS);
    if (MODE === 'strict') addAll(FOCUS_EVENTS);

    function lock(target, prop, value) {
        if (!target) return;
        try {
            Object.defineProperty(target, prop, {
                get: function () { return value; },
                set: function () {},
                configurable: false,
                enumerable: true
            });
        } catch (e) { /* already locked by the browser: fine */ }
    }

    // --- 1. State getters ------------------------------------------------
    // Cheap, side-effect free, and the first thing detection scripts read.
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
        lock(document, prop, LOCKS[prop]);
        lock(Document.prototype, prop, LOCKS[prop]);
    }

    // --- 2. hasFocus() always true ----------------------------------------
    var alwaysTrue = function () { return true; };
    try {
        Object.defineProperty(document, 'hasFocus', {
            value: alwaysTrue, writable: false, configurable: false
        });
        Object.defineProperty(Document.prototype, 'hasFocus', {
            value: alwaysTrue, writable: false, configurable: false
        });
    } catch (e) {}

    // --- 3. Swallow the visibility events at capture ----------------------
    // Listeners still *register* normally; only the event dispatch is stopped,
    // so no page code sees a "you left the tab" signal.
    var swallow = function (e) {
        if (!e || !DROP[e.type]) return;
        try { e.stopImmediatePropagation(); } catch (_) {}
        try { e.stopPropagation(); } catch (_) {}
        try { e.preventDefault(); } catch (_) {}
    };

    var targets = [window, document];
    for (var t = 0; t < targets.length; t++) {
        for (var evt in DROP) {
            try {
                targets[t].addEventListener(evt, swallow, { capture: true, passive: false });
            } catch (_) {}
        }
    }

    // --- Deliberately NOT done --------------------------------------------
    //   - document.activeElement is not overridden
    //   - EventTarget.prototype.addEventListener is not patched
    //   - EventTarget.prototype.dispatchEvent is not patched
    //   - requestAnimationFrame is not replaced
    // All four break legitimate page behaviour (editor focus, keyboard input,
    // undo/redo) for no detection benefit that the getters above don't cover.

    console.log('[SimpleAdBlocker] Focus bypass active (mode: ' + MODE + ')');
})();
