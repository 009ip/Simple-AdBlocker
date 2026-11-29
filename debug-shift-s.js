/*
 * debug-shift-s.js — Shift+S diagnostic.
 *
 * Two ways to use it:
 *
 *   1. Paste the whole file into the DevTools console on the page you want to
 *      test. Nothing to build, nothing to reload.
 *
 *   2. Add it temporarily to the content_scripts list in manifest.json:
 *          "js": ["content.js", "not.js", "debug-shift-s.js"]
 *
 * Then press Shift+S and read the console. It answers three questions:
 *   - did the keydown event fire at all?
 *   - did it reach the page, or was it stopped somewhere?
 *   - did the page call preventDefault(), i.e. actually handle it?
 */
(function () {
    'use strict';

    var TAG = '[SAB-DEBUG]';

    if (window.__sabShiftSDebug) {
        console.warn(TAG, 'already armed — press Shift+S');
        return;
    }
    window.__sabShiftSDebug = true;

    function describe(el) {
        if (!el) return 'null';
        if (el === document) return 'document';
        if (el === window) return 'window';
        var tag = (el.tagName || '?').toLowerCase();
        var id = el.id ? '#' + el.id : '';
        var cls = '';
        if (typeof el.className === 'string' && el.className.trim()) {
            cls = '.' + el.className.trim().split(/\s+/).join('.');
        }
        return '<' + tag + id + cls + '>';
    }

    function isNative(fn) {
        try {
            return /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(fn));
        } catch (e) {
            return false;
        }
    }

    function isShiftS(e) {
        return e.shiftKey && (e.key === 'S' || e.key === 's' || e.code === 'KeyS');
    }

    function snapshot(e) {
        return {
            key: e.key,
            code: e.code,
            shift: e.shiftKey,
            ctrl: e.ctrlKey,
            alt: e.altKey,
            meta: e.metaKey,
            repeat: e.repeat,
            trusted: e.isTrusted,
            target: describe(e.target),
            activeElement: describe(document.activeElement)
        };
    }

    var presses = 0;
    var handled = 0;
    var reachedWindow = 0;

    // --- 1. What has the extension (or anything else) patched? -------------
    console.log(TAG, 'armed. Press Shift+S now.');
    console.log(TAG, 'integrity check:', {
        addEventListener: isNative(EventTarget.prototype.addEventListener) ? 'native' : 'PATCHED',
        dispatchEvent: isNative(EventTarget.prototype.dispatchEvent) ? 'native' : 'PATCHED',
        hasFocus: isNative(Document.prototype.hasFocus) ? 'native' : 'PATCHED',
        requestAnimationFrame: isNative(window.requestAnimationFrame) ? 'native' : 'PATCHED',
        hidden: document.hidden,
        visibilityState: document.visibilityState,
        activeElement: describe(document.activeElement)
    });

    // --- 2. Capture phase: fires before any page handler -------------------
    window.addEventListener('keydown', function (e) {
        if (!isShiftS(e)) return;
        presses++;
        console.log(TAG, 'keydown CAPTURE', snapshot(e));

        // Let the page run, then look at what it did.
        setTimeout(function () {
            if (e.defaultPrevented) {
                handled++;
                console.log(TAG, '-> page called preventDefault(): it HANDLED Shift+S');
            } else {
                console.log(TAG, '-> nobody called preventDefault(): page IGNORED Shift+S');
            }
        }, 0);
    }, true);

    // --- 3. Bubble phase: did it survive the whole way up? -----------------
    window.addEventListener('keydown', function (e) {
        if (!isShiftS(e)) return;
        reachedWindow++;
        console.log(TAG, 'keydown BUBBLE reached window (nothing stopped propagation)');
    }, false);

    // --- 4. keyup, to confirm the full pair --------------------------------
    window.addEventListener('keyup', function (e) {
        if (!isShiftS(e)) return;
        console.log(TAG, 'keyup', snapshot(e));
    }, true);

    // --- 5. Summary on demand ----------------------------------------------
    window.__sabShiftSSummary = function () {
        console.log(TAG, {
            keydowns: presses,
            reachedWindow: reachedWindow,
            handledByPage: handled
        });
    };

    console.log(TAG, 'run __sabShiftSSummary() any time for a count');
})();
