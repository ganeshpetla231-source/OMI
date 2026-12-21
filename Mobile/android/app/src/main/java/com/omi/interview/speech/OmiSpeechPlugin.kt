package com.omi.interview.speech

import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import android.util.Log
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import com.k2fsa.sherpa.onnx.OfflineWhisperModelConfig
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Offline speech bundled in the APK, exposed to the web layer as "OmiSpeech":
 *  - speech to text: Whisper base (int8) through sherpa-onnx, English / Hindi / Telugu
 *  - text to speech: Piper voices for English and Hindi through sherpa-onnx; Telugu uses the phone's
 *    own on-device Android voice (no Telugu Piper voice exists).
 */
@CapacitorPlugin(name = "OmiSpeech")
class OmiSpeechPlugin : Plugin() {
    private val executor = Executors.newSingleThreadExecutor()
    private var recognizer: OfflineRecognizer? = null
    private var recognizerLanguage: String? = null
    private val voices = mutableMapOf<String, OfflineTts>()
    private var systemTts: TextToSpeech? = null
    private var systemTtsReady = false

    private fun assetExists(path: String): Boolean = try {
        context.assets.open(path).close()
        true
    } catch (_: Exception) {
        false
    }

    private fun threads(): Int = Runtime.getRuntime().availableProcessors().let { if (it >= 8) 4 else maxOf(1, it / 2) }

    /** espeak-ng (used by Piper to read text) needs real files, so its data is unpacked once. */
    private fun espeakData(): String {
        val target = File(context.filesDir, "speech/espeak-ng-data")
        val marker = File(target, ".omi-ready")
        if (marker.isFile) return target.absolutePath
        target.deleteRecursively()
        copyAssetTree("speech/espeak-ng-data", target)
        marker.writeText("ok")
        return target.absolutePath
    }

    private fun copyAssetTree(assetPath: String, target: File) {
        val children = context.assets.list(assetPath) ?: emptyArray()
        if (children.isEmpty()) {
            target.parentFile?.mkdirs()
            context.assets.open(assetPath).use { input -> target.outputStream().use { input.copyTo(it) } }
            return
        }
        target.mkdirs()
        for (child in children) copyAssetTree("$assetPath/$child", File(target, child))
    }

    private fun whisperLanguage(language: String): String = when (language.lowercase(Locale.ROOT)) {
        "en", "english" -> "en"
        "hi", "hindi" -> "hi"
        "te", "telugu" -> "te"
        "auto", "" -> ""
        else -> language.lowercase(Locale.ROOT).take(2)
    }

    private fun recognizerFor(language: String): OfflineRecognizer {
        val config = OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
            modelConfig = OfflineModelConfig(
                whisper = OfflineWhisperModelConfig(
                    encoder = "speech/whisper/base-encoder.int8.onnx",
                    decoder = "speech/whisper/base-decoder.int8.onnx",
                    language = language,
                    task = "transcribe",
                ),
                tokens = "speech/whisper/base-tokens.txt",
                modelType = "whisper",
                numThreads = threads(),
            ),
        )
        val existing = recognizer
        if (existing != null) {
            if (recognizerLanguage != language) {
                existing.setConfig(config)
                recognizerLanguage = language
            }
            return existing
        }
        return OfflineRecognizer(context.assets, config).also {
            recognizer = it
            recognizerLanguage = language
        }
    }

    private fun voiceFor(language: String): OfflineTts {
        voices[language]?.let { return it }
        val folder = if (language == "hi") "speech/piper-hi" else "speech/piper-en"
        val config = OfflineTtsConfig(
            model = OfflineTtsModelConfig(
                vits = OfflineTtsVitsModelConfig(
                    model = "$folder/model.onnx",
                    tokens = "$folder/tokens.txt",
                    dataDir = espeakData(),
                ),
                numThreads = threads(),
            ),
            maxNumSentences = 2,
        )
        return OfflineTts(context.assets, config).also { voices[language] = it }
    }

    private fun systemVoice(): TextToSpeech? {
        systemTts?.let { if (systemTtsReady) return it }
        val latch = CountDownLatch(1)
        var ok = false
        val engine = TextToSpeech(context.applicationContext) { status ->
            ok = status == TextToSpeech.SUCCESS
            latch.countDown()
        }
        latch.await(10, TimeUnit.SECONDS)
        if (!ok) {
            engine.shutdown()
            return null
        }
        systemTts = engine
        systemTtsReady = true
        return engine
    }

    private fun teluguAvailable(): Boolean {
        val engine = systemVoice() ?: return false
        val result = engine.isLanguageAvailable(Locale("te", "IN"))
        return result >= TextToSpeech.LANG_AVAILABLE
    }

    @PluginMethod
    fun capabilities(call: PluginCall) {
        executor.execute {
            val transcription = assetExists("speech/whisper/base-encoder.int8.onnx") && assetExists("speech/whisper/base-tokens.txt")
            val en = assetExists("speech/piper-en/model.onnx")
            val hi = assetExists("speech/piper-hi/model.onnx")
            val te = try { teluguAvailable() } catch (_: Exception) { false }
            call.resolve(JSObject().apply {
                put("transcription", transcription)
                put("synthesis", en)
                put("voices", JSObject().apply {
                    put("en", en)
                    put("hi", hi)
                    put("te", te)
                })
            })
        }
    }

    @PluginMethod
    fun transcribe(call: PluginCall) {
        val wav = call.getString("wav")
        if (wav.isNullOrEmpty()) {
            call.reject("No audio was provided.")
            return
        }
        val language = whisperLanguage(call.getString("language", "auto") ?: "auto")
        executor.execute {
            try {
                val audio = Wav.decode(Base64.decode(wav, Base64.DEFAULT))
                val samples = Wav.resample(audio.samples, audio.sampleRate, 16000)
                val engine = recognizerFor(language)
                val stream = engine.createStream()
                try {
                    stream.acceptWaveform(samples, 16000)
                    engine.decode(stream)
                    val text = engine.getResult(stream).text.trim()
                    call.resolve(JSObject().apply { put("text", text) })
                } finally {
                    stream.release()
                }
            } catch (error: Throwable) {
                Log.e(TAG, "Transcription failed", error)
                call.reject(error.message ?: "On-device transcription failed.")
            }
        }
    }

    @PluginMethod
    fun synthesize(call: PluginCall) {
        val text = call.getString("text")?.trim().orEmpty()
        if (text.isEmpty()) {
            call.reject("No text was provided.")
            return
        }
        val language = (call.getString("language", "en") ?: "en").lowercase(Locale.ROOT).take(2)
        executor.execute {
            try {
                val wav = if (language == "te") synthesizeWithSystemVoice(text, Locale("te", "IN")) else {
                    val audio = voiceFor(language).generate(text, 0, 1.0f)
                    Wav.encode(audio.samples, audio.sampleRate)
                }
                call.resolve(JSObject().apply { put("wav", Base64.encodeToString(wav, Base64.NO_WRAP)) })
            } catch (error: Throwable) {
                Log.e(TAG, "Speech synthesis failed", error)
                call.reject(error.message ?: "On-device speech synthesis failed.")
            }
        }
    }

    private fun synthesizeWithSystemVoice(text: String, locale: Locale): ByteArray {
        val engine = systemVoice() ?: throw IllegalStateException("This phone has no on-device text-to-speech engine.")
        if (engine.setLanguage(locale) < TextToSpeech.LANG_AVAILABLE) {
            throw IllegalStateException("Install the Telugu voice in Android Settings > Text-to-speech to hear Telugu replies.")
        }
        val file = File.createTempFile("omi-tts", ".wav", context.cacheDir)
        val latch = CountDownLatch(1)
        var failed = false
        val id = "omi-${System.nanoTime()}"
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) { if (utteranceId == id) latch.countDown() }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) { if (utteranceId == id) { failed = true; latch.countDown() } }
            override fun onError(utteranceId: String?, errorCode: Int) { if (utteranceId == id) { failed = true; latch.countDown() } }
        })
        engine.synthesizeToFile(text, null, file, id)
        if (!latch.await(60, TimeUnit.SECONDS) || failed) {
            file.delete()
            throw IllegalStateException("The Telugu voice could not speak this reply.")
        }
        return file.readBytes().also { file.delete() }
    }

    override fun handleOnDestroy() {
        executor.shutdown()
        systemTts?.shutdown()
        recognizer?.release()
        voices.values.forEach { it.release() }
        voices.clear()
        super.handleOnDestroy()
    }

    companion object {
        private const val TAG = "OmiSpeech"
    }
}

/** Minimal PCM WAV reading/writing for the speech engines. */
internal object Wav {
    class Audio(val samples: FloatArray, val sampleRate: Int)

    fun decode(bytes: ByteArray): Audio {
        val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        require(bytes.size >= 44 && String(bytes, 0, 4) == "RIFF" && String(bytes, 8, 4) == "WAVE") { "The recording is not a WAV file." }
        var offset = 12
        var channels = 1
        var sampleRate = 16000
        var bits = 16
        var format = 1
        while (offset + 8 <= bytes.size) {
            val id = String(bytes, offset, 4)
            val size = buffer.getInt(offset + 4)
            if (id == "fmt ") {
                format = buffer.getShort(offset + 8).toInt()
                channels = buffer.getShort(offset + 10).toInt()
                sampleRate = buffer.getInt(offset + 12)
                bits = buffer.getShort(offset + 22).toInt()
            } else if (id == "data") {
                val available = minOf(size, bytes.size - offset - 8)
                val frameBytes = (bits / 8) * channels
                val frames = available / frameBytes
                val samples = FloatArray(frames)
                for (frame in 0 until frames) {
                    var sum = 0f
                    for (channel in 0 until channels) {
                        val position = offset + 8 + frame * frameBytes + channel * (bits / 8)
                        sum += when {
                            format == 3 && bits == 32 -> buffer.getFloat(position)
                            bits == 16 -> buffer.getShort(position) / 32768f
                            bits == 32 -> buffer.getInt(position) / 2147483648f
                            bits == 8 -> ((bytes[position].toInt() and 0xff) - 128) / 128f
                            else -> 0f
                        }
                    }
                    samples[frame] = sum / channels
                }
                return Audio(samples, sampleRate)
            }
            offset += 8 + size + (size and 1)
        }
        throw IllegalArgumentException("The recording has no audio data.")
    }

    fun resample(samples: FloatArray, from: Int, to: Int): FloatArray {
        if (from == to || samples.isEmpty()) return samples
        val ratio = from.toDouble() / to
        val length = (samples.size / ratio).toInt()
        return FloatArray(length) { index ->
            val position = index * ratio
            val left = position.toInt().coerceAtMost(samples.size - 1)
            val right = (left + 1).coerceAtMost(samples.size - 1)
            val fraction = (position - left).toFloat()
            samples[left] * (1 - fraction) + samples[right] * fraction
        }
    }

    fun encode(samples: FloatArray, sampleRate: Int): ByteArray {
        val data = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (sample in samples) data.putShort((sample.coerceIn(-1f, 1f) * 32767).toInt().toShort())
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(36 + samples.size * 2); put("WAVE".toByteArray())
            put("fmt ".toByteArray()); putInt(16); putShort(1); putShort(1); putInt(sampleRate)
            putInt(sampleRate * 2); putShort(2); putShort(16)
            put("data".toByteArray()); putInt(samples.size * 2)
        }
        return ByteArrayOutputStream().apply { write(header.array()); write(data.array()) }.toByteArray()
    }
}

