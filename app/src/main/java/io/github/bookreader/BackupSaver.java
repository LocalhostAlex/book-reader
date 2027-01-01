package io.github.bookreader;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.SyncFailedException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Saves a backup that the page sends in pieces. The user picks the file on Android's own screen,
 * and the page can't name, open or read any other.
 *
 * The page sends one request at a time and waits for the answer: "ok", "cancelled" or "error:...".
 *   save:NAME      ask the user where to save
 *   write:BASE64   add a piece to the file
 *   finish         close the file and check it
 *   abort          close the file and remove it
 *   awake:on|off   keep the screen on
 */
final class BackupSaver {
    private interface Job {
        void run() throws IOException;
    }

    private final Activity activity;
    private final int requestCode;
    private WebMessagePort port;
    private boolean choosing;

    /** Does the slow file work, in order. The three fields below are only touched on its thread. */
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Uri file;
    private OutputStream out;
    private long written;

    BackupSaver(Activity activity, int requestCode) {
        this.activity = activity;
        this.requestCode = requestCode;
    }

    /** Hands the page its end of the channel. Only a page from this origin can receive it. */
    void connect(WebView page, Uri origin) {
        WebMessagePort[] ends = page.createWebMessageChannel();
        port = ends[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort from, WebMessage message) {
                handle(message.getData());
            }
        });
        page.postWebMessage(new WebMessage("book-reader", new WebMessagePort[]{ends[1]}), origin);
    }

    private void handle(String request) {
        if (request == null) return;
        if (request.startsWith("save:")) choose(request.substring(5));
        else if (request.startsWith("write:")) work(() -> write(request));
        else if (request.equals("finish")) work(this::finish);
        else if (request.equals("abort")) work(this::discard);
        else if (request.startsWith("awake:")) {
            if (request.endsWith(":on")) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            answer("ok");
        } else answer("error:unknown request");
    }

    private void choose(String name) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/zip")
                .putExtra(Intent.EXTRA_TITLE, name);
        try {
            activity.startActivityForResult(intent, requestCode);
            choosing = true;
        } catch (ActivityNotFoundException e) {
            answer("error:this device has no file picker");
        }
    }

    /** The user's choice, or null if they backed out. */
    void onPicked(Uri picked) {
        if (!choosing) return;
        choosing = false;
        if (picked == null) answer("cancelled");
        else work(() -> open(picked));
    }

    private void open(Uri picked) throws IOException {
        // Replacing an older backup would destroy it before the new one is complete.
        if (sizeOf(picked) > 0) throw new IOException("that file already exists. Save under a new name instead");
        OutputStream stream;
        try {
            stream = activity.getContentResolver().openOutputStream(picked, "wt");
        } catch (FileNotFoundException | RuntimeException e) {
            stream = activity.getContentResolver().openOutputStream(picked, "w"); // not every provider knows "wt"
        }
        if (stream == null) throw new IOException("that place can't be written to");
        file = picked;
        out = stream;
        written = 0;
    }

    private void write(String request) throws IOException {
        if (out == null) throw new IOException("no file is open");
        byte[] piece = Base64.decode(request.substring(6), Base64.DEFAULT);
        out.write(piece);
        written += piece.length;
    }

    private void finish() throws IOException {
        if (out == null) throw new IOException("no file is open");
        out.flush();
        if (out instanceof FileOutputStream) {
            try {
                ((FileOutputStream) out).getFD().sync(); // all the way to the disk or card
            } catch (SyncFailedException ignored) {
                // Cloud providers hand out pipes, which can't be synced.
            }
        }
        out.close(); // a full disk may only show up here
        out = null;
        // On the tablet's own storage the size is known at once, so a short file is caught now.
        String provider = String.valueOf(file.getAuthority());
        long size = provider.startsWith("com.android.") ? sizeOf(file) : -1;
        if (size >= 0 && size != written) throw new IOException("the saved file is incomplete");
        file = null;
    }

    private void discard() {
        if (out != null) {
            try {
                out.close();
            } catch (IOException ignored) {
                // It's being thrown away.
            }
            out = null;
        }
        if (file == null) return;
        try {
            DocumentsContract.deleteDocument(activity.getContentResolver(), file);
        } catch (FileNotFoundException | RuntimeException e) {
            Log.w("BackupSaver", "Couldn't remove the unfinished backup", e);
        }
        file = null;
    }

    /** In bytes, or -1 if the provider doesn't say. */
    private long sizeOf(Uri uri) {
        try (ParcelFileDescriptor descriptor = activity.getContentResolver().openFileDescriptor(uri, "r")) {
            return descriptor == null ? -1 : descriptor.getStatSize();
        } catch (IOException | RuntimeException e) {
            return -1;
        }
    }

    private void work(Job job) {
        worker.execute(() -> {
            String result = "ok";
            try {
                job.run();
            } catch (IOException | RuntimeException e) {
                Log.w("BackupSaver", e);
                result = "error:" + (e.getMessage() == null ? "the file couldn't be written" : e.getMessage());
            }
            String done = result;
            activity.runOnUiThread(() -> answer(done));
        });
    }

    private void answer(String message) {
        if (port != null) port.postMessage(new WebMessage(message));
    }

    /** The app is closing: an unfinished backup is no use, so it's removed. */
    void close() {
        if (port != null) port.close();
        port = null;
        worker.execute(this::discard);
        worker.shutdown();
    }
}
