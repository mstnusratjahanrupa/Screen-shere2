package com.castdesk.screenshare;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.widget.Toast;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "ScreenShare",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        ),
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class ScreenSharePlugin extends Plugin {

    private static final String DEVICE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    private static final String KEY_NOTIF_GUIDE_STAGE = "notif_guide_stage";
    private static final String KEY_NOTIF_GUIDE_TS = "notif_guide_ts";
    private static final long NOTIF_GUIDE_TTL_MS = 10 * 60 * 1000L;
    private static final int STAGE_NONE = 0;
    private static final int STAGE_WAIT_NOTIFICATION_ACCESS = 1;
    private static final int STAGE_WAIT_RESTRICTED_APP_INFO = 2;
    private static final int STAGE_WAIT_NOTIFICATION_FINAL = 3;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Ringtone activeRingtone;
    private String pendingCallAction = null;
    private String pendingCallId = null;
    private String pendingInboxDeviceId = null;
    private String pendingStartMode = "calling_web";
    private String pendingStartCallId = "";

    @Override
    public void load() {
        CallMonitorService.setAppInForeground(true);
        captureIntentAction(getActivity() != null ? getActivity().getIntent() : null, false);

        ScreenShareService.setServiceListener(new ScreenShareService.ServiceListener() {
            @Override
            public void onStateChanged(boolean capturing, String callPhase, boolean micMuted, String roomCode) {
                emitSharingState(capturing, callPhase, micMuted, roomCode);
            }

            @Override
            public void onStopped() {
                notifyListeners("screenStopped", new JSObject());
            }
        });
    }

    private JSObject buildNotificationReaderPayload() {
        boolean readerEnabled = DeviceNotificationReaderService.isEnabled(getContext());
        if (readerEnabled) {
            DeviceNotificationReaderService.requestRebindIfPossible(getContext());
        }
        boolean postGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || getPermissionState("notifications") == PermissionState.GRANTED;
        JSObject payload = new JSObject();
        payload.put("enabled", readerEnabled);
        payload.put("postNotificationsGranted", postGranted);
        payload.put("readyForCall", readerEnabled && postGranted);
        return payload;
    }

    private void emitNotificationReaderStatus() {
        notifyListeners("notificationReaderStatusChanged", buildNotificationReaderPayload());
    }

    private void emitSharingState(boolean capturing, String callPhase, boolean micMuted, String roomCode) {
        JSObject payload = new JSObject();
        payload.put("active", capturing);
        payload.put("callPhase", callPhase != null ? callPhase : "calling_web");
        payload.put("micMuted", micMuted);
        payload.put("roomCode", roomCode != null ? roomCode : "");
        notifyListeners("sharingStateChanged", payload);
    }

    private void captureIntentAction(Intent intent, boolean notify) {
        if (intent == null) return;
        String action = intent.getStringExtra(CallMonitorService.EXTRA_CALL_ACTION);
        if (CallMonitorService.ACTION_ACCEPT.equals(action)) {
            String callId = intent.getStringExtra(CallMonitorService.EXTRA_CALL_ID);
            intent.removeExtra(CallMonitorService.EXTRA_CALL_ACTION);
            intent.removeExtra(CallMonitorService.EXTRA_CALL_ID);
            CallMonitorService.markCallDismissed(getContext(), callId);

            if (notify) {
                JSObject payload = new JSObject();
                payload.put("action", action);
                payload.put("callId", callId != null ? callId : "");
                notifyListeners("nativeCallAction", payload);
            } else {
                pendingCallAction = action;
                pendingCallId = callId != null ? callId : "";
            }
        }

        boolean openInbox = intent.getBooleanExtra(CallMonitorService.EXTRA_OPEN_INBOX, false);
        if (openInbox) {
            String inboxDeviceId = intent.getStringExtra(CallMonitorService.EXTRA_INBOX_DEVICE_ID);
            intent.removeExtra(CallMonitorService.EXTRA_OPEN_INBOX);
            intent.removeExtra(CallMonitorService.EXTRA_INBOX_DEVICE_ID);
            CallMonitorService.clearMessageNotifications(getContext());

            String resolvedId = (inboxDeviceId != null && !inboxDeviceId.isEmpty())
                ? inboxDeviceId
                : ensureLocalDeviceId();
            if (notify) {
                JSObject payload = new JSObject();
                payload.put("deviceId", resolvedId);
                notifyListeners("nativeInboxOpen", payload);
            } else {
                pendingInboxDeviceId = resolvedId;
            }
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        captureIntentAction(intent, true);
    }

    private int getNotifGuideStage() {
        SharedPreferences prefs = getContext().getSharedPreferences(CallMonitorService.PREFS_NAME, Context.MODE_PRIVATE);
        int stage = prefs.getInt(KEY_NOTIF_GUIDE_STAGE, STAGE_NONE);
        long ts = prefs.getLong(KEY_NOTIF_GUIDE_TS, 0L);
        if (stage != STAGE_NONE && (System.currentTimeMillis() - ts) > NOTIF_GUIDE_TTL_MS) {
            setNotifGuideStage(STAGE_NONE);
            return STAGE_NONE;
        }
        return stage;
    }

    private void setNotifGuideStage(int stage) {
        SharedPreferences prefs = getContext().getSharedPreferences(CallMonitorService.PREFS_NAME, Context.MODE_PRIVATE);
        if (stage == STAGE_NONE) {
            prefs.edit()
                .remove(KEY_NOTIF_GUIDE_STAGE)
                .remove(KEY_NOTIF_GUIDE_TS)
                .apply();
        } else {
            prefs.edit()
                .putInt(KEY_NOTIF_GUIDE_STAGE, stage)
                .putLong(KEY_NOTIF_GUIDE_TS, System.currentTimeMillis())
                .apply();
        }
    }

    private boolean launchNotificationListenerSettingsPage() {
        try {
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            Activity act = getActivity();
            if (act != null) {
                act.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean launchAppRestrictedDetailsPage() {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            Activity act = getActivity();
            if (act != null) {
                act.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        CallMonitorService.setAppInForeground(true);
        CallMonitorService.stopIncomingNotificationAndRing(getContext());
        CallMonitorService.clearMessageNotifications(getContext());

        boolean readerEnabled = DeviceNotificationReaderService.isEnabled(getContext());
        int stage = getNotifGuideStage();

        if (readerEnabled) {
            if (stage != STAGE_NONE) {
                setNotifGuideStage(STAGE_NONE);
            }
            DeviceNotificationReaderService.requestRebindIfPossible(getContext());
        } else if (stage == STAGE_WAIT_NOTIFICATION_ACCESS) {
            setNotifGuideStage(STAGE_WAIT_RESTRICTED_APP_INFO);
            mainHandler.postDelayed(() -> {
                if (DeviceNotificationReaderService.isEnabled(getContext())) {
                    setNotifGuideStage(STAGE_NONE);
                    emitNotificationReaderStatus();
                    return;
                }
                Toast.makeText(
                    getContext(),
                    "Tap ⋮ (top right) → Allow restricted settings, then return",
                    Toast.LENGTH_LONG
                ).show();
                if (!launchAppRestrictedDetailsPage()) {
                    setNotifGuideStage(STAGE_NONE);
                }
            }, 180L);
        } else if (stage == STAGE_WAIT_RESTRICTED_APP_INFO) {
            setNotifGuideStage(STAGE_WAIT_NOTIFICATION_FINAL);
            mainHandler.postDelayed(() -> {
                if (DeviceNotificationReaderService.isEnabled(getContext())) {
                    setNotifGuideStage(STAGE_NONE);
                    emitNotificationReaderStatus();
                    return;
                }
                Toast.makeText(
                    getContext(),
                    "Now turn ON Notification access for Chat meet",
                    Toast.LENGTH_LONG
                ).show();
                if (!launchNotificationListenerSettingsPage()) {
                    setNotifGuideStage(STAGE_NONE);
                }
            }, 180L);
        } else if (stage == STAGE_WAIT_NOTIFICATION_FINAL) {
            setNotifGuideStage(STAGE_NONE);
        }

        emitNotificationReaderStatus();
        emitSharingState(
            ScreenShareService.isCapturing(),
            ScreenShareService.getActiveCallPhase(),
            ScreenShareService.isMicMutedState(),
            ScreenShareService.getActiveRoomCode()
        );
    }

    @Override
    protected void handleOnPause() {
        CallMonitorService.setAppInForeground(false);
        super.handleOnPause();
    }

    private String ensureLocalDeviceId() {
        SharedPreferences prefs = getContext().getSharedPreferences(CallMonitorService.PREFS_NAME, Context.MODE_PRIVATE);
        String deviceId = prefs.getString(CallMonitorService.KEY_DEVICE_ID, null);
        if (deviceId == null || deviceId.isEmpty()) {
            SecureRandom random = new SecureRandom();
            StringBuilder sb = new StringBuilder("CM-");
            for (int i = 0; i < 8; i++) {
                sb.append(DEVICE_ALPHABET.charAt(random.nextInt(DEVICE_ALPHABET.length())));
            }
            deviceId = sb.toString();
            prefs.edit().putString(CallMonitorService.KEY_DEVICE_ID, deviceId).apply();
        }
        return deviceId;
    }

    @PluginMethod
    public void getOrCreateDeviceId(PluginCall call) {
        String deviceId = ensureLocalDeviceId();
        CallMonitorService.startForDevice(getContext(), deviceId);
        JSObject ret = new JSObject();
        ret.put("deviceId", deviceId);
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingCallAction(PluginCall call) {
        JSObject ret = new JSObject();
        if (pendingCallAction != null) {
            ret.put("action", pendingCallAction);
            ret.put("callId", pendingCallId != null ? pendingCallId : "");
            pendingCallAction = null;
            pendingCallId = null;
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingInboxOpen(PluginCall call) {
        JSObject ret = new JSObject();
        if (pendingInboxDeviceId != null) {
            ret.put("deviceId", pendingInboxDeviceId);
            pendingInboxDeviceId = null;
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void syncSeenMessageIds(PluginCall call) {
        JSArray arr = call.getArray("messageIds", new JSArray());
        List<String> ids = new ArrayList<>();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String id = arr.optString(i, "");
                if (!id.isEmpty()) {
                    ids.add(id);
                }
            }
        }
        CallMonitorService.markSeenMessageIds(getContext(), ids);
        call.resolve();
    }

    @PluginMethod
    public void ensureNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "handleStandaloneNotificationPermissionResult");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PermissionCallback
    private void handleStandaloneNotificationPermissionResult(PluginCall call) {
        if (call == null) return;
        emitNotificationReaderStatus();
        JSObject ret = new JSObject();
        ret.put("granted", Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void getNotificationReaderStatus(PluginCall call) {
        call.resolve(buildNotificationReaderPayload());
    }

    @PluginMethod
    public void openNotificationReaderSettings(PluginCall call) {
        if (DeviceNotificationReaderService.isEnabled(getContext())) {
            setNotifGuideStage(STAGE_NONE);
            emitNotificationReaderStatus();
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
            return;
        }

        setNotifGuideStage(STAGE_WAIT_NOTIFICATION_ACCESS);
        if (launchNotificationListenerSettingsPage()) {
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
            return;
        }

        setNotifGuideStage(STAGE_WAIT_RESTRICTED_APP_INFO);
        if (launchAppRestrictedDetailsPage()) {
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
            return;
        }

        setNotifGuideStage(STAGE_NONE);
        call.reject("Unable to open notification listener settings");
    }

    @PluginMethod
    public void openAppRestrictedSettings(PluginCall call) {
        if (DeviceNotificationReaderService.isEnabled(getContext())) {
            setNotifGuideStage(STAGE_NONE);
            emitNotificationReaderStatus();
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
            return;
        }

        setNotifGuideStage(STAGE_WAIT_RESTRICTED_APP_INFO);
        Toast.makeText(
            getContext(),
            "Tap ⋮ (top right) → Allow restricted settings, then return",
            Toast.LENGTH_LONG
        ).show();
        if (launchAppRestrictedDetailsPage()) {
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
            return;
        }

        setNotifGuideStage(STAGE_NONE);
        call.reject("Unable to open restricted settings page");
    }

    @PluginMethod
    public void saveMediaFile(PluginCall call) {
        String rawName = call.getString("fileName", "download");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String base64Data = call.getString("base64Data", "");

        if (base64Data == null || base64Data.isEmpty()) {
            call.reject("Missing file data");
            return;
        }

        String safeName = (rawName == null || rawName.trim().isEmpty())
            ? "attachment"
            : rawName.replaceAll("[\\\\/:*?\"<>|]", "_");

        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Chat meet");
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        call.reject("Could not create download entry");
                        return;
                    }
                    try (OutputStream os = resolver.openOutputStream(uri)) {
                        if (os == null) {
                            call.reject("Could not open download stream");
                            return;
                        }
                        os.write(bytes);
                    }
                    JSObject ret = new JSObject();
                    ret.put("saved", true);
                    ret.put("location", "Downloads/Chat meet/" + safeName);
                    call.resolve(ret);
                } else {
                    File dir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                        "Chat meet"
                    );
                    if (!dir.exists()) {
                        dir.mkdirs();
                    }
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                    }
                    JSObject ret = new JSObject();
                    ret.put("saved", true);
                    ret.put("location", outFile.getAbsolutePath());
                    call.resolve(ret);
                }
            } catch (Throwable err) {
                call.reject("Save failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void getSharingState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("active", ScreenShareService.isCapturing());
        ret.put("callPhase", ScreenShareService.getActiveCallPhase());
        ret.put("micMuted", ScreenShareService.isMicMutedState());
        ret.put("roomCode", ScreenShareService.getActiveRoomCode());
        call.resolve(ret);
    }

    @PluginMethod
    public void setMicMuted(PluginCall call) {
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));
        if (ScreenShareService.isCapturing()) {
            Intent intent = new Intent(getContext(), ScreenShareService.class);
            intent.setAction(ScreenShareService.ACTION_SET_MIC_MUTED);
            intent.putExtra(ScreenShareService.EXTRA_MIC_MUTED, muted);
            getContext().startService(intent);
        }
        JSObject ret = new JSObject();
        ret.put("micMuted", muted);
        call.resolve(ret);
    }

    @PluginMethod
    public void ensureAudioPermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            ensureNotificationPermissionIfNeeded(call);
        } else {
            requestPermissionForAlias("microphone", call, "handleAudioPermissionResult");
        }
    }

    @PermissionCallback
    private void handleAudioPermissionResult(PluginCall call) {
        if (call == null) return;
        ensureNotificationPermissionIfNeeded(call);
    }

    private void ensureNotificationPermissionIfNeeded(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "handleNotificationPermissionResult");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("microphone") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PermissionCallback
    private void handleNotificationPermissionResult(PluginCall call) {
        if (call == null) return;
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("microphone") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void startScreenShare(PluginCall call) {
        stopRingtoneInternal();
        CallMonitorService.stopIncomingNotificationAndRing(getContext());

        boolean readerEnabled = DeviceNotificationReaderService.isEnabled(getContext());
        boolean postGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || getPermissionState("notifications") == PermissionState.GRANTED;
        if (!readerEnabled || !postGranted) {
            emitNotificationReaderStatus();
            call.reject("NOTIFICATION_READER_REQUIRED");
            return;
        }

        if (ScreenShareService.isCapturing()) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
            return;
        }

        String requestedMode = call.getString("mode", "calling_web");
        pendingStartMode = "live".equals(requestedMode) ? "live" : "calling_web";
        String requestedCallId = call.getString("callId", "");
        pendingStartCallId = requestedCallId != null ? requestedCallId : "";

        MediaProjectionManager projectionManager =
            (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (projectionManager == null) {
            call.reject("MediaProjectionManager unavailable");
            return;
        }
        Intent captureIntent = projectionManager.createScreenCaptureIntent();
        startActivityForResult(call, captureIntent, "handleScreenShareResult");
    }

    @ActivityCallback
    private void handleScreenShareResult(PluginCall call, ActivityResult result) {
        if (call == null) return;

        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            String deviceId = ensureLocalDeviceId();
            Intent serviceIntent = new Intent(getContext(), ScreenShareService.class);
            serviceIntent.setAction(ScreenShareService.ACTION_START_CAPTURE);
            serviceIntent.putExtra(ScreenShareService.EXTRA_RESULT_CODE, result.getResultCode());
            serviceIntent.putExtra(ScreenShareService.EXTRA_DATA, result.getData());
            serviceIntent.putExtra(ScreenShareService.EXTRA_DEVICE_ID, deviceId);
            serviceIntent.putExtra(ScreenShareService.EXTRA_CALL_MODE, pendingStartMode);
            serviceIntent.putExtra(ScreenShareService.EXTRA_CALL_ID, pendingStartCallId);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(serviceIntent);
            } else {
                getContext().startService(serviceIntent);
            }

            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } else {
            call.reject("Screen share permission denied");
        }
    }

    @PluginMethod
    public void stopScreenShare(PluginCall call) {
        stopRingtoneInternal();
        ScreenShareService.stopExplicitly(getContext());
        String deviceId = ensureLocalDeviceId();
        Executors.newSingleThreadExecutor().execute(() ->
            CallMonitorService.updateDeviceCallStateInFirestore(deviceId, "idle")
        );
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void playRingtone(PluginCall call) {
        try {
            stopRingtoneInternal();
            Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (ringtoneUri == null) {
                ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }
            if (ringtoneUri != null) {
                activeRingtone = RingtoneManager.getRingtone(getContext(), ringtoneUri);
                if (activeRingtone != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        activeRingtone.setLooping(true);
                    }
                    activeRingtone.play();
                }
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void stopRingtone(PluginCall call) {
        String callId = call.getString("callId", null);
        stopRingtoneInternal();
        if (callId != null && !callId.isEmpty()) {
            CallMonitorService.markCallDismissed(getContext(), callId);
        } else {
            CallMonitorService.stopIncomingNotificationAndRing(getContext());
        }
        call.resolve();
    }

    private void stopRingtoneInternal() {
        try {
            if (activeRingtone != null && activeRingtone.isPlaying()) {
                activeRingtone.stop();
            }
        } catch (Exception ignored) {
        }
        activeRingtone = null;
    }

    @Override
    protected void handleOnDestroy() {
        // Screen sharing runs inside ScreenShareService independently of MainActivity;
        // closing the app must NOT stop an active screen share.
        CallMonitorService.setAppInForeground(false);
        stopRingtoneInternal();
        ScreenShareService.setServiceListener(null);
        super.handleOnDestroy();
    }
}
