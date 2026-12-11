package io.antilink.mobile;

import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "BackgroundKeepAlive")
public class BackgroundKeepAlivePlugin extends Plugin {
    @PluginMethod
    public void syncRunningTasks(PluginCall call) {
        int count = call.getInt("count", 0);
        Context ctx = getContext();
        try {
            Intent intent = new Intent(ctx, TaskMonitorService.class);
            if (count > 0) {
                intent.putExtra(TaskMonitorService.EXTRA_COUNT, count);
                ContextCompat.startForegroundService(ctx, intent);
            } else {
                ctx.stopService(intent);
            }
            JSObject ret = new JSObject();
            ret.put("active", count > 0);
            ret.put("count", count);
            call.resolve(ret);
        } catch (Throwable err) {
            JSObject ret = new JSObject();
            ret.put("active", false);
            ret.put("error", err.getMessage());
            call.resolve(ret);
        }
    }
}
