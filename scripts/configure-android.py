#!/usr/bin/env python3
"""Configure the generated Capacitor 7 Android project for Yodo1 MAS 4.18.2.

Idempotent and safe to run on every GitHub Actions build after `npx cap add android`
and before `npx cap sync android`. Fails fast on unexpected template structure or
invalid AndroidManifest.xml.
"""

from pathlib import Path
import re
import xml.etree.ElementTree as ET

ANDROID_DIR = Path("android")

# Official credentials / identifiers configured for Versor.
YODO1_APP_KEY = "jWjv1YqsDY"
ADMOB_APP_ID = "ca-app-pub-6712734803013996~4636816096"

# Optional hosted legal URLs for Yodo1's built-in privacy dialog.
PRIVACY_POLICY_URL = ""
USER_AGREEMENT_URL = ""
ENABLE_PRIVACY_DIALOG = True

YODO1_MAVEN_REPOS = [
    "https://artifact.bytedance.com/repository/pangle",
    "https://android-sdk.is.com",
    "https://dl-maven-android.mintegral.com/repository/mbridge_android_sdk_oversea",
    "https://artifactory.bidmachine.io/bidmachine",
    "https://ysonetwork.s3.eu-west-3.amazonaws.com/sdk/android",
    "https://repo.pubmatic.com/artifactory/public-repos",
    "https://cboost.jfrog.io/artifactory/chartboost-ads/",
    "https://jfrog.anythinktech.com/artifactory/overseas_sdk",
    "https://jitpack.io",
]

YODO1_PROGUARD_RULES = """
# === Yodo1 MAS SDK 4.18.2 ===
-keeppackagenames com.yodo1.**
-keep class com.yodo1.** { *; }
-keep class com.yodo1.mas.** { *; }
-keep public class * extends com.yodo1.mas.mediation.Yodo1MasAdapterBase
-keep class cn.thinkinganalyticsclone.android.** { *; }
-dontwarn cn.thinkinganalyticsclone.android.thirdparty.**
-keep class com.bytedance.sdk.** { *; }
-keepclassmembers class * implements android.os.Parcelable {
    public static final android.os.Parcelable$Creator *;
}
-keep class com.google.android.gms.ads.** { public *; }
-keep class com.google.android.gms.appset.** { *; }
-keep class com.google.android.gms.tasks.** { *; }
-dontwarn com.iab.omid.**
-keep class com.iab.omid.** { *; }
-keepattributes JavascriptInterface
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keepattributes SourceFile,LineNumberTable
-keep class com.inmobi.** { *; }
-keep public class com.google.android.gms.**
-dontwarn com.google.android.gms.**
-dontwarn com.squareup.picasso.**
-keep class com.google.android.gms.ads.identifier.AdvertisingIdClient { public *; }
-keep class com.google.android.gms.ads.identifier.AdvertisingIdClient$Info { public *; }
-keep class com.squareup.picasso.** { *; }
-dontwarn com.squareup.okhttp.**
-dontwarn com.vungle.ads.**
-keep class com.vungle.ads.** { *; }
-dontwarn com.iab.omid.library.vungle.**
-keep class com.iab.omid.library.vungle.** { *; }
"""


def configure_variables_gradle() -> None:
    path = ANDROID_DIR / "variables.gradle"
    content = path.read_text(encoding="utf-8")

    def bump_sdk(key: str, minimum: int, text: str) -> str:
        pattern = rf"({key}\s*=\s*)(\d+)"
        m = re.search(pattern, text)
        if not m:
            raise RuntimeError(f"Could not find {key} in {path}")
        current = int(m.group(2))
        target = max(current, minimum)
        return re.sub(pattern, rf"\g<1>{target}", text, count=1)

    content = bump_sdk("minSdkVersion", 24, content)
    content = bump_sdk("compileSdkVersion", 35, content)
    content = bump_sdk("targetSdkVersion", 35, content)
    path.write_text(content, encoding="utf-8")
    print(f"[ok] Updated {path} (minSdk>=24, compileSdk>=35, targetSdk>=35)")


def configure_root_build_gradle() -> None:
    path = ANDROID_DIR / "build.gradle"
    content = path.read_text(encoding="utf-8")

    repo_lines = [f'        maven {{ url "{url}" }}' for url in YODO1_MAVEN_REPOS]
    missing = [line for line in repo_lines if line.strip() not in content]
    if not missing:
        print(f"[ok] Yodo1 Maven repositories already present in {path}")
        return

    marker = "allprojects {\n    repositories {"
    idx = content.find(marker)
    if idx == -1:
        raise RuntimeError(f"Could not find allprojects.repositories block in {path}")

    insert_at = content.find("mavenCentral()", idx)
    if insert_at == -1:
        raise RuntimeError(f"Could not find mavenCentral() inside allprojects.repositories in {path}")
    end_of_line = content.find("\n", insert_at)
    block = "\n" + "\n".join(missing)
    content = content[:end_of_line] + block + content[end_of_line:]
    path.write_text(content, encoding="utf-8")
    print(f"[ok] Added {len(missing)} Yodo1 Maven repositories to {path}")


def configure_gradle_properties() -> None:
    path = ANDROID_DIR / "gradle.properties"
    content = path.read_text(encoding="utf-8")

    def set_prop(key: str, value: str, text: str) -> str:
        pattern = rf"^{re.escape(key)}=.*$"
        if re.search(pattern, text, flags=re.MULTILINE):
            return re.sub(pattern, f"{key}={value}", text, flags=re.MULTILINE)
        return text.rstrip() + f"\n{key}={value}\n"

    # Yodo1 MAS full mediation bundles ~13 ad SDKs; increase heap for dexing.
    content = set_prop("org.gradle.jvmargs", "-Xmx3072m -Dfile.encoding=UTF-8", content)
    content = set_prop("android.useAndroidX", "true", content)
    content = set_prop("android.enableJetifier", "true", content)
    # Note: android.enableDexingArtifactTransform was removed in AGP 8.3+ (Capacitor 7 uses AGP 8.7.2).
    content = re.sub(r"^android\.enableDexingArtifactTransform=.*\n?", "", content, flags=re.MULTILINE)
    path.write_text(content, encoding="utf-8")
    print(f"[ok] Updated {path} (AndroidX, Jetifier, JVM heap; AGP 8.7 compatible)")


def configure_app_build_gradle() -> None:
    path = ANDROID_DIR / "app" / "build.gradle"
    content = path.read_text(encoding="utf-8")

    if "multiDexEnabled" not in content:
        pattern = r"(defaultConfig\s*\{)"
        if not re.search(pattern, content):
            raise RuntimeError(f"Could not find defaultConfig block in {path}")
        content = re.sub(pattern, r"\1\n        multiDexEnabled true", content, count=1)
        path.write_text(content, encoding="utf-8")
        print(f"[ok] Enabled multiDexEnabled true in {path}")
    else:
        print(f"[ok] multiDexEnabled already configured in {path}")


def configure_proguard() -> None:
    path = ANDROID_DIR / "app" / "proguard-rules.pro"
    existing = path.read_text(encoding="utf-8") if path.exists() else ""
    if "Yodo1 MAS SDK 4.18.2" not in existing:
        path.write_text(existing.rstrip() + "\n" + YODO1_PROGUARD_RULES, encoding="utf-8")
        print(f"[ok] Appended Yodo1 ProGuard rules to {path}")
    else:
        print(f"[ok] Yodo1 ProGuard rules already present in {path}")


def write_xml_resources() -> None:
    values_dir = ANDROID_DIR / "app" / "src" / "main" / "res" / "values"
    values_dir.mkdir(parents=True, exist_ok=True)

    admob_xml = values_dir / "admob.xml"
    admob_xml.write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<resources>\n"
        f'    <string name="admob_app_id">{ADMOB_APP_ID}</string>\n'
        "</resources>\n",
        encoding="utf-8",
    )

    yodo1_xml = values_dir / "yodo1_mas.xml"
    enable_bool = "true" if ENABLE_PRIVACY_DIALOG else "false"
    yodo1_xml.write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<resources>\n"
        f'    <string name="yodo1_mas_app_key">{YODO1_APP_KEY}</string>\n'
        f'    <bool name="yodo1_enable_privacy_dialog">{enable_bool}</bool>\n'
        f'    <string name="yodo1_privacy_policy_url">{PRIVACY_POLICY_URL}</string>\n'
        f'    <string name="yodo1_user_agreement_url">{USER_AGREEMENT_URL}</string>\n'
        "</resources>\n",
        encoding="utf-8",
    )

    ET.parse(admob_xml)
    ET.parse(yodo1_xml)
    print(f"[ok] Wrote and validated {admob_xml} and {yodo1_xml}")


def configure_manifest() -> None:
    manifest_path = ANDROID_DIR / "app" / "src" / "main" / "AndroidManifest.xml"
    content = manifest_path.read_text(encoding="utf-8")

    # Insert AdMob APPLICATION_ID meta-data safely before </application>.
    if "com.google.android.gms.ads.APPLICATION_ID" not in content:
        closing = "</application>"
        idx = content.rfind(closing)
        if idx == -1:
            raise RuntimeError(f"Could not find </application> in {manifest_path}")
        meta_tag = (
            '        <meta-data\n'
            '            android:name="com.google.android.gms.ads.APPLICATION_ID"\n'
            '            android:value="@string/admob_app_id" />\n'
        )
        content = content[:idx] + meta_tag + content[idx:]
        manifest_path.write_text(content, encoding="utf-8")

    # Validate well-formed XML and verify required meta-data element exists as child of <application>.
    tree = ET.parse(manifest_path)
    root = tree.getroot()
    app = root.find("application")
    if app is None:
        raise RuntimeError(f"Missing <application> element in {manifest_path}")

    android_ns = "{http://schemas.android.com/apk/res/android}"
    found_admob = any(
        el.attrib.get(f"{android_ns}name") == "com.google.android.gms.ads.APPLICATION_ID"
        and el.attrib.get(f"{android_ns}value") == "@string/admob_app_id"
        for el in app.findall("meta-data")
    )
    if not found_admob:
        raise RuntimeError(
            "AdMob APPLICATION_ID <meta-data> missing or malformed under <application>."
        )
    print(f"[ok] Validated {manifest_path} with AdMob APPLICATION_ID meta-data")


def main() -> None:
    if not ANDROID_DIR.exists():
        raise RuntimeError("android/ directory not found. Run `npx cap add android` first.")
    configure_variables_gradle()
    configure_root_build_gradle()
    configure_gradle_properties()
    configure_app_build_gradle()
    configure_proguard()
    write_xml_resources()
    configure_manifest()
    print("[ok] Android project configured for Yodo1 MAS 4.18.2.")


if __name__ == "__main__":
    main()
