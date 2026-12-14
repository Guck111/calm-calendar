//! Microsoft Store: its own "Rate and review" dialog over the main window, and whether it has an update of the app.
//!
//! Only the Store build has it: an MSIX package signed by the Store. The installers from GitHub
//! and a package registered by hand for testing never ask.
//! Windows refuses the dialog for some installs (no Store account, an elevated app):
//! then the app's review page opens in the Store app instead.

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::error::{Error, Result};

/// Partner Center → Product identity → Store ID
const PRODUCT_ID: &str = "9N5HZ8P1QRMW";

/// The app's page in the Store app, with its "Update" button
fn page_uri() -> String {
    format!("ms-windows-store://pdp/?ProductId={PRODUCT_ID}")
}

/// The app's review page in the Store app
fn review_uri() -> String {
    format!("ms-windows-store://review/?ProductId={PRODUCT_ID}")
}

/// Installed from Microsoft Store: where the install came from, for the rating, the package the statistics name and the
/// updater, which then asks the Store for updates. Not whether the process runs from a package, which autostart and the
/// updater ask too (`autostart::is_packaged`): a package registered by hand has one but is no Store install
pub fn is_store_build() -> bool {
    dialog::is_store_build()
}

/// Asks the Store to show the rating dialog; falls back to the review page in the Store app
pub fn request_rating(app: &AppHandle) {
    dialog::request(app);
}

/// The update the Store has for this install, by the version it names: Microsoft does not say whether that is the new
/// version or the installed one
pub async fn newer_version(app: &AppHandle) -> Result<Option<String>> {
    dialog::newer_version(app).await
}

pub fn open_page(app: &AppHandle) -> Result<()> {
    app.opener().open_url(page_uri(), None::<&str>).map_err(|e| Error::other(e.to_string()))
}

#[cfg(windows)]
mod dialog {
    use super::review_uri;
    use crate::error::Error;
    use tauri::{AppHandle, Manager};
    use tauri_plugin_opener::OpenerExt;
    use windows::ApplicationModel::{Package, PackageSignatureKind};
    use windows::Foundation::IAsyncOperation;
    use windows::Foundation::Collections::IVectorView;
    use windows::Services::Store::{StoreContext, StorePackageUpdate, StoreRateAndReviewStatus};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::IInitializeWithWindow;
    use windows::core::{Interface, Result};

    pub fn is_store_build() -> bool {
        Package::Current()
            .and_then(|package| package.SignatureKind())
            .is_ok_and(|kind| kind == PackageSignatureKind::Store)
    }

    fn open_review_page(app: &AppHandle) {
        if let Err(e) = app.opener().open_url(review_uri(), None::<&str>) {
            log::warn!("store review page did not open: {e}");
        }
    }

    /// A desktop app has to name the window the Store works for
    fn context(owner: HWND) -> Result<StoreContext> {
        let context = StoreContext::GetDefault()?;
        unsafe { context.cast::<IInitializeWithWindow>()?.Initialize(owner)? };
        Ok(context)
    }

    fn main_window(app: &AppHandle) -> Option<HWND> {
        app.get_webview_window(crate::desktop::MAIN).and_then(|window| window.hwnd().ok()).map(|hwnd| HWND(hwnd.0 as _))
    }

    fn ask_for_updates(app: &AppHandle) -> crate::error::Result<IAsyncOperation<IVectorView<StorePackageUpdate>>> {
        let owner = main_window(app).ok_or_else(|| Error::other("no main window".into()))?;
        context(owner).and_then(|context| context.GetAppAndOptionalStorePackageUpdatesAsync()).map_err(store_error)
    }

    fn store_error(e: windows::core::Error) -> Error {
        Error::other(e.to_string())
    }

    fn named(update: &StorePackageUpdate) -> Result<String> {
        let version = update.Package()?.Id()?.Version()?;
        Ok(format!("{}.{}.{}.{}", version.Major, version.Minor, version.Build, version.Revision))
    }

    /// Asked from the thread of the window, as Microsoft's documentation of the errors of this method says
    pub async fn newer_version(app: &AppHandle) -> crate::error::Result<Option<String>> {
        let (sent, asked) = tokio::sync::oneshot::channel();
        let main = app.clone();
        app.run_on_main_thread(move || {
            let _ = sent.send(ask_for_updates(&main));
        })
        .map_err(|e| Error::other(e.to_string()))?;
        let answer = asked.await.map_err(|e| Error::other(e.to_string()))??;
        let updates = answer.await.map_err(store_error)?;
        updates.into_iter().next().map(|update| named(&update)).transpose().map_err(store_error)
    }

    fn show(owner: HWND, failed: impl FnOnce() + Send + 'static) -> Result<()> {
        context(owner)?.RequestRateAndReviewAppAsync()?.when(move |result| match result.and_then(|r| r.Status()) {
            Ok(status) if status != StoreRateAndReviewStatus::Error => {
                log::info!("store rating dialog closed with status {}", status.0);
            }
            other => {
                log::warn!("store rating dialog failed: {other:?}");
                failed();
            }
        })
    }

    pub fn request(app: &AppHandle) {
        let handle = app.clone();
        // the Store shows the dialog only when asked from the thread of the window
        let queued = app.run_on_main_thread(move || {
            let fallback = handle.clone();
            let shown = main_window(&handle).map(|owner| show(owner, move || open_review_page(&fallback)));
            if !matches!(shown, Some(Ok(()))) {
                log::warn!("store rating dialog was not shown: {shown:?}");
                open_review_page(&handle);
            }
        });
        if let Err(e) = queued {
            log::warn!("store rating was not requested: {e}");
        }
    }
}

#[cfg(not(windows))]
mod dialog {
    use tauri::AppHandle;

    pub fn is_store_build() -> bool {
        false
    }

    pub fn request(_app: &AppHandle) {}

    pub async fn newer_version(_app: &AppHandle) -> crate::error::Result<Option<String>> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::{is_store_build, page_uri, review_uri};

    #[test]
    fn review_page_is_the_apps_page_in_the_store() {
        assert_eq!(review_uri(), "ms-windows-store://review/?ProductId=9N5HZ8P1QRMW");
    }

    #[test]
    fn the_page_to_update_from_is_the_apps_page_in_the_store() {
        assert_eq!(page_uri(), "ms-windows-store://pdp/?ProductId=9N5HZ8P1QRMW");
    }

    #[test]
    fn a_build_outside_a_store_package_is_not_a_store_build() {
        assert!(!is_store_build());
    }
}
