package com.castdesk.screenshare;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class CallMonitorService extends Service {

    public static final String PREFS_NAME = "chat_meet_prefs";
    public static final String KEY_DEVICE_ID = "device_id";
    public static final String KEY_DISMISSED_CALL_ID = "dismissed_call_id";
    public static final String KEY_LAST_NOTIFIED_MSG_ID = "last_notified_msg_id";
    public static final String KEY_LAST_NOTIFIED_MSG_MS = "last_notified_msg_ms";
    public static final String KEY_NOTIFIED_MSG_IDS = "notified_msg_ids";
    public static final String KEY_MSG_BASELINE_READY = "msg_baseline_ready";
    public static final String EXTRA_CALL_ACTION = "callAction";
    public static final String EXTRA_CALL_ID = "callId";
    public static final String EXTRA_OPEN_INBOX = "openInbox";
    public static final String EXTRA_INBOX_DEVICE_ID = "inboxDeviceId";
    public static final String ACTION_ACCEPT = "accept";
    public static final String ACTION_DECLINE = "decline";

    private static final String FIRESTORE_DOC_ROOT =
        "projects/gen-lang-client-0702169967/databases/ai-studio-remixcastdesk-45b49879-13af-473f-ae55-9ad89e50dc5a/documents";
    private static final String FIRESTORE_BASE_URL =
        "https://firestore.googleapis.com/v1/" + FIRESTORE_DOC_ROOT;
    private static final String PRESENCE_SERVER_URL =
        "https://ais-pre-k637phfnhndwhd3oo6wocg-50543716192.asia-southeast1.run.app/api/devices/presence";
    private static final String MONITOR_CHANNEL_ID = "chatmeet_call_monitor";
    private static final String INCOMING_CHANNEL_ID = "chatmeet_incoming_call_v3";
    private static final String MESSAGE_CHANNEL_ID = "chatmeet_messages_v2";
    private static final int MONITOR_NOTIFICATION_ID = 2001;
    private static final int CALL_NOTIFICATION_ID = 2002;
    private static final int MESSAGE_NOTIFICATION_ID = 2003;
    private static final long POLL_INTERVAL_MS = 3000L;
    private static final long FIRESTORE_PRESENCE_INTERVAL_MS = 50_000L;
    private static final long MAX_RING_DURATION_MS = 45000L;

    private static final Object RING_LOCK = new Object();
    private static volatile boolean appInForeground = false;
    private static volatile Ringtone activeRingtone;
    private static volatile String activeRingingCallId = null;
    private static volatile String lastDismissedCallId = "";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean running = false;
    private int pollTickCount = 0;
    private volatile long lastFirestorePresenceMs = 0L;
    private ConnectivityManager connectivityManager = null;
    private ConnectivityManager.NetworkCallback networkCallback = null;

    public static void setAppInForeground(boolean foreground) {
        appInForeground = foreground;
    }

    public static void markCallDismissed(Context context, @Nullable String callId) {
        if (callId != null && !callId.isEmpty()) {
            lastDismissedCallId = callId;
            try {
                context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .putString(KEY_DISMISSED_CALL_ID, callId)
                    .apply();
            } catch (Throwable ignored) {
            }
        }
        stopIncomingNotificationAndRing(context);
    }

    public static void startForDevice(Context context, String deviceId) {
        if (deviceId == null || deviceId.isEmpty()) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        prefs.edit().putString(KEY_DEVICE_ID, deviceId).apply();

        Intent intent = new Intent(context, CallMonitorService.class);
        intent.putExtra(KEY_DEVICE_ID, deviceId);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Throwable ignored) {
        }
    }

    public static void stopIncomingNotificationAndRing(Context context) {
        synchronized (RING_LOCK) {
            activeRingingCallId = null;
            try {
                if (activeRingtone != null) {
                    if (activeRingtone.isPlaying()) {
                        activeRingtone.stop();
                    }
                    activeRingtone = null;
                }
            } catch (Throwable ignored) {
                activeRingtone = null;
            }

            try {
                Vibrator vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
                if (vibrator != null) {
                    vibrator.cancel();
                }
            } catch (Throwable ignored) {
            }

            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(CALL_NOTIFICATION_ID);
                }
            } catch (Throwable ignored) {
            }
        }
    }

    public static void clearMessageNotifications(Context context) {
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(MESSAGE_NOTIFICATION_ID);
            }
        } catch (Throwable ignored) {
        }
    }

    public static void markSeenMessageIds(Context context, List<String> messageIds) {
        if (context == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        Set<String> merged = new LinkedHashSet<>(loadSeenMessageIds(prefs));
        if (messageIds != null) {
            for (String id : messageIds) {
                if (id != null && !id.isEmpty()) {
                    merged.add(id);
                }
            }
        }
        saveSeenMessageIds(prefs, merged, true);
    }

    private static Set<String> loadSeenMessageIds(SharedPreferences prefs) {
        Set<String> set = new LinkedHashSet<>();
        String raw = prefs.getString(KEY_NOTIFIED_MSG_IDS, "");
        if (raw != null && !raw.isEmpty()) {
            set.addAll(Arrays.asList(raw.split(",")));
        }
        String legacyId = prefs.getString(KEY_LAST_NOTIFIED_MSG_ID, "");
        if (legacyId != null && !legacyId.isEmpty()) {
            set.add(legacyId);
        }
        return set;
    }

    private static void saveSeenMessageIds(SharedPreferences prefs, Set<String> ids, boolean baselineReady) {
        List<String> list = new ArrayList<>();
        for (String id : ids) {
            if (id != null && !id.isEmpty()) {
                list.add(id);
            }
        }
        int maxKeep = 25;
        if (list.size() > maxKeep) {
            list = list.subList(list.size() - maxKeep, list.size());
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < list.size(); i++) {
            if (i > 0) sb.append(",");
            sb.append(list.get(i));
        }
        prefs.edit()
            .putString(KEY_NOTIFIED_MSG_IDS, sb.toString())
            .putBoolean(KEY_MSG_BASELINE_READY, baselineReady)
            .apply();
    }

    private static String optFirestoreString(@Nullable JSONObject fields, String key, String fallback) {
        if (fields == null) return fallback;
        JSONObject field = fields.optJSONObject(key);
        if (field == null) return fallback;
        String val = field.optString("stringValue", "");
        return val.isEmpty() ? fallback : val;
    }

    private static long optFirestoreTimestampMs(@Nullable JSONObject fields, String key) {
        if (fields == null) return 0L;
        JSONObject field = fields.optJSONObject(key);
        if (field == null) return 0L;
        String iso = field.optString("timestampValue", "");
        if (iso.isEmpty()) return 0L;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                return Instant.parse(iso).toEpochMilli();
            }
            String normalized = iso.replaceAll("\\.\\d+Z$", "Z");
            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
            sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date parsed = sdf.parse(normalized);
            return parsed != null ? parsed.getTime() : 0L;
        } catch (Throwable ignored) {
            return 0L;
        }
    }

    public static void updateDeviceCallStateInFirestore(String deviceId, String nextState) {
        if (deviceId == null || deviceId.isEmpty()) return;
        HttpURLConnection conn = null;
        try {
            String endpoint = FIRESTORE_BASE_URL + ":commit";
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(4500);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            JSONObject fields = new JSONObject();
            fields.put("callState", new JSONObject().put("stringValue", nextState));
            fields.put("activeRoomId", new JSONObject().put("stringValue", ""));
            fields.put("callId", new JSONObject().put("stringValue", ""));

            JSONObject docObj = new JSONObject();
            docObj.put("name", FIRESTORE_DOC_ROOT + "/devices/" + deviceId);
            docObj.put("fields", fields);

            JSONObject updateMask = new JSONObject();
            updateMask.put("fieldPaths", new JSONArray(Arrays.asList("callState", "activeRoomId", "callId")));

            JSONObject timeTransform = new JSONObject();
            timeTransform.put("fieldPath", "updatedAt");
            timeTransform.put("setToServerValue", "REQUEST_TIME");

            JSONObject write = new JSONObject();
            write.put("update", docObj);
            write.put("updateMask", updateMask);
            write.put("updateTransforms", new JSONArray().put(timeTransform));
            write.put("currentDocument", new JSONObject().put("exists", true));

            JSONObject root = new JSONObject();
            root.put("writes", new JSONArray().put(write));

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

    public static void updateDevicePresenceInFirestore(String deviceId, boolean isOnline) {
        if (deviceId == null || deviceId.isEmpty()) return;
        HttpURLConnection conn = null;
        try {
            String endpoint = FIRESTORE_BASE_URL + ":commit";
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(4500);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            JSONObject fields = new JSONObject();
            fields.put("isOnline", new JSONObject().put("booleanValue", isOnline));

            JSONObject docObj = new JSONObject();
            docObj.put("name", FIRESTORE_DOC_ROOT + "/devices/" + deviceId);
            docObj.put("fields", fields);

            JSONObject updateMask = new JSONObject();
            updateMask.put("fieldPaths", new JSONArray(Arrays.asList("isOnline")));

            JSONObject lastSeenTransform = new JSONObject();
            lastSeenTransform.put("fieldPath", "lastSeenAt");
            lastSeenTransform.put("setToServerValue", "REQUEST_TIME");

            JSONObject updatedTransform = new JSONObject();
            updatedTransform.put("fieldPath", "updatedAt");
            updatedTransform.put("setToServerValue", "REQUEST_TIME");

            JSONArray transforms = new JSONArray();
            transforms.put(lastSeenTransform);
            transforms.put(updatedTransform);

            JSONObject write = new JSONObject();
            write.put("update", docObj);
            write.put("updateMask", updateMask);
            write.put("updateTransforms", transforms);
            write.put("currentDocument", new JSONObject().put("exists", true));

            JSONObject root = new JSONObject();
            root.put("writes", new JSONArray().put(write));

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

    private static void postServerPresence(String deviceId, boolean isOnline) {
        if (deviceId == null || deviceId.isEmpty()) return;
        HttpURLConnection conn = null;
        try {
            URL url = new URL(PRESENCE_SERVER_URL);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(3000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            JSONObject payload = new JSONObject();
            payload.put("deviceId", deviceId);
            payload.put("online", isOnline);

            byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body);
            }
            conn.getResponseCode();
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @SuppressWarnings("deprecation")
    private boolean isNetworkConnected() {
        try {
            ConnectivityManager cm = connectivityManager != null
                ? connectivityManager
                : (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network active = cm.getActiveNetwork();
                if (active == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                if (caps == null) return false;
                return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN));
            }
            NetworkInfo info = cm.getActiveNetworkInfo();
            return info != null && info.isConnected();
        } catch (Throwable ignored) {
            return true;
        }
    }

    private void registerNetworkMonitor() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || networkCallback != null) return;
        try {
            connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(@NonNull Network network) {
                    if (!running) return;
                    executor.execute(() -> sendPresenceHeartbeat(true));
                }

                @Override
                public void onLost(@NonNull Network network) {
                    if (!isNetworkConnected()) {
                        lastFirestorePresenceMs = 0L;
                    }
                }
            };
            connectivityManager.registerDefaultNetworkCallback(networkCallback);
        } catch (Throwable ignored) {
            networkCallback = null;
        }
    }

    private void sendPresenceHeartbeat(boolean forceFirestore) {
        if (!isNetworkConnected()) return;
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String deviceId = prefs.getString(KEY_DEVICE_ID, null);
        if (deviceId == null || deviceId.isEmpty()) return;

        postServerPresence(deviceId, true);

        long now = System.currentTimeMillis();
        if (forceFirestore || (now - lastFirestorePresenceMs >= FIRESTORE_PRESENCE_INTERVAL_MS)) {
            updateDevicePresenceInFirestore(deviceId, true);
            lastFirestorePresenceMs = now;
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createChannels();

        Notification monitorNotification = new NotificationCompat.Builder(this, MONITOR_CHANNEL_ID)
            .setContentTitle("Chat meet")
            .setContentText("Ready for incoming calls")
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setSilent(true)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                MONITOR_NOTIFICATION_ID,
                monitorNotification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            );
        } else {
            startForeground(MONITOR_NOTIFICATION_ID, monitorNotification);
        }

        if (intent != null) {
            String extraId = intent.getStringExtra(KEY_DEVICE_ID);
            if (extraId != null && !extraId.isEmpty()) {
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .putString(KEY_DEVICE_ID, extraId)
                    .apply();
            }
        }

        if (!running) {
            running = true;
            registerNetworkMonitor();
            executor.execute(() -> sendPresenceHeartbeat(true));
            scheduleNextPoll(350L);
        }

        return START_STICKY;
    }

    private void scheduleNextPoll(long delayMs) {
        if (!running) return;
        mainHandler.postDelayed(() -> {
            if (!running) return;
            executor.execute(() -> {
                pollTickCount++;
                if (isNetworkConnected()) {
                    if (pollTickCount == 1 || pollTickCount % 5 == 0) {
                        sendPresenceHeartbeat(false);
                    }
                    pollDeviceCallState();
                    if (!appInForeground && (pollTickCount % 2 == 0)) {
                        pollIncomingMessages();
                    }
                } else {
                    lastFirestorePresenceMs = 0L;
                }
                scheduleNextPoll(POLL_INTERVAL_MS);
            });
        }, delayMs);
    }

    private void pollDeviceCallState() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String deviceId = prefs.getString(KEY_DEVICE_ID, null);
        if (deviceId == null || deviceId.isEmpty()) return;

        HttpURLConnection conn = null;
        try {
            String encodedId = URLEncoder.encode(deviceId, "UTF-8");
            String endpoint = FIRESTORE_BASE_URL + "/devices/" + encodedId;
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(4000);

            int status = conn.getResponseCode();
            if (status != 200) return;

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }

            JSONObject docObj = new JSONObject(sb.toString());
            JSONObject fields = docObj.optJSONObject("fields");
            if (fields == null) return;

            String callState = optFirestoreString(fields, "callState", "idle");
            String callId = optFirestoreString(fields, "callId", "");
            String callerName = optFirestoreString(fields, "name", "Israt Jahan");

            String storedDismissed = prefs.getString(KEY_DISMISSED_CALL_ID, "");
            String effectiveCallId = callId.isEmpty() ? "ring" : callId;

            if ("ringing_device".equals(callState)) {
                boolean alreadyDismissed = effectiveCallId.equals(lastDismissedCallId)
                    || effectiveCallId.equals(storedDismissed);
                if (!appInForeground && !alreadyDismissed && !effectiveCallId.equals(activeRingingCallId)) {
                    final String finalCaller = callerName;
                    final String finalCallId = effectiveCallId;
                    final String finalDeviceId = deviceId;
                    mainHandler.post(() -> showIncomingCallNotification(finalDeviceId, finalCaller, finalCallId));
                }
            } else {
                if (activeRingingCallId != null) {
                    mainHandler.post(() -> stopIncomingNotificationAndRing(this));
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void pollIncomingMessages() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String deviceId = prefs.getString(KEY_DEVICE_ID, null);
        if (deviceId == null || deviceId.isEmpty()) return;

        HttpURLConnection conn = null;
        try {
            String encodedId = URLEncoder.encode(deviceId, "UTF-8");
            String endpoint = FIRESTORE_BASE_URL + "/devices/" + encodedId + ":runQuery";
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(4500);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            JSONObject structuredQuery = new JSONObject();
            structuredQuery.put("from", new JSONArray().put(new JSONObject().put("collectionId", "messages")));
            structuredQuery.put("where", new JSONObject().put("fieldFilter", new JSONObject()
                .put("field", new JSONObject().put("fieldPath", "deviceId"))
                .put("op", "EQUAL")
                .put("value", new JSONObject().put("stringValue", deviceId))
            ));
            structuredQuery.put("orderBy", new JSONArray().put(
                new JSONObject()
                    .put("field", new JSONObject().put("fieldPath", "createdAt"))
                    .put("direction", "DESCENDING")
            ));
            structuredQuery.put("limit", 5);

            JSONObject queryPayload = new JSONObject();
            queryPayload.put("structuredQuery", structuredQuery);

            byte[] body = queryPayload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body);
            }

            if (conn.getResponseCode() != 200) return;

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }

            JSONArray results = new JSONArray(sb.toString());
            Set<String> seenIds = loadSeenMessageIds(prefs);
            boolean baselineReady = prefs.getBoolean(KEY_MSG_BASELINE_READY, false);
            long nowMs = System.currentTimeMillis();

            List<String> newIds = new ArrayList<>();
            List<String> newPreviews = new ArrayList<>();
            List<String> allValidIds = new ArrayList<>();

            for (int i = results.length() - 1; i >= 0; i--) {
                JSONObject item = results.optJSONObject(i);
                if (item == null) continue;
                JSONObject docObj = item.optJSONObject("document");
                if (docObj == null) continue;
                JSONObject fields = docObj.optJSONObject("fields");
                if (fields == null) continue;

                String sender = optFirestoreString(fields, "sender", "");
                String status = optFirestoreString(fields, "status", "");
                if (!"web".equals(sender) || !"sent".equals(status)) continue;

                String messageId = optFirestoreString(fields, "messageId", "");
                if (messageId.isEmpty()) continue;
                allValidIds.add(messageId);

                if (seenIds.contains(messageId)) {
                    continue;
                }

                long msgMs = optFirestoreTimestampMs(fields, "createdAt");
                if (!baselineReady) {
                    if (msgMs <= 0 || (nowMs - msgMs) > 120_000L) {
                        continue;
                    }
                }

                String kind = optFirestoreString(fields, "kind", "text");
                String text = optFirestoreString(fields, "text", "");
                String fileName = optFirestoreString(fields, "fileName", "");
                String preview;
                if (!text.isEmpty()) {
                    preview = text.length() > 140 ? text.substring(0, 140) + "..." : text;
                } else if ("image".equals(kind)) {
                    preview = "Photo" + (fileName.isEmpty() ? "" : ": " + fileName);
                } else if ("video".equals(kind)) {
                    preview = "Video" + (fileName.isEmpty() ? "" : ": " + fileName);
                } else if ("audio".equals(kind)) {
                    preview = "Audio" + (fileName.isEmpty() ? "" : ": " + fileName);
                } else {
                    preview = "File" + (fileName.isEmpty() ? "" : ": " + fileName);
                }

                newIds.add(messageId);
                newPreviews.add(preview);
            }

            if (!allValidIds.isEmpty()) {
                seenIds.addAll(allValidIds);
                saveSeenMessageIds(prefs, seenIds, true);
            } else if (!baselineReady) {
                saveSeenMessageIds(prefs, seenIds, true);
            }

            if (!newPreviews.isEmpty() && !appInForeground) {
                final List<String> finalPreviews = new ArrayList<>(newPreviews);
                final String finalDeviceId = deviceId;
                mainHandler.post(() -> showIncomingMessageNotification(finalDeviceId, finalPreviews));
            }
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void showIncomingMessageNotification(String deviceId, List<String> previews) {
        if (appInForeground || previews == null || previews.isEmpty()) return;
        int pendingFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            : PendingIntent.FLAG_UPDATE_CURRENT;

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        openIntent.putExtra(EXTRA_OPEN_INBOX, true);
        openIntent.putExtra(EXTRA_INBOX_DEVICE_ID, deviceId);
        PendingIntent openPending = PendingIntent.getActivity(this, 204, openIntent, pendingFlags);

        Person senderPerson = new Person.Builder()
            .setName("Israt Jahan")
            .setImportant(true)
            .build();

        NotificationCompat.MessagingStyle messagingStyle =
            new NotificationCompat.MessagingStyle(senderPerson)
                .setConversationTitle("Chat meet • " + deviceId);

        long now = System.currentTimeMillis();
        for (int i = 0; i < previews.size(); i++) {
            messagingStyle.addMessage(previews.get(i), now + i, senderPerson);
        }

        String latestPreview = previews.get(previews.size() - 1);
        Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);

        Notification notification = new NotificationCompat.Builder(this, MESSAGE_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("Israt Jahan")
            .setContentText(latestPreview)
            .setStyle(messagingStyle)
            .setColor(0xFF10B981)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(soundUri)
            .setVibrate(new long[]{0L, 180L, 90L, 180L})
            .setDefaults(NotificationCompat.DEFAULT_LIGHTS)
            .setOnlyAlertOnce(false)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .build();

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(MESSAGE_NOTIFICATION_ID, notification);
        }
    }

    @SuppressWarnings("deprecation")
    private void showIncomingCallNotification(String deviceId, String callerName, String callId) {
        synchronized (RING_LOCK) {
            if (appInForeground || ScreenShareService.isCapturing()) return;
            if (callId.equals(lastDismissedCallId)) return;

            activeRingingCallId = callId;

            try {
                if (activeRingtone != null && activeRingtone.isPlaying()) {
                    activeRingtone.stop();
                }
                Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                if (uri != null) {
                    activeRingtone = RingtoneManager.getRingtone(this, uri);
                    if (activeRingtone != null) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            activeRingtone.setLooping(true);
                        }
                        activeRingtone.play();
                    }
                }
            } catch (Throwable ignored) {
            }

            try {
                Vibrator vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (vibrator != null && vibrator.hasVibrator()) {
                    long[] pattern = new long[]{0, 450, 300, 450, 600};
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                    } else {
                        vibrator.vibrate(pattern, 0);
                    }
                }
            } catch (Throwable ignored) {
            }

            int pendingFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;

            Intent acceptIntent = new Intent(this, MainActivity.class);
            acceptIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            acceptIntent.putExtra(EXTRA_CALL_ACTION, ACTION_ACCEPT);
            acceptIntent.putExtra(EXTRA_CALL_ID, callId);
            PendingIntent acceptPending = PendingIntent.getActivity(this, 101, acceptIntent, pendingFlags);

            Intent fullScreenIntent = new Intent(this, MainActivity.class);
            fullScreenIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent fullScreenPending = PendingIntent.getActivity(this, 102, fullScreenIntent, pendingFlags);

            Intent declineIntent = new Intent(this, CallActionReceiver.class);
            declineIntent.setAction(ACTION_DECLINE);
            declineIntent.putExtra(KEY_DEVICE_ID, deviceId);
            declineIntent.putExtra(EXTRA_CALL_ID, callId);
            PendingIntent declinePending = PendingIntent.getBroadcast(this, 103, declineIntent, pendingFlags);

            Person callerPerson = new Person.Builder()
                .setName(callerName + " (" + deviceId + ")")
                .setImportant(true)
                .build();

            NotificationCompat.CallStyle callStyle = NotificationCompat.CallStyle
                .forIncomingCall(callerPerson, declinePending, acceptPending)
                .setIsVideo(true)
                .setAnswerButtonColorHint(0xFF16A34A)
                .setDeclineButtonColorHint(0xFFDC2626);

            Notification callNotification = new NotificationCompat.Builder(this, INCOMING_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.sym_call_incoming)
                .setContentTitle(callerName)
                .setContentText("Incoming Video Call • " + deviceId)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setSound(null)
                .setTimeoutAfter(MAX_RING_DURATION_MS)
                .setFullScreenIntent(fullScreenPending, true)
                .setContentIntent(fullScreenPending)
                .setStyle(callStyle)
                .build();

            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(CALL_NOTIFICATION_ID, callNotification);
            }

            mainHandler.postDelayed(() -> {
                if (callId.equals(activeRingingCallId)) {
                    stopIncomingNotificationAndRing(CallMonitorService.this);
                }
            }, MAX_RING_DURATION_MS);
        }
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm == null) return;

            NotificationChannel monitorChannel = new NotificationChannel(
                MONITOR_CHANNEL_ID,
                "Call Standby",
                NotificationManager.IMPORTANCE_MIN
            );
            monitorChannel.setShowBadge(false);
            nm.createNotificationChannel(monitorChannel);

            NotificationChannel incomingChannel = new NotificationChannel(
                INCOMING_CHANNEL_ID,
                "Incoming Video Calls",
                NotificationManager.IMPORTANCE_HIGH
            );
            incomingChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            incomingChannel.setSound(null, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .build());
            incomingChannel.enableVibration(true);
            nm.createNotificationChannel(incomingChannel);

            NotificationChannel messageChannel = new NotificationChannel(
                MESSAGE_CHANNEL_ID,
                "Inbox Messages",
                NotificationManager.IMPORTANCE_HIGH
            );
            messageChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            Uri msgSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (msgSoundUri != null) {
                messageChannel.setSound(msgSoundUri, new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            }
            messageChannel.enableLights(true);
            messageChannel.enableVibration(true);
            messageChannel.setVibrationPattern(new long[]{0L, 180L, 90L, 180L});
            messageChannel.setShowBadge(true);
            nm.createNotificationChannel(messageChannel);
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        Intent restartIntent = new Intent(getApplicationContext(), CallMonitorService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getApplicationContext().startForegroundService(restartIntent);
        } else {
            getApplicationContext().startService(restartIntent);
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Throwable ignored) {
            }
            networkCallback = null;
        }
        stopIncomingNotificationAndRing(this);
        executor.shutdownNow();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
