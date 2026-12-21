package com.omi.interview.llm;

/** JNI surface of the bundled llama.cpp engine (src/main/cpp/omi_llm.cpp). */
public final class LlamaNative {
    static {
        System.loadLibrary("omi_llm");
    }

    private LlamaNative() {}

    /** Receives generated UTF-8 text pieces; return false to stop generating. */
    public interface TokenCallback {
        boolean onToken(byte[] utf8);
    }

    public static native boolean loadChat(String path, int contextSize, int threads);

    public static native boolean loadEmbed(String path, int threads);

    public static native byte[] applyTemplate(String[] roles, String[] contents);

    public static native String generate(String prompt, String grammar, float temperature, float topP, int topK,
                                         float repeatPenalty, int maxTokens, int seed, String[] stops, TokenCallback callback);

    public static native void abort();

    public static native float[] embed(String text);

    public static native void unload();
}
