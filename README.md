# Book Reader

An EPUB and PDF reader for Android tablets. Books stay on the tablet: the app has no internet permission.

## Install

1. On the tablet, open this repo's **Releases** page and tap the newest `.apk`.
2. When Android asks, allow your browser to install unknown apps, then tap **Install**.

Install newer versions straight over the old one. Uninstalling the app deletes its library and reading positions, but not your original files.

## Use

- **Add books** in the app, or tap a book in My Files and open it with Book Reader.
- Swipe, or tap the left or right edge, to turn pages. Tap the middle for the menu.
- Pinch to zoom a PDF.

Copy-protected (DRM) books can't be opened. PDF text can't be selected or searched.

## Build

Every push to `main` builds the app on GitHub Actions. An APK is published as a release only when the `SIGNING_KEY` repository secret is set (**Settings → Secrets and variables → Actions**). Its value is `<password>:<base64 of a PKCS12 keystore>`, with the key alias `reader`. Keep a copy: updates signed with a different key won't install over the existing app.

Reader code is in `app/src/main/assets/www`, and the Android shell is `MainActivity.java`. `scripts/fetch-vendor.sh` downloads [PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0) and [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT) at fixed versions.
