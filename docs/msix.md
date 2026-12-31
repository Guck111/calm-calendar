# MSIX package for Microsoft Store

Tauri builds only `.exe` and `.msi`. For the Store we wrap the release `calm-calendar.exe` into an MSIX ourselves: Microsoft signs MSIX packages submitted to the Store, so no code signing certificate is needed, and the Store delivers updates.

```powershell
npx tauri build --no-bundle          # with CALM_GOOGLE_CLIENT_ID / CALM_GOOGLE_CLIENT_SECRET set
.\scripts\build-msix.ps1 -IdentityName <from Partner Center> -Publisher "CN=<from Partner Center>" -PublisherDisplayName <from Partner Center>
```

The package goes to `src-tauri\target\msix\`. Manifest template: `src-tauri\msix\AppxManifest.xml`.

Next to the `.msix` the script makes the Store upload `CalmCalendar_<version>.0_x64.msixupload`: a zip of the `.msix` and `CalmCalendar_<version>.0_x64.appxsym`, which is a zip of `calm_calendar.pdb`. The symbols are meant to let Partner Center → Health show stack traces of crashes instead of "Uncategorized". Not checked yet: needs the first release uploaded as `.msixupload` and a crash in Health. Microsoft does not say whether this works for a full-trust Win32 app, and its docs speak of public symbols, while we upload the full PDB with line tables. The release profile (`src-tauri/Cargo.toml`) writes line tables into that PDB; the exe itself carries no debug info. Format: [Packaging MSIX apps → Create your app package upload file manually](https://learn.microsoft.com/en-us/windows/msix/package/packaging-uwp-apps), [App package requirements](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements).

## WebView2 at startup

The MSIX build needs internet access to download the [Evergreen Bootstrapper](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) from Microsoft. The build stops unless Windows verifies the Authenticode signature and the signer is Microsoft Corporation. The installers workflow also builds a test MSIX and checks that it includes the bootstrapper.

Only a Store-signed package runs the check in `src-tauri/src/webview2.rs`. Tauri caches runtime availability during initialization, so the app probes WebView2 before it starts Tauri. If WebView2 is unavailable, the app runs `MicrosoftEdgeWebView2Setup.exe /install` from the package, waits and checks again. The installer can show progress. The runtime check decides whether startup continues, even if another installer finished the job. The failure dialog uses the Windows UI language. A local `-Register` package skips both the download and this startup check.

Test a private Store flight on a disposable Windows 10 VM without WebView2. Keep a snapshot from before the first launch. Give the flight package a version that will never be released: the Store keeps the full name of every uploaded package, a flight's included, even after the flight is deleted, and refuses a release package with the same name and other contents (0.20.5.0 had to become 0.20.6.0 on 2026-12-21).

1. Launch online. Check that the installer runs from the package and the calendar opens without a second launch.
2. Quit completely and launch offline with WebView2 installed. Check that the window opens without a WebView2 download or installer.
3. Restore the snapshot and launch offline. After installation fails, reconnect and choose Retry. The calendar should open. Repeat offline and choose Cancel. The app should exit without a Tauri error.

## Local testing

Turn on Developer Mode (Settings → System → For developers), then:

```powershell
.\scripts\build-msix.ps1 -Register
Start-Process "shell:AppsFolder\CalmCalendar.Dev_nfw2ntm5m5jmm!com.arseni.calmcalendar"
```

`-Register` installs the unsigned package straight from the folder. Quit the regular (NSIS) install first: single-instance forwards the launch to it otherwise.

## Spike results (2026-11-08, Windows 11 26300)

| Check | Result |
|---|---|
| Package builds with `makeappx`, installs with `Add-AppxPackage -Register` | works |
| Size | 3.3 MB (the Tauri `.exe` route for the Store needs the offline WebView2 installer, about +127 MB) |
| Sign-in through the browser, code received on `127.0.0.1` | works: a full-trust package has no loopback restriction |
| Refresh token in Windows Credential Manager | works, shared with the unpackaged build (same target name) |
| Settings in `%APPDATA%\com.arseni.calmcalendar` | read from the real folder |
| Reminders as Windows notifications | work. The plugin sends them as `<PackageFamilyName>!<identifier>`, so the manifest `Application Id` must equal `identifier` from `tauri.conf.json` |
| `windows.startupTask` | `StartupTask.RequestEnableAsync()` enables it without a prompt, `Disable()` turns it off |
| Autostart through `tauri-plugin-autostart` (HKCU `Run`) | the value lands in the real registry, but it points to the exe inside the versioned package folder, which changes with every update. Not usable for the packaged build |

## Autostart

`src-tauri/src/autostart.rs` picks the mechanism at runtime: inside a package (`Package::Current()` succeeds) the tray item drives the `CalmCalendarStartup` startup task, otherwise the current user's `Run` key through `auto-launch` (never the machine's key, even when the app runs as administrator). A startup task cannot pass `--hidden`, so the packaged build checks `AppInstance::GetActivatedEventArgs()` for `ActivationKind::StartupTask` and then shows only the widget.

Verified in the package: the tray item turns the task on (`State = Enabled`), nothing is written to `Run`, a normal launch still opens the main window. If the user disabled the app in Task Manager → Startup apps, `RequestEnableAsync` returns `DisabledByUser` and the tray check mark goes back off.

## Log folder

Windows redirects what a packaged app writes under `%LOCALAPPDATA%` to `%LOCALAPPDATA%\Packages\<package>\LocalCache\Local`, and only the app sees it under the usual path ([Microsoft Learn: how packaged desktop apps run](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)). "Open log folder" therefore asks Windows for the real path of the open log file (`real_folder` in `src-tauri/src/logging.rs`).

To check in a package: Settings → Help → "Open log folder". Expected: Explorer opens the folder above with `calm-calendar.log` in it, not "Location is not available". On a computer where the `.exe` or `.msi` version ran before, the log may lie in the usual folder; then that one opens.

## Notification link

A click on a reminder opens a link of the app (`src-tauri/src/link.rs`). The package names it in its manifest: `calmcalendar-store`, with the link as the only argument ([Start your application by using a protocol](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/desktop-to-uwp-extensions)). The versions from GitHub register their own, `calmcalendar` for the .exe and `calmcalendar-msi` for the .msi, as [Registering an Application to a URI Scheme](https://learn.microsoft.com/en-us/previous-versions/windows/internet-explorer/ie-developer/platform-apis/aa767914(v=vs.85)) asks.

Why a link: Windows keeps notifications for days, so by [Microsoft's page](https://learn.microsoft.com/en-us/previous-versions/windows/desktop/win32_tile_badge_notif/respond-to-toast-activations) the app cannot count on being there for the click and needs something Windows can start: a COM server, or a link. Before, the app had neither and heard only the pop-up. On 2026-12-31 the clicks of steps 1, 2 and 3 opened the day on Windows 11, for the .exe and an unsigned package, and the first two links of step 5 did nothing. Not checked: Do not disturb certainly on at the click, "Join" in the package, the third link of step 5, steps 4, 6 and 7, the .msi, a package signed by the Store, Server 2025.

Only on a built app can it be seen that the click arrives. For each of the .exe, the .msi and the Store version, on Windows 11 and on Server 2025, with ordinary rights:

1. Turn on Do not disturb, wait for a reminder of an event on another day than today (an all-day event of tomorrow with a reminder will do), click it in the notification center while the calendar is in the tray. Expected: the calendar opens on the day of the event, one window, no question of Windows.
2. The same with the app quit from the tray after the reminder has come. Expected: the app starts and opens on that day.
3. The same with the pop-up, Do not disturb off. "Join" in the notification opens the call and not the calendar.
4. Started as administrator with a confirmation of Windows: a click on the pop-up works as before; one in the notification center is not expected to. Note what happens under the built-in Administrator of Server 2025, where Windows does not ask. Then a reminder that came to an ordinary run: quit the app, start it as administrator, click that reminder in the notification center. Its link starts an ordinary run beside the one of the administrator. Note whether a second icon stays in the tray: `tauri-plugin-single-instance` takes only "already exists" for a running app, and Windows may answer "access denied" here.
5. Win+R, with the app running and again with it quit: `calmcalendar:open?day=2026-02-30`, `calmcalendar:open?day=2026-12-31&x=1`, `calmcalendar:x" --hidden` (`calmcalendar-msi:` and `calmcalendar-store:` for the other versions). Expected: nothing opens and nothing changes.
6. Two versions installed side by side: Windows does not ask which one to open, and after one is uninstalled the reminders of the other still open.
7. An update of the .exe installed in a run that a click on a reminder has started: the new version opens as after any update, not on the day of that reminder.
8. After uninstalling: no `calmcalendar` (.exe) and no `calmcalendar-msi` (.msi) in `HKCU\Software\Classes`. For another person of the same computer who used the .msi the key stays: Windows Installer clears only the one who uninstalls.

The notification about a main window that keeps crashing has no day and so no link: only its pop-up can be clicked.

## Data after an uninstall

The app keeps settings, accounts and the statistics file in `%APPDATA%\com.arseni.calmcalendar`, and the log and the storage of the pages (WebView2) in `%LOCALAPPDATA%\com.arseni.calmcalendar`. By [the same page](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes) and [Flexible virtualization](https://learn.microsoft.com/en-us/windows/msix/desktop/flexible-virtualization), new files under both go to the folder of the package and are deleted with it, while a file that already lies in the real folder is changed there and stays (since Windows 10 1903; before it Windows changes a copy of the package, and the real file stays as it was). The pages do not say what happens to a new file in a real folder that already exists.

A trial on GitHub's Windows machines (2026-12-28, unsigned packages put in with `-Register`: 0.21.2 and a trial build of 0.21.3 with a database in the `%LOCALAPPDATA%` folder). It looked only for that database and for `settings.json`, not for the log or the storage of the pages:

- No `%LOCALAPPDATA%` folder before, `settings.json` already in the real `%APPDATA%` one: the database went to the package's folder and was gone after the uninstall, `settings.json` was changed in the real folder and stayed.
- The version from GitHub was installed before: the database and `settings.json` were in the real folders and stayed. The version from GitHub, started again, read what the package had written: removing one version and then the folders takes the data of the other.
- `settings.json` moved to the package's folder by hand: it stayed there and was gone after the uninstall, while the database was in the real folder and stayed, for a reason not found. So each folder goes its own way.

Not checked: a package signed by the Store. So texts for people promise only that Windows usually removes the data, and name both folders, to delete once every version is uninstalled.

## Rating dialog

`src-tauri/src/store.rs` asks for a rating only in a package signed by the Store (`Package::Current().SignatureKind() == Store`), so a package registered with `-Register` and the installers from GitHub never show the card. The dialog is `StoreContext.RequestRateAndReviewAppAsync`: it has to be called on the thread of the window, and a desktop app first names the owner window through `IInitializeWithWindow` (Microsoft Learn: "Request ratings and reviews for your app"). If the call or the dialog fails, the review page opens in the Store app (`ms-windows-store://review/?ProductId=9N5HZ8P1QRMW`).

To check after a release reaches the Store: install from the Store, set `calm.rating` in the main window's localStorage to `{"since":"2026-01-01","answered":false}` (WebView2 developer tools are off in release builds, so either wait two weeks or check in a Store flight build), restart, press "Rate in Store".

## Update from the app

`install_update` in `src-tauri/src/store.rs` asks the Store for the app's updates and installs them (`RequestDownloadAndInstallStorePackageUpdatesAsync`, with the owner window as for the rating). Its unit tests cover what the app does with the result, not the Store call itself: an empty list of updates, `StoreContext` handed to the window's thread and `OverallState` read back need an install licensed by the Store, so a package registered with `-Register` cannot check them.

To check by hand once 0.20.4 is live in the Store, on this computer, with the Store build of 0.20.3 still installed: the code that installs the update is the installed version's, so this is a check of 0.20.3 that runs after the 0.20.4 release, not at its acceptance, when 0.20.4 is not in the Store yet.

The Store build looks for an update a minute after the start and then every 4 hours, and a minute after any start while the last check had found one (not sooner than 30 minutes after the last check, at most 8 times in 24 hours). The log says what it found: `update check: Microsoft Store has an update and names …` or `update check: no newer version`.

1. Press "Update" next to the time of the last sync, confirm, allow in Windows' dialog. Expected: the app closes, installs the new version and opens again by itself. The log has "Microsoft Store update ended with state 3" (`Completed`), or the app closed before that line.
2. The same from "Update and restart" on the update card.
3. Cancel in Windows' dialog: the log has state 4 (`Canceled`), the card stays, no Store page opens.
4. Closed to the tray before the update, the app comes back in the tray; with its window open, it comes back with the window.
5. A restart on a new UTC day sends `app_started` with the launch of the run it replaced: `manual` for a run started by hand, `startup` for a run started at sign-in to Windows (query the statistics database by install id).
6. Leave Windows' dialog open for over 10 minutes: the app gives up and the Store page opens. Note whether Windows' dialog closes too: the app only cancels the Store's operation, and Microsoft does not say what that does to the dialog.

## Release build

The `release` workflow builds the MSIX next to the `.exe` and `.msi` when the repository has these variables (Settings → Secrets and variables → Actions → Variables), all taken from Partner Center → Product identity:

| Variable | Example |
|---|---|
| `MSIX_IDENTITY_NAME` | `12345Arseni.CalmCalendar` |
| `MSIX_PUBLISHER` | `CN=ABCDEF12-3456-7890-ABCD-EF1234567890` |
| `MSIX_PUBLISHER_DISPLAY_NAME` | `Arseni` |

The OAuth client comes from the `CALM_GOOGLE_CLIENT_ID` and `CALM_GOOGLE_CLIENT_SECRET` secrets, as for the installers. Without them the Store build would ask users for their own client.

## Certification check

Partner Center runs the certification tests on every submission. To run them locally first, open an elevated PowerShell:

```powershell
$ack = "${env:ProgramFiles(x86)}\Windows Kits\10\App Certification Kit\appcert.exe"
& $ack reset
& $ack test -appxpackagepath .\src-tauri\target\msix\CalmCalendar_0.1.0.0_x64.msix -reportoutputpath $env:TEMP\wack.xml
```

The kit installs the package, so it has to be signed with a certificate the machine trusts; the unsigned local build is for `-Register` testing only.

## Updating the Store

The app is in the Store: https://apps.microsoft.com/detail/9N5HZ8P1QRMW. The identity values are set as repository variables, so every release has the Store `.msix` and `.msixupload` among its files. A new version reaches the Store by hand:

1. Download `CalmCalendar_<version>.0_x64.msixupload` from the GitHub release (releases up to 0.19.1 have only the `.msix`).
2. Partner Center → Calm Calendar → Start update → Packages: upload the `.msixupload` (not the `.msix`: only the upload file carries the symbols) and save. The older package leaves the submission on Save.
3. Store listings: put "What's new in this version" and any changed texts from `docs/store-listing.md` into each of the 14 languages.
4. Submit for certification. It usually takes a few hours; after it the update is published by itself.
5. Once the new version is live in the Store: on this computer, with the Store build of the version before it still installed, go through "Update from the app" above. It checks the version before, whose code installs the update, so it cannot run at the acceptance of the new one.
