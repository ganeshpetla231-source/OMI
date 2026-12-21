package com.omi.interview;

import android.os.Bundle;

import androidx.activity.EdgeToEdge;

import com.getcapacitor.BridgeActivity;
import com.omi.interview.llm.OmiLlmPlugin;
import com.omi.interview.speech.OmiSpeechPlugin;
import com.omi.interview.sync.OmiSyncPlugin;

public class MainActivity extends BridgeActivity {
    private static volatile boolean foreground = false;

    public static boolean isInForeground() {
        return foreground;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(OmiLlmPlugin.class);
        registerPlugin(OmiSpeechPlugin.class);
        registerPlugin(OmiSyncPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    public void onResume() {
        super.onResume();
        foreground = true;
    }

    @Override
    public void onPause() {
        foreground = false;
        super.onPause();
    }
}
