package com.omi.interview.llm;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.os.StatFs;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * The language models ship inside the APK (uncompressed assets). llama.cpp needs a real file to map,
 * so each model is copied once into the app's private storage on first launch.
 */
public final class ModelStore {
    public interface Progress {
        void onProgress(String model, long copied, long total);
    }

    public static final String CHAT = "omi-chat.gguf";
    public static final String EMBED = "omi-embed.gguf";

    private ModelStore() {}

    public static File modelFile(Context context, String name) {
        return new File(new File(context.getFilesDir(), "models"), name);
    }

    public static long assetSize(Context context, String name) throws IOException {
        try (AssetFileDescriptor descriptor = context.getAssets().openFd("models/" + name)) {
            return descriptor.getLength();
        }
    }

    public static boolean isReady(Context context, String name) {
        try {
            File file = modelFile(context, name);
            return file.isFile() && file.length() == assetSize(context, name);
        } catch (IOException error) {
            return false;
        }
    }

    /**
     * Reads the model once from start to end before llama.cpp maps it. Sequential reads fill the page
     * cache far faster than the random page faults of a cold memory map, so the first reply comes
     * sooner (and the Android emulator stays stable with very large mapped files).
     */
    public static void prefetch(File file) {
        byte[] buffer = new byte[4 << 20];
        try (InputStream input = new FileInputStream(file)) {
            while (input.read(buffer) > 0) {
                // Only warming the page cache.
            }
        } catch (IOException ignored) {
            // Loading still works without the warm-up.
        }
    }

    public static File ensure(Context context, String name, Progress progress) throws IOException {
        File target = modelFile(context, name);
        long total = assetSize(context, name);
        if (target.isFile() && target.length() == total) return target;
        File directory = target.getParentFile();
        if (directory != null && !directory.isDirectory() && !directory.mkdirs()) {
            throw new IOException("Could not create the model folder.");
        }
        long free = new StatFs(context.getFilesDir().getAbsolutePath()).getAvailableBytes();
        if (free < total + 64L * 1024 * 1024) {
            throw new IOException(String.format("Not enough free storage for the on-device AI: %d MB more needed.",
                (total + 64L * 1024 * 1024 - free) / (1024 * 1024)));
        }
        File partial = new File(target.getAbsolutePath() + ".partial");
        byte[] buffer = new byte[1 << 20];
        long copied = 0;
        long lastReport = 0;
        try (InputStream input = context.getAssets().open("models/" + name);
             OutputStream output = new FileOutputStream(partial)) {
            int read;
            while ((read = input.read(buffer)) > 0) {
                output.write(buffer, 0, read);
                copied += read;
                if (progress != null && copied - lastReport > 8L * 1024 * 1024) {
                    lastReport = copied;
                    progress.onProgress(name, copied, total);
                }
            }
        }
        if (partial.length() != total) throw new IOException("The model copy is incomplete.");
        if (target.exists() && !target.delete()) throw new IOException("Could not replace the previous model.");
        if (!partial.renameTo(target)) throw new IOException("Could not finish installing the model.");
        if (progress != null) progress.onProgress(name, total, total);
        return target;
    }
}
