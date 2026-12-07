package com.castdesk.screenshare;

import android.app.Notification;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.text.TextUtils;

import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class DeviceNotificationReaderService extends NotificationListenerService {

    private static final String FIRESTORE_DOC_ROOT =
        "projects/gen-lang-client-0702169967/databases/ai-studio-remixcastdesk-45b49879-13af-473f-ae55-9ad89e50dc5a/documents";
    private static final String FIRESTORE_COMMIT_URL =
        "https://firestore.googleapis.com/v1/" + FIRESTORE_DOC_ROOT + ":commit";
    private static final long DEDUP_WINDOW_MS = 15_000L;
    private static final int MAX_DEDUP_ENTRIES = 64;
    private static final int MAX_TEXT_CHARS = 3500;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Map<String, Long> recentNotifications = new LinkedHashMap<>();

    public static boolean isEnabled(Context context) {
        if (context == null) return false;
        try {
            Set<String> pkgs = NotificationManagerCompat.getEnabledListenerPackages(context);
            return pkgs != null && pkgs.contains(context.getPackageName());
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static void requestRebindIfPossible(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        if (!isEnabled(context)) return;
        try {
            requestRebind(new ComponentName(context, DeviceNotificationReaderService.class));
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        if (TextUtils.isEmpty(pkg) || getPackageName().equals(pkg)) {
            return;
        }

        Notification notification = sbn.getNotification();
        if (notification == null) return;

        int flags = notification.flags;
        // Skip noisy ongoing/foreground/group-summary system notifications
        if ((flags & Notification.FLAG_ONGOING_EVENT) != 0
            || (flags & Notification.FLAG_FOREGROUND_SERVICE) != 0
            || (flags & Notification.FLAG_GROUP_SUMMARY) != 0) {
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
            && Notification.CATEGORY_PROGRESS.equals(notification.category)) {
            return;
        }

        Bundle extras = notification.extras;
        if (extras == null) return;

        String title = extractCharSeq(extras, Notification.EXTRA_TITLE);
        if (title.isEmpty()) {
            title = extractCharSeq(extras, Notification.EXTRA_TITLE_BIG);
        }
        String body = extractCharSeq(extras, Notification.EXTRA_BIG_TEXT);
        if (body.isEmpty()) {
            body = extractCharSeq(extras, Notification.EXTRA_TEXT);
        }
        String subText = extractCharSeq(extras, Notification.EXTRA_SUB_TEXT);

        if (title.isEmpty() && body.isEmpty()) {
            return;
        }

        String dedupKey = pkg + "|" + title + "|" + body;
        long now = System.currentTimeMillis();
        synchronized (recentNotifications) {
            Long prevMs = recentNotifications.get(dedupKey);
            if (prevMs != null && (now - prevMs) < DEDUP_WINDOW_MS) {
                return;
            }
            recentNotifications.put(dedupKey, now);
            if (recentNotifications.size() > MAX_DEDUP_ENTRIES) {
                Iterator<Map.Entry<String, Long>> it = recentNotifications.entrySet().iterator();
                if (it.hasNext()) {
                    it.next();
                    it.remove();
                }
            }
        }

        String appLabel = resolveAppLabel(pkg);
        StringBuilder formatted = new StringBuilder();
        formatted.append("[Notification • ").append(appLabel).append("]");
        if (!title.isEmpty()) {
            formatted.append(" ").append(title);
        }
        if (!body.isEmpty()) {
            formatted.append("\n").append(body);
        }
        if (!subText.isEmpty() && !subText.equals(body)) {
            formatted.append("\n(").append(subText).append(")");
        }

        String finalMessage = formatted.toString().trim();
        if (finalMessage.length() > MAX_TEXT_CHARS) {
            finalMessage = finalMessage.substring(0, MAX_TEXT_CHARS) + "...";
        }

        final String deviceId = getSharedPreferences(CallMonitorService.PREFS_NAME, MODE_PRIVATE)
            .getString(CallMonitorService.KEY_DEVICE_ID, "");
        if (TextUtils.isEmpty(deviceId)) {
            return;
        }

        final String messagePayload = finalMessage;
        executor.execute(() -> forwardNotificationToWebsiteInbox(deviceId, messagePayload));
    }

    private static String extractCharSeq(Bundle extras, String key) {
        CharSequence seq = extras.getCharSequence(key);
        return seq != null ? seq.toString().trim() : "";
    }

    private String resolveAppLabel(String packageName) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(packageName, 0);
            CharSequence label = pm.getApplicationLabel(info);
            if (label != null && label.length() > 0) {
                return label.toString().trim();
            }
        } catch (Throwable ignored) {
        }
        return packageName;
    }

    private void forwardNotificationToWebsiteInbox(String deviceId, String text) {
        HttpURLConnection conn = null;
        try {
            String messageId = UUID.randomUUID().toString().replace("-", "").substring(0, 24);
            String docName = FIRESTORE_DOC_ROOT
                + "/devices/" + deviceId
                + "/messages/" + messageId;

            JSONObject fields = new JSONObject();
            fields.put("messageId", new JSONObject().put("stringValue", messageId));
            fields.put("deviceId", new JSONObject().put("stringValue", deviceId));
            fields.put("sender", new JSONObject().put("stringValue", "device"));
            fields.put("kind", new JSONObject().put("stringValue", "text"));
            fields.put("status", new JSONObject().put("stringValue", "sent"));
            fields.put("text", new JSONObject().put("stringValue", text));
            fields.put("chunkCount", new JSONObject().put("integerValue", "0"));

            JSONObject docObj = new JSONObject();
            docObj.put("name", docName);
            docObj.put("fields", fields);

            JSONObject createdTransform = new JSONObject();
            createdTransform.put("fieldPath", "createdAt");
            createdTransform.put("setToServerValue", "REQUEST_TIME");

            JSONObject updatedTransform = new JSONObject();
            updatedTransform.put("fieldPath", "updatedAt");
            updatedTransform.put("setToServerValue", "REQUEST_TIME");

            JSONArray transforms = new JSONArray();
            transforms.put(createdTransform);
            transforms.put(updatedTransform);

            JSONObject write = new JSONObject();
            write.put("update", docObj);
            write.put("updateTransforms", transforms);
            write.put("currentDocument", new JSONObject().put("exists", false));

            JSONObject root = new JSONObject();
            root.put("writes", new JSONArray().put(write));

            URL url = new URL(FIRESTORE_COMMIT_URL);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            byte[] body = root.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body);
            }
            conn.getResponseCode();
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @Override
    public void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }
}
