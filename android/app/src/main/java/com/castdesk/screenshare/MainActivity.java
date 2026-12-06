package com.castdesk.screenshare;

import android.app.PictureInPictureParams;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

import java.io.File;

public class MainActivity extends BridgeActivity {

    private OnBackPressedCallback backPressedCallback;

    private static void deleteRecursive(File fileOrDir) {
        if (fileOrDir == null || !fileOrDir.exists()) return;
        if (fileOrDir.isDirectory()) {
            File[] children = fileOrDir.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        fileOrDir.delete();
    }

    private void clearStaleServiceWorkerCache() {
        try {
            File dataDir = new File(getApplicationInfo().dataDir);
            File swDir = new File(dataDir, "app_webview/Default/Service Worker");
            if (swDir.exists()) {
                deleteRecursive(swDir);
            }
            File codeCacheDir = new File(dataDir, "app_webview/Default/Code Cache");
            if (codeCacheDir.exists()) {
                deleteRecursive(codeCacheDir);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        clearStaleServiceWorkerCache();
        registerPlugin(ScreenSharePlugin.class);
        super.onCreate(savedInstanceState);

        try {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().clearCache(true);
            }
        } catch (Throwable ignored) {
        }

        backPressedCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (ScreenShareService.isCapturing()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        try {
                            PictureInPictureParams params = new PictureInPictureParams.Builder()
                                .setAspectRatio(new Rational(9, 16))
                                .build();
                            if (enterPictureInPictureMode(params)) {
                                return;
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                    moveTaskToBack(true);
                    return;
                }

                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backPressedCallback);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (this.bridge != null) {
            this.bridge.onNewIntent(intent);
        }
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && ScreenShareService.isCapturing()) {
            try {
                PictureInPictureParams params = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(9, 16))
                    .build();
                enterPictureInPictureMode(params);
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (ScreenShareService.isCapturing()) {
            CallMonitorService.setAppInForeground(true);
        }
    }
}
