#!/usr/bin/env bash
# Downloads the two reader libraries at fixed versions into the app's assets.
set -euo pipefail

PDFJS_VERSION=6.5.438
PDFJS_INTEGRITY='sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA=='
FOLIATE_COMMIT=78914aef4466eb960965702401634c2cb348e9b1

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/app/src/main/assets/www/vendor"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
rm -rf "$out"
mkdir -p "$out/pdfjs" "$out/foliate/vendor"

# PDF.js, checked against a known hash
(cd "$tmp" && npm pack --silent "pdfjs-dist@$PDFJS_VERSION" >/dev/null)
tgz="$tmp/pdfjs-dist-$PDFJS_VERSION.tgz"
actual="sha512-$(openssl dgst -sha512 -binary "$tgz" | openssl base64 -A)"
[ "$actual" = "$PDFJS_INTEGRITY" ] || { echo "PDF.js hash mismatch" >&2; exit 1; }
tar xzf "$tgz" -C "$tmp"
cp "$tmp"/package/legacy/build/pdf.min.mjs "$tmp"/package/legacy/build/pdf.worker.min.mjs "$tmp"/package/LICENSE "$out/pdfjs/"
cp -r "$tmp"/package/{cmaps,standard_fonts,wasm,iccs} "$out/pdfjs/"

# foliate-js, pinned to one commit
git init -q "$tmp/foliate"
git -C "$tmp/foliate" fetch -q --depth 1 https://github.com/johnfactotum/foliate-js "$FOLIATE_COMMIT"
git -C "$tmp/foliate" checkout -q FETCH_HEAD
for f in view epub epubcfi progress overlayer text-walker paginator fixed-layout; do
  cp "$tmp/foliate/$f.js" "$out/foliate/"
done
cp "$tmp/foliate/LICENSE" "$out/foliate/"
cp "$tmp/foliate/vendor/zip.js" "$out/foliate/vendor/"
echo "Libraries ready in $out"
