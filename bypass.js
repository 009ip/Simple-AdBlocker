(function () {
    'use strict';

    const SHIELD_VERSION = '1.7';

    if (window.__EXAM_BYPASS__) return;
    window.__EXAM_BYPASS__ = true;

    const NATIVE_ADD = EventTarget.prototype.addEventListener;
    const NATIVE_DISPATCH = EventTarget.prototype.dispatchEvent;
    const NATIVE_RAF = window.requestAnimationFrame;

    const KILL_EVENTS = new Set([
        'blur', 'focus',
        'visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'msvisibilitychange',
        'pagehide', 'pageshow',
        'fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'msfullscreenchange',
        'mouseleave', 'webkitmouseleave', 'msmouseleave'
    ]);

    const LOCKS = {
        hidden: () => false,
        webkitHidden: () => false,
        mozHidden: () => false,
        msHidden: () => false,
        visibilityState: () => 'visible',
        webkitVisibilityState: () => 'visible',
        mozVisibilityState: () => 'visible',
        msVisibilityState: () => 'visible',
        fullscreenElement: () => document.documentElement,
        webkitFullscreenElement: () => document.documentElement,
        webkitCurrentFullScreenElement: () => document.documentElement,
        mozFullScreenElement: () => document.documentElement,
        msFullscreenElement: () => document.documentElement,
        fullscreenEnabled: () => true,
        webkitFullscreenEnabled: () => true,
        mozFullScreenEnabled: () => true,
        msFullscreenEnabled: () => true
    };

    for (const prop of Object.keys(LOCKS)) {
        const desc = { get: LOCKS[prop], set() {}, configurable: true, enumerable: true };
        for (const host of [document, Document.prototype]) {
            try { Object.defineProperty(host, prop, desc); } catch (_) {}
        }
    }

    const alwaysTrue = () => true;
    for (const host of [document, Document.prototype]) {
        try {
            Object.defineProperty(host, 'hasFocus',
                { value: alwaysTrue, writable: true, configurable: true });
        } catch (_) {}
    }

    let lastActive = null;
    NATIVE_ADD.call(document, 'focusin', function (e) {
        if (e.target && e.target.nodeType === 1) lastActive = e.target;
    }, true);

    try {
        Object.defineProperty(document, 'activeElement', {
            get: () => lastActive || document.body || document.documentElement,
            configurable: true
        });
    } catch (_) {}

    const HANDLER_PROPS = ['onblur', 'onfocus', 'onvisibilitychange',
        'onpagehide', 'onpageshow', 'onfullscreenchange', 'onmouseleave'];
    for (const host of [window, document]) {
        for (const prop of HANDLER_PROPS) {
            try {
                Object.defineProperty(host, prop,
                    { get: () => null, set() {}, configurable: true });
            } catch (_) {}
        }
    }

    window.requestAnimationFrame = function (cb) {
        if (document.hidden || document.visibilityState !== 'visible') {
            return setTimeout(() => cb(performance.now()), 1000 / 60);
        }
        return NATIVE_RAF.call(window, cb);
    };

    EventTarget.prototype.dispatchEvent = function (event) {
        if (event && KILL_EVENTS.has(String(event.type).toLowerCase())) return true;
        return NATIVE_DISPATCH.call(this, event);
    };

    const isElement = t => !!t && t.nodeType === 1;

    const swallow = function (e) {
        const type = String(e.type).toLowerCase();
        if (isElement(e.target) &&
            (type === 'blur' || type === 'focus' || type.includes('mouseleave'))) {
            return;
        }
        e.stopImmediatePropagation();
        if (e.cancelable) e.preventDefault();
        return false;
    };

    function shieldTarget(target) {
        if (!target || !target.addEventListener) return;

        try {
            Object.defineProperty(target, 'addEventListener', {
                value: function (type, cb, opts) {
                    if (typeof type === 'string' && KILL_EVENTS.has(type.toLowerCase())) return;
                    return NATIVE_ADD.call(this, type, cb, opts);
                },
                writable: true,
                configurable: true
            });
        } catch (_) {}

        if (!(target instanceof EventTarget)) return;

        for (const evt of KILL_EVENTS) {
            try {
                NATIVE_ADD.call(target, evt, swallow, { capture: true, passive: false });
            } catch (_) {}
        }
    }

    for (const target of [window, document]) {
        try { shieldTarget(target); } catch (_) {}
    }

    if (document.body) {
        try { shieldTarget(document.body); } catch (_) {}
    } else {
        NATIVE_ADD.call(document, 'DOMContentLoaded',
            () => { try { shieldTarget(document.body); } catch (_) {} }, true);
    }

    shieldTarget(EventTarget.prototype);

    function markMounted() {
        const root = document.documentElement;
        if (!root) return false;
        try { root.setAttribute('data-sab-shield', SHIELD_VERSION); } catch (_) { return false; }
        return true;
    }
    if (!markMounted()) {
        NATIVE_ADD.call(document, 'readystatechange', markMounted, true);
    }

    // Probe responder. Registered through the captured native so the shield's
    // own patches can never swallow the reply.
    NATIVE_ADD.call(window, 'message', function (e) {
        if (e.source !== window || !e.data || e.data.type !== 'sab-probe') return;
        window.postMessage({
            type: 'sab-probe-result',
            id: e.data.id,
            payload: {
                version: SHIELD_VERSION,
                hidden: document.hidden,
                visibilityState: document.visibilityState,
                hasFocus: document.hasFocus(),
                blocked: KILL_EVENTS.size
            }
        }, '*');
    }, false);

    // ---- Console bridge ----
    // Page-context entry points so testing never depends on the keyboard.
    // DevTools swallows keydown while its console has focus.
    window.__sabDiag = function (tag) {
        document.dispatchEvent(new CustomEvent('sab:diag', { detail: String(tag || 'console bridge') }));
        return 'diagnostics dispatched';
    };
    window.__sabSolve = function () {
        document.dispatchEvent(new CustomEvent('sab:solve'));
        return 'solve dispatched';
    };
    window.__sabVersion = SHIELD_VERSION;

    console.log(`[bypass] mounted v${SHIELD_VERSION} · console bridge: __sabDiag() / __sabSolve()`);
})();