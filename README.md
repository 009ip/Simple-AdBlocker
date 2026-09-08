# Simple AdBlocker

A fast, lightweight, open-source ad blocker for Chrome. No bloat, no tracking, no nonsense — just a cleaner web.

![Simple AdBlocker](icons/icon128.png)

## Features

- **Blocks ads & popups** — removes banners, popups, and intrusive promos while you browse
- **Lightweight** — small footprint, zero noticeable impact on page speed
- **Privacy-first** — runs entirely in your browser; we don't collect or sell your data
- **Freemium** — the core blocker is free forever; unlock Premium for faster filtering and priority updates
- **Open source** — every line of code is right here. Audit it, fork it, improve it

## Install (Developer Mode)

1. Download or clone this repository
2. Open `chrome://extensions` in Chrome
3. Enable **Developer mode** (top-right toggle)
4. Click **Load unpacked** and select the folder
5. Pin the shield icon to your toolbar

## Premium Activation

Simple AdBlocker is freemium. The base ad blocking works out of the box. To activate Premium:

1. Click the Simple AdBlocker icon in your toolbar
2. Enter your Premium License Key
3. Click **Save & Activate**

Premium unlocks faster blocking, extra filter lists, and priority updates. Your key is validated and stored locally on your machine — it never leaves your browser.

## How It Works

Simple AdBlocker hooks into page events as they load and neutralizes unwanted content before it renders. Because it runs at the earliest stage of page load, ads are stopped before they can even display.

## Uninstall

`chrome://extensions` → find Simple AdBlocker → **Remove**.

## Contributing

Found a bug or want to improve blocking rules? PRs are welcome:

1. Fork the repo
2. Create your branch (`git checkout -b feature/my-improvement`)
3. Commit your changes
4. Open a Pull Request

## License

The shield icon in `icons/` is based on the [Adblock Plus icon](https://commons.wikimedia.org/wiki/File:Adblockplus_icon.png) (MPL 1.1) — see `icons/LICENSE`.

Everything else is provided as-is for personal and educational use.

## Disclaimer

Provided as-is, without warranty of any kind. Use at your own discretion.
