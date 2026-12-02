package com.profitbull.app;

import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Setting orientation on Android O (API 26) translucent activities throws an exception
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT);
        } else {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    @Override
    protected Uri getLaunchingUrl() {
        Uri uri = super.getLaunchingUrl();
        if (uri == null) {
            return null;
        }
        String path = uri.getPath() != null ? uri.getPath().toLowerCase() : "";
        String fragment = uri.getFragment() != null ? uri.getFragment().toLowerCase() : "";
        String tabParam = uri.getQueryParameter("tab");
        boolean isAdminPath =
            path.equals("/admin") ||
            path.startsWith("/admin/") ||
            path.equals("/admin-login") ||
            fragment.startsWith("/admin") ||
            fragment.startsWith("admin");
        boolean isAdminTab =
            "subscriptions".equalsIgnoreCase(tabParam) ||
            "pipeline".equalsIgnoreCase(tabParam);

        if (isAdminPath || isAdminTab) {
            return uri.buildUpon()
                .path("/")
                .clearQuery()
                .fragment(null)
                .build();
        }
        return uri;
    }
}
