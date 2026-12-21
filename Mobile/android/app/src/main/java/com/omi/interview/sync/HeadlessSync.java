package com.omi.interview.sync;

import android.annotation.SuppressLint;
import android.content.Context;
import android.net.Uri;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.annotation.NonNull;
import androidx.webkit.WebViewAssetLoader;

import java.io.IOException;
import java.io.InputStream;
import java.net.URLConnection;

/**
 * A hidden WebView on the app's own origin (https://localhost), so it shares the app's saved data, that
 * runs the same JavaScript sync engine the open app uses (background-sync.html).
 */
final class HeadlessSync {
    interface Listener {
        void onFinished(String resultJson);
    }

    private static final String TAG = "OmiSync";
    private WebView webView;

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    void start(Context context, Listener listener) {
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .setDomain("localhost")
            .setHttpAllowed(false)
            .addPathHandler("/", new PublicAssets(context))
            .build();
        webView = new WebView(context.getApplicationContext());
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void finish(String result) {
                listener.onFinished(result);
            }
        }, "OmiSyncBridge");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                Log.w(TAG, "Background page error: " + description);
            }
        });
        webView.loadUrl("https://localhost/background-sync.html");
    }

    void destroy() {
        if (webView != null) {
            webView.stopLoading();
            webView.removeJavascriptInterface("OmiSyncBridge");
            webView.destroy();
            webView = null;
        }
    }

    /** Serves the web build packaged by Capacitor under assets/public. */
    private static final class PublicAssets implements WebViewAssetLoader.PathHandler {
        private final Context context;

        PublicAssets(Context context) {
            this.context = context.getApplicationContext();
        }

        @Override
        public WebResourceResponse handle(@NonNull String path) {
            String clean = Uri.decode(path).replaceAll("^/+", "");
            if (clean.isEmpty() || clean.contains("..")) clean = "index.html";
            try {
                InputStream stream = context.getAssets().open("public/" + clean);
                return new WebResourceResponse(mimeType(clean), null, stream);
            } catch (IOException error) {
                return null;
            }
        }

        private static String mimeType(String path) {
            if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
            if (path.endsWith(".css")) return "text/css";
            if (path.endsWith(".html")) return "text/html";
            if (path.endsWith(".json")) return "application/json";
            if (path.endsWith(".wasm")) return "application/wasm";
            String guessed = URLConnection.guessContentTypeFromName(path);
            return guessed != null ? guessed : "application/octet-stream";
        }
    }
}
