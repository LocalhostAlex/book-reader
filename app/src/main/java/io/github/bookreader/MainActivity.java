package io.github.bookreader;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Hosts the reader page. Page files are served from the APK's assets; every other
 * address is refused. There is deliberately no JavaScript-to-Java bridge: the page's only way to
 * ask for anything is BackupSaver's message channel, which book content can't reach.
 */
public class MainActivity extends Activity {
    // Google reserves this domain for in-app content. Changing it would orphan the saved library.
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK_FILES = 1;
    private static final int SAVE_BACKUP = 2;

    private WebView webView;
    private boolean pageReady;
    private ValueCallback<Uri[]> fileCallback;
    /** Files handed over by other apps; a file's index is its /incoming/ address. */
    private final List<Uri> incoming = new CopyOnWriteArrayList<>();
    private int delivered;
    private final BackupSaver backupSaver = new BackupSaver(this, SAVE_BACKUP);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(0x1D, 0x12, 0x0B));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setSupportZoom(false);
        settings.setTextZoom(100);
        webView.setWebViewClient(new Client());
        webView.setWebChromeClient(new Chrome());
        setContentView(webView);
        webView.loadUrl("https://" + HOST + "/index.html?v=" + Uri.encode(versionName()));
        if (state == null) receive(getIntent());
    }

    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "unknown";
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        receive(intent);
    }

    @SuppressWarnings("deprecation")
    private void receive(Intent intent) {
        if (intent == null) return;
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) uri = intent.getData();
        else if (Intent.ACTION_SEND.equals(intent.getAction()))
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        // Only content:// is accepted, so another app can't point us at a raw file path.
        if (uri == null || !"content".equals(uri.getScheme())) return;
        incoming.add(uri);
        deliver();
    }

    private void deliver() {
        if (!pageReady) return;
        while (delivered < incoming.size()) {
            int id = delivered++;
            webView.evaluateJavascript("window.openIncoming(" + JSONObject.quote("/incoming/" + id)
                    + "," + JSONObject.quote(displayName(incoming.get(id))) + ")", null);
        }
    }

    private String displayName(Uri uri) {
        String[] columns = {OpenableColumns.DISPLAY_NAME};
        try (Cursor cursor = getContentResolver().query(uri, columns, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0);
        } catch (RuntimeException ignored) {
            // Some providers don't support the query; the name is only a fallback title.
        }
        return "Book";
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SAVE_BACKUP) backupSaver.onPicked(result == RESULT_OK && data != null ? data.getData() : null);
        if (request != PICK_FILES || fileCallback == null) return;
        Uri[] uris = null;
        if (result == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                uris = new Uri[clip.getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(uris);
        fileCallback = null;
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        webView.evaluateJavascript("window.handleBack ? window.handleBack() : false", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    /** Full screen and no screen timeout while a book is open. */
    @SuppressWarnings("deprecation")
    private void setReading(boolean reading) {
        getWindow().getDecorView().setSystemUiVisibility(reading
                ? View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                : View.SYSTEM_UI_FLAG_VISIBLE);
        if (reading) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    @Override
    protected void onDestroy() {
        backupSaver.close();
        webView.destroy();
        super.onDestroy();
    }

    private static WebResourceResponse respond(int status, String reason, String mime, InputStream body) {
        boolean text = mime.startsWith("text/") || mime.equals("application/json");
        return new WebResourceResponse(mime, text ? "utf-8" : null, status, reason,
                Collections.singletonMap("X-Content-Type-Options", "nosniff"), body);
    }

    private static WebResourceResponse refuse(int status, String reason) {
        return respond(status, reason, "text/plain", new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeType(String path) {
        String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (ext) {
            case "html": return "text/html";
            case "js":
            case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "svg": return "image/svg+xml";
            case "webp": return "image/webp";
            case "wasm": return "application/wasm";
            default: return "application/octet-stream";
        }
    }

    private class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String scheme = url.getScheme();
            if ("blob".equals(scheme) || "data".equals(scheme)) return null;
            String path = url.getPath();
            if (!"https".equals(scheme) || !HOST.equals(url.getHost()) || path == null)
                return refuse(403, "Blocked");
            try {
                if (path.startsWith("/incoming/")) {
                    int id = Integer.parseInt(path.substring("/incoming/".length()));
                    InputStream in = getContentResolver().openInputStream(incoming.get(id));
                    return in == null ? refuse(404, "Not Found")
                            : respond(200, "OK", "application/octet-stream", in);
                }
                if (path.contains("..")) return refuse(403, "Blocked");
                return respond(200, "OK", mimeType(path), getAssets().open("www" + path));
            } catch (IOException | RuntimeException e) {
                return refuse(404, "Not Found");
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String scheme = url.getScheme();
            if ("https".equals(scheme) && HOST.equals(url.getHost())) return false;
            // Book chapters are shown in blob: frames.
            if (!request.isForMainFrame()) return !("blob".equals(scheme) || "about".equals(scheme));
            // A web link the reader has already confirmed: hand it to the real browser.
            if ("https".equals(scheme) || "http".equals(scheme) || "mailto".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException ignored) {
                    // No app can open it.
                }
            }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!pageReady) backupSaver.connect(view, Uri.parse("https://" + HOST));
            pageReady = true;
            deliver();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate(); // e.g. out of memory on a huge PDF: restart the page, don't crash
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onReceivedTitle(WebView view, String title) {
            setReading("Reading".equals(title));
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            boolean backup = Arrays.asList(params.getAcceptTypes()).contains("application/zip");
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*")
                    // Some file providers label these files as plain binary, hence octet-stream.
                    .putExtra(Intent.EXTRA_MIME_TYPES, backup
                            ? new String[]{"application/zip", "application/x-zip-compressed", "application/octet-stream"}
                            : new String[]{"application/epub+zip", "application/pdf", "application/octet-stream"})
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, !backup);
            try {
                startActivityForResult(intent, PICK_FILES);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                return false;
            }
            return true;
        }
    }
}
