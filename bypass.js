(function() {
    'use strict';

    // 1. Comprehensive tracking event list compiled from both domains
    const trackingEvents = [
        'blur', 'focus', 'focusin', 'focusout', 
        'visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'msvisibilitychange',
        'pagehide', 'pageshow', 
        'fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'msfullscreenchange',
        'mouseleave', 'mouseout', 'mouseenter', 'mouseover'
    ];

    // 2. Lock environmental attributes at both instance and prototype layers
    const propertyLocks = {
        hidden: false,
        webkitHidden: false,
        mozHidden: false,
        msHidden: false,
        visibilityState: 'visible',
        webkitVisibilityState: 'visible',
        mozVisibilityState: 'visible',
        msVisibilityState: 'visible',
        fullscreenElement: document.documentElement, // Fakes a permanent fullscreen status
        webkitFullscreenElement: document.documentElement,
        mozFullScreenElement: document.documentElement,
        msFullscreenElement: document.documentElement
    };

    Object.keys(propertyLocks).forEach(prop => {
        try {
            Object.defineProperty(document, prop, {
                get: function() { return propertyLocks[prop]; },
                set: function() {},
                configurable: false,
                enumerable: true
            });
            Object.defineProperty(Document.prototype, prop, {
                get: function() { return propertyLocks[prop]; },
                set: function() {},
                configurable: false
            });
        } catch(e) {}
    });

    // 3. Absolute freeze on native focus validation hooks
    try {
        const trueReturn = () => true;
        Object.defineProperty(document, 'hasFocus', { value: trueReturn, writable: false, configurable: false });
        Object.defineProperty(Document.prototype, 'hasFocus', { value: trueReturn, writable: false, configurable: false });
    } catch(e) {}

    // 4. Fake cursor activity to lock out mouse tracking scripts
    let lastActiveElement = document.body;
    document.addEventListener('focusin', function(e) {
        if (e.target && e.target !== document && e.target !== window) {
            lastActiveElement = e.target;
        }
    }, true);

    try {
        Object.defineProperty(document, 'activeElement', {
            get: function() { return lastActiveElement || document.body; },
            configurable: false
        });
    } catch(e) {}

    // 5. Native Frame Interpolator (Prevents background throttling flags)
    const originalRAF = window.requestAnimationFrame;
    window.requestAnimationFrame = function(callback) {
        if (document.hidden || document.visibilityState !== 'visible') {
            return setTimeout(function() {
                callback(performance.now());
            }, 1000 / 60); // Simulates a clean 60 FPS background loop
        }
        return originalRAF.call(window, callback);
    };

    // 6. Signal Interception Pipeline (Kills events dead mid-air)
    const interceptAndDrop = function(e) {
        if (e && e.type && trackingEvents.includes(e.type.toLowerCase())) {
            e.stopImmediatePropagation();
            e.stopPropagation();
            e.preventDefault();
            return false;
        }
    };

    const originalDispatch = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function(event) {
        if (event && event.type && trackingEvents.includes(event.type.toLowerCase())) {
            return false; 
        }
        return originalDispatch.call(this, event);
    };

    // 7. Prevent dynamic listener attachments from checking layers
    const shieldTarget = function(target) {
        if (!target || !target.addEventListener) return;
        
        const nativeAdd = target.addEventListener;
        
        target.addEventListener = function(type, callback, options) {
            if (trackingEvents.includes(type.toLowerCase())) {
                return; // Rejects tracking hooks completely
            }
            return nativeAdd.call(this, type, callback, options);
        };

        // Inject high-priority blockers directly into the capture loop
        trackingEvents.forEach(evt => {
            nativeAdd.call(target, evt, interceptAndDrop, { capture: true, passive: false });
        });
    };

    // Shield all global structures
    shieldTarget(window);
    shieldTarget(document);
    shieldTarget(document.body);
    shieldTarget(EventTarget.prototype);

    console.log("Universal Advanced Focus Bypass Mounted & Guarding Environments!");
})();
