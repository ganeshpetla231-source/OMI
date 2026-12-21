package com.omi.interview.sync;

import android.util.Log;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets the web layer request background cloud sync ("OmiSync"). */
@CapacitorPlugin(name = "OmiSync")
public class OmiSyncPlugin extends Plugin {
    @Override
    public void load() {
        SyncScheduler.schedulePeriodic(getContext());
    }

    @PluginMethod
    public void schedule(PluginCall call) {
        SyncScheduler.scheduleNow(getContext(), call.getString("reason", "change"));
        call.resolve();
    }

    @PluginMethod
    public void finished(PluginCall call) {
        Log.i("OmiSync", "Foreground sync: " + call.getString("result", "{}"));
        call.resolve();
    }
}
