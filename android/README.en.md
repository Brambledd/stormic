# Stormic for Android (preview)

[简体中文](README.md) · **English**

Install `android/release/Stormic-Android-preview.apk` on Android 8.0 or later. The app includes Tailscale's userspace networking library (`tsnet`) for `arm64-v8a` and `x86_64`. You can connect over a mobile network without installing a separate Tailscale app or enabling a system VPN.

## Pair your phone

1. On Windows, extract `desktop/release/preview/Stormic-preview-win-x64.zip` and run `Stormic.exe`. You can also [start the web app](../README.en.md) with Node.js 24 or later by running `node start.mjs` from the project directory.
2. Open a discussion room on the computer and select **Settings → Workspaces → Connect phone** (设置 → 工作区 → 连接手机).
   - **Same local network** — Select your Wi-Fi or Ethernet address. No account is required.
   - **Different networks, including 4G and 5G** — Click **Enable built-in remote access** (开启内嵌跨网连接) on the computer. Follow the browser prompts to sign in to Tailscale. Enable the same option on the Android home screen and sign in to the same account. If you already use the official Tailscale client, you can select its network adapter instead.
3. **Check the permissions before pairing.** By default, the phone can control all rooms in the current workspace. It can send messages, create rooms, and stop tasks. Select **View only** (仅查看) to restrict it to browsing. You can also extend access to all workspaces. Agents keep the permissions set on the computer, so a phone with control access can direct them to run commands in a full-auto workspace.
4. Click **Generate QR code** (生成二维码) and scan it with the Android app. The code works once and expires after five minutes. Keep it private. With built-in remote access enabled, the code includes both local and Tailscale addresses. The phone prefers the local network and switches to Tailscale over mobile data. It verifies the server's SHA-256 certificate fingerprint on both routes.
5. Keep Stormic running on the computer. You can reconnect from the app's home screen for up to 12 hours. Pair again if access expires or is revoked. Revoking access does not stop tasks already submitted.

If the connection fails, check the selected network adapter, the clocks on both devices, and the computer's firewall. Do not expose the service directly to the public internet.

The optional `node start.mjs --phone` command starts a separate web access mode with broader project access. It uses the system WebView and plain HTTP. Only use it over a trusted, encrypted connection.

## Build the preview app

Run the following commands from the repository root.

1. **Compile the native libraries.** Install Go 1.24 or later and Android NDK r27 or later. Use `GO_BIN` and `ANDROID_NDK_HOME` to specify their locations if needed.
   - Run `node tsnet/build.mjs all` to build `tsnet/dist/windows-amd64/stormic-tsnet.exe` and the Android `arm64-v8a` JNI library.
   - For an x86_64 emulator, also run `node tsnet/build.mjs android-x86_64`.
2. **Build the APK.** Install JDK 17, curl, Android SDK Platform 35, and Build Tools 35.0.0. Set `ANDROID_HOME` to the SDK directory and run `node android/build.mjs`. The script bundles the compiled libraries from `android/build/jniLibs/`. On the first build it downloads ZXing Core 3.5.3 from Maven Central and verifies its SHA-256 checksum. The preview signing key in your home directory's `.android/` folder is for local testing only. Do not use it for a public release.
3. **Build the Windows desktop preview.** Install project dependencies, run `npm run desktop:setup`, then run `node desktop/build.mjs preview`. The archive in `desktop/release/preview/` includes `stormic-tsnet.exe`.
