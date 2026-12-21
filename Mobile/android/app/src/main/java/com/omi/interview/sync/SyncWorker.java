package com.omi.interview.sync;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.omi.interview.MainActivity;

import org.json.JSONObject;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Uploads everything created offline (interviews, answers, notes, resumes, profile/settings changes,
 * Offline PDF Coach documents and recordings) once the phone is online — without opening the app.
 */
public class SyncWorker extends Worker {
    private static final String TAG = "OmiSync";
    private static final long TIMEOUT_MINUTES = 9;

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters parameters) {
        super(context, parameters);
    }

    @NonNull
    @Override
    public Result doWork() {
        if (MainActivity.isInForeground()) {
            // The open app syncs by itself as soon as it is online.
            return Result.success();
        }
        Handler main = new Handler(Looper.getMainLooper());
        HeadlessSync sync = new HeadlessSync();
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        main.post(() -> {
            try {
                sync.start(getApplicationContext(), json -> {
                    result.set(json);
                    done.countDown();
                });
            } catch (Throwable error) {
                Log.e(TAG, "Could not start background sync", error);
                done.countDown();
            }
        });
        boolean finished;
        try {
            finished = done.await(TIMEOUT_MINUTES, TimeUnit.MINUTES);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            finished = false;
        } finally {
            main.post(sync::destroy);
        }
        if (!finished || result.get() == null) {
            Log.w(TAG, "Background sync did not finish; it will be retried.");
            return Result.retry();
        }
        try {
            JSONObject summary = new JSONObject(result.get());
            Log.i(TAG, "Background sync: " + summary);
            int pending = summary.optInt("pending", 0);
            if (pending > 0) return getRunAttemptCount() < 8 ? Result.retry() : Result.success();
            return Result.success();
        } catch (Exception error) {
            return Result.retry();
        }
    }
}
